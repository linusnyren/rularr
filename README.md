<p align="center">
  <img src="public/icon-512.png" width="112" alt="Rularr">
</p>

<h1 align="center">Rularr</h1>

<p align="center"><b>One place to rule them all.</b><br>
Watch, request, download and share your media – and run your whole *arr stack (Jellyfin, Seerr, Radarr, Sonarr,
Prowlarr, Bazarr, qBittorrent) – from one fast web app, an Apple TV app, and a one-command installer.</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/installation.md">Installation</a> ·
  <a href="docs/sharing.md">Sharing</a> ·
  <a href="docs/apple-tv.md">Apple TV</a> ·
  <a href="docs/playback.md">Playback</a> ·
  <a href="docs/admin.md">Admin</a> ·
  <a href="docs/troubleshooting.md">Troubleshooting</a>
</p>

<p align="center">
  <img src="docs/screenshots/home.png" alt="Rularr home page" width="900">
</p>

---

## Why Rularr?

A self-hosted media stack is great – until you have seven browser tabs open and your family asks *"where do I
click?"*. Rularr puts everything that matters in one place, makes the hard parts automatic, and lets you share your
library with friends who run Rularr too.

### 🎬 Watch
- A cinematic home page – *Continue watching*, *New*, what the family is watching right now. Even the sign-in page
  shows off your library.
- A player built for Safari on iPhone, iPad and Mac: **Dolby Vision, HDR10+, Dolby Atmos and lossless audio**,
  reliable subtitles, automatic quality that steps down when the network can't keep up.
- **AirPlay**, DLNA TVs and Apple TV casting – the phone becomes the remote. Installs as an app on iPhone and iPad.
- IMDb, Rotten Tomatoes and TMDb ratings – even per episode – cast with photos and actor pages with their filmography.

### 🤝 Share with friends
- Several households with Rularr share libraries with an **invite code** – no domain, VPN or certificates needed;
  the router port opens itself (UPnP/NAT-PMP) and everything is encrypted end to end.
- Choose per friend which libraries they see. Each person gets their own restricted account and watch history.
- Friends' libraries show up as home rows, library tabs and in search, and play just like your own.
- Got an invite? Paste it during installation and your friend's library is there from the first start.

### 📺 Apple TV app
- Home, library, search, discover and request, details, seasons, cast – built for the remote.
- Apple's own player: Dolby Vision, Atmos and subtitles, resume and next episode.
- Finds your server on the network and signs in with a **code you approve on your phone** – no typing.

### ➕ Request
- One search for your library, your friends' libraries **and** everything you can request (Seerr).
- Requests download by themselves and appear in the library; admins approve or decline from the home page.

### ⚙️ Run the stack
- Manage users – create, reset passwords, admin, remote access, request rights.
- Settings for **every** service with the important ones first, quick actions, live status.
- Indexers: public ones added automatically, private ones (TorrentLeech, IPTorrents …) with a form, a drag-to-sort
  priority list.
- **Plugins**: a marketplace for more of the *arr world – Lidarr, FlareSolverr, Unpackerr, Recyclarr, Notifiarr –
  installed and wired to the stack by Rularr, each with its own settings tab. See [docs/plugins.md](docs/plugins.md)

> **Languages:** English and Swedish – picked from your browser, computer or Apple TV language and changeable per user.
> More translations are welcome – see [CONTRIBUTING.md](CONTRIBUTING.md).

<p align="center">
  <img src="docs/screenshots/login.png" alt="Sign-in page showing the library" width="900">
</p>
<p align="center">
  <img src="docs/screenshots/details.png" alt="Title details with Dolby Vision and Atmos badges" width="440">
  <img src="docs/screenshots/person.png" alt="Actor page" width="440">
</p>
<p align="center">
  <img src="docs/screenshots/cast.png" alt="Cast and similar titles" width="440">
  <img src="docs/screenshots/admin-overview.png" alt="Admin overview" width="440">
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

Open the address it prints and answer a few questions:

1. **Services** – Jellyfin and Rularr always; Seerr, Radarr, Sonarr, Prowlarr, qBittorrent, Bazarr, FlareSolverr as you like
2. **Folders** – where your movies, series and downloads live
3. **Account** – one username and password for everything; optional VPN for downloads
4. **Indexers** – public ones automatically, plus any private ones you have an account with
5. **Friends** *(optional)* – paste invite codes from friends who run Rularr, and their libraries are there right away

The installer doesn't just start containers, it **wires everything together**: Jellyfin's setup and libraries,
Radarr/Sonarr with qBittorrent and Jellyfin, Prowlarr's indexers, Bazarr's subtitle languages, Seerr – all in your
language, with a folder layout following the [TRaSH Guides](https://trash-guides.info/) so imports are instant
hardlinks. Prefer the terminal? Choose *2* when asked.

<p align="center"><img src="docs/screenshots/installer.png" alt="Installer" width="520"></p>

### Already have an *arr stack? Add Rularr

```bash
git clone https://github.com/linusnyren/rularr.git && cd rularr
cp docker-compose.example.yml docker-compose.yml
nano docker-compose.yml        # first: your stack's Docker network name (and PUID/PGID if not 1000)
docker compose up -d
```

Open `http://<server>:8585`, enter your Jellyfin address, sign in with a Jellyfin **administrator**, then go to
**⚙︎ Settings → Connections → Find services automatically**.

### Share with a friend

**⚙︎ Settings → Sharing → Invite a friend** – pick libraries, send the code. Your friend pastes it under
**Sharing → Join** (or during installation). Details in [docs/sharing.md](docs/sharing.md).

### Apple TV

Build the app from [`apple-tv/`](apple-tv/) with Xcode (a free Apple ID is enough), open it, pick your server and
approve the code on your phone. Details in [docs/apple-tv.md](docs/apple-tv.md).

## Playback that respects your files

| Source | iPhone / iPad / Mac / Apple TV |
|---|---|
| Dolby Vision profile 5 / 8 · HDR10 · HDR10+ | ✅ untouched |
| Dolby Vision profile 7 (UHD Blu-ray) | ✅ HDR10 base layer, untouched |
| Dolby Atmos (DD+) | ✅ untouched |
| TrueHD / DTS-HD MA | 🔁 Apple Lossless (bit-perfect PCM, up to 7.1) |
| Subtitles (text) | ✅ shown reliably, follow AirPlay |
| Subtitles (PGS images) | 🔁 burned in at 1080p |

More in [docs/playback.md](docs/playback.md).

## Requirements

- Docker with Compose v2 – Linux, or Docker Desktop on Windows 10/11 or macOS (the installer sets it up)
- Jellyfin 10.10 or newer (tested with 12.4)
- For the web player: Safari on iPhone, iPad or Mac (other browsers can browse, request, manage and cast)
- For the Apple TV app: tvOS 26+ (every Apple TV 4K and the Apple TV HD), and a Mac with Xcode 26 or newer to install it

## Documentation

- [Installation](docs/installation.md) – installer, manual setup, Windows, updating, uninstalling
- [Configuration](docs/configuration.md) – all settings and environment variables
- [Sharing with friends](docs/sharing.md) – libraries between Rularr servers, networking and security
- [Apple TV app](docs/apple-tv.md) – installing, signing in, what it does
- [HTTPS & remote access](docs/https.md)
- [Playback](docs/playback.md) – formats, quality, subtitles, AirPlay and casting
- [Administration](docs/admin.md)
- [Plugins](docs/plugins.md) – the marketplace for more *arr apps
- [Architecture](docs/architecture.md)
- [Troubleshooting](docs/troubleshooting.md)

## Security

Sign-in goes through Jellyfin – every user only sees what Jellyfin allows them to. Admin features require a Jellyfin
administrator and all service API keys stay on the server. Shared libraries are protected by certificate pinning,
per-friend tokens and restricted Jellyfin accounts. See [SECURITY.md](SECURITY.md).

## Contributing

Bug reports, translations and pull requests are welcome – see [CONTRIBUTING.md](CONTRIBUTING.md). The server has no
runtime dependencies (Node 22 and plain HTML/CSS/JS); the Apple TV app is plain SwiftUI.

## License

[MIT](LICENSE). Rularr is not affiliated with Jellyfin, Seerr, Radarr, Sonarr, Prowlarr, Bazarr or qBittorrent.

IMDb ratings come from [IMDb's non-commercial datasets](https://developer.imdb.com/non-commercial-datasets/)
(information courtesy of IMDb, used with permission for personal, non-commercial use). Rotten Tomatoes scores and
cast/person data come through Seerr from Rotten Tomatoes and [TMDb](https://www.themoviedb.org/) – this product uses
the TMDb API but is not endorsed or certified by TMDb.
