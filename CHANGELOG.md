# Changelog

## Unreleased

- **Subtitles rebuilt for reliability:** the player shows the chosen text subtitle as a WebVTT `<track>` (whole file)
  instead of relying on Safari's handling of HLS subtitle tracks; HLS renditions stay for AirPlay, marked forced only
  for the Apple TV. No more wrong-language fallback (e.g. Chinese) when your language is missing
- Faster resume on large files: start 15 s before the resume point so Jellyfin doesn't restart the remux when Safari
  asks for an earlier segment
- Subtitle preparation runs at night only, so it never competes with someone watching
- Playback log kept in `/data/logs/playback.log`
- Indexer priority list in Admin → Prowlarr (drag or arrows); the installer puts private indexers ahead of public ones

- **English** everywhere – app, admin, installer (web and terminal) and install scripts. Picked from the browser/computer
  language, changeable per user; dates and numbers follow it, Seerr content comes in that language, and the installer
  configures Jellyfin metadata, library names and Bazarr subtitle languages to match
- Installer: public indexers added automatically (tested in parallel, only working ones kept) and a step for private
  indexers such as TorrentLeech/IPTorrents with the fields each one needs (list generated from Prowlarr's definitions,
  `installer/tools/gen-indexers.js`); failed logins are saved disabled and reported
- Admin → Prowlarr: add public indexers in one click, add any indexer with its fields, remove indexers
- Continue watching: the image plays, the text below opens the details
- Detail pages: IMDb, Rotten Tomatoes (critics + audience) and TMDb ratings, IMDb rating per episode, cast with
  photos, director/writers/creator, studio/network, trailer, *Similar in your library* and *Recommended*
- Person pages: photo, age, birthplace, biography, what they're in *in your library*, *Known for* and full
  filmography – everything requestable from there
- Back navigation inside the detail popup (title → actor → title); ✕ closes everything
- Sign-in page shows your library: rotating backdrops with logos, a poster marquee and library stats (home network only by default, `LOGIN_SHOWCASE`)
- Background subtitle preparation waits for 30 minutes without streaming before starting a new title
- **Windows support:** `install.ps1` (PowerShell 5.1+) installs/starts Docker Desktop and runs the installer; the
  installer translates Windows paths (`C:\…`, `D:\Media`) to Docker Desktop's own paths and writes a compose file that
  also works from PowerShell
- Installer: `RULARR_PORT_OFFSET` / `RULARR_PROJECT` for running next to existing services
- Windows: services' settings/databases in Docker volumes (SQLite is unreliable on Windows drives shared into Docker);
  qBittorrent is pre-configured inside its volume and API keys are read from the volumes
- Radarr/Sonarr get a Jellyfin connection that refreshes the library after imports, upgrades, renames and deletes
- Fixed: Bazarr could refuse its settings when the random container ID looked like a number (e.g. `297e83520417` = ∞);
  Bazarr now gets a fixed hostname
- Fixed: media folders created inside the install folder were owned by root, so Radarr/Sonarr couldn't add them;
  ownership is now set only on the folders the installer creates (never recursively on an existing library)

## 2.0.0 – Rularr

First public version (previously an internal project called Mediahub).

- Renamed to **Rularr – one place to rule them all**
- Installer: web wizard and CLI that install and wire up the whole stack
- Administration: users and settings for Jellyfin, Seerr, Radarr, Sonarr, Prowlarr, Bazarr and qBittorrent
- First-run setup, settings in the UI, auto-discovery of services and API keys
- Cinematic home page with hero banner
- Safari player: Dolby Vision, HDR10+, Atmos, lossless audio, HLS subtitles, AirPlay, automatic quality
- Background preparation of embedded subtitles
- Casting to DLNA TVs and Apple TV (Home Assistant)
- http + https on the same port, Let's Encrypt helper
