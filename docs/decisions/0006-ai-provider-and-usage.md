# 0006 — One operator AI configuration with isolated report inputs

Status: owner-confirmed provider/key model; technical contract selected. Date: 2026-10-07.

## Decision

Support Claude and OpenAI behind one adapter contract. Configure one active provider/model and one installation-wide operator key initially. This serves personal and workspace scopes without joining their data.

Initial AI produces saved post-performance and account summaries from approved structured deterministic facts. Members may request reports, subject to per-user/scope/installation limits.

Analytics remains useful when the key is absent, limits are exhausted, or AI fails. Do not equate a free open-source application with free hosted inference.

## Technical boundaries

Use validated input/output schemas, evidence IDs, template/model versions, usage reservations and scoped deduplication. No secrets or unrestricted cross-scope tools reach the model. Reject unknown evidence references.

The model does not calculate authoritative metrics. Reasons for performance are hypotheses. Raw comments/posts and derived API data require provider-specific permitted-use/retention mapping before transmission; structured facts are not automatically exempt.

## Deferred work

Chat, richer comment analysis, OpenAI-compatible endpoints, OpenRouter and Ollama are later adapters/features. They do not expand v1.

See [AI specification](../AI_SPEC.md), [provider capabilities](../PROVIDER_CAPABILITIES.md), and P07/P09/P11.
