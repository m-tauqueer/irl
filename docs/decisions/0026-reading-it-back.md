# 0026 — Reading the numbers back

Date: 2026-12-23. Status: technical decision by the building agent, for the owner to review. No new collection, score, forecast or advice.

## Context

A creator opens irl to see what grew, what works and what to look at. A walkthrough found that the overview did not say. Over 90 days every change read "Not measurable", because a post needs a reading from before the range. One rounded entry removed a post from every total. Two readings at the same instant were ordered by id in one place and by learning time in another, so a headline, a chart and a report could disagree.

## Decisions

1. **One order of readings.** Observation time, then the time it was learned, then id. At one instant the last one is the reading. The rule is `compareReadings` in the domain and `ORDER BY observed_at, collected_at, id` in SQL, for posts, followers, cohorts, charts, exports and reports.
2. **Latest exact value per metric.** METRICS.md section 10 sums "each post's latest compatible cumulative value", not its latest reading, so an exact value is no longer hidden by a later rounded or partial reading. Its own time is shown, and so is the number of posts this applies to. Both sides of an engagement rate always come from one reading.
3. **Two growth figures, never added.** The change over the range is the figure. It takes the latest exact value on each side, so a rounded reading does not drop a post. It says when its starting readings were taken. When a start is earlier than the range by more than one range length or 7 days, whichever is smaller, the card says the change covers a longer time than the range. "Growth since first reading" is a smaller line apart from it. It covers only posts whose first exact reading is inside the range. Those are the posts the strict change cannot measure, so no post is in both. Its coverage and its first and last reading times are shown.
4. **The previous period is read as of its own end**, so posts are compared at similar ages. A percentage needs 80% coverage on both sides and both figures above 0. The change over the range is not compared with it, because its start can lie outside the range. Coverage is the share of posts with a value or, for followers, the share of the period between the first and last reading. Otherwise the reason is shown.
5. **The growth line** adds up differences between neighbouring exact readings of the same post and source. It uses the posts and readings of one headline figure and ends at that figure. It is thinned to at most 240 stored reading times.
6. **No weekly or monthly buckets.** METRICS.md section 5 says an interval does not show how growth was spread inside it. A bucket would need a reading at each of its edges, or an invented split.
7. **Sorting.** Every stored count, its growth, engagement rate and publication time. Missing values come last in both directions. Ties go newest first, then by id. A cursor is valid for one sort and order only. Sorting by a value is refused above 5,000 matching posts, the limit the overview already has.
8. **Top posts** are ranked by what they gained of one named count in the range, on one platform, whatever their age, from the same readings as the two figures. A gain since first reading is marked. It is not a score.
9. **CSV.** Two files, posts and readings, with the access rules of the JSON export. A missing count is an empty cell. A text cell that a spreadsheet could run gets a leading apostrophe.
10. **AI Analyst** offers only posts and accounts a report can be made for, and names the reason for the others. The server's own evidence builder decides for accounts, so the offer and the refusal cannot drift apart. The server still checks each request.
11. **"Not entered"** is the reason for a blank in a hand-entered or imported reading. The stored availability stays `NOT_RETURNED`.
12. **Corrections, withdrawals and removals** (decision 0025). A corrected or withdrawn reading is in no figure, first or latest; the readings left decide. A post whose only reading was withdrawn has not been counted yet. A removed post is in no list, total, ranking or CSV file. The readings CSV keeps corrected and withdrawn readings and marks them.
13. **One list of counts** (decision 0025) feeds sorting, totals, growth and the CSV files. Reach is shown for one post and never added up.
14. **Words.** The screens say workspace, reading and engagements. The exact definition is in the help beside the figure. The API and the documents keep scope, observation and core engagement.

## Versions

`analytics-v3` and `cohort-v2`. v3 was never released before the review of 2026-12-23 changed the window rule, so it holds that rule too. Saved reports keep their facts and version. A report from an earlier version is marked as having newer data only when newer data is stored, not because the formula changed. A report request accepted but not yet written during an upgrade ends as "the data changed" and can be asked for again.

## Consequences

- No migration. The slowest page query on the large fixture is 73 ms for the list and 172 ms for the overview; see [the evidence](../evidence/reading-it-back.md).
- An overview request does more work than before: at most 0.8 s for 366 days on that fixture, and 1.2 s when a platform never provides one of the counts.
- `followers` cursors now carry the learning time, so a cursor from before the upgrade is refused once.
