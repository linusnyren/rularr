<p align="center">
  <img src="public/icon-512.png" width="112" alt="Rularr">
</p>

<h1 align="center">Rularr</h1>

<p align="center"><b>One place to rule them all.</b><br>
Watch, request, download and administer your whole *arr stack – Jellyfin, Seerr, Radarr, Sonarr, Prowlarr, Bazarr and qBittorrent – from one fast web app.</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/installation.md">Installation</a> ·
  <a href="docs/configuration.md">Configuration</a> ·
  <a href="docs/playback.md">Playback</a> ·
  <a href="docs/admin.md">Admin</a> ·
  <a href="docs/troubleshooting.md">Troubleshooting</a>
</p>

<p align="center">
  <img src="docs/screenshots/home.png" alt="Rularr home page" width="900">
</p>

> **Languages:** English and Swedish – picked automatically from your browser/computer language and changeable in the
> user menu. The installer follows it too. More translations are very welcome – see [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Why Rularr?

A self-hosted media stack is great – until you have seven browser tabs open and your family asks *"where do I click?"*. Rularr puts everything that matters on one page and makes the hard parts automatic.

| For everyone | For admins |
|---|---|
| 🎬 Cinematic home page – *Continue watching*, *New*, what the family is watching right now. Even the sign-in page shows off your library | 👥 Manage users – create, reset passwords, admin, remote access, request rights |
| 🔎 One search for your library **and** everything you can request |
| 🤝 **Share libraries with friends** who also run Rularr – an invite code, no domain or VPN needed, encrypted end to end | 🤝 Choose per friend which libraries they see; each person gets their own restricted account and watch history |
| ⭐ IMDb, Rotten Tomatoes and TMDb ratings – even per episode – plus cast with photos and actor pages with their filmography | ⚙️ Settings for **every** service, the important ones first, the rest searchable |
| ▶️ A player built for Safari: Dolby Vision, HDR10+, Dolby Atmos, lossless audio | ⚡ Quick actions – scan library, search missing, test indexers |
| 📺 AirPlay, DLNA TVs and Apple TV casting – phone becomes the remote | ✅ Approve or decline requests right from the home page |
| 📱 Installs as an app on iPhone and iPad | 🩺 Live status of the whole stack |

<p align="center">
  <img src="docs/screenshots/login.png" alt="Sign-in page showing the library" width="900">
</p>

<p align="center">
  <img src="docs/screenshots/details.png" alt="Title details with Dolby Vision and Atmos badges" width="440">
  <img src="docs/screenshots/admin-overview.png" alt="Admin overview" width="440">
</p>
<p align="center">
  <img src="docs/screenshots/cast.png" alt="Cast and similar titles" width="440">
  <img src="docs/screenshots/person.png" alt="Actor page" width="440">
</p>

## Quick start

### Never used Docker? Use the installer

One command installs Docker (if needed), then guides you through everything in your browser:

**Linux / macOS** (Terminal)

```bash
curl -fsSL https://raw.githubusercontent.com/linusnyren/rularr/main/install.sh | bash
```

**Windows 10 / 11** (PowerShell)

```powershell
irm https://raw.githubusercontent.com/linusnyren/rularr/main/install.ps1 | iex
```

Open the address it prints, pick the services you want, choose where your media lives, set a password – done.
The installer doesn't just start containers, it **wires everything together**:

- Jellyfin: first-run setup, your admin account, *Movies* and *TV* libraries, hardware acceleration if your machine has it
- Radarr & Sonarr: media folders and qBittorrent as download client
- Prowlarr: syncs indexers to Radarr and Sonarr (and FlareSolverr if selected)
- Bazarr: connected to Radarr/Sonarr with subtitles in your language
- Seerr: connected to Jellyfin, your libraries, Radarr and Sonarr
- Optional VPN for downloads (WireGuard via gluetun)
- Folder layout following [TRaSH Guides](https://trash-guides.info/) so imports are instant hardlinks, not copies

Prefer the terminal? Choose *2* when asked, or set `RULARR_MODE=cli`.

<p align="center"><img src="docs/screenshots/installer.png" alt="Installer" width="520"></p>

### Already have an *arr stack? Add Rularr

```bash
git clone https://github.com/linusnyren/rularr.git && cd rularr
cp docker-compose.example.yml docker-compose.yml   # set your Docker network name
docker compose up -d
```

Open `http://<server>:8585`, enter your Jellyfin address, sign in with a Jellyfin **administrator**, then go to
**⚙︎ Settings → Connections → Find services automatically**. Mount your services' config folders at `/arr-config`
(read-only) and Rularr finds all API keys by itself.

## Playback that respects your files

Rularr asks Jellyfin to keep video and audio untouched whenever the device can handle it, and only converts what it must:

| Source | iPhone / iPad / Mac / Apple TV |
|---|---|
| Dolby Vision profile 5 / 8 · HDR10 · HDR10+ | ✅ untouched |
| Dolby Vision profile 7 (UHD Blu-ray) | ✅ HDR10 base layer, untouched |
| Dolby Atmos (DD+) | ✅ untouched |
| TrueHD / DTS-HD MA | 🔁 Apple Lossless (bit-perfect PCM, up to 7.1) |
| Subtitles (text) | ✅ real subtitle tracks – they follow AirPlay |
| Subtitles (PGS images) | 🔁 burned in at 1080p |

Automatic quality steps down when your network can't keep up and back up when it recovers. Embedded subtitles are
extracted in the background so they're available instantly. Details in [docs/playback.md](docs/playback.md).

## Requirements

- Docker with Compose v2 – Linux, or Docker Desktop on Windows 10/11 or macOS (the installer sets it up)
- Jellyfin 10.10 or newer (tested with 12.4)
- For the player: Safari on iPhone, iPad or Mac (other browsers can browse, request, manage and cast)

## Documentation

- [Installation](docs/installation.md) – installer, manual setup, updating, uninstalling
- [Configuration](docs/configuration.md) – all settings and environment variables
- [HTTPS & remote access](docs/https.md)
- [Playback](docs/playback.md) – formats, quality, subtitles, AirPlay and casting
- [Sharing with friends](docs/sharing.md) – libraries between Rularr servers, networking and security
- [Administration](docs/admin.md)
- [Architecture](docs/architecture.md)
- [Troubleshooting](docs/troubleshooting.md)

## Security

Sign-in goes through Jellyfin – every user only sees what Jellyfin allows them to. Admin features require a Jellyfin
administrator and all service API keys stay on the server. See [SECURITY.md](SECURITY.md).

## Contributing

Bug reports, translations and pull requests are welcome – see [CONTRIBUTING.md](CONTRIBUTING.md). Rularr has no
runtime dependencies (Node 22 and plain HTML/CSS/JS), so getting started is quick.

## License

[MIT](LICENSE). Rularr is not affiliated with Jellyfin, Seerr, Radarr, Sonarr, Prowlarr, Bazarr or qBittorrent.

IMDb ratings come from [IMDb's non-commercial datasets](https://developer.imdb.com/non-commercial-datasets/)
(information courtesy of IMDb, used with permission for personal, non-commercial use). Rotten Tomatoes scores and
cast/person data come through Seerr from Rotten Tomatoes and [TMDb](https://www.themoviedb.org/) – this product uses
the TMDb API but is not endorsed or certified by TMDb.
