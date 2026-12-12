# n8n-nodes-postwharf

Publish and schedule one post to Instagram, TikTok, X, LinkedIn, YouTube, Facebook, Threads, Pinterest, Bluesky and Telegram from an n8n workflow, and get a receipt from every network it went to.

[PostWharf](https://postwharf.com) is priced per brand rather than per channel, and every account starts on the free plan: 20 posts a month to every network you connect, with no card.

## Install

In n8n, open **Settings → Community Nodes → Install**, enter `n8n-nodes-postwharf`, and confirm. On n8n Cloud, PostWharf appears in the nodes panel once n8n has verified the node.

## Credentials

1. In the PostWharf dashboard, open **API keys** and copy the workspace key. It starts with `wf_live_`.
2. In n8n, create a **PostWharf API** credential and paste the key. Leave **Workspace** empty.

One workspace key reaches one workspace, and a workspace is one brand. For several brands, make one credential per brand.

**Posting for your own users.** If your product gives each of its users a PostWharf workspace, use an account key instead (`wf_acct_…`, made on the same API keys screen). It reaches every workspace you own. Make one credential per workspace with the same account key, and put that workspace's ID (`ws_…`) in **Workspace**. A credential with an account key and no workspace is refused with a message saying so; it never posts to a workspace you did not name.

## The PostWharf node

| Resource | Operations |
|---|---|
| Post | Create (publish now, schedule for a time, or save a draft), Get, Get Many, Update, Publish Draft, Cancel, Retry |
| Channel | Get Many |
| Media | Upload (from the item's binary data), Add From URL |
| Event | Get Many (the delivery receipt feed) |
| Workspace | Get |

**Posting twice is the failure to design out.** Every Create sends an idempotency key. Left empty, the key is built from the execution and the item, so n8n's Retry On Fail or a dropped connection returns the post already made instead of publishing it again. To make re-running a whole workflow safe as well, set **Idempotency Key** to a value that never changes for that piece of content, such as the RSS item's link or the sheet's row id.

**Shapes.** A post goes out as a feed post unless you say otherwise. Several pictures is a carousel, and a vertical video is a reel or a short. When one post goes to several networks, set the shape per channel in **Per-Channel Changes**, for example `{"ch_ig": {"post_type": "reel"}, "ch_yt": {"post_type": "short"}}`.

**Time.** A time with no zone, such as `2026-12-14T09:00`, is read in the workspace's own time zone.

**Refusals.** PostWharf checks a post against every network's rules before it queues anything. A caption that is too long, or a file a network will not take, fails the node at once with a sentence saying what to change.

## The PostWharf Trigger

Starts a workflow when a post goes out, partly goes out or fails, when a draft needs approval, or when a channel needs reconnecting. Activating the workflow registers a webhook with PostWharf, and deactivating it removes the webhook. Every delivery's signature is checked against the webhook's secret, and anything unsigned is refused.

PostWharf only sends events to a public https address, so the trigger needs an n8n instance the internet can reach. It will not receive anything on a localhost test URL.

## Templates

The `templates/` folder holds ready-made workflows. In n8n, open a new workflow, choose **Import from File**, then add your credentials to the nodes that ask for them.

| Template | What it does |
|---|---|
| `rss-to-every-network.json` | Posts each new RSS item to the channels you choose |
| `youtube-upload-announcement.json` | Announces each new YouTube upload |
| `google-sheets-content-calendar.json` | Schedules the rows of a sheet marked Ready, then marks them Scheduled |
| `cms-webhook-to-post.json` | Your CMS calls a webhook when something is published, and it goes out |
| `failed-posts-to-slack.json` | Tells a Slack channel, with the network's reason, when a network does not take a post |
| `reconnect-alert-email.json` | Emails you when a channel needs signing in again, and before its sign-in expires |
| `retry-failed-posts-daily.json` | Every morning, retries the posts that failed the day before, on the networks that did not take them |
| `drive-image-to-post.json` | A new image in a Google Drive folder becomes a draft in PostWharf |
| `ai-weekly-drafts-for-approval.json` | Claude writes next week's posts as drafts that wait for a person to approve them |
| `chat-agent-schedules-posts.json` | Schedule posts by chatting with an AI agent that uses PostWharf as its tools |

## Development

```bash
npm ci
npm run lint
npm test     # builds, then runs both nodes against a stub PostWharf API
```

## License

MIT
