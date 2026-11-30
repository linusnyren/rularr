#!/bin/sh
# Starts Rularr as an unprivileged user. Started as root (the default), it first makes sure that user owns /data –
# a bind mount like ./rularr-data is created by Docker as root, and Rularr couldn't write its settings otherwise.
# PUID/PGID choose the user (default 1000:1000, the image's "node" user), like the linuxserver.io images.
# Started with `user:` in compose, it just runs as that user.
set -e
if [ "$(id -u)" = "0" ]; then
  PUID="${PUID:-1000}"; PGID="${PGID:-1000}"
  mkdir -p "${DATA_DIR:-/data}"
  if [ "$(stat -c %u:%g "${DATA_DIR:-/data}")" != "$PUID:$PGID" ]; then
    echo "Rularr: giving ${DATA_DIR:-/data} to $PUID:$PGID"
    # (on some Windows/NAS mounts chown isn't allowed – carry on, the folder may well be writable anyway)
    chown -R "$PUID:$PGID" "${DATA_DIR:-/data}" || echo "Rularr: couldn't change the owner of ${DATA_DIR:-/data} – check its permissions if saving settings fails"
  fi
  exec su-exec "$PUID:$PGID" "$@"
fi
exec "$@"
