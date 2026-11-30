# Installation

There are three ways to install Rularr. Pick the one that matches how much of the stack you already have.

## 1. Everything from scratch – the installer (recommended for beginners)

Linux / macOS:

```bash
curl -fsSL https://raw.githubusercontent.com/linusnyren/rularr/main/install.sh | bash
```

Windows 10/11 – open **PowerShell** (Start menu → type *PowerShell*) and run:

```powershell
irm https://raw.githubusercontent.com/linusnyren/rularr/main/install.ps1 | iex
```

What the script does:

1. Checks for Docker and Docker Compose. On Linux it offers to install Docker for you; on Windows it installs
   **Docker Desktop** with `winget` (then asks you to start it once and run the command again) and starts it if it's
   installed but not running; on macOS it points you to Docker Desktop.
2. Asks where to install (default `/opt/rularr`, `~/rularr` on macOS, `C:\Users\<you>\rularr` on Windows).
3. Starts the installer, either as a **web wizard** on `http://<your-machine>:8590` (opens by itself on Windows) or
   **in the terminal**.

### Windows notes

- Media folders can be anywhere, e.g. `D:\Media` or an external drive. Write the full path with the drive letter.
- The services' own settings and databases are stored in **Docker volumes**, not on your Windows drive: SQLite
  (used by Jellyfin, Radarr, Sonarr, Prowlarr, Bazarr and Seerr) can't lock files reliably on Windows drives shared
  into Docker, which leads to *database is locked* errors and corrupted databases. Your media and downloads stay on
  the Windows drive. List the volumes with `docker volume ls`; back one up with
  `docker run --rm -v rularr_radarr-config:/v -v ${PWD}:/b alpine tar czf /b/radarr-config.tgz -C /v .`
- Imports from downloads to the library are **copies** on Windows drives (hardlinks don't work through Docker
  Desktop), so keep some free space – seeding torrents take room twice until they're removed.
- Jellyfin doesn't notice new files on Windows drives by itself; Radarr and Sonarr are set up to tell it after every
  import, and Jellyfin also scans on a schedule.
- The generated `docker-compose.yml` works from PowerShell too: `cd $HOME\rularr; docker compose up -d`.
- Hardware transcoding (Intel Quick Sync / AMD) isn't available to Jellyfin in Docker Desktop – it transcodes with the
  CPU. Most playback in Rularr doesn't need transcoding at all.
- Other devices (phone, TV) reach the services on your PC's IP. If they can't, allow *Docker Desktop Backend* in
  Windows Defender Firewall for **private** networks, and make sure your network is set to *Private*.
- Docker Desktop must be running for the stack to run – enable *Start Docker Desktop when you sign in* in its settings.
- Casting to DLNA TVs needs host networking, which Docker Desktop doesn't offer; AirPlay works as usual.

In the wizard you choose:

| Step | What you decide |
|---|---|
| Services | Seerr, Radarr, Sonarr, Prowlarr, qBittorrent, Bazarr, FlareSolverr (Jellyfin and Rularr are always included) |
| Folders | Where your media and downloads live |
| Account | One username + password used for Jellyfin, qBittorrent and Seerr – and therefore Rularr |
| VPN | Optional: route all torrent traffic through WireGuard (Mullvad, Proton, NordVPN, IVPN, Surfshark … via gluetun) |
| Friends | Optional: paste invite codes (`rularr1:…`) from friends who run Rularr – their libraries are joined at the end of the installation ([sharing.md](sharing.md)) |
| Indexers | Public indexers added automatically (on by default), plus any private ones you have an account with – search among all ~550 private torrent indexers Prowlarr supports and fill in what they need (username/password, API key, passkey or cookie) |

Then the installer writes `docker-compose.yml` and `.env`, starts everything and connects the services
([what exactly](#what-the-installer-configures)). It usually takes a few minutes the first time (downloading images).

### Unattended install

```bash
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v /opt/rularr:/opt/rularr \
  -e RULARR_DIR=/opt/rularr ghcr.io/linusnyren/rularr-installer apply /opt/rularr/answers.json
```

`answers.json`:

```json
{
  "installDir": "/opt/rularr",
  "mediaDir": "/srv/media",
  "username": "family",
  "password": "a-long-password",
  "timezone": "Europe/Stockholm",
  "services": { "flaresolverr": true },
  "friends": ["rularr1:…"],
  "vpn": { "enabled": false }
}
```

### What the installer configures

| Service | Configuration |
|---|---|
| Jellyfin | Startup wizard (metadata language and country from your locale, e.g. `en-GB` → English/GB), admin account, *Movies* (`/data/media/movies`) and *Shows* (`/data/media/tv`) libraries – *Filmer*/*Serier* in Swedish – and hardware acceleration (`/dev/dri`) when available |
| qBittorrent | Your account, downloads to `/data/torrents` |
| Radarr / Sonarr | Root folder, qBittorrent download client (category `radarr`/`sonarr`), and a Jellyfin connection that refreshes the library after every import |
| Prowlarr | Full sync to Radarr and Sonarr, FlareSolverr proxy (tag `flaresolverr`) |
| Bazarr | Radarr + Sonarr, a subtitle language profile matching your language (English; Swedish users get Swedish + English), subtitle providers, ignores embedded image subtitles |
| Seerr | Signed in with your Jellyfin account, libraries enabled, Radarr and Sonarr (1080p profile) |
| Rularr | All addresses; API keys are read from the mounted config folder |

Indexers: public ones for movies and TV (The Pirate Bay, YTS, EZTV, LimeTorrents, 1337x with FlareSolverr …) are
each tested and only added if they respond; private ones are added with your details – if the login fails they're
saved *disabled* and listed at the end, so you only need to fix the details in Prowlarr. Everything syncs to Radarr
and Sonarr. More can be added any time under **⚙︎ Settings → Prowlarr** in Rularr. You're responsible for following
copyright law and each site's rules where you live.

> **Passwords with å/ä/ö:** Radarr and Sonarr cannot sign in to qBittorrent with non-ASCII passwords. If yours has
> such characters, qBittorrent gets its own random password (shown at the end and stored as `QBIT_PASSWORD` in `.env`).

### Folder layout

```
/srv/media                ← MEDIA_DIR, mounted as /data
├── media/movies          ← Jellyfin library "Movies", Radarr root folder
├── media/tv              ← Jellyfin library "Shows", Sonarr root folder
└── torrents/             ← qBittorrent downloads (movies/, tv/, incomplete/)
```

Everything is on one mount so Radarr and Sonarr can import with **hardlinks** – instant and no extra disk space.

## 2. Add Rularr to an existing stack

1. Get the example compose file:
   ```bash
   git clone https://github.com/linusnyren/rularr.git && cd rularr
   cp docker-compose.example.yml docker-compose.yml
   ```
2. **Before starting**, edit `docker-compose.yml`:
   - the network at the bottom: the name of the Docker network your Jellyfin/*arr containers are on
     (`docker network ls`; with Compose it's usually `<folder>_default`). Rularr reaches them by container name,
     e.g. `http://jellyfin:8096`.
   - `PUID`/`PGID` if your stack runs as another user than 1000 (`id` shows yours). Rularr makes its data folder
     theirs at start.
3. Start it:
   ```bash
   docker compose up -d
   ```

Then open `http://<server>:8585`:

1. Enter your Jellyfin address (e.g. `http://jellyfin:8096`).
2. Sign in with a Jellyfin **administrator** – Rularr creates its own Jellyfin API key.
3. **⚙︎ Settings → Connections → Find services automatically**, or fill in addresses and keys yourself.

Tip: mount your config folders read-only at `/arr-config` and Rularr reads the API keys itself:

```yaml
    volumes:
      - ./rularr-data:/data
      - /path/to/configs:/arr-config:ro   # radarr/config.xml, sonarr/config.xml, prowlarr/config.xml, bazarr/config/config.yaml, seerr/settings.json
```

## 3. Docker run

```bash
docker run -d --name rularr --restart unless-stopped -p 8585:8585 -v rularr-data:/data \
  --network <your-arr-network> ghcr.io/linusnyren/rularr:latest
```

## Casting to DLNA TVs and finding Rularr from the Apple TV

Finding TVs on your network, and letting the Apple TV app find Rularr by itself (Bonjour), needs host networking
(multicast). Without it everything else works; in the Apple TV app you type the address once.

```yaml
    network_mode: host
```

With host networking Rularr reaches your services on `127.0.0.1:<port>` – *Find services automatically* handles that.

## Updating

In the folder with your `docker-compose.yml` (`/opt/rularr` if you used the installer):

```bash
docker compose pull && docker compose up -d
```

Windows (PowerShell): `cd $HOME\rularr; docker compose pull; docker compose up -d`

## Running the installer again

It's safe: existing settings are kept and only missing pieces are added (e.g. after enabling another service).

## Uninstalling

```bash
cd /opt/rularr && docker compose down
```

Your media folder is never touched. Remove `/opt/rularr` if you also want to delete all settings – on Windows also
`docker compose down -v` (removes the services' volumes).
