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
  # run as a named user (so supplementary groups apply): the image's own for 1000, otherwise one made for PUID
  NAME="$(getent passwd "$PUID" | cut -d: -f1)"
  if [ -z "$NAME" ]; then
    GNAME="$(getent group "$PGID" | cut -d: -f1)"
    [ -n "$GNAME" ] || { addgroup -g "$PGID" rularr; GNAME=rularr; }
    adduser -D -H -u "$PUID" -G "$GNAME" rularr 2>/dev/null; NAME=rularr
  fi
  # plugins (the marketplace) talk to Docker: with the socket mounted, join its group
  if [ -S /var/run/docker.sock ]; then
    DGID="$(stat -c %g /var/run/docker.sock)"
    DG="$(getent group "$DGID" | cut -d: -f1)"
    [ -n "$DG" ] || { addgroup -g "$DGID" dockerhost; DG=dockerhost; }
    addgroup "$NAME" "$DG" 2>/dev/null || true
  fi
  exec su-exec "$NAME" "$@"
fi
exec "$@"
