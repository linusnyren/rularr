# Plugins – more of the *arr ecosystem

**Settings → Plugins** is a small marketplace: install another app from the *arr world and Rularr sets it up and
wires it to the rest of the stack. Every installed plugin gets its own tab in the menu – status, a link to its own
web UI, settings, update, restart and uninstall.

| Plugin | What it does | Set up automatically |
|---|---|---|
| **Lidarr** | Music – artists and albums, like Radarr does films | music folder, your download client (qBittorrent or Deluge), Prowlarr syncs indexers to it, a music library in Jellyfin |
| **FlareSolverr** | Gets past Cloudflare protection on indexers | proxy in Prowlarr for indexers tagged `flaresolverr` |
| **Unpackerr** | Unpacks rar downloads so Radarr/Sonarr/Lidarr can import them | addresses and keys for every *arr in the stack |
| **Recyclarr** | Keeps Radarr's and Sonarr's quality definitions in line with the TRaSH Guides, nightly | its configuration with your keys |
| **Notifiarr** | Notifications from the whole stack (Discord …) | everything except your notifiarr.com API key, which you paste in |

## How it works

Rularr needs access to Docker: mount the socket in Rularr's `docker-compose.yml`:

```yaml
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
```

This gives Rularr Docker's rights on the machine (root-level) – only do it on a server you trust Rularr on. Only
administrators can use plugins.

New containers are laid out like the stack that's already running – read from Radarr/Sonarr/Jellyfin: the same
Docker network, the config folder next to theirs (`<config>/<plugin>`), the same `/data` (hardlinks), user and time
zone. API keys are read from the services' own config files, as Rularr already does.

**Already running it yourself?** Rularr sees an app with the same name that it didn't create and never touches it:
it can still **wire it up** (e.g. FlareSolverr into Prowlarr) and **show it in the menu**.

The download client is set up exactly as Radarr/Sonarr already reach it – e.g. qBittorrent behind a VPN container
is at the host's address, not at `qbittorrent` – with the password Rularr knows. For Deluge, its Label plugin is
switched on (the *arrs sort downloads by label). If one wiring step fails the others still run, and the install log
ends with what's left to do by hand.

Uninstalling removes the container; its settings stay in the config folder.

## Testing

`tests/plugins/sandbox.sh` runs every plugin and combination (qBittorrent or Deluge, an existing container, updates,
changed settings, outside keys, uninstall) against a throwaway stack on its own Docker network – a running stack on
the same machine is not touched – and cleans up after itself.
