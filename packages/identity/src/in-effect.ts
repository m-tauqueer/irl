/**
 * Whether a stored reading still counts: it was not withdrawn, and nothing corrected or withdrew it. Every query that
 * asks what is known now about a post or an account uses this. A replay at an earlier knowledge boundary has to look
 * at each successor's learning time instead (`effectiveRows`, and EFFECTIVE in overview.ts).
 */
export const inEffect = (table: "post_snapshots" | "account_snapshots", alias: string = table): string =>
  `NOT ${alias}.withdrawn AND NOT EXISTS (SELECT 1 FROM ${table} successor WHERE successor.supersedes_snapshot_id = ${alias}.id)`;
