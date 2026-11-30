# HTTPS and remote access

Rularr answers **http and https on the same port**. https switches on by itself as soon as a certificate exists in
`/data/certs/rularr/fullchain.pem` + `privkey.pem` (re-read automatically when it's renewed).

You want https when you use Rularr outside your home: passwords are encrypted, the app can work offline-first (service
worker), and **AirPlay over the internet** works – the receiving TV fetches the stream straight from Rularr.

## Option A – Let's Encrypt with certbot (included)

Needs a domain (a free DDNS name like No-IP or DuckDNS works) and port 80 forwarded to the machine.

```bash
docker compose -f docker-compose.yml -f extras/certbot/docker-compose.certbot.yml up -d
```

Set `CERT_DOMAIN` in `extras/certbot/docker-compose.certbot.yml`, and `PUBLIC_HOST` for Rularr. Forward the port you
want to use (e.g. 8585) to the machine. Rularr is then at `https://your.domain:8585`.

**Port 80 already used by something else?** Let that web server forward only the challenge path to certbot:

```nginx
location /.well-known/acme-challenge/ {
    proxy_pass http://host.docker.internal:8089;   # add extra_hosts: host.docker.internal:host-gateway
}
```

## Option B – your own reverse proxy

Caddy, Traefik, nginx proxy manager … point it at `http://rularr:8585`. Rularr needs no special headers.
Keep request/response buffering off for `/jf/videos/` (video streams).

## Exposing to the internet

- Every user signs in with their Jellyfin account; failed sign-ins are rate limited per IP.
- Video streams accept the user's Jellyfin token in the URL (needed for AirPlay/TVs, same as Jellyfin itself).
- Don't expose Jellyfin, Seerr, qBittorrent or the *arrs directly – Rularr is the only port that needs to be open.
