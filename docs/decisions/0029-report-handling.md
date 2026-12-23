# 0029 — Printing, deleting and allowance of AI reports

Date: 2026-12-23. Status: product decision made for the owner, who delegated product decisions. It changes one line of the TRD, which made report deletion a management action only.

## Context

A stored report could only be read on the screen. Nobody could remove one, and a person learned that the AI limit was used up only when it was.

## Decision

**Print.** The browser prints the page, and saves it as PDF. Print styles hide navigation, buttons and forms, use black on white in every theme, open "How this report was made", and keep statements and table rows whole. The button is shown only when scripts run. The same styles serve the post page and the overview; there the filters stay, because they say what is shown.

**Who may delete.** The person who asked for the report, while still a member; every owner and admin; in a Personal scope its owner. A member already may cause the cost of a report, so they may also remove their own mistake. They may not remove a colleague's. The identity package decides; the page only hides the button.

**What goes.** The report with its text and evidence, and the evidence, its fingerprint and the cache key kept with the request.

**What stays.** The request as `DELETED`: who asked, when, about which post or period, and which model. Usage and ledger rows need it. They are not touched, so no allowance comes back. One audit event `report.delete` names the report and its request.

**Asking again.** Nothing stored matches any more, so the same question is a new request and a new call. A late repeat of the first request, with the same request identity, is only acknowledged: a lost network answer must not bring back a deleted report or cost a second call.

**While something runs.** A deletion takes the same lock as accepting and finishing a report. A report being written is a separate request and is not affected. A repeated deletion answers `ALREADY_GONE` and records nothing. An id that was never here answers "not found".

**Allowance.** Everybody in the scope sees a state: room for another report, room once a running one ends, or limit reached. No amount, for nobody, including owners and admins. One operator key serves all scopes, and the installation's limit counts them together, so "what is left" would tell one scope what the others used. No page shows these limits to any role today. A state can still change because of another scope; a refused request always showed that much.

The state is worked out for the smallest possible report, so a very large one can still be refused. The page says so.

## Rejected alternatives

- A PDF made on the server, or a public link: more code and a way for data to leave the scope.
- Hiding a report instead of removing it: the text would still be stored.
- Deleting the request too: the usage rows would lose what they refer to.
- Showing amounts for limits set on one scope only: the number would look like the whole answer while the installation's limit may be nearer.

## Consequences

- A restore of an older backup brings a deleted report back, unlike an erased scope. The question before the deletion says that backups keep it.
- The export lists a deleted report's request with the state `DELETED` and no report.
- The list shows the newest 20 reports, as before.
- Closed sections open on paper in browsers that know `::details-content` (Chrome 131, Safari 18.4, Firefox 143). In older ones "How this report was made" is left closed.

Affected: PRD FR-023 and FR-044, TRD, AI_SPEC, SECURITY_AND_OPERATIONS, migration `20261225100000_report_handling`.
