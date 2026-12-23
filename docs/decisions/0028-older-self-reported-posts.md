# 0028 — Older posts may be entered by hand; collection keeps its cutoff

Date: 2026-12-23. Status: product decision made for the owner, who delegated product decisions. It narrows FR-016 to collection and replaces the "no pre-cutoff import switch" of decision 0009 for self-reported posts.

## Context

Each account has `eligiblePostsSince`, normally the day irl was installed. It keeps collection small and paid reads predictable. It also refused every older post a person typed in, so a new user could not enter the posts they already had.

## Decision

- **By hand or by import: accepted.** A self-reported post may have been published before `eligiblePostsSince`. Its publish time may not be before the platform opened (X 2006-03-21, LinkedIn 2003-05-05, Instagram 2010-10-06), which catches a mistyped year.
- **Collected: unchanged.** Discovery never creates, updates or reads a post from before the cutoff, and nothing is scheduled for one.
- **An older post stays hand-kept, whatever id it gets.** A stub upgrade or an approved review may give it the platform's id. It is still not polled. When discovery meets it:
  - the platform gives an older time or none: the post is skipped and counted as before the cutoff;
  - the platform gives an eligible time and no stored reading contradicts it: the typed time was wrong, so the post is collected from then on;
  - a stored reading is older than the platform's time: the typed time stays and the post is not collected.
- **The database is the backstop.** It refuses a pre-cutoff post from an official source, turning a self-reported one into an official one, and a collected reading of such a post.

## Honest history

Nothing is implied about the time before the first reading. The formulas did not change; these cases are tested with a post two years old at its first reading:

- one reading gives a count and no speed; two give the change between them;
- a comparison needs earlier posts read at the same age, so there is usually none; the old post does not enter the comparison of newer ones either;
- a range counts its change only with a reading at or before the start; its lifetime total belongs to the range it was published in;
- it is never "due", because the comparable ages have passed.

## Rejected alternatives

- Moving `eligiblePostsSince` back per account: it would also widen collection and its cost.
- A backfill switch: a person can enter what they know without one.

## Consequences

Affected: FR-016, FR-022, METRICS, TRD, PROVIDER_CAPABILITIES, decision 0025, migration `20261223100000_manual_entry`.
