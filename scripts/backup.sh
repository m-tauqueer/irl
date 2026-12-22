#!/usr/bin/env bash
# Writes one encrypted backup of the database: observations, jobs, usage, encrypted logins and queue.
#
#   BACKUP_PASSPHRASE_FILE=/safe/place/passphrase backup.sh OUTPUT_DIRECTORY
#
# The database is chosen with the standard PostgreSQL variables (PGHOST, PGPORT, PGUSER, PGDATABASE, PGPASSWORD), so
# no address or password appears in the process list. Nothing here reads .env, starts a service or calls a provider.
# Three files are written: NAME.dump.gpg (OpenPGP, AES-256), NAME.manifest (versions, key ids, checksum) and
# NAME.erasures (opaque ids of erased scopes). The credential keys and the passphrase are never in them.
set -euo pipefail
umask 077
fail() { echo "backup: $1" >&2; exit "${2:-1}"; }
[ "$#" -eq 1 ] || fail "usage: BACKUP_PASSPHRASE_FILE=FILE backup.sh OUTPUT_DIRECTORY" 64
: "${PGDATABASE:?set PGDATABASE (and PGHOST, PGUSER, PGPASSWORD as needed)}"
: "${BACKUP_PASSPHRASE_FILE:?set BACKUP_PASSPHRASE_FILE to a file kept apart from the backups}"
for tool in pg_dump pg_restore psql gpg sha256sum realpath; do command -v "$tool" >/dev/null || fail "$tool is not installed"; done
mkdir -p "$1"
out=$(realpath "$1")
[ -f "$BACKUP_PASSPHRASE_FILE" ] || fail "the passphrase file does not exist"
passphrase=$(realpath "$BACKUP_PASSPHRASE_FILE")
case "$passphrase" in "$out"/*) fail "the passphrase file is inside the backup directory; keep it somewhere else" ;; esac
[ "$(head -n 1 "$passphrase" | tr -d '\r\n' | wc -c)" -ge 32 ] || fail "the passphrase is shorter than 32 characters; create one with: openssl rand -base64 33"

query() { psql -X -q -A -t -v ON_ERROR_STOP=1 -c "$1"; }
[ "$(query "SELECT to_regclass('public.erasure_tombstones') IS NOT NULL")" = t ] || fail "this database is older than this script; use the backup script of the version it runs"

started=$(date +%s%N)
# The dump shows the database as it was when it began, so this is the time a restore goes back to.
created_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
name="irl-$(date -u +%Y%m%dT%H%M%SZ)"
[ ! -e "$out/$name.dump.gpg" ] || fail "$name already exists"
work=$(mktemp -d)
partial="$out/.$name.partial"
export GNUPGHOME="$work"
cleanup() { gpgconf --kill all >/dev/null 2>&1 || true; rm -rf "$work"; rm -f "$partial"; [ -e "$out/$name.dump.gpg" ] || rm -f "$out/$name.manifest" "$out/$name.erasures"; }
trap cleanup EXIT
trap 'exit 1' INT TERM
crypt() { gpg --batch --quiet --no-tty --pinentry-mode loopback --passphrase-file "$passphrase" "$@"; }

pg_dump --format=custom --no-owner --no-privileges | crypt --symmetric --cipher-algo AES256 --compress-algo none --output "$partial"
# Read it back: it opens with this passphrase, is complete, and holds the tables.
crypt --decrypt "$partial" | pg_restore --file=- --data-only >"$work/check" || fail "the written backup could not be read back"
grep -q '^COPY public.installation_config ' "$work/check" || fail "the written backup holds no installation record"
rm -f "$work/check"

{
  echo "format=irl-backup-1"
  echo "created_at=$created_at"
  echo "sha256=$(sha256sum "$partial" | cut -d ' ' -f 1)"
  echo "postgres_major=$(query "SELECT current_setting('server_version_num')::int / 10000")"
  echo "saved_logins=$(query "SELECT count(*) FROM credentials WHERE revoked_at IS NULL")"
  query "SELECT 'credential_key=' || encryption_key_version FROM credentials WHERE revoked_at IS NULL GROUP BY encryption_key_version ORDER BY 1"
  query "SELECT 'migration=' || migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1"
} >"$out/$name.manifest"
"$(dirname "$0")/erasures.sh" >"$out/$name.erasures"
mv "$partial" "$out/$name.dump.gpg"

echo "backup: $out/$name.dump.gpg ($(wc -c <"$out/$name.dump.gpg") bytes) in $((($(date +%s%N) - started) / 1000000)) ms"
keys=$(sed -n 's/^credential_key=//p' "$out/$name.manifest" | paste -sd, -)
echo "backup: a restore needs this passphrase and credential key ids: ${keys:-none}. Neither is in the backup; keep both elsewhere."
