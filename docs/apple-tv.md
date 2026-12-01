# Apple TV app

A native tvOS app for Rularr, built for the remote: browse, search, request and play – with Apple's own player, so
Dolby Vision, Dolby Atmos and subtitles work exactly as in Apple's apps. Settings for the server and the stack stay
in the web app, where a keyboard makes sense.

## What it does

| | |
|---|---|
| **Home** | Hero banner, *Continue watching* (plays straight away), *New in the library*, a row per friend sharing with you, *Trending* |
| **Library** | Movies and series as a poster grid, your friends' shared libraries as extra tabs, sort by added/A–Z/rating/newest |
| **Search** | Your library, your friends' libraries and everything requestable – in one search |
| **Discover** | Your requests with progress; trending, popular and upcoming films and series; series by TV network and films by studio (Rularr picks the ones behind what's popular right now) and by genre – request with one click |
| **Details** | Backdrop and logo, IMDb/Rotten Tomatoes ratings, resume/from the beginning, watched, favourite, seasons and episodes, cast, similar titles |
| **People** | What an actor is in – in your library and elsewhere (requestable) |
| **Player** | AVPlayer: Dolby Vision, HDR10+, Atmos, Apple Lossless, subtitles in your language, resume, progress synced with Jellyfin, next episode automatically |

Language follows the Apple TV (English or Swedish).

## Which Apple TV?

Any Apple TV on **tvOS 26 or newer**: every Apple TV 4K (including the 1st generation from 2017) and the Apple TV HD.
tvOS 26 is the last release for the Apple TV 4K (1st generation) and the Apple TV HD, so they stay on it while newer
models move on – the app supports both.

| | Apple TV 4K (all generations) | Apple TV HD |
|---|---|---|
| Video | HEVC and H.264 up to 4K60 | H.264 up to 1080p (Rularr converts HEVC) |
| HDR | Dolby Vision 5/8, HDR10, HLG (HDR10+ as HDR10 on the 1st/2nd generation) | SDR (converted by Rularr) |
| Audio | Dolby Atmos, Apple Lossless, AAC | the same |

### Formats

Everything plays – what the Apple TV can't decode is converted on the server, and nothing more than that:

| In the file | What the Apple TV gets |
|---|---|
| H.264, HEVC (8/10-bit), HDR10, HLG, Dolby Vision 5/8 – in MP4/MOV | the file itself |
| the same in MKV, TS, AVI | the same video, repacked into HLS (no re-encoding, HDR kept) |
| AV1, VP9, MPEG-2, MPEG-4 (DivX/Xvid), VC-1, 10-bit H.264, 12-bit or 4:2:2 HEVC, interlaced | converted to H.264/HEVC |
| AAC, AC-3, E-AC-3 / Dolby Atmos, FLAC, ALAC | untouched |
| MP3 | untouched in MP4 files; Apple Lossless when repacked into HLS (Apple doesn't take MP3 there) |
| TrueHD, DTS, DTS-HD MA, PCM, Opus, Vorbis | Apple Lossless (bit-perfect, up to 7.1) |
| SRT, WebVTT, mov_text, ASS/SSA, external subtitle files | text subtitles in the stream (ASS without burning in) |
| PGS, DVD and DVB subtitles | burned into the picture when you pick them |

During playback, swipe down for **Audio** and **Subtitles**: every track in the file, also the ones that aren't in
the current stream – picking one continues where you are.

Every change is tested in two steps: `apple-tv/ci/codec-check.sh` asks a real Jellyfin, three rounds, for test files
in all these formats – each with subtitles on – and saves the streams exactly as an Apple TV gets them through Rularr.
Then the app itself plays every one of them in the tvOS simulator, two rounds each on the newest tvOS (Apple TV 4K)
and tvOS 26 (Apple TV HD): the picture and the clock must move, there must be sound, and the subtitle must be
rendered by Apple's player.

The app checks what the box decodes in hardware and asks Rularr only for that. Turn on *Settings → Video and
Audio → Match Content* on the Apple TV, and the TV switches to each film's frame rate and HDR mode.

## Signing in – no typing

1. Open the app. It finds Rularr on your home network by itself (Bonjour). Not found? Type the address once,
   e.g. `192.168.1.2:8585` or `https://media.example.com:8585`.
2. The TV shows a **6-digit code**. On your phone, open Rularr → your user menu → **Sign in on TV** → enter the code.
3. Done – the TV is signed in as you, as its own device in Jellyfin. (Prefer a password? *Use password instead*.)

This uses Jellyfin's *Quick Connect*, which is on by default (Jellyfin → Dashboard → General).

## Installing

Apple TV apps outside the App Store are installed with Xcode on a Mac:

1. Install [Xcode](https://apps.apple.com/app/xcode/id497799835) 26 or newer (needs macOS Sequoia 15.6 or newer) and XcodeGen: `brew install xcodegen`
2. ```bash
   git clone https://github.com/linusnyren/rularr.git
   cd rularr/apple-tv && xcodegen && open RularrTV.xcodeproj
   ```
3. Xcode → *Settings → Accounts*: add your Apple ID. In the project, *Signing & Capabilities*: pick your team and
   change the bundle identifier to something unique (e.g. `com.yourname.rularr`).
4. Pair the Apple TV: on the TV, *Settings → Remotes and Devices → Remote App and Devices*; in Xcode,
   *Window → Devices and Simulators* – the Apple TV shows up, click *Pair*.
5. Choose the Apple TV as destination and press ▶ Run.

With a **free Apple ID** the app works for 7 days, then you run it from Xcode again. A paid Apple Developer account
(99 USD/year) gives a year – or use TestFlight to give it to family and friends.

## Notes

- The app needs Rularr 2.3 or newer (TV sign-in and Bonjour). Bonjour needs Rularr on the host network – the
  installer sets that up on Linux; otherwise type the address.
- Streams go through Rularr exactly like in the web app, so friends' libraries, subtitles and quality work the same.
- The app talks plain http on your home network (allowed for local addresses) and https outside it.

## App Store

See [app-store.md](app-store.md) for submitting the app, and [privacy.md](privacy.md) for its privacy policy.

## Developing

The project is generated from `apple-tv/project.yml` with XcodeGen; sources are in `apple-tv/RularrTV/Sources`
(SwiftUI, tvOS 26). Every change is built and launched in the tvOS simulator by GitHub Actions
(`.github/workflows/tvos.yml`) on the newest tvOS and on tvOS 26 (1080p). A UI test drives the app with the remote against
a mock server (`apple-tv/ci/mock-server.js`: a fictional library, a friend's library and a short video with
subtitles) and uploads a screenshot of every screen as an artifact. Run the mock server locally with
`node apple-tv/ci/mock-server.js` and point the simulator at `http://127.0.0.1:8585`.
