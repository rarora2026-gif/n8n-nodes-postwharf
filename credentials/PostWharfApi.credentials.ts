import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

/* One key is one workspace, and a workspace is one brand. Somebody posting for
   several brands makes one credential per brand. */
export class PostWharfApi implements ICredentialType {
	name = 'postWharfApi';

	displayName = 'PostWharf API';

	icon: Icon = { light: 'file:postwharf.svg', dark: 'file:postwharf.dark.svg' };

	documentationUrl = 'https://postwharf.com/ai/n8n';

	properties: INodeProperties[] = [
		{
			displayName: 'Workspace Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			placeholder: 'wf_live_…',
			description:
				'The workspace key from Settings → API keys in the PostWharf dashboard. It reaches one workspace (one brand).',
		},
		{
			displayName: 'API URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://api.postwharf.com',
			description: 'Leave as it is unless PostWharf has told you to use another address',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl || "https://api.postwharf.com"}}',
			url: '/v1/workspace',
			method: 'GET',
		},
	};
}
