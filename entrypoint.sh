#!/bin/sh
# Make the data folder writable for the app user, then drop root.
set -e
PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
mkdir -p "$HOME"
if [ "$(id -u)" = "0" ]; then
  chown -R "$PUID:$PGID" "$HOME"
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups "$@"
fi
exec "$@"
