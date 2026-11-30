# Changelog

## Unreleased

- Sign-in page shows your library: rotating backdrops with logos, a poster marquee and library stats (home network only by default, `LOGIN_SHOWCASE`)
- Background subtitle preparation waits for 30 minutes without streaming before starting a new title
- **Windows support:** `install.ps1` (PowerShell 5.1+) installs/starts Docker Desktop and runs the installer; the
  installer translates Windows paths (`C:\…`, `D:\Media`) to Docker Desktop's own paths and writes a compose file that
  also works from PowerShell
- Installer: `RULARR_PORT_OFFSET` / `RULARR_PROJECT` for running next to existing services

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
