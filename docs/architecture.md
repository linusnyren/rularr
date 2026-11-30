# Architecture

Rularr is a single Node 22 process with **no dependencies** and a plain HTML/CSS/JS front end.

```
Browser / iPhone app ──http(s)──▶ Rularr :8585 ──▶ Jellyfin  (user's own token)
                                          │──────▶ Seerr     (API key + X-Api-User)
                                          │──────▶ qBittorrent (cookie session)
                                          │──────▶ Radarr/Sonarr/Prowlarr/Bazarr (admin only)
TV (AirPlay/DLNA) ──fetches stream──────▶│
```

| File | Responsibility |
|---|---|
| `server.js` | HTTP/HTTPS on one port, sign-in, sessions, Jellyfin proxy (`/jf/*`), Seerr, qBittorrent, activity, playlist rewrites |
| `config.js` | Settings: config.json → env → auto-discovery → defaults |
| `admin.js` | Admin API and protected pass-through to each service's own API |
| `cast.js` | DLNA discovery (SSDP) and control (UPnP AV), Apple TV via Home Assistant, server-side progress reporting |
| `subprep.js` | Background extraction of embedded subtitles |
| `fed.js` | Library sharing between Rularr servers: identity and certificate, invites, pinned TLS, restricted Jellyfin users per remote person, `/fed/v1` API and the `/peer/<id>/jf` proxy |
| `tv.js` | Sign-in on a TV with a code approved on the phone (Jellyfin Quick Connect) |
| `mdns.js` | Bonjour announcement (`_rularr._tcp`) so the Apple TV app finds the server |
| `apple-tv/` | The tvOS app (SwiftUI): `Sources/` – API client, views, AVPlayer playback; `project.yml` for XcodeGen |
| `upnp.js` | Router: public IP and automatic port opening (UPnP IGD, NAT-PMP) |
| `ratings.js` | IMDb ratings (daily dataset, typed arrays + binary search) and Rotten Tomatoes via Seerr |
| `showcase.js` | Library showcase on the sign-in page |
| `public/details.js` | Ratings, cast, crew, similar titles and person pages in the detail views |
| `public/app.js` | The app: home, library, search, Seerr, downloads, player, casting |
| `public/admin.js` | Settings UI with a generic JSON form builder |
| `installer/` | Web/CLI installer: compose generator, deployment and service wiring |

## Notable details

- **Sign-in** uses Jellyfin (`/Users/AuthenticateByName`). The user's token is kept server-side; the browser gets an
  HttpOnly session cookie. Jellyfin enforces each user's permissions.
- **MediaSourceId** is always sent with PlaybackInfo – Jellyfin 12 ignores the chosen audio/subtitle track otherwise.
- **Master playlist rewrite:** with tone mapping on, Jellyfin adds SDR transcode variants; Apple players switch to them
  and kill the copied stream. Rularr keeps only the original variant and marks the chosen subtitle *FORCED* so it
  shows on Apple TV.
- **WebVTT timestamp fix:** Jellyfin's subtitle segments carry `MPEGTS:900000` (10 s) while fMP4 video starts at 0;
  Rularr rewrites it to 0 so subtitles are in sync.
- **Resume:** the player starts Safari at the resume point (`#t=`) so Jellyfin doesn't first remux from 0:00 and then
  restart – on huge files that loop left the buffer empty.
