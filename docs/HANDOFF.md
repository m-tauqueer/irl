# Handoff: continue irl on another computer

Written 2026-12-23. This file is the starting point for the next person or agent. It says where the code is, what is finished, what is not, and in which order to go on. When the four branches below are merged and the list is done, delete this file.

irl is a self-hosted analytics app for creators: X first, then LinkedIn and Instagram. `AGENTS.md` has the rules of the project and [docs/README.md](README.md) the reading order.

## 1. Where the code is

| Branch | Contents | State |
|---|---|---|
| `main` | Everything through P10, CI and LinkedIn fixes, and entering, correcting and withdrawing data by hand (decisions 0025, 0028) | Passed on the first laptop. On GitHub 367 passed and 4 failed, for two reasons that `wip/overview` fixes |
| `wip/overview` | Overview with "What grew", sorting, search and CSV of posts (0026) | **Everything passed on GitHub (404).** An independent review found 7 problems. The fixes are written but nobody has reviewed them |
| `wip/file-import` | Uploading the files X, Instagram and LinkedIn give to creators (0027) | Unfinished. Reading, storing and undoing work on the server and have tests. The screens cover X only, and some are behind the server. On GitHub 393 passed and 11 failed |
| `wip/ai-checker` | The checker that refuses false sentences in AI reports | Code finished. On GitHub 383 passed and 4 failed, the same 4 as on `main` |
| `wip/report-pages` | Print a report, delete a report, show whether the AI limit leaves room (0029) | Written but not reviewed. Contains `wip/ai-checker`. On GitHub 398 passed and 4 failed, the same 4 as on `main` |

All branches compile and pass lint. The GitHub results are from 2026-12-23, on the first push of each branch. They are under Actions in the repository, with full logs.

Why tests fail on GitHub:

- **On `main`, `wip/ai-checker`, `wip/report-pages` and `wip/file-import`** (`screens`, `shell`, `erasure`): the posts page is 24 px wider than a tablet screen with the fonts of GitHub's computer, and the erasure journey measures a button that is half under the top bar. `wip/overview` fixes both, so merge it first and then merge `main` into the others.
- **Only on `wip/file-import`:**
  - `apps/web/test`: no sentence yet for the refusal `COMPANY_ACCOUNT` and the reason `BEFORE_PLATFORM`.
  - `isolation.e2e.mjs`: no case for the new route `POST scopes/:scopeId/imports/:importId/undo`. Add one: a colleague and a removed member must be refused.
  - `upload.e2e.mjs` and `entry.e2e.mjs`: the journeys wait for fields that are not visible in the import panel. Find out whether the page or the journey is wrong before changing either.

`main` has one known fault that `wip/overview` fixes: withdrawing the only reading of a post makes the overview page fail.

## 2. Set up the computer

Linux, macOS or Windows with WSL2. No GPU is needed: the AI reports use a provider's API. Install Git, Node 22.12 or newer, pnpm 11.5.2, Docker, the PostgreSQL 18 command-line tools (`initdb`, `postgres`, `pg_dump`, `psql`), GnuPG and Python 3.

~~~sh
git clone https://github.com/m-tauqueer/irl.git && cd irl
for b in overview file-import ai-checker report-pages; do git branch wip/$b origin/wip/$b; done
pnpm install --frozen-lockfile
pnpm --filter @ca/web exec playwright-core install --with-deps chromium

# A test database that is thrown away. Never point the tests at a database with real data.
docker run -d --name irl-test-pg -e POSTGRES_PASSWORD=irl_local -p 127.0.0.1:5454:5432 --tmpfs /var/lib/postgresql postgres:18
export TEST_ADMIN_DATABASE_URL=postgresql://postgres:irl_local@127.0.0.1:5454/postgres

pnpm build
pnpm fixture:app              # the app with invented data; it prints the sign-in links
VERIFY_JOBS=6 pnpm verify --browser   # every check
~~~

The fixture app and the tests need no `.env`. A real installation does: see [SELF_HOST.md](SELF_HOST.md). `.env` is not in Git and must never be. Make a new one on the new computer.

Load on the machine:

- `verify` runs two commands at a time by default. Raise `VERIFY_JOBS` on a strong computer.
- Run one `verify` at a time. Some tests use fixed ports (for example 3971), so two runs disturb each other and fail with `EADDRINUSE`.
- Several full runs at once made the first laptop freeze. If many agents work together, let them share one lock (`flock`).

## 3. What to do next, in this order

1. **Merge `wip/overview`.** Its tests pass. First have the fixes for the seven review points in section 4 reviewed by someone who did not write them. Replace the `VERIFY_RESULT` placeholder in `docs/evidence/reading-it-back.md` with the real result. Merge into `main`.
2. **Finish `wip/file-import`.** Merge `main` into it and fix the failures listed in section 1. Add screens for Instagram files, LinkedIn files and "Undo this import". Remove the "before the start date" exclusion (`BEFORE_TRACKING`, `trackingSince`), because decision 0028 accepts older posts; use `earliestPublication(platform)` in `packages/domain/src/entry.ts` instead. Update decision 0027, which still says that Instagram and LinkedIn are read only. Have the security fixes reviewed (section 4). Merge.
3. **Merge `wip/ai-checker`** after merging `main` into it and a full run.
4. **Finish `wip/report-pages`.** Merge `main` into it, have the deletion of reports reviewed, run everything, merge.
5. **Run `pnpm verify --browser` and `pnpm audit` on the merged `main`.**
6. **Check the live AI again**, only with the owner's key and permission: `scripts/live-report-check.mjs` on `wip/ai-checker` uses invented facts and stops at 0.05 dollars. Without `LIVE=yes` it sends nothing. The last run published 21 of 22 reports. Then replace `docs/evidence/p07-live-reports.md`, which shows reports from an older version, and update `docs/evidence/p07.md`.
7. **Walk through the whole app** at 1440 and 390 px, light and dark, as a new user. Known wishes: say "Comments" instead of "Replies" for LinkedIn, remove empty gaps when three platforms are shown.
8. **Build the extra features** (section 5).
9. Update `docs/progress.md` and `docs/PLANNING_STATUS.md`.

Merging notes:

- Migrations stay in date order: `20261223100000_manual_entry` (on `main`), `20261224100000_export_file_imports`, `20261225100000_report_handling`. Each branch adds its own line to `REQUIRED_MIGRATIONS` in `packages/database/src/constants.ts`; keep all of them.
- A trial merge in the order above had conflicts only in `docs/decisions/README.md`, `apps/web/app/scopes/[scopeId]/posts/page.tsx`, `packages/identity/src/reports.ts`, `apps/api/src/analytics.controller.ts` and `packages/database/src/constants.ts`. A merge without a conflict can still be wrong, so run the tests after each one.
- Every query about what is known now uses `inEffect()` from `packages/identity/src/in-effect.ts`. A test refuses a newest or oldest reading taken without it.
- Recreate a test database that ran an earlier version of an unmerged migration.

## 4. Points to check in review

Overview (found by review, fixes written on the branch):

1. "Change over the range" must say when its start was read, and warn when that is long before the range.
2. A rounded count such as "1.2K" must not hide a post or cause a false reason. The latest exact value on each side is used.
3. "Top posts" ranks all posts by what they gained in the range, new or old.
4. AI Analyst offers only accounts and posts that the server accepts.
5. Custom dates work without JavaScript.
6. Search finds "İstanbul" and "ΣΊΣΥΦΟΣ".
7. No percentage when a value is 0 or negative.

File import (found by review, fixes on the branch; repeat the check):

- A small hostile Excel file must not keep the server busy (reading takes linear time, on its own thread, with a limit).
- A post number in a file is a claim. It never reserves an identity or joins the wrong official post.
- The repeated hour in autumn, accounts being deleted, and too large files each get a clear answer.
- After an undo, the same file can be imported again.

Facts about the files that are easy to get wrong:

- LinkedIn "Top posts" has totals for the chosen range, not lifetime counts, so it is not imported.
- Instagram publish times appear to be US Pacific time.
- X files do not mark replies. It is not known whether X counts up to the end of the range or up to the download.
- Example files from other people were used for study only. They are not in the repository and must not be.

## 5. Features planned after the merge

- Labels for posts, and a comparison of groups with medians and sample sizes.
- Marks for posts on the follower chart. They show timing, never cause.
- Local time instead of UTC on every page.
- Short guidance for a first-time user.

Do not build: scheduling or publishing, scores or forecasts, tracking of competitors, public links, collecting with browser cookies, or followers credited to one post.

## 6. Decisions the owner has made

- Product details are delegated to the lead agent. Record each one as a decision; 0030 is the next free number.
- AI provider: OpenAI, with a total limit of 5 dollars. About 0.06 dollars are used. AI input is counts and times, never post text.
- X: the owner's own profile and posts only, on free credits, with automatic recharge off.
- Posts older than the start date are accepted when typed or imported. Automatic collection keeps the start date.
- License: decided later.
- Commit locally in small steps. Push and deploy only when the owner asks.

## 7. What only the owner can do

- Connect X in the app, and say when the free credits expire and whether credits were ever bought.
- Allow the setup of the real irl database.
- Give the numbers of one real post for a first real AI report, and judge the new live reports.
- Choose the license. The repository is public and has none yet.
- Decide whether numbers from X's own export file may go into AI reports. They are treated as self-reported today.
- Decide whether CI may use `actionlint`, and whether a test file without tests must fail the run.
- Later: LinkedIn and Instagram app permissions.

Tasks that need a real account or permission stay open until there is real evidence. Fixtures never close them.

## 8. Text to give the next agent

~~~text
Continue the irl project in this repository. Read docs/HANDOFF.md first, then AGENTS.md.
Follow section 3 of the handoff in order. Use subagents: one builds, another one reviews, and
you check and merge. Run one full test run at a time. Do not touch real data, do not make paid
or live calls, and do not push unless I ask. Tell me in short, simple English what is done and
what you need from me.
~~~
