#!/usr/bin/env bash
# The plugin matrix against a throwaway stack: its own Docker network (rpt) and containers (rt-*), so a running
# Rularr stack on the same machine is never touched. Needs Docker; takes a few minutes (image pulls the first time).
#   tests/plugins/sandbox.sh [work-dir]      (default: ~/.cache/rularr-plugin-test)
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
W="${1:-$HOME/.cache/rularr-plugin-test}"
cleanup() {
  docker rm -f rt-radarr rt-sonarr rt-prowlarr rt-qbittorrent rt-deluge rt-jellyfin rt-runner >/dev/null 2>&1 || true
  for c in $(docker ps -aq --filter label=rularr.plugin --filter name=rt-); do docker rm -f "$c" >/dev/null; done
  docker network rm rpt >/dev/null 2>&1 || true
  # Jellyfin and some plugins write as root: hand the files back before removing them
  [ -d "$W" ] && docker run --rm -v "$W:/w" alpine:3.20 chown -R "$(id -u):$(id -g)" /w && rm -rf "$W"
}
trap cleanup EXIT
mkdir -p "$W"/config/{radarr,sonarr,prowlarr,jellyfin,qbittorrent,deluge} "$W"/data/media/{movies,tv,music} "$W"/data/torrents "$W"/jfcache
docker network create rpt >/dev/null
run() { local n=$1 img=$2; shift 2; docker run -d --name "rt-$n" --network rpt --network-alias "$n" -e PUID="$(id -u)" -e PGID="$(id -g)" -e TZ=Europe/Stockholm "$@" "$img" >/dev/null; }
run radarr lscr.io/linuxserver/radarr:latest -v "$W/config/radarr:/config" -v "$W/data:/data"
run sonarr lscr.io/linuxserver/sonarr:latest -v "$W/config/sonarr:/config" -v "$W/data:/data"
run prowlarr lscr.io/linuxserver/prowlarr:latest -v "$W/config/prowlarr:/config"
run qbittorrent lscr.io/linuxserver/qbittorrent:latest -v "$W/config/qbittorrent:/config" -v "$W/data:/data"
run deluge lscr.io/linuxserver/deluge:latest -v "$W/config/deluge:/config" -v "$W/data:/data"
run jellyfin jellyfin/jellyfin:latest -v "$W/config/jellyfin:/config" -v "$W/jfcache:/cache" -v "$W/data/media:/media"
echo "Väntar på API-nycklar …"
for _ in $(seq 1 80); do
  n=0; for s in radarr sonarr prowlarr; do grep -q "<ApiKey>" "$W/config/$s/config.xml" 2>/dev/null && n=$((n+1)); done
  [ "$n" = 3 ] && docker logs rt-qbittorrent 2>&1 | grep -q "session: " && break; sleep 3
done
QB=$(docker logs rt-qbittorrent 2>&1 | grep -o "session: [A-Za-z0-9]*" | tail -1 | cut -d' ' -f2)
docker run --rm --name rt-runner --network rpt -e W="$W" -e QBPASS="$QB" -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$REPO:/app:ro" -v "$W/config:/arr-config" node:22-alpine node /app/tests/plugins/run.js
