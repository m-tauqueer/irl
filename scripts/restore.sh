#!/usr/bin/env bash
# Restores one encrypted backup into an existing, empty database.
#
#   BACKUP_PASSPHRASE_FILE=/safe/place/passphrase restore.sh NAME.dump.gpg --erasures FILE [--erasures FILE ...]
#
# Give every erasure list you have: the one beside the newest backup, and a fresh one (scripts/erasures.sh) when the
# old database still runs. The backup's own list is always used. Use --no-newer-erasures only when you are sure that
# nothing was erased after this backup.
#
# Everything happens in one transaction. When it ends, outside calls are on hold, waiting work is closed, every
# session and open invitation has ended, and listed scopes are erased. If anything fails, the database stays empty.
# The database is chosen with PGHOST, PGPORT, PGUSER, PGDATABASE and PGPASSWORD. Nothing here reads .env.
set -euo pipefail
umask 077
fail() { echo "restore: $1" >&2; exit "${2:-1}"; }
usage="usage: BACKUP_PASSPHRASE_FILE=FILE restore.sh NAME.dump.gpg (--erasures FILE ... | --no-newer-erasures)"
[ "$#" -ge 2 ] || fail "$usage" 64
backup=$1; shift
lists=(); none=false
while [ "$#" -gt 0 ]; do
  case "$1" in
    --erasures) [ "$#" -ge 2 ] || fail "$usage" 64; [ -f "$2" ] || fail "no such erasure list: $2"; lists+=("$2"); shift 2 ;;
    --no-newer-erasures) none=true; shift ;;
    *) fail "$usage" 64 ;;
  esac
done
if [ "${#lists[@]}" -eq 0 ] && [ "$none" = false ]; then fail "$usage" 64; fi
: "${PGDATABASE:?set PGDATABASE (and PGHOST, PGUSER, PGPASSWORD as needed)}"
: "${BACKUP_PASSPHRASE_FILE:?set BACKUP_PASSPHRASE_FILE}"
for tool in pg_restore psql gpg sha256sum; do command -v "$tool" >/dev/null || fail "$tool is not installed"; done
[ -f "$BACKUP_PASSPHRASE_FILE" ] || fail "the passphrase file does not exist"
[ -f "$backup" ] || fail "no such backup: $backup"
base=${backup%.dump.gpg}
manifest="$base.manifest"
[ -f "$manifest" ] || fail "the manifest is missing: $manifest"
[ -f "$base.erasures" ] || fail "the backup's own erasure list is missing: $base.erasures"
lists+=("$base.erasures")
value() { sed -n "s/^$1=//p" "$manifest"; }

[ "$(value format)" = "irl-backup-1" ] || fail "unknown backup format"
[ "$(sha256sum "$backup" | cut -d ' ' -f 1)" = "$(value sha256)" ] || fail "the backup does not match its manifest; it is damaged or belongs to another one"
migrations=${IRL_MIGRATIONS_DIR:-$(dirname "$0")/../packages/database/prisma/migrations}
[ -d "$migrations" ] || fail "cannot find this version's migrations; set IRL_MIGRATIONS_DIR"
[ -n "$(value migration)" ] || fail "the manifest names no migration"
while read -r name; do
  [ -d "$migrations/$name" ] || fail "the backup comes from a newer version of irl (it has $name); restore it with that version or a later one"
done < <(value migration)
row='^(PERSONAL|WORKSPACE|SIGN_IN),[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12},[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{8,12}Z$'
for list in "${lists[@]}"; do
  # An empty or shortened file would quietly bring erased data back.
  [ "$(head -n 1 "$list")" = "irl-erasures-1" ] || fail "not an erasure list, or an empty one: $list"
  count=$(($(wc -l <"$list") - 2))
  [ "$(tail -n 1 "$list")" = "end,$count" ] || fail "the erasure list is incomplete: $list"
  if grep -Evq "$row" < <(sed '1d;$d' "$list"); then fail "not an erasure list: $list"; fi
done

query() { psql -X -q -A -t -v ON_ERROR_STOP=1 -c "$1"; }
server=$(query "SELECT current_setting('server_version_num')::int / 10000")
[ "$server" -ge "$(value postgres_major)" ] || fail "the backup comes from PostgreSQL $(value postgres_major); this server is version $server"
[ "$(query "SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema')
  + (SELECT count(*) FROM pg_namespace WHERE nspname NOT LIKE 'pg\_%' AND nspname NOT IN ('information_schema', 'public'))")" = 0 ] || fail "the database is not empty; restore into a new one. Nothing was changed"

started=$(date +%s%N)
work=$(mktemp -d)
export GNUPGHOME="$work"
cleanup() { gpgconf --kill all >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT
trap 'exit 1' INT TERM
for list in "${lists[@]}"; do sed '1d;$d' "$list"; done | sort -u >"$work/list"

# COMMIT is written only after every earlier step succeeded. Without it, psql ends and nothing is kept.
statements() {
  echo 'BEGIN;'
  gpg --batch --quiet --no-tty --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$backup" \
    | pg_restore --no-owner --no-privileges --exit-on-error --file=- || return 1
  echo 'SET search_path = public;'
  # The erasures below need to know how large the new tables are, or they choose slow plans.
  echo 'ANALYZE;'
  echo 'SELECT settle_after_restore(clock_timestamp());'
  echo 'CREATE TEMP TABLE erasure_list (kind text, id uuid, at timestamptz);'
  echo 'COPY erasure_list FROM STDIN (FORMAT csv);'
  cat "$work/list"
  echo '\.'
  # Scopes first: a sign-in goes only after its Personal scope.
  echo "SELECT erase_scope(id, at) FROM (SELECT DISTINCT ON (id) id, at FROM erasure_list WHERE kind <> 'SIGN_IN' ORDER BY id, at) scopes;"
  echo "SELECT erase_sign_in(id, at) FROM (SELECT DISTINCT ON (id) id, at FROM erasure_list WHERE kind = 'SIGN_IN' ORDER BY id, at) people;"
  # An erased scope that was never in this backup is remembered too.
  echo 'INSERT INTO erasure_tombstones (subject_id, subject_kind, erased_at) SELECT DISTINCT ON (id) id, kind, at FROM erasure_list ORDER BY id, at ON CONFLICT (subject_id) DO NOTHING;'
  echo 'DROP TABLE erasure_list;'
  echo 'COMMIT;'
}
export PGOPTIONS="${PGOPTIONS:-} -c client_min_messages=warning"
if ! statements | psql -X -q -v ON_ERROR_STOP=1 >/dev/null; then fail "the restore failed; the database was left empty"; fi
[ "$(query "SELECT to_regclass('public.installation_config') IS NOT NULL")" = t ] || fail "the restore failed; the database was left empty"
[ "$(query "SELECT count(*) FROM installation_config WHERE outbound_hold_at IS NOT NULL")" = 1 ] || fail "outside calls are not on hold; do not start this installation"

echo "restore: done in $((($(date +%s%N) - started) / 1000000)) ms. The backup was made at $(value created_at); anything after that is not here."
echo "restore: $(query "SELECT count(*) FROM posts") posts, $(query "SELECT (SELECT count(*) FROM post_snapshots) + (SELECT count(*) FROM account_snapshots)") readings, $(query "SELECT count(*) FROM erasure_tombstones") erasures applied or remembered."
keys=$(value credential_key | paste -sd, -)
echo "restore: saved logins need credential key ids: ${keys:-none}."
orphans=$(query "SELECT count(*) FROM scopes WHERE kind = 'WORKSPACE' AND NOT EXISTS (SELECT 1 FROM memberships JOIN users ON users.id = memberships.user_id WHERE scope_id = scopes.id AND role = 'OWNER' AND memberships.status = 'ACTIVE' AND users.status = 'ACTIVE')")
[ "$orphans" = 0 ] || echo "restore: $orphans workspaces have no owner who can sign in; choose one before you reopen the installation."
echo "restore: $(query "SELECT count(*) FROM scope_accounts WHERE connection_status = 'ACTIVE'") accounts are connected again as they were at the backup. Disconnect any that were disconnected since, before you end the hold."
echo "restore: outside calls are on hold. Run the migrate step, start irl, review members and limits, then run outbound:resume."
