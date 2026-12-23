# Reading the numbers back

2026-12-23. Decision [0026](../decisions/0026-reading-it-back.md). Fixtures and a disposable PostgreSQL 18 only. No provider or model was called, and no real data was used.

## Hand-calculated checks (real PostgreSQL)

- **One order** (`packages/identity/test/reading-order.test.ts`, written first and failing with 90 instead of 110). Two readings at one instant, the later-learned one with the lower id: the post value, speed (30/h), engagement rate (5.5%), chart, totals, list and report all use 110. Followers use 150, page by page too.
- **Latest exact value** (`overview.test.ts`). P2's newest reading lacks replies and impressions, so its earlier 4 and 800 count. Weighted rate: (46 + 30 + 100) / (800 + 300 + 2,000) = 5.6774%.
- **Growth since first reading** (`growth.test.ts`). 10 to 40 and 9 to 7 give +28. The post read before the range gives +60 in the strict figure and is in neither the +28 nor its line. The line reads 0, 0, 15, 13, 28.
- **Rounded readings.** 100, 600, then "1.2K": the change is +500, not a dropped post. Exact 200, rounded, then 250: +50. A side with only rounded counts gives that as the reason.
- **Old starts.** Likes read 64 days before a 7-day range: +9,000 with its start time and marked as covering a longer time. Exactly 7 days early is not marked; one hour more is.
- **Top posts.** +310,000 on a post from January, +147,000 and +500 on older ones, and +900 since first reading rank in that order. The headline is their sum less a fall of 100.
- **Report choices** (`report-choices.test.ts`). Twelve kinds of account are offered exactly when the server accepts some period for them, checked against 32 periods each.
- **Previous period.** 350 against 200 = +75%; a later 9,999 is not used. At 50% coverage there is no percentage. Followers: +60 against +40 = +50%.
- **Sorting.** Nine posts with ties, a measured 0, counts above 2^53, one rounded count and three without the value. Eight orders are checked by hand at page sizes 1, 2, 4 and 50. Every other sort returns each post once.
- **Search.** `%`, `_`, quotes and SQL are plain text. A pasted link matches without its scheme, `www.` or query.
- **CSV** (`csv-export.test.ts`). Formula starts, also after spaces, control characters, a line break or in full-width form. Missing is empty and 0 is 0. Another scope, a foreign account and a member removed during the download are refused.
- **Corrections and withdrawals** (`revisions.test.ts`, through the real entry functions). Withdrawing a 900 brings back 25 in the list, total, growth, line, rate and post page; a replay from before still reads 900. Withdrawing the first reading leaves no growth, not a growth of 25. A withdrawn correction does not revive what it replaced. Removed posts are gone from every figure and file, even with 2,500 readings. Instagram views add up to 2,000 and reach has no total.
- **Saved reports** (`packages/queue/test/reports.test.ts`). A report marked analytics-v2 keeps its facts and version and reads as current.

HTTP checks are in `apps/api/test/analytics-reference.test.ts`: growth 150, 120 and 2 from the golden posts sum to 272; both CSV files; and 400, 401, 403 and 404 for the new parameters and routes.

## Query plans

`packages/identity/scripts/measure-analytics-plans.mjs`, the fixture of [P05](p05.md): 9,125 posts and 773,777 readings, of which 2,555 and 194,888 are in the measured scope. One machine, warm cache, other work running. These are not capacity claims.

| Case | Request | Slowest statement |
|---|---|---|
| Post list by publication, 30 days, 50 posts | 21 ms | 1.3 ms |
| By likes, 30 / 366 days, 20 posts | 18 / 66 ms | 2.8 / 45 ms |
| By engagement rate, 30 / 366 days | 25 / 90 ms | 3.9 / 57 ms |
| By impressions gained, 30 / 366 days | 18 / 93 ms | 3.6 / 73 ms |
| Search without a match, 366 days | 6 ms | 2.6 ms |
| Overview, 7 / 90 / 366 days | 140 / 374 / 768 ms | 19 / 64 / 172 ms |
| Report choices | 329 ms | 200 ms |
| Readings CSV, 194,888 rows | 7.5 s in total | 33 ms per 1,000 rows |

With impressions never provided on any post, the worst case for looking back for an older exact value, the overview takes 1.2 s for 366 days and the list at most 231 ms. No list query scans a large table sequentially, so **no index and no migration was added**. The overview did take 18, 61 and 198 ms in P05. It now also reads the previous period, the first readings and the growth line.

## Browser journeys (agent-run, Chromium)

VERIFY_RESULT

New or changed: a choice applies at once and the focus returns to it; filters without JavaScript; growth on desktop and phone; sort, search and pages; one next step for an account without posts; long handles and titles at 390 px; ineligible posts and accounts in the AI Analyst; CSV downloads.

Defects found on the way and fixed:
- Without JavaScript every page stayed on its loading picture. The picture is now used only for a browser that has shown it runs scripts.
- After the merge with entry by hand, a post whose only reading was withdrawn broke the overview. It now counts as not read yet.
- A post with an earlier reading and a withdrawn one in the range showed a change of 0. It now shows no change, and no change of 0 reaches a report.
- The likes figure for a post and the overview could differ in a tie (the bug this work started with).

The phone overview of the busy fixture went from 4,045 to 3,516 px, with the growth line and previous period added.

## Review

An independent agent read commit 7d45390 and found three high, two medium and two low items, all fixed: a change that silently covered more than the range; a rounded reading that dropped a post; top posts limited to new ones; accounts offered that the server refuses; no date fields without JavaScript; İ and Σ in the search; and a percentage across a change of sign. It found no leak, crash or CSV injection.

## Not checked

A real spreadsheet program, a screen reader, Firefox, Safari and a physical phone.
