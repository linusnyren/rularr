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
Docker network, user and time zone, and the same media mounts (hardlinks). The common layouts all work:

- containers named `radarr` (container_name) or by compose (`rularr-radarr-1`, as Rularr's installer makes them)
- config in folders (`<config>/<plugin>`) or in named volumes (`<project>_<plugin>-config`)
- one `/data` tree, or separate folders like `/movies` + `/downloads` (Lidarr then gets the same folders plus a
  `music` folder next to them)
- Rularr on the host network (it uses the published ports) or on the stack's network (service names)

Folders are translated between containers, so Jellyfin gets the music library at the path *it* sees it. If a port
is already taken on the machine, the next free one is used. API keys come from the mounted config folders, Rularr's
settings, or the container itself.

**Already running it yourself?** Rularr sees an app with the same name that it didn't create and never touches it:
it can still **wire it up** (e.g. FlareSolverr into Prowlarr) and **show it in the menu**.

The download client is set up exactly as Radarr/Sonarr already reach it – e.g. qBittorrent behind a VPN container
is at the host's address, not at `qbittorrent` – with the password Rularr knows. For Deluge, its Label plugin is
switched on (the *arrs sort downloads by label). If one wiring step fails the others still run, and the install log
ends with what's left to do by hand.

Uninstalling removes the container; its settings stay in the config folder.

## Testing

`tests/plugins/sandbox.sh` runs about 100 checks against throwaway stacks, each on its own Docker network – a
running stack on the same machine is not touched – and cleans up after itself (about 4 minutes once images are
pulled):

- **A** a container_name stack with config folders and `/data`: every plugin, qBittorrent and Deluge, a taken port,
  two installs at once, update/reinstall without duplicates, changed settings, outside keys, a container the user
  made themselves, uninstall
- **B** the installer's layout: compose names, named volumes, Jellyfin on `/data/media`, the stack's own FlareSolverr
- **D** separate `/movies` + `/downloads`, no Prowlarr and no download client (what's left by hand is listed)
- **E** no stack at all
- **G** a real Rularr on the stack's network over HTTP (signed out, ordinary user, admin) and in a headless browser
