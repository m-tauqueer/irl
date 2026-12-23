# AI interpretation specification

Status: implemented (P07). Live Claude and OpenAI calls are off by default. On 2026-12-22 the owner allowed 48 live OpenAI calls on invented data ([evidence](evidence/p07.md)); Claude has not been called. Owner choices are binding; the active model and key remain operator configuration. Sources checked on 2026-10-07; request shapes were rechecked on 2026-10-09.

Read with [PRD](PRD.md), [architecture](ARCHITECTURE.md), [technical design](TRD.md), [metrics](METRICS.md), [provider capabilities](PROVIDER_CAPABILITIES.md), and [security/operations](SECURITY_AND_OPERATIONS.md).

## Binding v1 scope

Implement both **Claude and OpenAI adapters** behind one contract. The installation operator configures one active provider, model and API key globally; every personal/workspace scope uses that configuration. Workspace admins and members cannot change the installation provider, inspect its secret or introduce per-user keys. Automatic cross-provider fallback is outside v1.

Provide post-performance summaries and account summaries over a selected period. A personal owner or workspace `OWNER`, `ADMIN` or `MEMBER` may request generation within shared caps. Viewing an existing report requires current scope access. Members may initiate new reports; they are not restricted to consuming cached reports.

The deterministic engine owns all arithmetic, baselines, percentiles, confidence qualifications, scores and charts. The model explains approved structured evidence. It must not calculate omitted statistics, infer missing counters, repair data gaps or claim why a post performed a certain way as an established fact.

Comments/replies summarization, chat, local models, OpenRouter, social listening, publishing and autonomous actions remain future work. Do not reuse Postiz scheduling or agent tools as the v1 analyst.

## Request and evidence pipeline

1. Resolve the authenticated user's current `Scope` access server-side through `/api/v1/scopes/:scopeId/...`; validate report subjects belong to it. The navbar is not an authorization boundary.
2. Apply provider-data retention and AI-use policy to each candidate field. Do not assume source statistics or text are safe merely because the social account is connected.
3. Run deterministic analysis for the requested account/post/time range. Package observed facts, comparison cohort details, missingness, freshness, source-definition compatibility and minimum sample limitations.
4. Build an immutable evidence bundle containing only permitted scope-local data. Assign application-generated evidence IDs; the model does not invent them. Record snapshot/analysis IDs, policy version, capability/source generations and analytical versions.
5. Find a compatible cached report or atomically reserve generation budgets before queueing. Recheck authorization, policy, generation fences and budgets before every external attempt.
6. Call the active adapter with a bounded schema, token ceiling and timeout. Validate provider completion state, structure, evidence references and supported claims.
7. Persist a scoped report and reconcile usage. Recheck the job's fence before committing; a disconnected/deleted account must not be resurrected by a late response.

The bundle may include deterministic fact text such as a validated comparison against an age-matched cohort, plus its sample size and qualifications. Do not insert a made-up numeric sample to demonstrate a real performance claim. Report factual numbers from the engine in dedicated UI components; the model returns interpretation, limitations and suggestions with references to facts.

Include both measurement asOf and ingestion knowledgeCutoffAt in evidence and its cache fingerprint. Replays retain the original boundaries and evidence IDs; a later backdated import must not silently alter the report's historical baseline.

### Evidence bundle (`report-evidence-v2`, 2026-12-23)

- The bundle holds facts from one deterministic analysis: kind, metric, status, exact values, direction, observation time and the exact snapshot ids. It also holds the analysis versions and result hash, account generation, platform, policy version, asOf, knowledgeCutoffAt, and the limitations the engine found. It is frozen and has a content fingerprint.
- Without a requested boundary, asOf and knowledgeCutoffAt are the newest stored instants, not the time of asking. The same data gives the same bundle; new data gives a new one.
- Bounds: 40 facts, 6,000 distinct cited snapshots, 16 KiB of model input. A bundle over a bound is refused, never trimmed.
- The model sees evidence ids (`E1`…), engine codes, numbers, directions and times, and a list of ready sentences that are true of these facts. The platform is not sent; it only decides whether the reply count is called comments. Scope, account, post, snapshot and user ids, names, handles, post text and approximate display text are not sent. The bundle has no field for free text.

## Output contract

The model returns `report-output-v4`, checked by `validateReport`:

- `summary`: one statement with nonempty `evidenceIds[]`.
- `observations[]` (1–8): measured statements, each with `evidenceIds[]`.
- `hypotheses[]` (0–4): possible explanations that must be hedged, each with `evidenceIds[]` and a `limitation`.
- `suggestions[]` (0–4): experiments with `evidenceIds[]`; no automatic posting and no promised result.
- `limitations[]` (0–6): gaps in the data. The engine's own limitations are shown whether or not the model repeats them.

The server owns the title, every number, links, subjects, scope, times, provider/model versions, usage and status. Prose with any digit, percentage or number word is refused, except "zero" for a count of zero; the reader sees the engine's number for each cited fact beside the statement.

All objects reject unexpected keys; string lengths and array counts are bounded. Evidence ids must be in this bundle. Model text is plain text in Latin letters: links, markup, handles, code and invisible characters are refused.

Validation is all or nothing. Word lists refuse links, numbers, forecasts, ranking claims and feelings first. Then every sentence must be a form that the claim rules know, and the facts must prove it (next section). Limitations cite nothing and are held to the whole bundle. The rules do not prove that prose is useful or complete, and a human rubric is still required before AI beta.

### Implemented claim rules (`report-claims-v5`, 2026-12-23)

The rules are an allow-list (`packages/domain/src/report-grammar.ts`). A sentence that is not recognised is refused, however harmless. A new wording therefore costs a refused report, not a false one.

- One refused statement refuses the whole report. Nothing is dropped, repaired or published in part.
- A sentence is split at plain connecting words. Each clause must be a known form in full and must be proven alone. A chain of more than eight joins is refused.
- A named measure needs its own cited fact. "The counts" or "all measures" speaks of every measure, so each must be proven. "All" also counts the missing ones unless the sentence says "recorded".
- **Direction** needs a change fact, **pace** a change-of-speed fact, **above, below and matched** an available comparison of the same kind.
- **Time frames** are not exchanged. "Over the latest interval" needs the last two readings of a post, "over the period" a change in an account period.
- **Zero** needs an exact count of zero from the newest reading. For an account period it needs no post left out, and either the word "total" or an unchanged period.
- Views, reach and impressions are three measures. A sentence about one is never proven by another.
- **A reason for a missing value** must match the recorded status of that value. Every status has fixed words that are true for every way it can arise. "Not recorded" is refused when a value exists but is approximate, invalid or older.
- **Guesses** name something every post has, such as the topic or the time of posting, and an effect the facts show. They never name a picture, a link or a question, which may not be there, nor a change in followers.
- **Suggestions** use closed word lists for what to change, what to record and what to compare. An aim may only be about better data. "This post" is refused in a report about a period, and the engagement rate may only be promised when the step records what it lacks.
- On Instagram and LinkedIn the stored `replies` count is called comments, in the evidence a model reads, in its text and on the report page. "Replies" is refused there, and "comments" is refused on X.

**Offered sentences** (`report-prompt-v6`). `report-sentences.ts` writes sentences from the facts of one bundle: findings in order of use, gaps, guesses, suggestions that start with the weakest measure, and limitations. Each passes the checker before it is sent. They travel in the data message, so the instructions are the same for every report. The model chooses, orders and joins them. Tests cover every status, three platforms, both subjects and 600 random bundles. If a model writes a measure in capitals, only the case is changed.

The sentences written to defeat the rules are in `packages/domain/test/report-corpus.ts`.

## Adapter contract and configuration

Both adapters accept the same sanitized evidence bundle, immutable prompt/schema versions, configured model, token bounds, operation ID and deadline. Both normalize generated output, completion/refusal status, input/output usage, provider request ID, latency and retryable/nonretryable/uncertain errors. SDK and API versions are pinned during implementation and rechecked before upgrades.

For OpenAI, the proposed implementation uses the Responses API with its supported JSON Schema format and `store: false`; [official Structured Outputs documentation](https://developers.openai.com/api/docs/guides/structured-outputs) distinguishes schema enforcement from plain JSON mode. [Data controls](https://developers.openai.com/api/docs/guides/your-data) explain that disabling response storage does not by itself establish zero retention of abuse-monitoring logs. API data is not used for model training by default unless explicitly opted in. No zero-retention promise should be made without verified account controls.

For Claude, the proposed implementation uses the Messages API and supported [structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs). Confirm the configured model's feature support and current request schema before activation. [API retention documentation](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention) includes feature/model qualifications; schema caching and content handling are distinct. Keep dynamic evidence out of schema property names/enums. Neither integration needs files, web search, code execution, persistent conversations or hosted agent tools in v1.

Request shapes were checked against the official documentation on 2026-12-22 ([OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs), [OpenAI reasoning](https://developers.openai.com/api/docs/guides/reasoning), [Claude structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), [Claude schema rules](https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules), [Claude stop reasons](https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons), [Claude API versions](https://platform.claude.com/docs/en/api/versioning)):

- OpenAI: `instructions`, `input`, `store: false`, `max_output_tokens`, `text.format` with `strict: true`. Success is `status: "completed"`. `incomplete` is truncation, or a refusal when the reason is `content_filter`. A `refusal` content item is a refusal.
- Claude: `anthropic-version: 2026-10-21`, `system`, `messages`, `max_tokens`, `output_config.format`. Success is `stop_reason: "end_turn"` only. The JSON is the last text block. `schema_enforcement_failed` is billed and is not a report.
- Claude answers 400 to `maxItems` and to `minItems` above 1, so neither request sends array bounds; the validator applies them.
- Thinking counts against the output limit on both providers and is on by default for current models. The limit is 4,000 tokens and the deadline 120 seconds.
- HTTP 401, 403, 404, 413 and 429 are treated as unbilled refusals. Neither provider documents that other failures are free, so 400, 408, 409 and every 5xx stay uncertain.

Model IDs and prices are operator-selected at setup after checking current availability. Do not hard-code a fashionable model name or fixed price from this planning date. Startup rejects an enabled AI configuration without a supported adapter/model, secret, bounded token settings and a conservative rate-card version. Missing configuration leaves deterministic analytics usable with AI visibly disabled.

## Shared metering and caching

Use PostgreSQL transactions for installation, scope and requester quotas; membership role never bypasses them. Enforce bounded input bytes/tokens, output tokens, concurrent calls, request rate, report count and monetary ceilings. Personal and workspace usage consumes the same installation pool while retaining separate scope accounting. Any proposed default amount must be labeled and resolved before activation; zero or unset spend caps disable paid calls.

Reserve a conservative maximum cost **before each provider request**, including retries and any schema-repair attempt. Calculate the reservation server-side from configured rates and maximum billable token categories, allowing provider-added overhead and reasoning where applicable. Use integer money units with a declared currency and versioned rates. Missing, stale or unsupported cost estimation fails closed. Provider limits provide another backstop; they do not replace atomic application caps.

Each attempt transitions through reserved, submitted and reconciled or uncertain states. Release reservations only for confirmed unsubmitted/unbilled attempts. A timeout after sending, unknown delivery, worker crash or lost response may have incurred charges: retain its conservative reservation until usage reconciliation or audited operator resolution. A new attempt needs another reservation; a client request ID is not proof of provider billing idempotency.

Cache by scope, subject/range, exact evidence fingerprint, analytics/definition/capability/policy versions, source fences and active provider/model/prompt/schema versions. Never use a global text-only cache that can cross personal/workspace boundaries. A cache hit must still pass current authorization and data-policy checks. Show generated time and evidence observation time independently. Do not call an old report fresh after collection failed.

### Implemented lifecycle (2026-12-22)

- **Request.** One transaction, under one lock, authorizes the requester, builds the evidence, looks for a stored report or the same work in flight, checks every ceiling, reserves the request and its first call, stores the request and queues the job. A refusal leaves nothing behind.
- **Ceilings.** Installation, scope and requester each limit requests, tokens, calls in flight and money. The money ceiling names a price list version (`ai_rate_cards`, USD, integer millionths). The reservation is the most a call can cost: every byte of the request as one token, 4,096 more for text the provider adds, and the full output limit.
- **Before the call.** The worker checks access, account, post, generation, policy, evidence, provider/model/prompt and ceilings again. It then marks the call as sent and commits. A second worker or a restart finds the mark and never sends it again.
- **After the call.** The charge is settled first, from the provider's reported tokens. Then everything is checked again before the report is stored. A late answer cannot restore a removed post, a lost membership or a disconnected account's old generation.
- **Retries.** Only a call that was certainly not charged (never connected, or HTTP 429) is tried again, with a new reservation, at most three calls per report. A timeout, a crash after sending, HTTP 400 or a 5xx stays reserved in full as `UNCERTAIN` and ends the report as failed.
- **Stored reports.** The key covers scope, subject and range, asOf, knowledge cutoff, account generation, every fact and snapshot, analysis and policy versions, provider, model, prompt, output and validator versions. Reading checks current access. The reader sees when the text was written, when the data was last observed, whether newer data is stored, and whether the last collection failed. No report is called fresh.
- **Records.** `report_requests` holds the evidence and outcome, `budget_reservations` one row per call, `usage_ledger_entries` the settlement with the provider request id. Evidence and text are immutable in the database.
- **Deletion** ([decision 0029](decisions/0029-report-handling.md)). Deleting a report removes its text and evidence, and the evidence, fingerprint and cache key of its request, which becomes `DELETED`. Reservations and ledger rows stay as they are. The same question is then a new request with a new call. A late repeat of the old request identity is only acknowledged.
- **Allowance shown.** Every reader of the scope sees one of three states: room, room after a running report ends, or limit reached. Limits and amounts are never sent to a page.

Live calls also need the separate opt-in of [decision 0019](decisions/0019-live-ai-dispatch-gate.md).

Use durable job uniqueness/coalescing to avoid simultaneous identical generation. Audit cache hits, reservations, denial reasons and usage without storing raw secret-bearing requests. Installation operators can disable AI globally, but ordinary workspace admins cannot raise the installation ceiling.

## Provider-data policy gate

The gate evaluates acquisition source, allowed processing purpose, content ownership, retention deadline, consent state, intended processor and transmission requirements. It records an allow/deny/pending result with a version and source. Pending permission blocks that provider's affected payload; it does not silently switch to a public scraper or send a derivative instead.

**Implemented policy (`ai-input-policy-v2`, 2026-12-22).** `MANUAL` and `IMPORT` with self-reported trust are allowed, for counts and times only. `OFFICIAL_API` is pending. Any other source or a mismatched trust label is denied. The check covers the whole account at any time, not only the cited snapshots, and refuses the whole report. This is deliberate: official discovery can replace a hand-entered publication time without changing the post's source label, and cohort sizes and exclusion counts come from every candidate post. An official "not found" answer can delete a post, and an identity check can merge duplicates, without leaving an official row; so any recorded official call or identity check counts too. One official record therefore blocks AI reports for that account until the platform's permission is recorded in a new policy version.

[X's developer agreement](https://docs.x.com/developer-terms/agreement) prohibits foundation/frontier model training and fine-tuning; it is not a blanket ban on inference. It also defines X Content broadly and restricts third-party transfers. Verify the approved use case and allowed external processing before sending API-derived content or analyses to a hosted model. Sending fewer fields reduces exposure but does not establish permission.

[LinkedIn AI policy](https://learn.microsoft.com/en-us/linkedin/marketing/developer-ai-policy) allows enumerated content-processing exceptions. Sentiment/topic classification of comments is different from unrestricted recommendations or performance interpretation. Classification of numeric API-derived analytics as model input remains a verification gate. Client-provided imports have an explicit Marketing-API-specific exception; record source lineage accurately and do not relabel API data as imported to obtain it.

Current Meta processing constraints must be verified alongside direct Insights access. Deterministic reports remain available while an AI policy gate is unresolved. The installation-wide provider setting does not authorize cross-scope processing or staff access to private personal data through the application.

## Prompt boundaries and acceptance

Treat every post caption, comment, imported text and provider string as untrusted data. Delimit it from instructions, minimize it, and omit it unless needed and permitted. No tool access or arbitrary retrieval is available to the report model. Never insert credentials, invitation tokens, cookies, emails of unrelated commenters or cross-scope records. Escape/render output safely; Markdown links and HTML are not trusted.

Required evaluations before AI beta:

- Known deterministic findings are explained accurately with valid evidence; missing metrics, cold-start baselines and gaps remain qualified.
- Post/account reports cannot access another scope, including changed membership, stale queued work, report caches and evidence endpoints.
- Unsupported causal certainty and fabricated math fail acceptance; suggestions are experiments, not guaranteed performance outcomes.
- Malicious source text cannot change scope, reveal prompts/secrets, request tools or create actions. Refusal, truncation and malformed outputs remain visible failures.
- Both adapters pass the same fixture suite; the inactive adapter is tested with mocked protocol responses without requiring live spend.
- Concurrent members, retries, schema failures, unknown timeouts and worker restarts cannot bypass caps or refund possibly billed calls.
- Disconnect, deletion, retention expiry and policy changes invalidate or remove affected report/evidence data according to the recorded policy.

See [implementation plan](IMPLEMENTATION_PLAN.md) for the dependency on snapshot and deterministic-metrics acceptance. This document authorizes no external API requests, data uploads or paid activation during the documentation phase.

## Current implementation gate (2026-12-22)

P07 is implemented: policy, evidence, both adapters, the claim validator, admission, durable jobs, stored reports, the analyst screens and a deterministic evaluation set. Live calls are off unless the operator completes every step of [decision 0019](decisions/0019-live-ai-dispatch-gate.md). 48 live OpenAI generations on invented data were made on 2026-12-22, in a separate checkout on a throwaway database; Claude was not called ([evidence](evidence/p07.md)). The human rubric and a report from the owner's own hand-entered numbers remain open.
