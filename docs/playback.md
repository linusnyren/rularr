# Playback

The player is built for **Safari on iPhone, iPad and Mac** – that's where Dolby Vision, Atmos and AirPlay work in a
browser. Other browsers can do everything else and cast to a TV.

## How a stream is chosen

Rularr tells Jellyfin exactly what Apple devices can play (HEVC, Dolby Vision 5/8, HDR10/HDR10+, E-AC-3 with Atmos,
Apple Lossless …) and Jellyfin only converts what it must. The stream is HLS with fMP4 segments.

| Source | Result |
|---|---|
| Dolby Vision 5 / 8.x | Copied, DV metadata intact |
| Dolby Vision 7 (dual layer) | Enhancement layer removed, HDR10 base copied |
| HDR10 / HDR10+ / HLG | Copied |
| H.264 / HEVC SDR | Copied |
| E-AC-3 (incl. Atmos), AC-3, AAC | Copied |
| TrueHD (incl. Atmos), DTS, DTS-HD MA | Apple Lossless, up to 7.1 (lossless; Atmos height objects can't be kept – no Apple device decodes TrueHD) |
| A DD+ Atmos track next to TrueHD | Picked automatically, so Atmos survives |

The info line at the top of the player shows what actually happens, e.g.
`Remux · 4K HEVC Dolby Vision 8.1 (untouched) · DD+ 5.1 Atmos (untouched)`.

## Quality

*Auto* (default) starts at original quality. If the device can't download fast enough (long stalls while playing,
not while starting), Rularr steps down: 1080p 20 Mbit/s → 1080p 12 → 720p 6, and tries one step up again after
10 minutes without problems. Lower levels are transcoded with hardware acceleration and tone-mapped to SDR.

## Subtitles

- **Text subtitles** (SRT/ASS, embedded or external) are shown by the player as a WebVTT `<track>` with the whole file
  – the most reliable way in Safari, also in iPhone fullscreen, and switching is instant. For **AirPlay** the stream
  also carries them as HLS subtitle renditions; the server marks the chosen one as forced *for the Apple TV only*.
- Your Jellyfin subtitle language (e.g. *always Swedish*) wins. If a title has no subtitles in that language, none are
  shown (except forced ones) – instead of the file's default track, which on many releases is Chinese or similar.
- **Image subtitles** (PGS/VobSub) are burned into the picture, at 1080p.
- **Preparation:** the first time an embedded subtitle is requested, Jellyfin reads the whole video file to extract it –
  minutes for large files. Rularr does this in the background for the whole library at night (01–07,
  `SUBPREP_HOURS`), and immediately for a title when someone opens it; the subtitles then appear on their own. A new background extraction only starts after 30 minutes without
  streaming, since Jellyfin can't cancel one that has begun. Progress: *Settings → Overview*.

Tip: Bazarr's *Ignore embedded PGS subtitles* makes it fetch text versions instead of relying on image subtitles.

## AirPlay

Tap AirPlay in the player (Safari). The receiver fetches the stream itself, so Rularr must be reachable from it – on
your home network that's automatic; over the internet it needs https ([https.md](https.md)). Subtitles follow along.

## Casting to TVs

*Play on TV* lists DLNA TVs (found on your network, needs host networking) and Apple TVs (through Home Assistant).
The phone becomes a remote: play/pause, seek, volume, audio and subtitle tracks, next episode. Progress is saved
to Jellyfin by the server, so it works with the phone locked.
