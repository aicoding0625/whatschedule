#!/bin/sh
set -eu

DATA_DIR="${WHATSCHEDULE_DATA_DIR:-${WTSCHEDULER_DATA_DIR:-/app/data}}"
mkdir -p "$DATA_DIR"

# PaaS persistent volumes (e.g. Zeabur / Railway) often mount as root.
# Fix ownership on startup, then drop privileges to non-root user `node`.
if [ "$(id -u)" = "0" ]; then
  chown -R node:node "$DATA_DIR"
  exec gosu node "$@"
fi

exec "$@"
