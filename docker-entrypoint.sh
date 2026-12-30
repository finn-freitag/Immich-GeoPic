#!/bin/sh
# Makes the data directory usable for the app user, then starts GeoPic without root rights.
#
# PUID/PGID (default 1001) choose the user GeoPic runs as. If the container is started with
# a fixed user instead (`user:` in Compose, `--user`), nothing is changed here.
set -e

data_dir="${GEOPIC_DATA_DIR:-/app/data}"

if [ "$(id -u)" != "0" ]; then
  if ! { mkdir -p "$data_dir" && [ -w "$data_dir" ]; } 2>/dev/null; then
    echo "[GeoPic] WARNING: \"$data_dir\" is not writable by UID $(id -u). Settings, tracks and logins can't be saved." >&2
  fi
  exec "$@"
fi

PUID="${PUID:-1001}"
PGID="${PGID:-1001}"

case "$PUID$PGID" in
  *[!0-9]*)
    echo "[GeoPic] ERROR: PUID and PGID must be numeric (got \"$PUID\" and \"$PGID\")." >&2
    exit 1
    ;;
esac

if ! su-exec "$PUID:$PGID" true 2>/dev/null; then
  echo "[GeoPic] ERROR: Can't switch to UID $PUID, GID $PGID. If the container runs without the SETUID/SETGID capabilities (e.g. cap_drop: ALL), set \"user: $PUID:$PGID\" instead of PUID/PGID." >&2
  exit 1
fi

can_write() {
  su-exec "$PUID:$PGID" test -w "$data_dir" && su-exec "$PUID:$PGID" test -x "$data_dir"
}

mkdir -p "$data_dir" 2>/dev/null || true

# Only take over the directory itself if it isn't usable yet
can_write || chown "$PUID:$PGID" "$data_dir" 2>/dev/null || true

# Only touch files that belong to GeoPic, the mounted folder may contain others.
# find doesn't follow symlinks and chown -h changes links themselves, never their targets.
for name in settings.json sessions.json gpx groups cleared; do
  if [ -e "$data_dir/$name" ]; then
    find "$data_dir/$name" ! -user "$PUID" -exec chown -h "$PUID:$PGID" {} + 2>/dev/null || true
  fi
done

if ! can_write; then
  echo "[GeoPic] WARNING: \"$data_dir\" is not writable by UID $PUID and its owner couldn't be changed. Settings, tracks and logins can't be saved. Set PUID/PGID to the owner of the folder." >&2
fi

exec su-exec "$PUID:$PGID" "$@"
