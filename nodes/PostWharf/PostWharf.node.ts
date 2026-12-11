import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { getChannels, postwharfList, postwharfRequest, toList } from './GenericFunctions';

/* Programmatic rather than declarative: uploading a file is two dependent calls
   (PostWharf signs an address, then the bytes go to it) and reads the item's
   binary data, and a post's idempotency key is built from the execution, which
   routing cannot express. */

const POST_TYPES = [
	{ name: 'Carousel', value: 'carousel' },
	{ name: 'Feed Post', value: 'feed' },
	{ name: 'Long-Form Video', value: 'long_form' },
	{ name: 'Reel', value: 'reel' },
	{ name: 'Short', value: 'short' },
	{ name: 'Story', value: 'story' },
];

const postFields = (operation: string[]): INodeProperties[] => [
	{
		displayName: 'Text',
		name: 'text',
		type: 'string',
		typeOptions: { rows: 4 },
		default: '',
		description: 'The caption. PostWharf checks it against every network’s limit before anything is queued.',
		displayOptions: { show: { resource: ['post'], operation } },
	},
];

const properties: INodeProperties[] = [
	{
		displayName: 'Resource',
		name: 'resource',
		type: 'options',
		noDataExpression: true,
		options: [
			{ name: 'Channel', value: 'channel' },
			{ name: 'Event', value: 'event' },
			{ name: 'Media', value: 'media' },
			{ name: 'Post', value: 'post' },
			{ name: 'Workspace', value: 'workspace' },
		],
		default: 'post',
	},

	/* ---------------------------------------------------------------- post */
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['post'] } },
		options: [
			{ name: 'Cancel', value: 'cancel', description: 'Pull a scheduled post out of the queue, or throw a draft away', action: 'Cancel a post' },
			{ name: 'Create', value: 'create', description: 'Publish now, schedule for later, or save a draft for approval', action: 'Create a post' },
			{ name: 'Get', value: 'get', description: 'Get one post with every network’s delivery state', action: 'Get a post' },
			{ name: 'Get Many', value: 'getAll', description: 'List recent posts', action: 'Get many posts' },
			{ name: 'Publish Draft', value: 'publishDraft', description: 'Send a draft now or queue it for a time', action: 'Publish a draft' },
			{ name: 'Retry', value: 'retry', description: 'Send a post again only to the networks where it failed', action: 'Retry a post' },
			{ name: 'Update', value: 'update', description: 'Change a post that has not gone out yet', action: 'Update a post' },
		],
		default: 'create',
	},
	{
		displayName: 'Channel Names or IDs',
		name: 'channels',
		type: 'multiOptions',
		typeOptions: { loadOptionsMethod: 'getChannels' },
		default: [],
		description:
			'Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
		hint: 'Where the post goes. May be left empty on a draft.',
		displayOptions: { show: { resource: ['post'], operation: ['create'] } },
	},
	...postFields(['create']),
	{
		displayName: 'When',
		name: 'when',
		type: 'options',
		options: [
			{ name: 'Now', value: 'now', description: 'Publish as soon as PostWharf receives it' },
			{ name: 'At a Time', value: 'schedule', description: 'Queue it for a time' },
			{ name: 'Save as Draft', value: 'draft', description: 'Nothing is sent until someone publishes the draft' },
		],
		default: 'now',
		displayOptions: { show: { resource: ['post'], operation: ['create'] } },
	},
	{
		displayName: 'Publish At',
		name: 'publishAt',
		type: 'dateTime',
		default: '',
		required: true,
		description:
			'When it goes out. A time with no zone is read in the workspace’s own time zone.',
		displayOptions: { show: { resource: ['post'], operation: ['create'], when: ['schedule'] } },
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: { show: { resource: ['post'], operation: ['create'] } },
		options: [
			{
				displayName: 'Apply Channel Defaults',
				name: 'applyDefaults',
				type: 'boolean',
				default: true,
				description: 'Whether to fill in each channel’s saved settings (a Pinterest board, a YouTube privacy) wherever this post does not set them',
			},
			{
				displayName: 'First Comment',
				name: 'firstComment',
				type: 'string',
				default: '',
				description: 'A comment PostWharf posts under the post as soon as it goes out, on networks that take one',
			},
			{
				displayName: 'Idempotency Key',
				name: 'idempotencyKey',
				type: 'string',
				default: '',
				description:
					'A value that never changes for this piece of content, such as the RSS item’s link. Sending the same key again returns the post already made instead of a second one. Left empty, the node uses one per execution and item, so a retried run never posts twice.',
			},
			{
				displayName: 'Media IDs',
				name: 'media',
				type: 'string',
				default: '',
				description: 'Comma-separated media IDs from the Media resource, in the order they should appear',
			},
			{
				displayName: 'Per-Channel Changes (JSON)',
				name: 'channelChanges',
				type: 'json',
				default: '{}',
				description:
					'Keyed by channel ID: a different text, media, post type or that network’s own settings. For example {"ch_123": {"text": "Shorter for X"}}.',
			},
			{
				displayName: 'Post Type',
				name: 'postType',
				type: 'options',
				options: POST_TYPES,
				default: 'feed',
				description: 'The shape on every channel. When the channels are on different networks, set it per channel instead.',
			},
			{
				displayName: 'Tags',
				name: 'tags',
				type: 'string',
				default: '',
				description: 'Comma-separated labels such as a campaign or a client. They change nothing about what is published.',
			},
		],
	},
	{
		displayName: 'Post ID',
		name: 'postId',
		type: 'string',
		required: true,
		default: '',
		displayOptions: {
			show: { resource: ['post'], operation: ['get', 'cancel', 'retry', 'update', 'publishDraft'] },
		},
	},
	{
		displayName: 'When',
		name: 'publishWhen',
		type: 'options',
		options: [
			{ name: 'Now', value: 'now' },
			{ name: 'At a Time', value: 'schedule' },
		],
		default: 'now',
		displayOptions: { show: { resource: ['post'], operation: ['publishDraft'] } },
	},
	{
		displayName: 'Publish At',
		name: 'publishAt',
		type: 'dateTime',
		default: '',
		required: true,
		displayOptions: { show: { resource: ['post'], operation: ['publishDraft'], publishWhen: ['schedule'] } },
	},
	{
		displayName: 'Update Fields',
		name: 'updateFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: { show: { resource: ['post'], operation: ['update'] } },
		options: [
			{
				displayName: 'Channel IDs',
				name: 'channels',
				type: 'string',
				default: '',
				description: 'Comma-separated channel IDs. Replaces the post’s channels.',
			},
			{ displayName: 'First Comment', name: 'firstComment', type: 'string', default: '' },
			{
				displayName: 'Media IDs',
				name: 'media',
				type: 'string',
				default: '',
				description: 'Comma-separated media IDs. Replaces the post’s media.',
			},
			{ displayName: 'Post Type', name: 'postType', type: 'options', options: POST_TYPES, default: 'feed' },
			{ displayName: 'Publish At', name: 'publishAt', type: 'dateTime', default: '' },
			{ displayName: 'Tags', name: 'tags', type: 'string', default: '', description: 'Comma-separated. Replaces the post’s tags.' },
			{ displayName: 'Text', name: 'text', type: 'string', typeOptions: { rows: 4 }, default: '' },
		],
	},
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		description: 'Whether to return all results or only up to a given limit',
		displayOptions: { show: { resource: ['post', 'event'], operation: ['getAll'] } },
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: { minValue: 1 },
		default: 50,
		description: 'Max number of results to return',
		displayOptions: { show: { resource: ['post', 'event'], operation: ['getAll'], returnAll: [false] } },
	},
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		default: {},
		displayOptions: { show: { resource: ['post'], operation: ['getAll'] } },
		options: [
			{
				displayName: 'Status',
				name: 'status',
				type: 'options',
				options: [
					{ name: 'Cancelled', value: 'cancelled' },
					{ name: 'Draft', value: 'draft' },
					{ name: 'Failed', value: 'failed' },
					{ name: 'Partly Published', value: 'partial' },
					{ name: 'Published', value: 'published' },
					{ name: 'Publishing', value: 'publishing' },
					{ name: 'Scheduled', value: 'scheduled' },
				],
				default: 'scheduled',
			},
			{ displayName: 'Tag', name: 'tag', type: 'string', default: '', description: 'Only posts carrying this tag' },
		],
	},

	/* ------------------------------------------------------------- channel */
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['channel'] } },
		options: [{ name: 'Get Many', value: 'getAll', description: 'List the connected channels', action: 'Get many channels' }],
		default: 'getAll',
	},

	/* --------------------------------------------------------------- media */
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['media'] } },
		options: [
			{ name: 'Add From URL', value: 'addFromUrl', description: 'Register a file you already host', action: 'Add media from a URL' },
			{ name: 'Upload', value: 'upload', description: 'Upload a file from the item’s binary data', action: 'Upload media' },
		],
		default: 'upload',
	},
	{
		displayName: 'Input Binary Field',
		name: 'binaryPropertyName',
		type: 'string',
		default: 'data',
		required: true,
		hint: 'The name of the input binary field holding the file',
		displayOptions: { show: { resource: ['media'], operation: ['upload'] } },
	},
	{
		displayName: 'File URL',
		name: 'url',
		type: 'string',
		default: '',
		required: true,
		placeholder: 'https://example.com/photo.jpg',
		description: 'A public address that serves the file itself. Google Drive and Dropbox share links work.',
		displayOptions: { show: { resource: ['media'], operation: ['addFromUrl'] } },
	},
	{
		displayName: 'Alt Text',
		name: 'alt',
		type: 'string',
		default: '',
		description: 'A description of the image for people who cannot see it',
		displayOptions: { show: { resource: ['media'] } },
	},

	/* --------------------------------------------------------------- event */
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['event'] } },
		options: [{ name: 'Get Many', value: 'getAll', description: 'Read the delivery receipt feed', action: 'Get many events' }],
		default: 'getAll',
	},

	/* ----------------------------------------------------------- workspace */
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['workspace'] } },
		options: [{ name: 'Get', value: 'get', description: 'Which workspace this key reaches, and its time zone', action: 'Get the workspace' }],
		default: 'get',
	},
];

function parseChanges(this: IExecuteFunctions, raw: unknown, i: number): IDataObject | undefined {
	if (raw === undefined || raw === '' || raw === null) return undefined;
	let value: unknown = raw;
	if (typeof raw === 'string') {
		try {
			value = JSON.parse(raw);
		} catch {
			throw new NodeOperationError(this.getNode(), 'Per-Channel Changes is not valid JSON', { itemIndex: i });
		}
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new NodeOperationError(this.getNode(), 'Per-Channel Changes must be an object keyed by channel ID', { itemIndex: i });
	}
	return Object.keys(value).length ? (value as IDataObject) : undefined;
}

export class PostWharf implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'PostWharf',
		name: 'postWharf',
		icon: { light: 'file:postwharf.svg', dark: 'file:postwharf.dark.svg' },
		group: ['output'],
		version: [1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Publish and schedule one post to every social network you run, with a receipt from each',
		defaults: { name: 'PostWharf' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: 'postWharfApi', required: true }],
		properties,
	};

	methods = { loadOptions: { getChannels } };

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				let result: IDataObject | IDataObject[] = {};

				if (resource === 'post') {
					if (operation === 'create') {
						const when = this.getNodeParameter('when', i) as string;
						const channels = toList(this.getNodeParameter('channels', i, []));
						const text = this.getNodeParameter('text', i, '') as string;
						const extra = this.getNodeParameter('additionalFields', i, {}) as IDataObject;
						if (when !== 'draft' && channels.length === 0) {
							throw new NodeOperationError(this.getNode(), 'Choose at least one channel, or save the post as a draft', { itemIndex: i });
						}
						const body: IDataObject = { channels };
						if (text) body.text = text;
						if (when === 'schedule') body.publish_at = this.getNodeParameter('publishAt', i) as string;
						if (when === 'draft') body.draft = true;
						const media = toList(extra.media);
						if (media.length) body.media = media;
						if (extra.postType) body.post_type = extra.postType;
						if (extra.firstComment) body.first_comment = extra.firstComment;
						const tags = toList(extra.tags);
						if (tags.length) body.tags = tags;
						const changes = parseChanges.call(this, extra.channelChanges, i);
						if (changes) body.overrides = changes;
						body.apply_defaults = extra.applyDefaults !== false;
						/* One key per execution and item unless the workflow gives its own, so
						   "Retry On Fail" or a dropped connection never publishes twice. */
						const key =
							(extra.idempotencyKey as string) ||
							`n8n-${this.getExecutionId()}-${this.getNode().id ?? this.getNode().name}-${i}`;
						result = await postwharfRequest.call(this, 'POST', '/v1/posts', body, undefined, {
							'Idempotency-Key': key.slice(0, 255),
						});
					} else if (operation === 'get') {
						const id = encodeURIComponent(this.getNodeParameter('postId', i) as string);
						result = await postwharfRequest.call(this, 'GET', `/v1/posts/${id}`);
					} else if (operation === 'getAll') {
						const returnAll = this.getNodeParameter('returnAll', i) as boolean;
						const limit = returnAll ? null : (this.getNodeParameter('limit', i) as number);
						const filters = this.getNodeParameter('filters', i, {}) as IDataObject;
						const qs: IDataObject = {};
						if (filters.status) qs.status = filters.status;
						if (filters.tag) qs.tag = filters.tag;
						result = await postwharfList.call(this, '/v1/posts', qs, limit);
					} else if (operation === 'cancel') {
						const id = encodeURIComponent(this.getNodeParameter('postId', i) as string);
						result = await postwharfRequest.call(this, 'DELETE', `/v1/posts/${id}`);
					} else if (operation === 'retry') {
						const id = encodeURIComponent(this.getNodeParameter('postId', i) as string);
						result = await postwharfRequest.call(this, 'POST', `/v1/posts/${id}/retry`);
					} else if (operation === 'publishDraft') {
						const id = encodeURIComponent(this.getNodeParameter('postId', i) as string);
						const when = this.getNodeParameter('publishWhen', i) as string;
						/* publish_at goes as null when sending now, or a draft carrying a
						   suggested time would be scheduled for it instead of going now. */
						result = await postwharfRequest.call(this, 'PATCH', `/v1/posts/${id}`, {
							draft: false,
							publish_at: when === 'schedule' ? (this.getNodeParameter('publishAt', i) as string) : null,
						});
					} else if (operation === 'update') {
						const id = encodeURIComponent(this.getNodeParameter('postId', i) as string);
						const f = this.getNodeParameter('updateFields', i, {}) as IDataObject;
						const patch: IDataObject = {};
						if (f.text !== undefined) patch.text = f.text;
						if (f.channels !== undefined) patch.channels = toList(f.channels);
						if (f.media !== undefined) patch.media = toList(f.media);
						if (f.postType !== undefined) patch.post_type = f.postType;
						if (f.firstComment !== undefined) patch.first_comment = f.firstComment;
						if (f.tags !== undefined) patch.tags = toList(f.tags);
						if (f.publishAt !== undefined) patch.publish_at = f.publishAt;
						if (!Object.keys(patch).length) {
							throw new NodeOperationError(this.getNode(), 'Add at least one field to change', { itemIndex: i });
						}
						result = await postwharfRequest.call(this, 'PATCH', `/v1/posts/${id}`, patch);
					}
				} else if (resource === 'channel') {
					const res = await postwharfRequest.call(this, 'GET', '/v1/channels');
					result = (res.data as IDataObject[]) ?? [];
				} else if (resource === 'event') {
					const returnAll = this.getNodeParameter('returnAll', i) as boolean;
					const limit = returnAll ? null : (this.getNodeParameter('limit', i) as number);
					result = await postwharfList.call(this, '/v1/events', {}, limit);
				} else if (resource === 'workspace') {
					result = await postwharfRequest.call(this, 'GET', '/v1/workspace');
				} else if (resource === 'media') {
					const alt = this.getNodeParameter('alt', i, '') as string;
					if (operation === 'addFromUrl') {
						const url = this.getNodeParameter('url', i) as string;
						result = await postwharfRequest.call(this, 'POST', '/v1/media', { url, ...(alt ? { alt } : {}) });
					} else {
						const field = this.getNodeParameter('binaryPropertyName', i) as string;
						const meta = this.helpers.assertBinaryData(i, field);
						const bytes = await this.helpers.getBinaryDataBuffer(i, field);
						const signed = await postwharfRequest.call(this, 'POST', '/v1/media/upload-url', {
							content_type: meta.mimeType,
							bytes: bytes.length,
							...(alt ? { alt } : {}),
							...(meta.fileName ? { name: meta.fileName } : {}),
						});
						const media = signed.media as IDataObject;
						try {
							await this.helpers.httpRequest({
								method: 'PUT',
								url: signed.upload_url as string,
								body: bytes,
								headers: { 'Content-Type': meta.mimeType, 'Content-Length': String(bytes.length) },
								json: false,
							});
						} catch {
							/* The media row exists before the file does, so a failed upload
							   takes it away again rather than leaving a file that never arrived.
							   Storage's own answer says nothing a person could act on, so it is
							   not passed through. */
							await postwharfRequest
								.call(this, 'DELETE', `/v1/media/${encodeURIComponent(String(media.id))}`)
								.catch(() => undefined);
							throw new NodeOperationError(
								this.getNode(),
								`${meta.fileName ?? 'The file'} was not accepted by storage. Try again, or add it from a URL you already host.`,
								{ itemIndex: i },
							);
						}
						result = media;
					}
				}

				const rows = Array.isArray(result) ? result : [result];
				for (const row of rows) out.push({ json: row, pairedItem: { item: i } });
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				/* An API refusal already carries PostWharf's own sentence. Wrapping a
				   NodeApiError hands back the same error, so this only records which
				   item it was. */
				if (error instanceof NodeApiError) {
					error.context.itemIndex = i;
					throw new NodeApiError(this.getNode(), error as unknown as JsonObject);
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}
		return [out];
	}
}
