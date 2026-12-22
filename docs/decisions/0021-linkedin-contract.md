# 0021 — LinkedIn contract: manual now, automatic collection refused

Date: 2026-12-22. Status: technical decision within the P09 task contracts and decision 0018. It approves no access.

## Context

The [public documentation review](../evidence/p09-linkedin-research.md) (read 2026-12-22) used no login, app or LinkedIn API call. "Documented" below means a page says it, not that this installation has access. Section numbers refer to that review.

## Decision

| Topic | Policy | Basis |
| --- | --- | --- |
| Entities | Personal profiles and company pages are separate entity types with separate identity namespaces and capabilities. | Documented URN types (§3, §4) |
| Profile discovery | Unavailable. It needs `r_member_social`, which is closed to new requests. | Documented (§3.1) |
| Storage | LinkedIn API metrics are not stored without LinkedIn's express permission. Personal-profile API metric storage stays disabled. | Documented: storage only as expressly permitted. No storage row names personal analytics numbers, so their class is unverified (§7) |
| Page statistics | Retention is capped at the documented one year. The documented row is the only storage permission relied on; it is not approval to collect. | Documented (§7) |
| Page permission | `rw_organization_admin` is not requested. It can write, and the owner has not approved it. | Documented on the statistics pages; the pages disagree about a read-only alternative (§4.1) |
| Page discovery (added 2026-12-23) | The cutoff is the publication time. A pass reads the list to its end, sorted by creation, with overlapping pages, and is `COMPLETE` only when the pages are shown to join up. | Documented fields and sort orders (§4.2); overlap and end rule are ours |
| Omitted Page metrics | Stay missing. | **Open question**, below |
| External AI | API-derived LinkedIn data, including derived numbers, is not sent to an external model. | Documented default ban; that no exception covers metrics is our reading (§8) |
| Live collector | Refuses every call with `CAPABILITY_UNAVAILABLE`. | Decision 0018 |
| Working path | Manual entry and import. Values are labelled as supplied by the user and cannot claim a verified identity. API data is never relabelled as manual. | §12 |

## Open question

LinkedIn says a post omitted from share statistics "can be assumed" to be 0. An omission may also mean an expired or wrong URN (§4.3). Whether irl may record that as zero is undecided. It needs an owner decision and a real Page probe. Until then the value is missing, never zero.

## Rejected alternatives

- Inferring profile discovery from the `r_member_postAnalytics` wording: the pages contradict each other.
- Storing personal metrics for 48 hours: that class names social activity, not analytics numbers.
- Requesting the write-capable scope and promising to only read: this needs the owner's approval first.
- Scraping or browser automation.

## Consequences

- Without a permitted page scope and app approval, Page statistics are also unavailable, although documented.
- Opening any automatic path needs the gates in §13 and a new decision.
- The EU portability APIs (§9) are not adopted. They would need their own decision.

## Affected

`docs/PROVIDER_CAPABILITIES.md`, `docs/METRICS.md`, `docs/IMPLEMENTATION_PLAN.md` (P09), [P09 evidence](../evidence/p09.md).
