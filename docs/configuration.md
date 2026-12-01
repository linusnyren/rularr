# Configuration

Everything can be changed in the web interface (**⚙︎ Settings**, administrators only) and is stored in
`/data/config.json`. Environment variables work as starting values; a value saved in the interface wins.

Order of precedence: **config.json → environment → auto-discovered (`/arr-config`) → defaults**.

## Services

| Variable | Default | Notes |
|---|---|---|
| `JELLYFIN_URL` / `JELLYFIN_API_KEY` | `http://jellyfin:8096` | The key is created automatically the first time an admin signs in |
| `SEERR_URL` / `SEERR_API_KEY` | `http://seerr:5055` | Works with Seerr, Jellyseerr and Overseerr |
| `QBIT_URL` / `QBIT_USER` / `QBIT_PASS` | `http://qbittorrent:8080` | Use `http://gluetun:8080` if qBittorrent runs through gluetun |
| `DELUGE_URL` / `DELUGE_PASS` | Deluge instead of qBittorrent: its Web UI address and password (used when qBittorrent isn't set up) |
| `RADARR_URL` / `RADARR_API_KEY` | `http://radarr:7878` | |
| `SONARR_URL` / `SONARR_API_KEY` | `http://sonarr:8989` | |
| `PROWLARR_URL` / `PROWLARR_API_KEY` | `http://prowlarr:9696` | |
| `BAZARR_URL` / `BAZARR_API_KEY` | `http://bazarr:6767` | |
| `HA_URL` / `HA_TOKEN` | – | Home Assistant, used to cast to Apple TV |

A service without key/credentials is treated as switched off and its parts of the interface are hidden.

## Rularr

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `8585` | http and https on the same port |
| `PUBLIC_URL` | detected | Rularr's address on your home network – TVs fetch streams from here when casting |
| `PUBLIC_HOST` | – | Your domain; plain http to it is redirected to https |
| `STREAM_LOG` | `true` | Logs stream requests and player events (`docker logs rularr`) – handy when something doesn't play |
| `DEFAULT_QUALITY` | `auto` | `auto`, `orig`, `1080-20`, `1080-12`, `720-6` |
| *(language)* | browser | English or Swedish, from the browser/computer language; each user can change it in the user menu. Seerr titles and descriptions follow it. The installer sets up Jellyfin, library names and subtitle languages to match (e.g. `en-GB` → English metadata for the UK, English subtitles) |
| `IMDB_RATINGS` | `true` | Show IMDb ratings (movies, series and episodes). Downloads IMDb's free ratings file (~9 MB) once a day to `/data`; uses ~15 MB of memory |
| `SHARING_UPNP` / `SHARING_PORT` / `SHARING_URL` | `true` / – / – | Library sharing – see [sharing.md](sharing.md) |
| `LOGIN_SHOWCASE` | `lan` | Library backdrops, logos and posters on the sign-in page: `lan` (only visitors on your home network – also when they use your public domain from home), `alltid` (everyone – reveals your library to anyone who finds the page), `av` (off) |
| `ARR_CONFIG_DIR` | `/arr-config` | Where to look for config folders to read API keys from |
| `DATA_DIR` | `/data` | Settings, sessions, certificates |

## Files in `/data`

| File | Content |
|---|---|
| `config.json` | Everything set in the interface (mode 600) |
| `sessions.json` | Signed-in devices – deleting it signs everyone out |
| `subprep.json` | Which titles have their subtitles prepared |
| `imdb-ratings.tsv.gz` | IMDb's ratings file, refreshed daily |
| `fed/` | Sharing: this server's certificate and key, friends, invites and the accounts created for them (private) |
| `logs/playback.log` | Playback log (rotated at 5 MB) |
| `certs/rularr/fullchain.pem`, `privkey.pem` | Optional TLS certificate (see [https.md](https.md)) |
