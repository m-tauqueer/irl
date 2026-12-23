# 0025 — Entering, correcting and withdrawing data by hand

Date: 2026-12-23. Status: technical decision within FR-016, FR-020, FR-022, FR-032 and FR-048. It changes no owner decision, and collection keeps its cutoff (older posts by hand: [decision 0028](0028-older-self-reported-posts.md)).

## Context

A walkthrough showed that a new user needed 14 actions to reach a first chart, could not fix a mistyped number, could not enter followers, and could store two readings for one moment. Instagram views, reach, shares and saves had no way in.

## Decision

**One list of counts.** `packages/contracts/src/post-metrics.ts` says which counts exist, which platform has each, which may be added up across posts, and which are optional. Entry, import, analytics, reports and screens read it.

| Platform | Counts |
| --- | --- |
| X | impressions, likes, replies, reposts; optional: quotes, bookmarks |
| LinkedIn | impressions, likes, replies, reposts |
| Instagram | likes, comments (stored as `replies`), reposts, views; optional: reach, shares, saves |

A count of another platform is refused, never stored as something else. Reach counts people, so it has no total. Views, reach and impressions are never converted into each other, and Instagram gets no engagement rate. An optional count appears once somebody has recorded it; until then its absence is not reported as a gap.

**Corrections.** Only self-reported readings, entered or imported. A correction is a new row that supersedes the reading; the first one stays. It keeps the reading's time. A count left out of the request is kept, and a blank one becomes missing. Repeating a request returns the first answer. A second, different correction of the same row gets a conflict; correct the newer row instead.

**One reading per moment.** A second self-reported reading of a post or follower count at the same instant is refused with the reading that is there, so the screen can offer to correct it. Imports follow the same rule: the row is left out with `READING_EXISTS`.

**Withdrawal.** The model can support it honestly. A withdrawal is a superseding row with `withdrawn = true` and no values. The reading then counts nowhere, the reading before it does, and the moment can be used again. A correction with blank counts was rejected for this: it would have become the newest reading and hidden the good one before it. A wrong time is withdrawn and entered again. Reports made earlier can still be replayed, because the withdrawal has its own learning time.

**Posts.** A publish time may be at most one minute ahead, the clock difference allowed elsewhere; publish and reading times that far ahead both count as the moment they arrived. Name, link, text and time of a post typed in by hand can be edited until a platform takes the post over. The time can never pass a reading that still counts; the database enforces this too.

**Removing a post** sets the existing `DELETED` state. This is not erasure: decision 0020 still holds, and one post cannot be erased alone. So:

- lists, totals, comparisons and quick update leave it out;
- saved reports about it are withheld, on their page and in the export;
- exports keep the post and its readings, marked `DELETED`;
- erasing the scope removes all of it;
- its name is free again: names are unique among active posts only. A new post with that name is a new record and inherits nothing.

**Times** are typed in the browser's own zone, which the label names. The UTC time is shown below the field and stored.

**Quick update** is one transaction. If any row is refused nothing is stored, and each refused row is named. Posts are due at 24 hours and 7 days. The window is the METRICS section 7 tolerance, unchanged: two hours either side.

**Import v2** (`irl-import-csv-v2`) has the three identifying columns and one or more counts from the list. v1 keeps its exact columns. A row's source version is its format, so speed is not measured between a v1 and a v2 row; the screen therefore sends a file with v1 columns as v1.

A withdrawn row that is imported again is left out as `WITHDRAWN`. The screen offers to bring it back, which stores a new reading.

**What still counts** is written once, in `packages/identity/src/in-effect.ts`. Queries about the present use it: report times, last entry, the publish-time guards, quick update, duplicate checks. A test refuses a newest or oldest reading taken without it. Replays compare learning times instead. Report lineage, exports, erasure counts and key lookups read every row on purpose.

**One successor.** The database allows one correction or withdrawal per reading. An upgrade that finds two stops, names one and changes nothing.

**Sending "Add post" again** after a lost answer returns the first post. The form's key and content identify the submission.

**Audit.** New posts, new readings and quick updates write no audit event, as before this change: the run of each reading already records who and when. A post added without counts therefore has no actor on record. Corrections, withdrawals, edits, removals and renames do write one, because they change what others see.

**Duplicate accounts.** Approving a review also copies the hand-made follower counts that still count. A time the connected account has its own count for is left out and reported. The originals stay.

**Handles.** A pasted profile address or @name becomes a plain handle. A likely duplicate in the same scope needs a second confirmation, also when renaming. Only accounts typed in by hand can be renamed. Other scopes are never consulted. Reddit is not offered for new accounts; existing ones keep working.

**Refusals** carry a `reason` and its facts next to the stable error code, for example `READING_EXISTS` with the reading.

## Rejected alternatives

- Editing or deleting a reading in place: saved evidence could no longer be replayed.
- Storing the valid rows of a quick update: the user would have to work out what was stored.
- Appending a number to a taken post name: it would hide a real duplicate.

## Consequences

- An Instagram post with every count uses 37 of the 40 facts a report may hold. Another Instagram count needs that limit reviewed first; a test measures it.
- The claim checker does not know the names views, reach, shares, saves, quotes and bookmarks yet, so a sentence naming them is not checked against its evidence by name.
- The export format is `irl-scope-export-v3`: readings have `withdrawn`, and follower readings also `replaces`. Whoever adds up readings from the file must skip withdrawn and replaced ones.
- The forms need JavaScript, as before.

Affected: PRD, METRICS, TRD, SELF_HOST, PROVIDER_CAPABILITIES, decisions 0009 and 0022 (item 11: only entry of the other counts changes), migration `20261223100000_manual_entry`.
