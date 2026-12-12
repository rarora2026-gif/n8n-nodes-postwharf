# Changelog

## 0.2.0

- The credential takes an account key (`wf_acct_…`) as well as a workspace key, with an optional **Workspace** field naming the workspace an account key acts in. For a product that gives each of its users a PostWharf workspace.
- A credential with an account key and no workspace, or a workspace key with a different workspace filled in, fails with a sentence saying which field to change.

## 0.1.1

- The first release built and published by GitHub Actions, with an npm provenance statement. No change to the nodes.

## 0.1.0

- PostWharf node: create a post (publish now, schedule, or save a draft), get, list, update, publish a draft, cancel and retry; list channels; upload media from binary data or add it from a URL; read the event feed; get the workspace.
- PostWharf Trigger: starts a workflow on post, delivery and channel events, with each delivery's signature checked.
