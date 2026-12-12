import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

/* A workspace key is one workspace, and a workspace is one brand. Somebody
   posting for several brands makes one credential per brand.

   An account key (wf_acct_…) belongs to a person and reaches every workspace
   they own, one per request, named in X-Workspace. That is how a product that
   gives each of its users a workspace runs them from one n8n instance: one
   credential per user's workspace, all on the same account key. The API never
   picks a workspace for an account key, so a credential with an account key and
   no workspace is refused, and says so, rather than posting somewhere. */
export class PostWharfApi implements ICredentialType {
	name = 'postWharfApi';

	displayName = 'PostWharf API';

	icon: Icon = { light: 'file:postwharf.svg', dark: 'file:postwharf.dark.svg' };

	documentationUrl = 'https://postwharf.com/ai/n8n';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			placeholder: 'wf_live_… or wf_acct_…',
			description:
				'From the API keys screen in the PostWharf dashboard. A workspace key (wf_live_…) reaches one workspace (one brand). An account key (wf_acct_…) reaches every workspace you own, one at a time: fill in Workspace below.',
		},
		{
			displayName: 'Workspace',
			name: 'workspace',
			type: 'string',
			default: '',
			placeholder: 'ws_…',
			description:
				'Only with an account key: the ID of the workspace this credential acts in. Leave it empty with a workspace key.',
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
				'X-Workspace': '={{$credentials.workspace}}',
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
