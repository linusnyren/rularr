#!/bin/sh
# Gets and renews a Let's Encrypt certificate for Rularr (HTTP-01, no email).
# The challenge must reach this machine on port 80 (directly or via another web server) → 127.0.0.1:8089.
DOMAIN="${CERT_DOMAIN:?sätt CERT_DOMAIN till ditt domännamn}"
while true; do
  if [ -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]; then
    certbot renew --standalone --http-01-port 8089 --quiet && echo "$(date) certifikat kontrollerat"
  else
    certbot certonly --standalone --http-01-port 8089 --non-interactive --agree-tos \
      --register-unsafely-without-email -d "$DOMAIN" && echo "$(date) certifikat hämtat"
  fi
  # copy that Rularr (uid 1000) can read; Rularr reloads it automatically
  if [ -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]; then
    mkdir -p /etc/letsencrypt/rularr
    cp -L "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" /etc/letsencrypt/rularr/fullchain.pem.tmp
    cp -L "/etc/letsencrypt/live/$DOMAIN/privkey.pem" /etc/letsencrypt/rularr/privkey.pem.tmp
    chown 1000:1000 /etc/letsencrypt/rularr /etc/letsencrypt/rularr/*.tmp
    chmod 700 /etc/letsencrypt/rularr; chmod 600 /etc/letsencrypt/rularr/*.tmp
    mv /etc/letsencrypt/rularr/fullchain.pem.tmp /etc/letsencrypt/rularr/fullchain.pem
    mv /etc/letsencrypt/rularr/privkey.pem.tmp /etc/letsencrypt/rularr/privkey.pem
  fi
  sleep 43200   # 12 h
done
