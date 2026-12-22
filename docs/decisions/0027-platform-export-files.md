# 0027 — Importing the files platforms give to creators

Date: 2026-12-23. Status: technical decision for local work. X is imported end to end; Instagram and LinkedIn files are read but not stored yet.

## Context

irl's own CSV needs internal post ids and typed times. Creators already have a file: the export from the platform. FR-016, FR-020, FR-022 and FR-022A still apply to it.

## Formats and evidence

Layouts were checked against real public files, used locally only. None is stored in the repository; test files are invented. No platform documents these layouts or the time inside its post numbers, so each grade below is **observed**, not documented or authenticated.

| Format | Evidence | What is read | State |
| --- | --- | --- | --- |
| X Content CSV, current | 10 files, 3,051 usable posts. The day in every row equals the UTC day in its post number. | Posts, 13 counts | Likes, replies, reposts and impressions stored |
| X Content CSV, older | 1 file, 43 posts. The written day is up to one day off. | As above | As above |
| Instagram CSV (Meta Business Suite) | 13 files with usable rows (770 of 775), 3 languages. Publish time fits Pacific time; 5 rows in otherwise good files do not and are refused. | Posts, 7 counts | Read only |
| LinkedIn single-post XLSX | **1 file.** Its clock is the reader's own zone; the post number gives the instant. | One post, up to 12 counts | Read only |
| LinkedIn aggregate XLSX, English | 5 files (one is another project's test file) | `Total followers on <date>` only | Read only |

Refused with a reason: X daily totals, Instagram stories, LinkedIn Page files, `.xls`, LinkedIn files in other languages, unknown layouts, and files changed by a spreadsheet (rounded post numbers, rewritten dates). LinkedIn `TOP POSTS` covers the chosen range, so it is never read as lifetime. `MOST RECENT POSTS` is not evidenced and is not read.

## Decision

1. **Content decides the format**, never the file name. Columns are matched by name. A repeated column refuses the file.
2. **Reading time is confirmed.** The files do not state it. irl asks when the file was downloaded, fills in the browser's file date, and stores nothing without a confirmed time. It may not be in the future or before the newest post in the file. One file is one reading: the same bytes with another time are refused.
3. **Publication time** comes from the post number and must agree with the written date. Rows that disagree are left out.
4. **The account must match.** FR-022 requires profile identity to be validated, so a different handle is refused; there is no "import anyway".
5. **A post number in a file is a claim.** It is stored in `posts.reported_post_id`, unique per account, and never in `external_post_id`. It is not polled, reserves nothing, and is not compared across scopes. An import matches a post by official number first, then by stated number or stored link while the post has no official number.
6. **Joining official data.** When X's own list for a verified account names a post, an imported row with that number in the same account takes the official number. Its self-reported readings stay self-reported. The platform's list is the authorship evidence FR-022A asks for.
7. **The cutoff is unchanged.** Earlier posts are left out, counted and shown with the date.
8. **Preview, then one atomic commit.** The comparison runs again under the account lock. A changed row fails the whole commit. Different values for one moment are shown per row and never stored.
9. **Post text** is kept as the post's name (first words and the end of the number) and in `content_metadata.text`. It is shown as text and never sent to a model; the AI evidence has no field for it (`docs/AI_SPEC.md`).
10. **Limits:** 5 MB and 10,000 rows, about 27 posts and replies a day for a year. The largest real file is 218 KB for 902 rows. The upload is raw bytes, read only after the access check, so the shared JSON limit stays 640 KB. A 9,000-row, 3.3 MB file took 0.3 s to preview and about 4 s to store on a quiet machine (up to 14 s in total under heavy load), so these routes use the web proxy's long limit; its stored preview used 0.3 MB with repetitive invented text. Each person keeps one open preview per account.
11. **XLSX is read by a small reader of our own** on Node's zlib. The need is a few plain cells from two known layouts. A general library would add formula, style and link handling that we would then have to switch off. The reader limits entries and unpacked size while unpacking, refuses document types, encryption and formulas, and never evaluates anything. No dependency was added.

## Rejected alternatives

- Writing the file's number to `external_post_id`: polling would then spend allowance on, and store official counts for, posts nobody proved to own.
- Using the upload time as the reading time: it would invent a measurement time.
- Guessing replies from a leading `@`: the file has no such column.

## Open questions

- **Do X's counts stop at the end of the date range or at the download?** Undetermined. The preview says so and advises a range that ends today. A paired test on one's own account would settle it.
- X replies and posts are not told apart. They share one unclassified benchmark group, so an account that replies a lot gets a mixed baseline.
- A handle changed on X no longer matches the stored one, and the app has no screen to edit it.
- A wrong confirmed download time cannot be undone in the app.
- A post typed by hand without a link is not recognised, so the import adds a second post.
- LinkedIn's follower date has no time or zone; storing it needs a rule. LinkedIn post numbers of the types activity, share and ugcPost are not interchangeable.
- Whether the owner wants older posts imported is a separate decision.

## Affected

`packages/domain/src/exports`, `packages/identity/src/export-imports.ts`, `packages/identity/src/reported-posts.ts`, migration `20261224100000_export_file_imports`, `docs/TRD.md`.
