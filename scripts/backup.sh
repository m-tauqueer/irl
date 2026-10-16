#!/bin/sh
# Dump one database. Does not start the worker or call a provider.
set -eu
umask 077
if [ "$#" -ne 2 ]; then
  echo "usage: backup.sh DATABASE_URL OUTFILE" >&2
  exit 64
fi
pg_dump --format=custom --no-owner --file="$2" "$1"
