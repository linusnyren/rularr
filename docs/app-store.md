# Publishing the Apple TV app on the App Store

A checklist for submitting `apple-tv/` to App Review, and what has already been done in the project for it.

## Already in the project

| Requirement | How |
|---|---|
| Privacy manifest | `RularrTV/Resources/PrivacyInfo.xcprivacy` – no tracking, no collected data; UserDefaults (reason CA92.1) |
| Export compliance | `ITSAppUsesNonExemptEncryption = NO` – only standard HTTPS, so App Store Connect skips the question |
| Local network | `NSLocalNetworkUsageDescription` + `NSBonjourServices` – the system asks before Bonjour discovery |
| Works without a phone | Sign in with a code approved on the phone, **or** username and password |
| Older hardware | tvOS 26+, which still covers the Apple TV HD and every Apple TV 4K (1st generation from 2017 onwards). The player asks the server only for what the box decodes in hardware (Apple TV HD: H.264 up to 1080p, SDR) |
| Remote / focus | Everything is reachable with the Siri Remote; Menu goes back and exits from the top level as tvOS expects |
| No private API | Only SwiftUI, AVKit, Network and Security |
| Stays signed in | The session is kept in the Keychain (tvOS may purge cached files) |
| Offline | If the server can't be reached the app says so and offers *Try again* instead of signing out |
| Tested on every change | GitHub Actions runs a UI test on the newest tvOS (Apple TV 4K) and on tvOS 26 (1080p Apple TV), the last tvOS of the Apple TV 4K 1st generation |

## Before you submit

1. **Your own bundle id and team.** Change `PRODUCT_BUNDLE_IDENTIFIER` in `apple-tv/project.yml` (e.g.
   `com.yourname.rularr`) and set your team in Xcode → *Signing & Capabilities*. Bump `CURRENT_PROJECT_VERSION` for
   every upload.
2. **A demo server for the reviewer** (guideline 2.1 – the reviewer must be able to use the app). The mock server
   used by the UI tests is made for this: a fictional library with generated artwork and a short self-made video,
   so there is no copyrighted content anywhere. Run it somewhere reachable over HTTPS:
   ```bash
   node apple-tv/ci/mock-server.js 8585      # behind any HTTPS reverse proxy, e.g. Caddy: demo.example.com { reverse_proxy :8585 }
   ```
   It approves the TV sign-in code by itself after a few seconds, so the reviewer doesn't need a phone.
3. **Screenshots** (1920×1080 or 3840×2160): use the CI artifact *apple-tv-screenshots-latest*. They show the
   fictional demo library. Don't use screenshots with real movie posters or stills, which App Review can reject as
   third-party content (guideline 5.2).
4. **Privacy policy URL**: link to [privacy.md](privacy.md) on GitHub (or a copy on your own site).
5. **Age rating**: the app plays whatever is on the user's own server, so answer the questionnaire for
   unrestricted media (most media-server players are rated 17+).
6. **Category**: Entertainment.

## App Review notes (paste and adapt)

> Rularr is a player for the user's own media server (Rularr, open source: https://github.com/linusnyren/rularr).
> It plays only media the user owns and hosts at home; it doesn't provide, sell or link to any content.
>
> Demo server: enter `https://demo.example.com` on the first screen ("Type an address"). A sign-in code appears and
> is approved automatically after a few seconds. Alternatively choose "Use password instead": user `demo`,
> password `demo`.
>
> Arbitrary loads (NSAllowsArbitraryLoads): users connect to their own server at an address they type, often plain
> http on the home network or their own domain. The app never loads anything else.
>
> Local network: used only to find the user's Rularr server on the home network (Bonjour, _rularr._tcp).

## Things to keep in mind

- **Guideline 5.2.3 (piracy).** Present the app as a player for the user's own media. App Review also looks at the
  support and marketing URLs, so point those at a page about the Apple TV app (e.g. [apple-tv.md](apple-tv.md)),
  not at download or indexer setup.
- **Guideline 4.2 (minimum functionality).** Rularr needs a server. The demo server above is what makes the app
  reviewable. Keep it online until the review is done, and ideally for future updates too.
- **Networks and studios in Discover** come from the user's own server (worked out from what's popular), nothing is
  built into the app, and they're shown by name only – no logos. The names are factual metadata (TMDb);
  logos are trademarked artwork, which App Review checks under guideline 5.2.1. Keep it that way, and don't put network
  names or logos in the App Store screenshots or description.
- **Requests (Seerr).** Requesting a title only sends a wish to the user's own server; the app shows *Requested* and
  nothing else. Keep the wording neutral (no "download" or "torrent" in the app's UI or App Store text).
- **TestFlight** first: upload, add yourself as an internal tester, check on a real Apple TV, then submit.
