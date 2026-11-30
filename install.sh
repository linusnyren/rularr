#!/usr/bin/env bash
# Rularr – one place to rule them all.
# Installs Jellyfin, Seerr, Radarr, Sonarr, Prowlarr, Bazarr, qBittorrent and Rularr with Docker.
#
#   curl -fsSL https://raw.githubusercontent.com/linusnyren/rularr/main/install.sh | bash
#
# Optional variables: RULARR_DIR (install folder), RULARR_MODE (web|cli), RULARR_REPO (owner/repo),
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
# language: Swedish if the computer is in Swedish, otherwise English
LOC="${RULARR_LANG:-${LC_ALL:-${LANG:-}}}"
[ -z "$LOC" ] && [ "$(uname -s)" = "Darwin" ] && LOC="$(defaults read -g AppleLocale 2>/dev/null || true)"
case "$LOC" in sv*|SV*) SV=1 ;; *) SV=0 ;; esac
m() { if [ "$SV" = 1 ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }
# read from the terminal even when the script runs via `curl | bash`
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
  bold "$(m "Docker behövs men är inte installerat." "Docker is required but not installed.")"
  case "$OS" in
    Linux)
      if [[ "$(ask "$(m 'Installera Docker nu? (j/n)' 'Install Docker now? (y/n)')" "$(m j y)")" =~ ^[jJyY] ]]; then
        curl -fsSL https://get.docker.com | sh || fail "$(m "Docker-installationen misslyckades" "Installing Docker failed")"
        command -v systemctl >/dev/null && sudo systemctl enable --now docker || true
        sudo usermod -aG docker "$USER" 2>/dev/null || true
      else fail "$(m "Installera Docker (https://docs.docker.com/engine/install/) och kör skriptet igen." "Install Docker (https://docs.docker.com/engine/install/) and run the script again.")"; fi ;;
    Darwin) fail "$(m "Installera Docker Desktop för Mac: https://www.docker.com/products/docker-desktop/ – starta det och kör skriptet igen." "Install Docker Desktop for Mac: https://www.docker.com/products/docker-desktop/ – start it and run the script again.")" ;;
    *) fail "$(m "På Windows: öppna PowerShell och kör" "On Windows: open PowerShell and run")  irm https://raw.githubusercontent.com/linusnyren/rularr/main/install.ps1 | iex" ;;
  esac
fi
DOCKER="docker"
if ! docker info >/dev/null 2>&1; then
  if sudo -n docker info >/dev/null 2>&1 || sudo docker info >/dev/null 2>&1; then DOCKER="sudo docker"
  else fail "$(m "Docker kör inte (eller saknar behörighet). Starta Docker och försök igen." "Docker isn't running (or no permission). Start Docker and try again.")"; fi
fi
$DOCKER compose version >/dev/null 2>&1 || fail "$(m "Docker Compose v2 saknas" "Docker Compose v2 is missing"): https://docs.docker.com/compose/install/"
info "✓ Docker $($DOCKER version --format '{{.Server.Version}}' 2>/dev/null) $(m med with) Compose"

# ---------------------------------------------------------------- folder and mode
DEFAULT_DIR="/opt/rularr"; [ "$OS" = "Darwin" ] && DEFAULT_DIR="$HOME/rularr"
DIR="${RULARR_DIR:-$(ask "$(m Installationsmapp 'Install folder')" "$DEFAULT_DIR")}"
case "$DIR" in /*) ;; *) DIR="$PWD/$DIR";; esac
if ! mkdir -p "$DIR" 2>/dev/null; then sudo mkdir -p "$DIR" && sudo chown "$(id -u):$(id -g)" "$DIR"; fi
info "✓ $(m "Installerar i" "Installing in") $DIR"

MODE="${RULARR_MODE:-}"
if [ -z "$MODE" ]; then
  echo; bold "$(m "Hur vill du installera?" "How do you want to install?")"
  info "$(m "1) I webbläsaren – en guide som visar allt steg för steg (rekommenderas)" "1) In the browser – a guide that shows everything step by step (recommended)")"
  info "$(m "2) Här i terminalen" "2) Here in the terminal")"
  [ "$(ask "$(m Välj Choose)" 1)" = "2" ] && MODE=cli || MODE=web
fi

HOST_IP="$( (hostname -I 2>/dev/null || ipconfig getifaddr en0 2>/dev/null || echo localhost) | awk '{print $1}')"
TZ_NAME="$( (timedatectl show -p Timezone --value 2>/dev/null || readlink /etc/localtime 2>/dev/null | sed 's|.*zoneinfo/||') | head -1)"
TZ_NAME="${TZ_NAME:-Europe/Stockholm}"

$DOCKER pull -q "$INSTALLER_IMAGE" >/dev/null 2>&1 || info "($(m "kunde inte hämta" "couldn't download") $INSTALLER_IMAGE – $(m "använder lokal version om den finns" "using a local copy if there is one"))"
ARGS=(--rm --name rularr-installer -v /var/run/docker.sock:/var/run/docker.sock -v "$DIR:$DIR"
      -e "RULARR_DIR=$DIR" -e "RULARR_HOST=$HOST_IP" -e "TZ=$TZ_NAME" -e "RULARR_IMAGE=$RULARR_IMAGE" -e "RULARR_LANG=${LOC:-en_US}")
[ "$OS" = "Darwin" ] && ARGS+=(-e RULARR_HOST_OS=mac)
[ -n "${RULARR_PORT_OFFSET:-}" ] && ARGS+=(-e "RULARR_PORT_OFFSET=$RULARR_PORT_OFFSET")
[ -n "${RULARR_PROJECT:-}" ] && ARGS+=(-e "RULARR_PROJECT=$RULARR_PROJECT")
# graphics for hardware acceleration in Jellyfin (Intel/AMD)
if [ -e /dev/dri/renderD128 ]; then ARGS+=(-e RULARR_HAS_DRI=1 -e "RULARR_RENDER_GID=$(stat -c %g /dev/dri/renderD128 2>/dev/null || echo '')"); fi

if [ "$MODE" = "cli" ]; then
  exec $DOCKER run -it "${ARGS[@]}" "$INSTALLER_IMAGE" cli < /dev/tty
else
  echo; bold "$(m "Öppna" "Open") http://$HOST_IP:$PORT $(m "i webbläsaren för att fortsätta." "in your browser to continue.")"
  info "$(m "(stäng med Ctrl+C när installationen är klar)" "(press Ctrl+C when the installation is done)")"
  exec $DOCKER run "${ARGS[@]}" -p "$PORT:8590" "$INSTALLER_IMAGE" web
fi
