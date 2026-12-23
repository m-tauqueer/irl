# irl

Self-hostable creator analytics application, planned as open source.

The project name is irl. Logo and visual branding are still undecided.

Start with [the documentation index](docs/README.md) and [planning status](docs/PLANNING_STATUS.md). Models should read [AGENTS.md](AGENTS.md).

The target application tracks connected social accounts, saves metric observations, calculates deterministic performance analytics, and uses Claude or OpenAI to explain approved results. X is first, followed by LinkedIn, Instagram and later Reddit.

The initial company deployment uses Google Workspace login, private personal scopes and shared workspaces. Members can request refreshes/AI within limits; owners/admins manage connections.

## State

Works today: Google Workspace sign-in (tested with invented identities, not yet with a real company), private and shared scopes, hand-entered and imported counts, analytics, optional AI reports (off by default; never tried with a real provider), export, erasure, encrypted backup and restore.

Does not work yet: automatic collection. A read path for your own X account is built, off by default and never tried against X. LinkedIn and Instagram are not available. External APIs and AI providers may cost money; irl never buys anything.

**There is no license yet**, so the code may not be reused or passed on. See the [distribution review](docs/DISTRIBUTION.md).

## Run it yourself

Follow [Install and run irl yourself](docs/SELF_HOST.md): Docker Compose, Google sign-in, use at no cost, optional X and AI, backup, upgrade, key change. Operation, diagnosis and restore are in [Security and operations](docs/SECURITY_AND_OPERATIONS.md).

## Develop

Needs Node 22.12 or newer, pnpm 11, and PostgreSQL 18. Copy `.env.example` to `.env` and replace the placeholders; `*` as allowed domain works in development only.

~~~sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @ca/database db:migrate    # needs DATABASE_URL
export TEST_ADMIN_DATABASE_URL=postgresql://USER:PASSWORD@127.0.0.1:5432/postgres
pnpm fixture:app                         # the whole app with invented data, no Google needed
pnpm verify --browser
~~~

`fixture:app` and `verify` create and drop databases named `irl_*`. Point `TEST_ADMIN_DATABASE_URL` at a disposable PostgreSQL server only. The checks also use the PostgreSQL command-line tools and GnuPG. `verify` runs two commands at a time, so the machine stays usable; `VERIFY_JOBS=6 pnpm verify --browser` is faster on a computer with free cores and memory.

## Origins

The chosen approach selectively adapts audited Postiz integration code into a purpose-built analytics app. The upstream reference is [Postiz](https://github.com/gitroomhq/postiz-app), revision 22c034188092be11576190a05a82563a53efed9a, cloned separately in ../postiz-app.

No upstream runtime code has been imported into this project yet. Future imports preserve required notices and record provenance. The planned application license is AGPL-3.0; the owner has not confirmed it yet. Packages used by irl are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
