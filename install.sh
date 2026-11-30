#!/usr/bin/env bash
# Rularr – one place to rule them all.
# Installerar Jellyfin, Seerr, Radarr, Sonarr, Prowlarr, Bazarr, qBittorrent och Rularr med Docker.
#
#   curl -fsSL https://raw.githubusercontent.com/linusnyren/rularr/main/install.sh | bash
#
# Valfria variabler: RULARR_DIR (installationsmapp), RULARR_MODE (web|cli), RULARR_REPO (ägare/repo),
#                    RULARR_INSTALLER_IMAGE, RULARR_IMAGE, INSTALLER_PORT (standard 8590)
set -euo pipefail

REPO="${RULARR_REPO:-linusnyren/rularr}"
OWNER="$(echo "${REPO%%/*}" | tr '[:upper:]' '[:lower:]')"
INSTALLER_IMAGE="${RULARR_INSTALLER_IMAGE:-ghcr.io/${OWNER}/rularr-installer:latest}"
RULARR_IMAGE="${RULARR_IMAGE:-ghcr.io/${OWNER}/rularr:latest}"
PORT="${INSTALLER_PORT:-8590}"

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }
fail() { printf '\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }
# läs från terminalen även när skriptet körs via `curl | bash`
ask() { local q="$1" def="${2:-}" ans; if [ -r /dev/tty ]; then printf '%s%s: ' "$q" "${def:+ [$def]}" > /dev/tty; read -r ans < /dev/tty || true; fi; echo "${ans:-$def}"; }

cat <<'EOF'

   ██████╗ ██╗   ██╗██╗      █████╗ ██████╗ ██████╗
   ██╔══██╗██║   ██║██║     ██╔══██╗██╔══██╗██╔══██╗
   ██████╔╝██║   ██║██║     ███████║██████╔╝██████╔╝
   ██╔══██╗██║   ██║██║     ██╔══██║██╔══██╗██╔══██╗
   ██║  ██║╚██████╔╝███████╗██║  ██║██║  ██║██║  ██║
   ╚═╝  ╚═╝ ╚═════╝ ╚══════╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝
        one place to rule them all

EOF

# ---------------------------------------------------------------- Docker
OS="$(uname -s)"
if ! command -v docker >/dev/null 2>&1; then
  bold "Docker behövs men är inte installerat."
  case "$OS" in
    Linux)
      if [ "$(ask 'Installera Docker nu? (j/n)' j)" = "j" ]; then
        curl -fsSL https://get.docker.com | sh || fail "Docker-installationen misslyckades"
        command -v systemctl >/dev/null && sudo systemctl enable --now docker || true
        sudo usermod -aG docker "$USER" 2>/dev/null || true
      else fail "Installera Docker (https://docs.docker.com/engine/install/) och kör skriptet igen."; fi ;;
    Darwin) fail "Installera Docker Desktop för Mac: https://www.docker.com/products/docker-desktop/ – starta det och kör skriptet igen." ;;
    *) fail "På Windows: öppna PowerShell och kör  irm https://raw.githubusercontent.com/linusnyren/rularr/main/install.ps1 | iex" ;;
  esac
fi
DOCKER="docker"
if ! docker info >/dev/null 2>&1; then
  if sudo -n docker info >/dev/null 2>&1 || sudo docker info >/dev/null 2>&1; then DOCKER="sudo docker"
  else fail "Docker kör inte (eller saknar behörighet). Starta Docker och försök igen."; fi
fi
$DOCKER compose version >/dev/null 2>&1 || fail "Docker Compose v2 saknas: https://docs.docker.com/compose/install/"
info "✓ Docker $($DOCKER version --format '{{.Server.Version}}' 2>/dev/null) med Compose"

# ---------------------------------------------------------------- mapp och läge
DEFAULT_DIR="/opt/rularr"; [ "$OS" = "Darwin" ] && DEFAULT_DIR="$HOME/rularr"
DIR="${RULARR_DIR:-$(ask 'Installationsmapp' "$DEFAULT_DIR")}"
case "$DIR" in /*) ;; *) DIR="$PWD/$DIR";; esac
if ! mkdir -p "$DIR" 2>/dev/null; then sudo mkdir -p "$DIR" && sudo chown "$(id -u):$(id -g)" "$DIR"; fi
info "✓ Installerar i $DIR"

MODE="${RULARR_MODE:-}"
if [ -z "$MODE" ]; then
  echo; bold "Hur vill du installera?"
  info "1) I webbläsaren – en guide som visar allt steg för steg (rekommenderas)"
  info "2) Här i terminalen"
  [ "$(ask 'Välj' 1)" = "2" ] && MODE=cli || MODE=web
fi

HOST_IP="$( (hostname -I 2>/dev/null || ipconfig getifaddr en0 2>/dev/null || echo localhost) | awk '{print $1}')"
TZ_NAME="$( (timedatectl show -p Timezone --value 2>/dev/null || readlink /etc/localtime 2>/dev/null | sed 's|.*zoneinfo/||') | head -1)"
TZ_NAME="${TZ_NAME:-Europe/Stockholm}"

$DOCKER pull -q "$INSTALLER_IMAGE" >/dev/null 2>&1 || info "(kunde inte hämta $INSTALLER_IMAGE – använder lokal version om den finns)"
ARGS=(--rm --name rularr-installer -v /var/run/docker.sock:/var/run/docker.sock -v "$DIR:$DIR"
      -e "RULARR_DIR=$DIR" -e "RULARR_HOST=$HOST_IP" -e "TZ=$TZ_NAME" -e "RULARR_IMAGE=$RULARR_IMAGE")
[ -n "${RULARR_PORT_OFFSET:-}" ] && ARGS+=(-e "RULARR_PORT_OFFSET=$RULARR_PORT_OFFSET")
[ -n "${RULARR_PROJECT:-}" ] && ARGS+=(-e "RULARR_PROJECT=$RULARR_PROJECT")
# grafikkrets för hårdvaruacceleration i Jellyfin (Intel/AMD)
if [ -e /dev/dri/renderD128 ]; then ARGS+=(-e RULARR_HAS_DRI=1 -e "RULARR_RENDER_GID=$(stat -c %g /dev/dri/renderD128 2>/dev/null || echo '')"); fi

if [ "$MODE" = "cli" ]; then
  exec $DOCKER run -it "${ARGS[@]}" "$INSTALLER_IMAGE" cli < /dev/tty
else
  echo; bold "Öppna http://$HOST_IP:$PORT i webbläsaren för att fortsätta."
  info "(stäng med Ctrl+C när installationen är klar)"
  exec $DOCKER run "${ARGS[@]}" -p "$PORT:8590" "$INSTALLER_IMAGE" web
fi
