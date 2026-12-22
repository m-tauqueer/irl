# Planning Status and Model Handoff

Updated: 2026-12-23. Implementation started on 2026-10-07. See [progress](progress.md).

## Completed in the planning/documentation task

- Consolidated product decisions with the owner.
- Audited the pinned Postiz source for architecture, providers, OAuth, permissions, schema, jobs and analytics.
- Inspected Engram and the Desktop component showcase as UI/security references.
- Researched primary provider/API/policy documentation and recorded unsupported/unverified areas.
- Cloned the official Postiz source into /home/tauqueer/Desktop/Work/postiz-app.
- Drafted PRD, architecture, TRD, metrics, provider capabilities, AI, security/operations, decision records and phased implementation tasks.

Postiz reference details:

~~~text
upstream: https://github.com/gitroomhq/postiz-app.git
checkout: /home/tauqueer/Desktop/Work/postiz-app
revision: 22c034188092be11576190a05a82563a53efed9a
mode: clean, shallow, detached reference checkout
~~~

The direct Git network transport failed DNS in this environment. Authentic shallow Git objects were fetched from GitHub's upload-pack endpoint through available HTTP transport, indexed into a temporary bare repository, and cloned locally. Origin points to the official repository. The commit was verified; this is a Git checkout, not an archive imported as a fabricated commit.

## Implemented and current verification status

Local implementation exists through P10 (decisions [0017](decisions/0017-continuous-completion-run.md) and [0018](decisions/0018-extend-run-through-p10.md)). P09 and P10 are contracts, fixtures, manual entry and labels only: every task there is blocked on real access, and no LinkedIn or Instagram login exists ([p09](evidence/p09.md), [p10](evidence/p10.md)). Through P08 it covers identity/workspaces, account/credential foundations, manual/import observations, deterministic analytics/screens, fixture report adapters, encrypted backup and restore, whole-scope erasure, full export and an installation guide ([p08](evidence/p08.md)). The 2026-10-09 review found tasks marked DONE that did not meet their full acceptance contracts; [progress](progress.md) has the current state of each. See the [P00–P08 logic review](evidence/p00-p08-logic-review.md) and [decision 0016](decisions/0016-phase-review-dispatch-gates.md).

A live X read path was added on 2026-12-22 and is off by default ([decision 0023](decisions/0023-live-x-read-gate.md)); nothing has been read from X, and the live tasks stay blocked until the owner runs the operator X runbook. X login alone stores tokens on an unverified manual row; it does not prove profile identity or collection access. Live AI is off by default even if a key is configured; an operator must complete every step of [decision 0019](decisions/0019-live-ai-dispatch-gate.md). The only live AI calls so far are 48 OpenAI calls on invented data ([p07](evidence/p07.md)).

## Next execution

Resume unfinished acceptance in the existing phases from `docs/IMPLEMENTATION_PLAN.md` and the review evidence. Decisions 0017 and 0018 direct local work through P10; do not claim P08, P09 or P10 live acceptance. P08's local work is finished; its real-X milestone and public distribution stay blocked ([distribution review](DISTRIBUTION.md)). Recheck owner browser journeys after the corrections. Real provider credentials and usage authorization are separate external gates, not substitutes for unfinished local implementation.

## Deferred owner inputs

- Logo and visual branding. The project name is irl.
- Actual company Google Workspace domain and Google client configuration.
- Authorized platform application credentials and promotional eligibility evidence.
- Exact active AI provider/model/key and allowed usage limits.
- Hosting target and resource limits.
- Any later paid collection allowance.

These inputs are not needed to understand the plan. Obtain them when the relevant task needs them. Do not place credentials in Markdown.

## Context to preserve across models

Do not restart requirements gathering. Preserve private personal scopes, multi-workspace membership, members' metered actions, admin-only connector management, verified profile ownership and source provenance.

Do not assume Postiz publishing scopes grant analytics access. Do not assume every account receives owner-discounted X reads. Do not infer past growth from one cumulative counter.

Record any changed requirement in its decision and linked specifications before executing incompatible work.

The interrupted review's session-rotation and queue refinements were included in the 2026-10-07 suite and browser journey recorded in `docs/evidence/p02-logic-review.md`.
