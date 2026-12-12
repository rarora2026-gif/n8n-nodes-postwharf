import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	INode,
	INodePropertyOptions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

export const CREDENTIAL = 'postWharfApi';

type Context = IExecuteFunctions | ILoadOptionsFunctions | IHookFunctions;

export async function baseUrl(this: Context): Promise<string> {
	const credentials = await this.getCredentials(CREDENTIAL);
	const url = String(credentials.baseUrl || 'https://api.postwharf.com');
	return url.replace(/\/+$/, '');
}

/* PostWharf answers a refusal with a machine code in `error`, and for most of
   them a sentence a person can act on in `hint`. The sentence is what belongs in
   front of somebody looking at a failed node, so it leads. A few codes come
   without one on purpose, because the right words depend on where the caller
   is standing; these are the words for someone looking at an n8n workflow. */
export function refusalMessage(body: unknown, status?: number): string {
	const b = (body ?? {}) as IDataObject;
	const hint = typeof b.hint === 'string' ? b.hint : '';
	const message = typeof b.message === 'string' ? b.message : '';
	const code = typeof b.error === 'string' ? b.error : '';
	/* Account keys. The API's hints name a header, which is the wrong word for
	   somebody looking at a credential form. */
	if (code === 'workspace_required')
		return 'This credential uses an account key, so it needs a workspace. Fill in Workspace on the credential with the workspace ID (ws_…).';
	if (code === 'workspace_not_found')
		return `None of the workspaces this account key reaches is ${String(b.workspace ?? 'that one')}. Check Workspace on the credential.`;
	if (code === 'workspace_mismatch')
		return 'This credential uses a workspace key, which reaches only its own workspace, and Workspace names another. Empty the Workspace field, or use an account key.';
	if (hint) return hint;
	if (message) return message;
	switch (code) {
		case 'channels_required':
			return 'The post has no channels, so there is nowhere to send it. Choose at least one channel, or keep it as a draft.';
		case 'text_or_media_required':
			return 'A post needs text or at least one file.';
		case 'not_found':
			return 'Nothing in this workspace has that ID. Check the ID, and that the credential is for the right workspace.';
		case 'rate_limited':
			return 'Too many requests just now. Wait a minute and run it again, or turn on Retry On Fail.';
		case 'unknown_channel':
			return `No channel in this workspace has the ID ${String(b.channel ?? '')}. Channel → Get Many lists the ones that exist.`;
		case 'unknown_media':
			return `No file in this workspace has the ID ${String(b.media ?? '')}. Add it with the Media resource first.`;
		case 'too_many_channels':
			return `A post takes at most ${String(b.allowed)} channels and this one names ${String(b.given)}. Split it into more than one post.`;
		case 'too_many_media_per_post':
			return `A post takes at most ${String(b.allowed)} files and this one has ${String(b.given)}.`;
	}
	if (status === 401 || code === 'invalid_api_key')
		return 'PostWharf did not accept this key. Copy it again from the API keys screen in the PostWharf dashboard.';
	if (status === 402) return 'This workspace has used its posts for the month. Start a plan in PostWharf to keep posting.';
	if (status !== undefined && status >= 500)
		return 'PostWharf could not finish that. Run it again in a moment; a post is never sent twice.';
	if (code) return `PostWharf refused the request (${code.replace(/_/g, ' ')}).`;
	return 'PostWharf refused the request.';
}

/* A NodeApiError carrying PostWharf's sentence. Built from a plain object on
   purpose: n8n's request helper already wraps a failed request in a
   NodeApiError, and wrapping one again hands back the original untouched, so
   passing the caught error through would keep n8n's generic wording ("Your
   request is invalid...") instead of the sentence. */
export function refusalError(node: INode, error: unknown): NodeApiError {
	const e = (error ?? {}) as IDataObject & {
		response?: { status?: number; data?: unknown; body?: unknown };
		context?: IDataObject;
	};
	const status = Number(e.httpCode ?? e.response?.status ?? e.statusCode) || undefined;
	const data = e.context?.data ?? e.response?.data ?? e.response?.body ?? e.error;
	const message = refusalMessage(data, status);
	const httpCode = status ? String(status) : undefined;
	return new NodeApiError(node, { message, httpCode: httpCode ?? null, response: { status, data } } as JsonObject, {
		message,
		httpCode,
	});
}

export async function postwharfRequest(
	this: Context,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
	qs?: IDataObject,
	headers?: IDataObject,
): Promise<IDataObject> {
	const options: IHttpRequestOptions = {
		method,
		url: `${await baseUrl.call(this)}${path}`,
		json: true,
		headers: { 'User-Agent': 'n8n-nodes-postwharf', ...(headers ?? {}) },
	};
	if (body !== undefined) options.body = body;
	if (qs !== undefined) options.qs = qs;
	try {
		return (await this.helpers.httpRequestWithAuthentication.call(
			this,
			CREDENTIAL,
			options,
		)) as IDataObject;
	} catch (error) {
		throw refusalError(this.getNode(), error);
	}
}

/* Every page of a list, following `next` until it runs out or `limit` is met. */
export async function postwharfList(
	this: IExecuteFunctions,
	path: string,
	qs: IDataObject,
	limit: number | null,
): Promise<IDataObject[]> {
	const out: IDataObject[] = [];
	let cursor: string | undefined;
	do {
		const page = await postwharfRequest.call(this, 'GET', path, undefined, {
			...qs,
			limit: limit === null ? 100 : Math.min(100, limit - out.length),
			...(cursor ? { cursor } : {}),
		});
		const rows = (page.data as IDataObject[] | undefined) ?? [];
		out.push(...rows);
		cursor = typeof page.next === 'string' && page.next ? page.next : undefined;
	} while (cursor && (limit === null || out.length < limit));
	return limit === null ? out : out.slice(0, limit);
}

/* "a, b ,c" and ["a","b"] both become ["a","b"]: an expression often hands a
   node a list, and a person typing ids hands it a comma-separated string. */
export function toList(value: unknown): string[] {
	if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
	if (typeof value !== 'string') return [];
	return value
		.split(',')
		.map((v) => v.trim())
		.filter(Boolean);
}

export async function getChannels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const res = await postwharfRequest.call(this, 'GET', '/v1/channels');
	const rows = (res.data as IDataObject[] | undefined) ?? [];
	return rows.map((c) => {
		const who = (c.handle ?? c.display_name ?? c.name ?? c.id) as string;
		return {
			name: `${String(c.platform ?? 'channel')} · ${who}`,
			value: c.id as string,
			description: c.status ? `Status: ${String(c.status)}` : undefined,
		};
	});
}
