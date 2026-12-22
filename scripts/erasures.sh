#!/usr/bin/env bash
# Prints the current erasure list: a header, then kind, opaque id and time per line, then "end" and the number of
# lines, so a list that was cut short is noticed. Keep a fresh copy next to the backups. A restore needs the newest
# list, because a backup made before an erasure still holds the erased data.
# Uses the standard PostgreSQL variables (PGHOST, PGUSER, PGDATABASE, PGPASSWORD).
set -euo pipefail
: "${PGDATABASE:?set PGDATABASE (and PGHOST, PGUSER, PGPASSWORD as needed)}"
rows=$(psql -X -q -A -t -v ON_ERROR_STOP=1 -c "COPY (SELECT subject_kind, subject_id, to_char(erased_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') FROM erasure_tombstones ORDER BY erased_at, subject_id) TO STDOUT (FORMAT csv)")
echo "irl-erasures-1"
[ -z "$rows" ] || printf '%s\n' "$rows"
echo "end,$(printf '%s' "$rows" | grep -c '' || true)"
