# Changelog

## 2.4.0 – 2026-12-10

- **Skip intro / Skip recap** in every app (web, Apple TV, iPhone/iPad, Android, Android TV): a button over the
  picture while the intro or recap plays – on the Apple TV Apple's own one-click button, on Android TV it takes the
  remote's focus. Positions come from the new `/api/segments/<id>`: Jellyfin's media segments (a segment plugin such
  as Intro Skipper fills them) or, where those are missing, chapter names (Intro, Opening, Recap, Credits …)
- **Next episode** from the end credits on (when known, else the last 45 seconds) and, at the end, an 8-second
  countdown before the next episode starts – now also in the Apple TV, iPhone/iPad and Android apps
- **Always skip intro** (setting in every app: the web's user menu, Settings on Apple TV, iPhone/iPad and Android):
  intros and recaps are skipped by themselves. Stored per user on the server (`/api/prefs`), so it follows you to
  every device
- **Android APK in every release**: the release workflow builds a signed `rularr-android-<version>.apk` (one APK for
  phones, tablets and Android TV) and attaches it to the GitHub release

## 2.3.1 – 2026-12-10 – security

- **First-start setup locked once set up**: `/api/setup` no longer lets anyone change Jellyfin's address while
  Jellyfin is unreachable (that let an attacker point Rularr at a fake Jellyfin and collect passwords). After setup
  only an administrator can change it; if Jellyfin is down use `JELLYFIN_URL` or `data/config.json`
- **Library sharing**: a friend's server can no longer get past the allow-list of Jellyfin paths with encoded dots
  (`/Items/%2e%2e/...`); a friend's server can create at most 50 viewers
- **Web app**: ids and other values from a friend's library or Seerr are HTML-escaped in attributes (XSS)
- **CSRF**: requests that change something are refused when the browser's `Origin` is another site
- Security headers on every answer (no framing by other sites, `nosniff`, no `Referer` – stream URLs carry tokens)
- Sessions also expire on the server after 90 days; sign-out cookie gets `SameSite`/`Secure`
- Behind a local reverse proxy/tunnel the visitor's address comes from `X-Forwarded-For` (sign-in rate limit and the
  "home network only" showcase no longer treat every visitor as one local address)
- Import-webhook token compared in constant time; plugin folders must be plain absolute paths (they go into a shell
  command and a Docker bind); cast and player-log input validated; a malformed cookie no longer causes an error

## 2.3.0 – 2026-12-07

- **Subtitles ready the moment a download is imported**: Rularr adds a "Rularr" webhook to Sonarr and Radarr; on
  every import Jellyfin is told about the file at once and its subtitles are prepared first in the queue (the
  periodic scans remain as fallback)
- **Picture-only subtitles (Blu-ray PGS) read with OCR** into `<video>.<lang>.srt` in each user's subtitle language,
  automatically, while nobody is watching (needs the Docker socket)
- **Series download in watching order**: in a season pack in qBittorrent the next unfinished episode gets maximum
  priority and the one after it high; single-episode torrents of a series are queued earliest first
- **AirPlay to non-Apple TVs** (Samsung, LG, Sony …): on a decode error or no progress the web player switches to
  H.264 SDR + AAC 5.1 at the source's own bitrate, and back to the original when AirPlay ends
- **Android phones, tablets and Android TV** (`android/`, Compose + Media3): home, library, search, discover and
  requests with progress and time left, details and playback with a device profile from the device's decoders
- **Request more seasons** of a series that's already partly requested or in the library (all apps)
- **Fixed:** high-bitrate 4K remuxes stopped on Apple TV ("Segment exceeds specified bandwidth") – HLS playlists now
  declare the peak bandwidth
- **"Popular on …" per streaming service** on the Apple TV Home screen (with "See all") and as chips in the web
  app's Discover – which services is decided by the server (settings `homeServices`, `watchRegion`, default Netflix,
  HBO Max, Amazon Prime Video, Apple TV in SE), matched exactly against TMDb's provider list; the apps name nothing
- **Popular films/series were Swedish-made titles only** for Swedish users: Seerr reads `language` on
  `/discover/movies` and `/discover/tv` as the original language; no longer sent there
- **Apple TV:** Back on a network/genre page no longer leaves the app; moving up/down between rows always works
  (focus sections), also from far right in a long row up to the banner
- **iPhone and iPad app** (`apple-tv/`, scheme Rularr, SwiftUI, every iPhone incl. iPhone Duo, iPad): the Apple TV app's home, library (incl. friends'), search,
  discover/requests, details and AVPlayer playback (same device profile, AirPlay, Picture in Picture, Audio and
  Subtitles menu) – plus **the web app's whole settings area for administrators**: overview of every service,
  users (permissions, Seerr rights, passwords), library sharing (invite, join, per-friend libraries), connections,
  approving requests, Prowlarr indexer order/test/delete, and the settings of Jellyfin, Seerr, Radarr, Sonarr,
  Bazarr and qBittorrent as searchable forms (protected fields locked, only changed values saved).
  Shares networking and models with the Apple TV app. Streaming-quality limit for mobile data. See [docs/ios.md](docs/ios.md)
- **Apple TV app** (`apple-tv/`, SwiftUI): home, library incl. friends' libraries, search, discover and request,
  details with ratings, seasons, cast and similar, person pages, and AVPlayer playback with Dolby Vision, Atmos,
  subtitles, resume and next episode. See [docs/apple-tv.md](docs/apple-tv.md)
  - Runs on tvOS 26+: every Apple TV 4K (1st generation included) and the Apple TV HD – the player asks Rularr
    only for what the box decodes in hardware, and the TV matches each film's frame rate and HDR mode
  - **Every format plays**: the device profile (`DeviceProfile.json`) sends H.264/HEVC/HDR untouched (MKV is only
    repacked), converts AV1, VP9, MPEG-2, MPEG-4, 10-bit H.264 and 12-bit HEVC, and turns TrueHD/DTS/Opus/PCM into
    Apple Lossless. Checked in CI against a real Jellyfin with test files in ~25 formats, for Apple TV 4K and HD
  - **More to discover**: upcoming series, series by TV network, films by studio and by genre – which networks and
    studios is worked out by the server from what's popular (names only, no logos), each a poster grid that loads more as you scroll; **Your requests** with download progress
  - **Audio and Subtitles menus** in the player with every track in the file; image subtitles (PGS) are burned in
    when picked
  - Stays signed in (Keychain), says so when the server can't be reached instead of signing out, pages through
    big libraries
  - Ready for the App Store: privacy manifest, export compliance, a demo server for App Review and a checklist –
    [docs/app-store.md](docs/app-store.md), [docs/privacy.md](docs/privacy.md)
  - Tested on every change: a UI test drives the app with the remote against a mock server (fictional library,
    a friend's library, a video with subtitles) on the newest tvOS and on tvOS 26, with screenshots of every screen
- **Sign in on a TV with a code** approved in Rularr on the phone (Jellyfin Quick Connect) – web app user menu
  *Sign in on TV*
- Rularr announces itself on the home network (Bonjour, `_rularr._tcp`)
- Installer: optional **Friends** step – paste invite codes and friends' libraries are joined at the end
- Friends' streams also work for players without the session cookie (Apple TV app, AirPlay)
- README rewritten around what you can do
- **Fixed:** files with MP3 audio that had to be repacked into HLS (e.g. DivX/Xvid AVIs, MKVs) didn't play on
  Apple devices – Apple's HLS doesn't take MP3 inside fMP4. It's now converted (web app and Apple TV)
- **Plugins – a marketplace for the *arr stack**: Lidarr, FlareSolverr, Unpackerr, Recyclarr and Notifiarr installed
  as containers laid out like the running stack and wired to it (root folders, download client, Prowlarr, Jellyfin
  libraries, keys); outside keys asked for in the admin; each plugin gets its own tab (status, web UI, settings,
  update, restart, uninstall). Apps the user already runs are never touched – only wired and shown. Needs the Docker
  socket. Download client copied from how Radarr/Sonarr reach it; failed wiring steps don't stop the rest; works
  with compose-named stacks, named volumes, separate media folders, taken ports and Rularr on either network; tested
  with `tests/plugins/sandbox.sh` (about 100 checks in five scenarios, incl. a browser). See [docs/plugins.md](docs/plugins.md)
- **Deluge instead of qBittorrent**: the downloads panel, pause/resume/remove/recheck and the admin connection
  test work with Deluge (Web UI JSON-RPC); the installer can set it up (also behind the VPN), with the same password,
  the Label plugin, downloads in /data/torrents and Radarr/Sonarr wired to it
- **Sharing behind CGNAT, a VPN or a tunnel**: addresses on NetBird/Tailscale/ZeroTier/WireGuard are found and
  shared automatically; several own addresses; Cloudflare Tunnel and reverse proxies with a public certificate work
  (CA-checked TLS for those addresses, the server behind still checked against the invite; plain http accepted from a
  local proxy that says the original was https). See [docs/sharing.md](docs/sharing.md)
- **ASS/SSA subtitles are no longer burned in** (web app, AirPlay and Apple TV): delivered separately and added to
  the HLS stream as WebVTT by Rularr – the video is copied instead of re-encoded, and HDR is kept
- **Fixed:** adding Rularr to an existing stack with the example compose file crashed at start (`EACCES` on
  `/data`) – Docker creates `./rularr-data` as root. The image now starts as root, gives `/data` to `PUID`/`PGID`
  (default 1000) and drops to that user. The guide now has you set the network name *before* the first start

## 2.2.0 – 2026-11-30

### Share libraries with friends
- **Share libraries with friends:** Rularr servers connect with an invite code – no domain, VPN or certificate
  authority needed (each server has its own certificate, pinned via the invite). Choose per friend which libraries
  they see; each person gets a restricted Jellyfin account with their own watch history. Friends' libraries appear
  as home rows, library tabs and search results, and play with AirPlay, subtitles and automatic quality.
  See [docs/sharing.md](docs/sharing.md)
- The router port is opened automatically (UPnP or NAT-PMP) when sharing is used; the public address is detected
  and friends are told when it changes. CGNAT is detected and explained
- Installer: Rularr uses host networking on Linux (sharing and DLNA casting), and Docker Desktop installs announce
  the computer's address

### Also
- Sign-in page showcase counts visits from home via your own domain as the home network
- Admin buttons use the primary style; tidier checkboxes

## 2.1.0 – 2026-11-30

### Playback
- **Subtitles rebuilt for reliability:** the player shows the chosen text subtitle as a WebVTT `<track>` (whole file)
  instead of relying on Safari's handling of HLS subtitle tracks – also in iPhone fullscreen, and switching is
  instant. HLS renditions stay for AirPlay, marked forced only for the Apple TV
- Your subtitle language wins: no more fallback to the file's default track (e.g. Chinese) when your language is missing
- Faster resume on large files: start 15 s before the resume point so Jellyfin doesn't restart the remux when Safari
  asks for an earlier segment
- Embedded subtitles are prepared in the background at night (and immediately for a title someone opens), so they
  never compete with someone watching
- Playback log kept in `/data/logs/playback.log` (survives restarts)

### Browsing
- Detail pages: IMDb, Rotten Tomatoes (critics + audience) and TMDb ratings, IMDb rating per episode, cast with
  photos, director/writers/creator, studio/network, trailer, *Similar in your library* and *Recommended*
- Person pages: photo, age, birthplace, biography, what they're in *in your library*, *Known for* and full
  filmography – everything requestable from there
- Back navigation inside the detail popup (title → actor → title); ✕ closes everything
- Sign-in page shows off your library: rotating backdrops with logos, a poster marquee and library stats
  (`LOGIN_SHOWCASE`: home network by default – also via your own domain from home – `alltid` or `av`)
- Continue watching: the image plays, the text below opens the details

### Languages
- **English** everywhere – app, admin, installer (web and terminal) and install scripts. Picked from the
  browser/computer language and changeable per user; dates and numbers follow it, Seerr content comes in that
  language, and the installer configures Jellyfin metadata, library names and Bazarr subtitle languages to match
- Code comments, logs and documentation are in English

### Indexers
- Installer: public indexers added automatically (tested in parallel, only working ones kept) and a step for private
  indexers such as TorrentLeech/IPTorrents with the fields each one needs (generated from Prowlarr's definitions,
  `installer/tools/gen-indexers.js`); failed logins are saved disabled and reported. Private indexers get priority
  over public ones
- Admin → Prowlarr: **priority list** (drag or arrows, synced to Radarr/Sonarr), add public indexers in one click,
  add any indexer with its fields, remove indexers

### Windows
- `install.ps1` (PowerShell 5.1+) installs/starts Docker Desktop and runs the installer
- The installer translates Windows paths (`C:\…`, `D:\Media`) to Docker Desktop's own paths and writes a compose
  file that also works from PowerShell
- Services' settings/databases live in Docker volumes (SQLite is unreliable on Windows drives shared into Docker)

### Installer
- Radarr/Sonarr get a Jellyfin connection that refreshes the library after imports, upgrades, renames and deletes
- `RULARR_PORT_OFFSET` / `RULARR_PROJECT` for running next to existing services
- Fixed: Bazarr could refuse its settings when the random container ID looked like a number (e.g. `297e83520417` = ∞)
- Fixed: media folders inside the install folder were owned by root; ownership is now only set on folders the
  installer creates (never recursively on an existing library)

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
