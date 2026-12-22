# 0020 — Erasing a scope, and restoring without bringing it back

Date: 2026-12-22. Status: technical decision within the P08.S02 task contracts.

## Context

Decision 0007 said that releasing or deleting an owned profile needs its own policy. Until now nothing could be erased: scope foreign keys refuse it. An old backup would also bring erased data back.

## Decision

**Who and how.** The Personal owner erases a Personal scope; the workspace owner erases a workspace. Admins and members cannot. It takes two steps in one session: the server shows what goes and opens a confirmation valid for ten minutes, then the owner types the scope's name.

**What goes.** Everything stored for the scope, in one transaction: accounts, posts, readings, saved logins, connection attempts, imports, runs, schedules, reports and their evidence, requests, jobs in both schemas, invitations, memberships, limits set for the scope, and its audit records. The verified profile is released, so it can be connected again anywhere. This is the only way to release one.

**The person.** With a Personal scope, the person's address, Google id, domain and sessions go too, unless they are still in a workspace or the operator set a limit for them or for their Personal scope. An empty row with a random id stays, because other people's workspaces refer to it. If the sign-in stays, the person gets a new, empty Personal scope. A limit on the old one, and what was used under it, move to the new one.

**What stays.**

- A tombstone: random id, kind, time.
- One audit record: the random scope id, the time, and who did it, unless their sign-in went too.
- Usage totals per random scope id, person id, kind and price list. The person id is dropped when the sign-in goes. Otherwise erasing would refill every limit. A call in flight counts in full.
- Rows about the person in other workspaces, now pointing at the empty row.
- Backups made earlier.

**In flight.** Every write in a scope holds the scope's row in share mode. The erasure refuses new requests first, waits up to 30 seconds for running ones, then removes the row. A late provider or model answer finds no scope and is dropped.

**One set of steps.** The erasing is the SQL function `erase_scope`. The application and a restore both call it, so they cannot drift apart.

**Restore.** A restore needs every erasure list the operator has, or an explicit statement that nothing was erased since. The listed scopes are erased in the same transaction that brings the backup back. That transaction also puts outside calls on hold, closes waiting work, counts open calls as possibly charged, and ends sessions and invitations. Only the operator command `outbound:resume` ends the hold, and only when every saved login can be opened.

## Rejected alternatives

- Tombstones only inside the database: an older backup does not have them.
- Marking a scope as deleted and cleaning up later: a crash would leave content behind that nobody sees.
- Deleting usage rows: it would refund spent limits.
- Encrypting each scope with its own key and dropping the key: it would also cover old backups, but names, counts and times are plain columns that queries need. Worth another look if backup retention becomes a problem.

## Consequences

- Erasures after the newest surviving list are unknown to a restore. `backup.sh` writes a list, `erasures.sh` writes one at any time, and the API log holds the same ids.
- The platform is not told. The owner removes irl under connected apps there.
- A table that gets a `scope_id` later must be added to `erase_scope`; a test fails until it is.
- One account or one post cannot be erased alone. Disconnect keeps history.

Affected: TRD, SECURITY_AND_OPERATIONS, decision 0007, P08.S02.
