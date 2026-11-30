# Rularr-installationen: webbguide (port 8590) eller terminal. Behöver Docker-socketen.
FROM node:22-alpine
RUN apk add --no-cache docker-cli docker-cli-compose
WORKDIR /installer
# vilken Rularr-image installationen lägger i docker-compose.yml (sätts av GitHub Actions)
ARG RULARR_IMAGE=ghcr.io/linusnyren/rularr:latest
ENV RULARR_IMAGE=${RULARR_IMAGE}
COPY installer.js ./
COPY lib ./lib
COPY web ./web
EXPOSE 8590
ENTRYPOINT ["node", "installer.js"]
CMD ["web"]
