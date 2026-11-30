# Administration

Open **⚙︎ Settings** in the user menu. Only Jellyfin administrators see it, and every request is checked on the server.

| Tab | What you can do |
|---|---|
| Overview | Status and version of every service, quick actions, subtitle preparation progress |
| Users | Create users, reset passwords, admin, disabled, remote access, transcoding, downloads, all libraries, Seerr request rights and auto-approve, delete |
| Connections | Address + key/credentials per service, *Test*, *Find services automatically*, Rularr's own settings |
| Jellyfin | Hardware acceleration, HEVC encoding, tone mapping, server name, metadata language … and every other server setting |
| Seerr | Pending requests (approve/decline), title, region, what to hide … |
| Radarr / Sonarr | Root folders, quality profiles, download clients on/off, indexers, media management, naming, indexing, downloads, UI |
| Prowlarr | **Priority list** – drag (or ↑/↓) to order indexers, the top one is preferred when several have the same release (synced to Radarr/Sonarr as indexer priority); indexers on/off, test, remove; **add indexers** – the public set in one click, or search all of Prowlarr's indexers and fill in your details for private ones (validated before saving) |
| Bazarr | Providers, embedded subtitle handling, upgrades, scores … all general settings |
| qBittorrent | Speed limits, alternative speed, queues, seeding limits … all 240 preferences |

Each settings card shows the most important options first with plain-language labels, and **All settings** with a
search field below. Settings that could lock Rularr out (web UI port, authentication, base URL, paths) are read-only
and marked 🔒 – change those in the service itself.
