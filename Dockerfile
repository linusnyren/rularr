# Rularr – one place to rule them all.
# Jellyfin library and playback, Seerr, qBittorrent and administration of the whole *arr stack.
FROM node:22-alpine
# openssl: Rularr's own certificate for library sharing; su-exec: drop from root to PUID/PGID after fixing /data
RUN apk add --no-cache openssl su-exec
LABEL org.opencontainers.image.title="Rularr" \
      org.opencontainers.image.description="One place to rule them all – Jellyfin, Seerr, qBittorrent and the *arr stack in one web app" \
      org.opencontainers.image.licenses="MIT"
WORKDIR /app
ENV NODE_ENV=production PORT=8585 DATA_DIR=/data
COPY server.js cast.js config.js admin.js subprep.js subocr.js episodeprio.js arrhooks.js showcase.js ratings.js fed.js upnp.js tv.js mdns.js hls.js plugins.js ./
COPY public ./public
COPY docker-entrypoint.sh /usr/local/bin/
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
EXPOSE 8585
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" || exit 1
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server.js"]
