# Security

Please report vulnerabilities privately via GitHub's *Report a vulnerability* (Security tab) – not in public issues.

## Design

- Authentication is delegated to Jellyfin; Rularr never stores passwords.
- Sessions are random 192-bit IDs in an HttpOnly, SameSite=Lax cookie (Secure over https).
- Admin endpoints require a Jellyfin administrator; service API keys never reach the browser.
- Settings that could lock Rularr out of a service are read-only in the UI.
- Failed sign-ins are rate limited per IP.
- Video stream URLs accept the user's own Jellyfin token (needed by AirPlay/TV receivers) – only for `/jf/videos/*`.
