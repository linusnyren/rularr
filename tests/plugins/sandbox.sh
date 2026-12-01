#!/usr/bin/env bash
# Plugin scenarios against throwaway stacks, each on its own Docker network – a running Rularr stack on the same
# machine is never touched (containers are named rt-*, rtb-*, rtd-*, rte-*). Needs Docker + compose; takes a while
# (image pulls the first time). Cleans up after itself.
#   tests/plugins/sandbox.sh [A B D E G]      (default: all)    WORK=<dir> to choose the work folder
#   A  container_name stack, config folders, /data          B  Rularr-installer layout: compose names, named volumes
#   D  separate /movies + /downloads, no Prowlarr/client    E  no stack at all
#   G  a real Rularr on stack B's network, over HTTP: sign-in, admin vs ordinary user, install, the plugin tab
set -uo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
W="${WORK:-$HOME/.cache/rularr-plugin-test}"
SCENS="${*:-A B D E G}"
U="$(id -u)"; G="$(id -g)"
cleanup() {
  docker rm -f $(docker ps -aq --filter name='^rt-' --filter name='^rtb-' --filter name='^rtd-' --filter name='^rte-') >/dev/null 2>&1 || true
  [ -f "$W/b/compose.yml" ] && docker compose -f "$W/b/compose.yml" down -v >/dev/null 2>&1
  docker volume rm rtb_lidarr-config rtb_recyclarr-config rtb_notifiarr-config >/dev/null 2>&1 || true
  for n in rpt rpd rtb_default; do docker network rm $n >/dev/null 2>&1 || true; done
  # Jellyfin and some plugins write as root: hand the files back before removing them
  [ -d "$W" ] && docker run --rm -v "$W:/w" alpine:3.20 chown -R "$U:$G" /w && rm -rf "$W"
}
trap cleanup EXIT
cleanup
mkdir -p "$W"
lsio() { local net=$1 n=$2 img=$3; shift 3; docker run -d --name "$n" --network "$net" --network-alias "${n#*-}" -e PUID="$U" -e PGID="$G" -e TZ=Europe/Stockholm "$@" "$img" >/dev/null; }
waitkeys() { for _ in $(seq 1 100); do local n=0; for f in "$@"; do grep -q "<ApiKey>" "$f" 2>/dev/null && n=$((n+1)); done; [ "$n" = "$#" ] && return 0; sleep 3; done; return 1; }
qbpass() { for _ in $(seq 1 40); do local p; p=$(docker logs "$1" 2>&1 | grep -o "session: [A-Za-z0-9]*" | tail -1 | cut -d' ' -f2); [ -n "$p" ] && { echo "$p"; return; }; sleep 3; done; }
runner() { local scen=$1; shift; docker run --rm --name "rt-runner-$scen" -e SCEN="$scen" -e W="$W" -e QBPASS="${QBP:-}" -v /var/run/docker.sock:/var/run/docker.sock -v "$REPO:/app:ro" -v "$W/out:/out" "$@" node:22-alpine node /app/tests/plugins/run.js; }
FAIL=0

if [[ " $SCENS " == *" A "* ]]; then
  echo "== A: container_name, config folders, /data"
  mkdir -p "$W"/config/{radarr,sonarr,prowlarr,jellyfin,qbittorrent,deluge} "$W"/data/media/{movies,tv} "$W"/data/torrents "$W"/jfcache
  docker network create rpt >/dev/null
  lsio rpt rt-radarr lscr.io/linuxserver/radarr:latest -v "$W/config/radarr:/config" -v "$W/data:/data"
  lsio rpt rt-sonarr lscr.io/linuxserver/sonarr:latest -v "$W/config/sonarr:/config" -v "$W/data:/data"
  lsio rpt rt-prowlarr lscr.io/linuxserver/prowlarr:latest -v "$W/config/prowlarr:/config"
  lsio rpt rt-qbittorrent lscr.io/linuxserver/qbittorrent:latest -v "$W/config/qbittorrent:/config" -v "$W/data:/data"
  lsio rpt rt-deluge lscr.io/linuxserver/deluge:latest -v "$W/config/deluge:/config" -v "$W/data:/data"
  lsio rpt rt-jellyfin jellyfin/jellyfin:latest -v "$W/config/jellyfin:/config" -v "$W/jfcache:/cache" -v "$W/data/media:/media"
  waitkeys "$W"/config/{radarr,sonarr,prowlarr}/config.xml; QBP=$(qbpass rt-qbittorrent)
  runner A --network rpt -v "$W/config:/arr-config" || FAIL=1
  docker rm -f rt-radarr rt-sonarr rt-prowlarr rt-qbittorrent rt-deluge rt-jellyfin >/dev/null
fi

if [[ " $SCENS " == *" B "* || " $SCENS " == *" G "* ]]; then
  echo "== B: Rularr-installer layout (compose names, named volumes, Jellyfin on /data/media)"
  mkdir -p "$W"/b/data/media/{movies,tv} "$W"/b/data/torrents
  cat > "$W/b/compose.yml" <<EOF
name: rtb
x-lsio: &lsio
  environment: { PUID: "$U", PGID: "$G", TZ: Europe/Stockholm }
services:
  radarr: { <<: *lsio, image: lscr.io/linuxserver/radarr:latest, volumes: [radarr-config:/config, "$W/b/data:/data"] }
  sonarr: { <<: *lsio, image: lscr.io/linuxserver/sonarr:latest, volumes: [sonarr-config:/config, "$W/b/data:/data"] }
  prowlarr: { <<: *lsio, image: lscr.io/linuxserver/prowlarr:latest, volumes: [prowlarr-config:/config] }
  qbittorrent: { <<: *lsio, image: lscr.io/linuxserver/qbittorrent:latest, volumes: [qbittorrent-config:/config, "$W/b/data:/data"] }
  jellyfin: { image: jellyfin/jellyfin:latest, volumes: [jellyfin-config:/config, "$W/b/data/media:/data/media"] }
  flaresolverr: { image: ghcr.io/flaresolverr/flaresolverr:latest }
volumes: { radarr-config: {}, sonarr-config: {}, prowlarr-config: {}, qbittorrent-config: {}, jellyfin-config: {} }
EOF
  docker compose -f "$W/b/compose.yml" up -d >/dev/null 2>&1
  for _ in $(seq 1 100); do n=0; for s in radarr sonarr prowlarr; do docker exec rtb-$s-1 grep -q "<ApiKey>" /config/config.xml 2>/dev/null && n=$((n+1)); done; [ $n = 3 ] && break; sleep 3; done
  QBP=$(qbpass rtb-qbittorrent-1)
  BMOUNTS=(-v rtb_radarr-config:/arr-config/radarr:ro -v rtb_sonarr-config:/arr-config/sonarr:ro -v rtb_prowlarr-config:/arr-config/prowlarr:ro)
  if [[ " $SCENS " == *" B "* ]]; then runner B --network rtb_default "${BMOUNTS[@]}" || FAIL=1; fi
fi

if [[ " $SCENS " == *" G "* ]]; then
  echo "== G: Rularr on the stack's network, over HTTP"
  docker build -q -t rularr:plugintest "$REPO" >/dev/null
  mkdir -p "$W/g"
  docker run -d --name rtb-rularr --network rtb_default -e PUID="$U" -e PGID="$G" -e TZ=Europe/Stockholm \
    -e JELLYFIN_URL=http://jellyfin:8096 -e RADARR_URL=http://radarr:7878 -e SONARR_URL=http://sonarr:8989 -e PROWLARR_URL=http://prowlarr:9696 \
    -e QBIT_URL=http://qbittorrent:8080 -e QBIT_USER=admin -e QBIT_PASS="$QBP" -e RULARR_PLUGIN_PREFIX=rtb- \
    -v "$W/g:/data" "${BMOUNTS[@]}" -v /var/run/docker.sock:/var/run/docker.sock rularr:plugintest >/dev/null
  runner G --network rtb_default "${BMOUNTS[@]}" || FAIL=1
  docker run --rm --name rt-runner-ui --network rtb_default -e NODE_PATH=/tmp/node_modules -v "$REPO/tests/plugins:/t:ro" -v "$W/out:/out" \
    mcr.microsoft.com/playwright:v1.49.0-noble sh -c 'cd /tmp && npm i --silent playwright@1.49.0 >/dev/null 2>&1 && node /t/ui.js' || FAIL=1
  mkdir -p "${SHOTS:-$W/../rularr-plugin-shots}" && cp "$W"/out/*.png "${SHOTS:-$W/../rularr-plugin-shots}/" 2>/dev/null
fi

if [[ " $SCENS " == *" D "* ]]; then
  echo "== D: /movies + /downloads, no Prowlarr, no download client"
  mkdir -p "$W"/d/config/{radarr,sonarr,jellyfin} "$W"/d/{movies,tv,downloads,music}
  docker network create rpd >/dev/null
  lsio rpd rtd-radarr lscr.io/linuxserver/radarr:latest -v "$W/d/config/radarr:/config" -v "$W/d/movies:/movies" -v "$W/d/downloads:/downloads"
  lsio rpd rtd-sonarr lscr.io/linuxserver/sonarr:latest -v "$W/d/config/sonarr:/config" -v "$W/d/tv:/tv" -v "$W/d/downloads:/downloads"
  lsio rpd rtd-jellyfin jellyfin/jellyfin:latest -v "$W/d/config/jellyfin:/config" -v "$W/d/movies:/movies" -v "$W/d/music:/musik-jf"
  waitkeys "$W"/d/config/{radarr,sonarr}/config.xml
  runner D --network rpd -v "$W/d/config:/arr-config" || FAIL=1
fi

if [[ " $SCENS " == *" E "* ]]; then
  echo "== E: no stack"
  runner E || FAIL=1
fi
exit $FAIL
