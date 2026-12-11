import { createHmac, timingSafeEqual } from 'crypto';
import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { postwharfRequest } from '../PostWharf/GenericFunctions';

/* The events a webhook can subscribe to, as POST /v1/webhooks accepts them. */
const EVENTS = [
	{ name: 'Any Event', value: '*', description: 'Every event below' },
	{ name: 'Channel Connected', value: 'channel.connected' },
	{ name: 'Channel Disconnected', value: 'channel.disconnected' },
	{ name: 'Channel Needs Reconnecting', value: 'channel.reconnect_required', description: 'A network stopped accepting the channel’s sign-in' },
	{ name: 'Channel Sign-in Expiring', value: 'channel.token_expiring' },
	{ name: 'Delivery Failed', value: 'delivery.failed', description: 'One network did not take a post' },
	{ name: 'Delivery Removed', value: 'delivery.removed', description: 'A post was taken down on a network after it went out' },
	{ name: 'Delivery Retrying', value: 'delivery.retrying' },
	{ name: 'Delivery Succeeded', value: 'delivery.succeeded', description: 'One network has the post' },
	{ name: 'Post Approval Requested', value: 'post.approval_requested' },
	{ name: 'Post Approved', value: 'post.approved' },
	{ name: 'Post Cancelled', value: 'post.cancelled' },
	{ name: 'Post Changes Requested', value: 'post.changes_requested' },
	{ name: 'Post Created', value: 'post.created' },
	{ name: 'Post Failed', value: 'post.failed', description: 'No network took the post' },
	{ name: 'Post Partly Published', value: 'post.partial', description: 'Some networks took the post and some did not' },
	{ name: 'Post Published', value: 'post.published', description: 'Every network took the post' },
	{ name: 'Post Retried', value: 'post.retried' },
];

/* How far a signature's timestamp may be from now before the delivery is
   treated as a replay. */
const TOLERANCE_SECONDS = 300;

/** Checks an `X-PostWharf-Signature: t=<unix>,v1=<hex>` header against the
    raw body: HMAC-SHA256 of `${t}.${body}` under the webhook's secret. */
export function verifySignature(
	header: string | undefined,
	rawBody: string,
	secret: string,
	nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
	if (!header || !secret) return false;
	const parts = Object.fromEntries(
		header.split(',').map((p) => {
			const at = p.indexOf('=');
			return [p.slice(0, at).trim(), p.slice(at + 1).trim()];
		}),
	) as Record<string, string>;
	const t = Number(parts.t);
	if (!Number.isFinite(t) || Math.abs(nowSeconds - t) > TOLERANCE_SECONDS) return false;
	const expected = createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest('hex');
	const given = parts.v1 ?? '';
	if (given.length !== expected.length) return false;
	return timingSafeEqual(Buffer.from(given, 'utf8'), Buffer.from(expected, 'utf8'));
}

export class PostWharfTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'PostWharf Trigger',
		name: 'postWharfTrigger',
		icon: { light: 'file:postwharf.svg', dark: 'file:postwharf.dark.svg' },
		group: ['trigger'],
		version: [1],
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Starts the workflow when a post goes out, fails, or a channel needs attention',
		defaults: { name: 'PostWharf Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'postWharfApi', required: true }],
		webhooks: [{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' }],
		properties: [
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				options: EVENTS,
				required: true,
				default: ['post.failed', 'post.partial'],
				description: 'The events that start the workflow',
			},
			{
				displayName:
					'PostWharf only sends events to a public https address, so a test URL on localhost will not receive them. Activate the workflow on an instance the internet can reach.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				if (!data.webhookId) return false;
				const url = this.getNodeWebhookUrl('default');
				const res = await postwharfRequest.call(this, 'GET', '/v1/webhooks');
				const rows = (res.data as IDataObject[] | undefined) ?? [];
				if (rows.some((w) => w.id === data.webhookId && w.url === url)) return true;
				delete data.webhookId;
				delete data.secret;
				return false;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const url = this.getNodeWebhookUrl('default');
				const events = this.getNodeParameter('events', []) as string[];
				const created = await postwharfRequest.call(this, 'POST', '/v1/webhooks', {
					url,
					events: events.includes('*') ? ['*'] : events,
				});
				const data = this.getWorkflowStaticData('node');
				data.webhookId = created.id;
				data.secret = created.secret;
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				if (data.webhookId) {
					try {
						await postwharfRequest.call(this, 'DELETE', `/v1/webhooks/${encodeURIComponent(String(data.webhookId))}`);
					} catch (error) {
						/* Already gone on PostWharf's side is the outcome this was after. */
						const status = (error as IDataObject).httpCode;
						if (status !== '404') return false;
					}
				}
				delete data.webhookId;
				delete data.secret;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const req = this.getRequestObject() as unknown as {
			headers: Record<string, string | undefined>;
			body: IDataObject;
			rawBody?: Buffer;
		};
		const secret = String(this.getWorkflowStaticData('node').secret ?? '');
		const raw = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body);
		if (!verifySignature(req.headers['x-postwharf-signature'], raw, secret)) {
			const res = this.getResponseObject();
			res.status(401).send('Signature did not match');
			return { noWebhookResponse: true };
		}
		return { workflowData: [this.helpers.returnJsonArray(req.body)] };
	}
}
