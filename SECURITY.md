# Security

Please report vulnerabilities privately via GitHub's *Report a vulnerability* (Security tab) – not in public issues.

## Design

- Authentication is delegated to Jellyfin; Rularr never stores passwords.
- Sessions are random 192-bit IDs in an HttpOnly, SameSite=Lax cookie (Secure over https).
- Admin endpoints require a Jellyfin administrator; service API keys never reach the browser.
- Settings that could lock Rularr out of a service are read-only in the UI.
- Failed sign-ins are rate limited per IP (behind a local reverse proxy: the `X-Forwarded-For` address).
- Requests that change something are refused when the browser's `Origin` is another site (CSRF); every answer
  forbids framing by other sites and sends no `Referer`.
- First-start setup (`/api/setup`) works without sign-in only until Rularr is set up; after that only an admin.
- Video stream URLs accept the user's own Jellyfin token (needed by AirPlay/TV receivers) – only for `/jf/videos/*`
  and `/peer/<id>/jf/videos/*`.
- **Library sharing:** servers trust each other by certificate pinning (the invite carries the SHA-256
  fingerprint), every request is authenticated with a per-friend token (only hashes are stored), invites are
  single-use and expire after 7 days. A friend's people get hidden, non-admin Jellyfin users restricted to the
  shared libraries, and only an allow-list of Jellyfin paths is forwarded. `/data/fed/` contains secrets.
