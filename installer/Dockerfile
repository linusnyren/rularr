# The Rularr installer: web wizard (port 8590) or terminal. Needs the Docker socket.
FROM node:22-alpine
RUN apk add --no-cache docker-cli docker-cli-compose
WORKDIR /installer
# which Rularr image the installer puts in docker-compose.yml (set by GitHub Actions)
ARG RULARR_IMAGE=ghcr.io/linusnyren/rularr:latest
ENV RULARR_IMAGE=${RULARR_IMAGE}
COPY installer.js ./
COPY lib ./lib
COPY web ./web
EXPOSE 8590
ENTRYPOINT ["node", "installer.js"]
CMD ["web"]
