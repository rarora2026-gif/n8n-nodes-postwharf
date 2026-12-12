/* Runs both nodes against a stub PostWharf API on loopback and asserts every
   request PostWharf would have received. The n8n execution context is a small
   fake: it does what n8n's helpers do with credentials, query strings and
   bodies, so these tests are about the requests this package builds. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PostWharf } = require('../dist/nodes/PostWharf/PostWharf.node.js');
const { PostWharfTrigger, verifySignature } = require('../dist/nodes/PostWharfTrigger/PostWharfTrigger.node.js');
const { PostWharfApi } = require('../dist/credentials/PostWharfApi.credentials.js');
const { NodeApiError } = require('n8n-workflow');

/* What n8n's HTTP client throws, which n8n then wraps. */
class AxiosError extends Error {}

const KEY = 'wf_live_test_key';
let base = '';
let seen = [];
let routes = {};
let server;

before(async () => {
	server = createServer((req, res) => {
		const chunks = [];
		req.on('data', (c) => chunks.push(c));
		req.on('end', () => {
			const raw = Buffer.concat(chunks);
			const url = new URL(req.url, 'http://x');
			const isJson = (req.headers['content-type'] ?? '').includes('json');
			const entry = {
				method: req.method,
				path: url.pathname,
				query: Object.fromEntries(url.searchParams),
				headers: req.headers,
				body: isJson && raw.length ? JSON.parse(raw.toString()) : raw,
			};
			seen.push(entry);
			const handler = routes[`${req.method} ${url.pathname}`];
			const [status, body] = handler ? handler(entry) : [404, { error: 'not_found' }];
			res.writeHead(status, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify(body));
		});
	});
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function reset(r = {}) {
	seen = [];
	routes = r;
}

async function send(opts, authed) {
	const url = new URL(opts.url);
	for (const [k, v] of Object.entries(opts.qs ?? {})) url.searchParams.set(k, String(v));
	const headers = { ...(opts.headers ?? {}) };
	if (authed) headers.Authorization = `Bearer ${KEY}`;
	let body;
	if (opts.body !== undefined) {
		if (Buffer.isBuffer(opts.body)) body = opts.body;
		else {
			body = JSON.stringify(opts.body);
			headers['Content-Type'] = 'application/json';
		}
	}
	const res = await fetch(url, { method: opts.method, headers, body });
	const text = await res.text();
	const data = text ? JSON.parse(text) : {};
	if (!res.ok) {
		const err = new AxiosError(`Request failed with status code ${res.status}`);
		err.response = { status: res.status, data };
		throw err;
	}
	return data;
}

/* n8n-core's httpRequestWithAuthentication catches every failure and throws
   new NodeApiError(node, error). Faking it any other way hid a real bug: the
   node's own sentence was dropped, because wrapping a NodeApiError again hands
   back the original. */
async function wrapped(opts) {
	try {
		return await send(opts, true);
	} catch (error) {
		throw new NodeApiError(NODE, error);
	}
}

const NODE = { id: 'node-1', name: 'PostWharf', type: 'n8n-nodes-postwharf.postWharf', typeVersion: 1, position: [0, 0], parameters: {} };

function context(params, { items = [{ json: {} }], binary, failSoft = false } = {}) {
	return {
		getInputData: () => items,
		getNodeParameter: (name, _i, fallback) => (name in params ? params[name] : fallback),
		getCredentials: async () => ({ apiKey: KEY, baseUrl: base }),
		getNode: () => NODE,
		getExecutionId: () => 'exec-42',
		continueOnFail: () => failSoft,
		helpers: {
			httpRequestWithAuthentication: async (_cred, opts) => wrapped(opts),
			httpRequest: async (opts) => send(opts, false),
			assertBinaryData: () => binary.meta,
			getBinaryDataBuffer: async () => binary.bytes,
		},
	};
}

const run = (params, opts) => new PostWharf().execute.call(context(params, opts));

test('the credential sends the key as a bearer token and tests it on /v1/workspace', () => {
	const c = new PostWharfApi();
	assert.equal(c.authenticate.properties.headers.Authorization, '=Bearer {{$credentials.apiKey}}');
	assert.equal(c.test.request.url, '/v1/workspace');
	assert.equal(c.properties.find((p) => p.name === 'apiKey').typeOptions.password, true);
});

test('the credential names its workspace in X-Workspace, for an account key', () => {
	const c = new PostWharfApi();
	assert.equal(c.authenticate.properties.headers['X-Workspace'], '={{$credentials.workspace}}');
	const field = c.properties.find((p) => p.name === 'workspace');
	assert.equal(field.default, '');
	assert.equal(field.required, undefined);
});

test('an account key with no workspace, or a workspace key naming another, is explained in credential words', async () => {
	reset({ 'GET /v1/channels': () => [400, { error: 'workspace_required', hint: 'Send the workspace id in the X-Workspace header.' }] });
	await assert.rejects(run({ resource: 'channel', operation: 'getAll' }), /Fill in Workspace on the credential/);
	reset({ 'GET /v1/channels': () => [400, { error: 'workspace_mismatch', workspace: 'ws_other', hint: 'This is a workspace key.' }] });
	await assert.rejects(run({ resource: 'channel', operation: 'getAll' }), /Empty the Workspace field/);
	reset({ 'GET /v1/channels': () => [404, { error: 'workspace_not_found', workspace: 'ws_gone', hint: 'None of the workspaces.' }] });
	await assert.rejects(run({ resource: 'channel', operation: 'getAll' }), /None of the workspaces this account key reaches is ws_gone/);
});

test('create, now: one POST /v1/posts with the channels, the text and a key per execution and item', async () => {
	reset({ 'POST /v1/posts': () => [201, { id: 'post_1', status: 'publishing' }] });
	const [[out]] = await run({ resource: 'post', operation: 'create', when: 'now', channels: ['ch_x', 'ch_li'], text: 'Hello', additionalFields: {} });
	assert.deepEqual(out.json, { id: 'post_1', status: 'publishing' });
	assert.equal(seen.length, 1);
	const r = seen[0];
	assert.equal(r.headers.authorization, `Bearer ${KEY}`);
	assert.equal(r.headers['idempotency-key'], 'n8n-exec-42-node-1-0');
	assert.deepEqual(r.body, { channels: ['ch_x', 'ch_li'], text: 'Hello', apply_defaults: true });
});

test('create, scheduled: the time, media, shape, tags, first comment, per-channel changes and the workflow’s own key', async () => {
	reset({ 'POST /v1/posts': () => [201, { id: 'post_2', status: 'scheduled' }] });
	await run({
		resource: 'post',
		operation: 'create',
		when: 'schedule',
		publishAt: '2026-12-14T09:00:00',
		channels: 'ch_ig, ch_tt',
		text: 'Launch',
		additionalFields: {
			media: 'med_1,med_2',
			postType: 'carousel',
			tags: 'launch, december',
			firstComment: '#launch',
			channelChanges: '{"ch_tt": {"post_type": "feed"}}',
			idempotencyKey: 'https://blog.example/launch',
			applyDefaults: false,
		},
	});
	assert.equal(seen[0].headers['idempotency-key'], 'https://blog.example/launch');
	assert.deepEqual(seen[0].body, {
		channels: ['ch_ig', 'ch_tt'],
		text: 'Launch',
		publish_at: '2026-12-14T09:00:00',
		media: ['med_1', 'med_2'],
		post_type: 'carousel',
		first_comment: '#launch',
		tags: ['launch', 'december'],
		overrides: { ch_tt: { post_type: 'feed' } },
		apply_defaults: false,
	});
});

test('create with no channel is refused before anything is sent, unless it is a draft', async () => {
	reset({ 'POST /v1/posts': () => [201, { id: 'post_3', status: 'draft' }] });
	await assert.rejects(run({ resource: 'post', operation: 'create', when: 'now', channels: [], text: 'x', additionalFields: {} }), /at least one channel/);
	assert.equal(seen.length, 0);
	await run({ resource: 'post', operation: 'create', when: 'draft', channels: [], text: 'x', additionalFields: {} });
	assert.equal(seen[0].body.draft, true);
	assert.deepEqual(seen[0].body.channels, []);
});

test('bad per-channel JSON is a plain error, and nothing is sent', async () => {
	reset({});
	await assert.rejects(
		run({ resource: 'post', operation: 'create', when: 'now', channels: ['ch_x'], additionalFields: { channelChanges: '{oops' } }),
		/not valid JSON/,
	);
	assert.equal(seen.length, 0);
});

test('a refusal shows PostWharf’s own sentence, not a status code', async () => {
	const hint = 'You have used this month’s 20 free posts. Start a plan in Settings to keep posting this month, or they come back at the start of next month.';
	reset({ 'POST /v1/posts': () => [402, { error: 'plan_limit_reached', hint }] });
	await assert.rejects(run({ resource: 'post', operation: 'create', when: 'now', channels: ['ch_x'], text: 'x', additionalFields: {} }), (e) => {
		assert.equal(e.message, hint);
		assert.equal(String(e.httpCode), '402');
		return true;
	});
});

test('a refusal with no sentence of its own gets one written for a workflow, never a bare code', async () => {
	reset({ 'PATCH /v1/posts/post_5': () => [422, { error: 'channels_required' }] });
	await assert.rejects(run({ resource: 'post', operation: 'publishDraft', postId: 'post_5', publishWhen: 'now' }), (e) => {
		assert.match(e.message, /no channels, so there is nowhere to send it/);
		assert.doesNotMatch(e.message, /channels_required|invalid or could not be processed/);
		return true;
	});
	reset({ 'GET /v1/channels': () => [401, { error: 'invalid_api_key' }] });
	await assert.rejects(run({ resource: 'channel', operation: 'getAll' }), /did not accept this key/);
	reset({ 'GET /v1/workspace': () => [503, {}] });
	await assert.rejects(run({ resource: 'workspace', operation: 'get' }), /never sent twice/);
});

test('continue on fail turns a refusal into an item instead of stopping the workflow', async () => {
	reset({ 'POST /v1/posts': () => [422, { error: 'text_too_long', hint: 'The text is 312 characters; X takes 280.' }] });
	const [[out]] = await new PostWharf().execute.call(
		context({ resource: 'post', operation: 'create', when: 'now', channels: ['ch_x'], text: 'x', additionalFields: {} }, { failSoft: true }),
	);
	assert.equal(out.json.error, 'The text is 312 characters; X takes 280.');
});

test('publish draft now sends publish_at as null, so a suggested time is not used', async () => {
	reset({ 'PATCH /v1/posts/post_9': () => [200, { id: 'post_9', status: 'publishing' }] });
	await run({ resource: 'post', operation: 'publishDraft', postId: 'post_9', publishWhen: 'now' });
	assert.deepEqual(seen[0].body, { draft: false, publish_at: null });
	reset({ 'PATCH /v1/posts/post_9': () => [200, { id: 'post_9', status: 'scheduled' }] });
	await run({ resource: 'post', operation: 'publishDraft', postId: 'post_9', publishWhen: 'schedule', publishAt: '2026-12-20T10:00:00' });
	assert.deepEqual(seen[0].body, { draft: false, publish_at: '2026-12-20T10:00:00' });
});

test('get, cancel, retry and update each hit their one route', async () => {
	reset({
		'GET /v1/posts/p1': () => [200, { id: 'p1' }],
		'DELETE /v1/posts/p1': () => [200, { id: 'p1', status: 'cancelled' }],
		'POST /v1/posts/p1/retry': () => [200, { id: 'p1', retried: ['ch_x'] }],
		'PATCH /v1/posts/p1': () => [200, { id: 'p1' }],
	});
	await run({ resource: 'post', operation: 'get', postId: 'p1' });
	await run({ resource: 'post', operation: 'cancel', postId: 'p1' });
	await run({ resource: 'post', operation: 'retry', postId: 'p1' });
	await run({ resource: 'post', operation: 'update', postId: 'p1', updateFields: { text: 'New', tags: 'a,b' } });
	assert.deepEqual(seen.map((r) => `${r.method} ${r.path}`), ['GET /v1/posts/p1', 'DELETE /v1/posts/p1', 'POST /v1/posts/p1/retry', 'PATCH /v1/posts/p1']);
	assert.deepEqual(seen[3].body, { text: 'New', tags: ['a', 'b'] });
	await assert.rejects(run({ resource: 'post', operation: 'update', postId: 'p1', updateFields: {} }), /at least one field/);
});

test('get many follows the cursor for Return All, stops at the limit, and passes the filters', async () => {
	reset({
		'GET /v1/posts': (r) =>
			r.query.cursor === 'c2' ? [200, { data: [{ id: 'p3' }], next: null }] : [200, { data: [{ id: 'p1' }, { id: 'p2' }], next: 'c2' }],
	});
	const [all] = await run({ resource: 'post', operation: 'getAll', returnAll: true, filters: { status: 'failed', tag: 'launch' } });
	assert.deepEqual(all.map((i) => i.json.id), ['p1', 'p2', 'p3']);
	assert.equal(seen[0].query.status, 'failed');
	assert.equal(seen[0].query.tag, 'launch');
	assert.equal(seen[1].query.cursor, 'c2');
	reset({ 'GET /v1/posts': () => [200, { data: [{ id: 'p1' }, { id: 'p2' }], next: 'c2' }] });
	const [two] = await run({ resource: 'post', operation: 'getAll', returnAll: false, limit: 2, filters: {} });
	assert.equal(two.length, 2);
	assert.equal(seen.length, 1);
	assert.equal(seen[0].query.limit, '2');
});

test('channels list as one item each, and the picker labels them by network and handle', async () => {
	reset({ 'GET /v1/channels': () => [200, { data: [{ id: 'ch_x', platform: 'x', handle: '@wharf', status: 'active' }, { id: 'ch_tg', platform: 'telegram', display_name: 'News' }] }] });
	const [items] = await run({ resource: 'channel', operation: 'getAll' });
	assert.deepEqual(items.map((i) => i.json.id), ['ch_x', 'ch_tg']);
	const options = await new PostWharf().methods.loadOptions.getChannels.call(context({}));
	assert.deepEqual(options.map((o) => o.name), ['x · @wharf', 'telegram · News']);
	assert.deepEqual(options.map((o) => o.value), ['ch_x', 'ch_tg']);
});

test('upload: PostWharf signs an address, the bytes go to it, and the media row comes back', async () => {
	reset({
		'POST /v1/media/upload-url': (r) => [201, { upload_url: `${base}/bucket/put`, media: { id: 'med_7', kind: 'image', bytes: r.body.bytes } }],
		'PUT /bucket/put': () => [200, {}],
	});
	const bytes = Buffer.from('fake png bytes');
	const [[out]] = await run(
		{ resource: 'media', operation: 'upload', binaryPropertyName: 'data', alt: 'A wharf at dawn' },
		{ binary: { meta: { mimeType: 'image/png', fileName: 'wharf.png' }, bytes } },
	);
	assert.equal(out.json.id, 'med_7');
	assert.deepEqual(seen[0].body, { content_type: 'image/png', bytes: bytes.length, alt: 'A wharf at dawn', name: 'wharf.png' });
	assert.equal(seen[1].method, 'PUT');
	assert.equal(seen[1].headers['content-type'], 'image/png');
	assert.equal(seen[1].headers.authorization, undefined, 'the workspace key never goes to storage');
	assert.equal(Buffer.compare(seen[1].body, bytes), 0);
});

test('a failed upload deletes the media row it left behind', async () => {
	reset({
		'POST /v1/media/upload-url': () => [201, { upload_url: `${base}/bucket/put`, media: { id: 'med_8' } }],
		'PUT /bucket/put': () => [500, { error: 'storage' }],
		'DELETE /v1/media/med_8': () => [200, { deleted: 'med_8' }],
	});
	await assert.rejects(
		run({ resource: 'media', operation: 'upload', binaryPropertyName: 'data', alt: '' }, { binary: { meta: { mimeType: 'image/jpeg', fileName: 'a.jpg' }, bytes: Buffer.from('x') } }),
		/was not accepted by storage/,
	);
	assert.deepEqual(seen.map((r) => `${r.method} ${r.path}`), ['POST /v1/media/upload-url', 'PUT /bucket/put', 'DELETE /v1/media/med_8']);
});

test('add from URL registers the address with its alt text', async () => {
	reset({ 'POST /v1/media': () => [201, { id: 'med_9' }] });
	await run({ resource: 'media', operation: 'addFromUrl', url: 'https://cdn.example/a.jpg', alt: 'Alt' });
	assert.deepEqual(seen[0].body, { url: 'https://cdn.example/a.jpg', alt: 'Alt' });
});

test('events and workspace', async () => {
	reset({ 'GET /v1/events': () => [200, { data: [{ id: 'evt_1', type: 'delivery.failed' }], next: null }], 'GET /v1/workspace': () => [200, { id: 'ws_1', timezone: 'Asia/Dubai' }] });
	const [ev] = await run({ resource: 'event', operation: 'getAll', returnAll: false, limit: 10 });
	assert.equal(ev[0].json.type, 'delivery.failed');
	const [[ws]] = await run({ resource: 'workspace', operation: 'get' });
	assert.equal(ws.json.timezone, 'Asia/Dubai');
});

/* ------------------------------------------------------------- the trigger */

const SECRET = 'whsec_test';
const sign = (body, t = Math.floor(Date.now() / 1000)) =>
	`t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}`;

test('a signature made with the webhook’s secret is accepted; a wrong, stale or missing one is not', () => {
	const body = '{"type":"post.failed"}';
	assert.equal(verifySignature(sign(body), body, SECRET), true);
	assert.equal(verifySignature(sign(body), body + ' ', SECRET), false);
	assert.equal(verifySignature(sign(body, Math.floor(Date.now() / 1000) - 3600), body, SECRET), false);
	assert.equal(verifySignature(undefined, body, SECRET), false);
	assert.equal(verifySignature(sign(body), body, ''), false);
});

function hookContext(staticData, params = {}) {
	return {
		getWorkflowStaticData: () => staticData,
		getNodeWebhookUrl: () => 'https://n8n.example.com/webhook/abc/webhook',
		getNodeParameter: (name, fallback) => (name in params ? params[name] : fallback),
		getCredentials: async () => ({ apiKey: KEY, baseUrl: base }),
		getNode: () => ({ ...NODE, name: 'PostWharf Trigger' }),
		helpers: { httpRequestWithAuthentication: async (_c, opts) => wrapped(opts) },
	};
}

test('activating registers a webhook for the chosen events and keeps its id and secret; deactivating removes it', async () => {
	const data = {};
	const hooks = new PostWharfTrigger().webhookMethods.default;
	reset({ 'POST /v1/webhooks': (r) => [201, { id: 'wh_1', url: r.body.url, events: r.body.events, secret: SECRET }] });
	assert.equal(await hooks.checkExists.call(hookContext(data)), false);
	await hooks.create.call(hookContext(data, { events: ['post.failed', 'delivery.failed'] }));
	assert.deepEqual(seen[0].body, { url: 'https://n8n.example.com/webhook/abc/webhook', events: ['post.failed', 'delivery.failed'] });
	assert.deepEqual(data, { webhookId: 'wh_1', secret: SECRET });

	reset({ 'GET /v1/webhooks': () => [200, { data: [{ id: 'wh_1', url: 'https://n8n.example.com/webhook/abc/webhook' }] }] });
	assert.equal(await hooks.checkExists.call(hookContext(data)), true);

	reset({ 'DELETE /v1/webhooks/wh_1': () => [404, { error: 'not_found' }] });
	assert.equal(await hooks.delete.call(hookContext(data)), true, 'already gone counts as removed');
	assert.deepEqual(data, {});
});

test('a delivery with a good signature starts the workflow; one without is answered 401', async () => {
	const body = { id: 'evt_9', type: 'post.failed', data: { post_id: 'p1' } };
	const raw = JSON.stringify(body);
	let status = 0;
	const ctx = (sig) => ({
		getRequestObject: () => ({ headers: { 'x-postwharf-signature': sig }, body, rawBody: Buffer.from(raw) }),
		getResponseObject: () => ({ status: (s) => ({ send: () => { status = s; } }) }),
		getWorkflowStaticData: () => ({ secret: SECRET }),
		helpers: { returnJsonArray: (j) => [{ json: j }] },
	});
	const ok = await new PostWharfTrigger().webhook.call(ctx(sign(raw)));
	assert.deepEqual(ok.workflowData[0][0].json, body);
	const refused = await new PostWharfTrigger().webhook.call(ctx('t=1,v1=00'));
	assert.equal(refused.noWebhookResponse, true);
	assert.equal(status, 401);
});

test('every operation names its action, so the node reads well as an AI tool', () => {
	const ops = new PostWharf().description.properties.filter((p) => p.name === 'operation');
	for (const p of ops) for (const o of p.options) assert.ok(o.action, `${o.name} has no action`);
	assert.equal(new PostWharf().description.usableAsTool, true);
});
