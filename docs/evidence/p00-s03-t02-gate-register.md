# P00.S03.T02 — Baseline and gate ownership

Date: 2026-10-07. Reviewed after P00.S01.T02 and P00.S03.T01 were accepted.

## Owner instructions versus the baseline

The current owner instruction still matches the accepted decisions:

- Analytics-first application with selective Postiz reuse. No publishing, scheduling, or content calendar in v1.
- X first. LinkedIn personal and company pages next. Professional Instagram next. Reddit later.
- Free-first collection. Promotional credits are optional. Auto-recharge stays off. Manual observations remain a permanent fallback. Paid collection needs a later explicit configuration decision.
- Google-only login for approved company Workspace domains. Each user gets one private Personal scope. Users may create workspaces and join by invitation. Multiple memberships are supported.
- Workspace `OWNER`/`ADMIN` manage connectors. `MEMBER` may view analytics and request refreshes and new AI reports within shared limits. Members cannot edit metrics, import, change credentials, or change collection policy.
- One installation AI provider and key. Deterministic code calculates. AI explains approved facts.
- One owning scope per verified profile. Disconnect preserves ownership and permitted history. No automatic transfer in v1.
- Track posts from the persisted deployment cutoff. History starts at real observations.

Decision 0009 aligns the specifications with those instructions. It does not change them.

## Release boundary

The first automated X release still closes at P08 only after P00.S02.T02. Public self-host distribution is P08.S03.T02 and is not authorized now. LinkedIn, Instagram, Reddit, comments, advanced AI, and social listening stay behind their own gates.

## Gate ownership

| Gate | Owner of the missing input | Effect |
| --- | --- | --- |
| Live X proof, P00.S02.T02 | Operator must supply authorized credentials and show a permitted free-credit allowance outside the repository | Blocks live X activation (P04.S02.T01). Does not block schema, scopes, manual mode, calculations, or UI. |
| Google Workspace domain and OAuth client | Operator, when login is implemented | Blocks live sign-in. Does not block local fixtures or the application skeleton. |
| Active AI provider, model, and key | Operator, when AI jobs are enabled | Blocks live reports. Does not block deterministic analytics. |
| Hosting target and resource limits | Operator, before deployment | Blocks publication and deploy. Local development can proceed. |
| Paid collection | Later explicit operator decision | Stays refused. The application must not purchase credits or enable recharge. |
| Logo and visual branding | Undecided | The project name is irl. Visual branding does not block foundation work. |

No additional unresolved owner choice changes the execution order. Manual implementation may proceed while P00.S02.T02 is blocked. Documentation prices and mocks are not live acceptance.
