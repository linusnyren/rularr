# Troubleshooting

Start with the playback log – every stream request and what the player did, kept across restarts:

```bash
tail -n 200 /path/to/rularr-data/logs/playback.log     # or: docker logs rularr --tail 200
```

`[ström]` lines are requests for playlists/segments/subtitles (with status and time). `[spelare]` lines come from the
player in the browser: `waiting`, `stalled`, `STÅR STILL` (stuck), buffered ranges, active subtitle track, `AIRPLAY`.

| Problem | Likely cause / fix |
|---|---|
| Nothing happens when pressing play | Not Safari (other browsers show a message). Otherwise check `[spelare]` lines. |
| Stuck at start on very large files | Jellyfin has to read the file before streaming. Normal for 60 GB remuxes: 10–30 s. |
| Subtitles missing the first time | Embedded subtitles are being extracted (minutes for big files). Check *Settings → Overview → Subtitles prepared*. |
| Subtitles only exist as images (PGS) | They're burned in at 1080p. Enable *Ignore embedded PGS* in Bazarr to get text subtitles. |
| AirPlay stutters on 4K remuxes | The receiver's network (often Wi-Fi) can't sustain 70+ Mbit/s peaks. *Auto* steps down, or pick 1080p. |
| Radarr/Sonarr can't connect to qBittorrent | Non-ASCII characters (å/ä/ö) in the qBittorrent password – use ASCII only. |
| A service shows *ENOTFOUND* | Wrong address for your network setup – *Settings → Connections → Find services automatically*. |
| Can't reach Rularr from outside | Forward the port on your router; check `curl https://your.domain:PORT/api/health`. |
| Windows: phone/TV can't reach Rularr | Allow *Docker Desktop Backend* in Windows Defender Firewall for private networks; set the Wi-Fi/Ethernet network profile to *Private*. |
| Windows: "Docker kommer inte åt installationsmappen" | Docker Desktop → Settings → Resources → File sharing: make sure the drive is shared (WSL 2 backend shares all drives automatically). |
| Windows: script says Docker runs Windows containers | Right-click the Docker whale → *Switch to Linux containers*. |
| Windows: running a downloaded `install.ps1` is blocked | The execution policy only blocks script *files* – use the `irm … \| iex` one-liner, or run `powershell -ExecutionPolicy Bypass -File install.ps1`. |
