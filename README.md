# irl

Open-source, self-hostable creator analytics application.

The project name is irl. Logo and visual branding are still undecided.

Start with [the documentation index](docs/README.md) and [planning status](docs/PLANNING_STATUS.md). Models should read [AGENTS.md](AGENTS.md).

The target application tracks connected social accounts, saves metric observations, calculates deterministic performance analytics, and uses Claude or OpenAI to explain approved results. X is first, followed by LinkedIn, Instagram and later Reddit.

The initial company deployment uses Google Workspace login, private personal scopes and shared workspaces. Members can request refreshes/AI within limits; owners/admins manage connections.

Identity/workspaces, manual observations and basic analytics screens are in `apps/` and `packages/`; current corrections and acceptance gaps are in [the existing-phase review](docs/evidence/p00-p08-logic-review.md). It is an incomplete manual analytics pilot and it is not a promise of free external API or inference usage. Live X collection remains blocked.

## Operator setup

Copy `.env.example` to `.env`. Set the database URL, `APP_BASE_URL`, a session secret of at least 32 characters, and a 32-byte `CREDENTIAL_ENCRYPTION_KEY` (different from the session secret) with a `CREDENTIAL_ENCRYPTION_KEY_ID` of letters, digits, `.`, `_` or `-`. To rotate, make the new key active, list retired keys in `CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS` as `id:base64key` pairs, build, and run `pnpm --filter @ca/worker credentials:reencrypt` until it prints `remaining=0`. Credentials stored before 2026-12-21 use a legacy envelope that collectors no longer read until this command has re-encrypted them. Google sign-in needs a client id, secret, and the allowed hosted domains. Use `*` only for local development.

An authorized X login may use `X_CLIENT_ID` and `X_CLIENT_SECRET` to save encrypted tokens without profile/post reads. Actual reads remain blocked until verified credits, expiry and auto-recharge-off evidence plus collector implementation are available. Do not buy credits or save a card for this app. `PAID_COLLECTION_ENABLED` stays `false`.

AI reports are off by default, and `AI_ENABLED=true` with a key still sends nothing. Real model calls need a second switch, `AI_LIVE_DISPATCH=true`, plus a price list and usage limits in the database. Follow the operator AI runbook in `docs/SECURITY_AND_OPERATIONS.md`. One provider is active at a time. All analytics pages work while AI is off.

Back up with `scripts/backup.sh` and restore with `scripts/restore.sh` into an empty database. Do not start the worker until paid collection and AI are still off. A database restore does not include the encryption key. Without that key, stored connector secrets cannot be read. Full scope deletion is not implemented; disconnect keeps history and revokes the connector.

## Origins

The chosen approach selectively adapts audited Postiz integration code into a purpose-built analytics app. The upstream reference is [Postiz](https://github.com/gitroomhq/postiz-app), revision 22c034188092be11576190a05a82563a53efed9a, cloned separately in ../postiz-app.

No upstream runtime code has been imported into this project yet. Future imports preserve required notices and record provenance. The planned application license is AGPL-3.0; release tasks establish the actual license/notice files and attribution.
