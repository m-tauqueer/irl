#!/bin/sh
# Restore a custom-format dump into an existing empty database.
# Does not start the API or worker. Leave AI and paid collection off until an operator enables them.
set -eu
if [ "$#" -ne 2 ]; then
  echo "usage: restore.sh DUMPFILE DATABASE_URL" >&2
  exit 64
fi
pg_restore --no-owner --exit-on-error --dbname="$2" "$1"
