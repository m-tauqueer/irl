# irl

Open-source, self-hostable creator analytics application.

The project name is irl. Logo and visual branding are still undecided.

Start with [the documentation index](docs/README.md) and [planning status](docs/PLANNING_STATUS.md). Models should read [AGENTS.md](AGENTS.md).

The target application tracks connected social accounts, saves metric observations, calculates deterministic performance analytics, and uses Claude or OpenAI to explain approved results. X is first, followed by LinkedIn, Instagram and later Reddit.

The initial company deployment uses Google Workspace login, private personal scopes and shared workspaces. Members can request refreshes/AI within limits; owners/admins manage connections.

The identity/workspace foundation is in `apps/` and `packages/`; current review results and acceptance gates are in [the Phase 2 review](docs/evidence/p02-logic-review.md). It is not a working analytics product and it is not a promise of free external API or inference usage. Live X collection remains blocked.

## Origins

The chosen approach selectively adapts audited Postiz integration code into a purpose-built analytics app. The upstream reference is [Postiz](https://github.com/gitroomhq/postiz-app), revision 22c034188092be11576190a05a82563a53efed9a, cloned separately in ../postiz-app.

No upstream runtime code has been imported into this project yet. Future imports preserve required notices and record provenance. The planned application license is AGPL-3.0; release tasks establish the actual license/notice files and attribution.
