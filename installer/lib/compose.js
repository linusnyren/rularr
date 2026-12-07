// Builds docker-compose.yml + .env for a complete *arr stack with Rularr.
// Folder layout per the TRaSH Guides: <media>/torrents/{movies,tv} and <media>/media/{movies,tv}
// on ONE mount (/data) so Radarr/Sonarr can hardlink instead of copying.
'use strict';

const SERVICES = {
  jellyfin: { name: 'Jellyfin', desc: 'Mediaserver – ditt bibliotek och uppspelningen', port: 8096, required: true },
  rularr: { name: 'Rularr', desc: 'Allt på ett ställe – titta, beställ, följ nedladdningar, administrera', port: 8585, required: true },
  seerr: { name: 'Seerr', desc: 'Beställ filmer och serier', port: 5055, default: true },
  radarr: { name: 'Radarr', desc: 'Hämtar filmer automatiskt', port: 7878, default: true },
  sonarr: { name: 'Sonarr', desc: 'Hämtar serier automatiskt', port: 8989, default: true },
  prowlarr: { name: 'Prowlarr', desc: 'Hanterar indexerare (sökkällor) åt Radarr och Sonarr', port: 9696, default: true },
  qbittorrent: { name: 'qBittorrent', desc: 'Nedladdningsklient', port: 8080, default: true },
  deluge: { name: 'Deluge', desc: 'Nedladdningsklient – i stället för qBittorrent', port: 8112, default: false },
  bazarr: { name: 'Bazarr', desc: 'Hämtar undertexter automatiskt', port: 6767, default: true },
  flaresolverr: { name: 'FlareSolverr', desc: 'Hjälper Prowlarr med sajter som har Cloudflare-skydd', port: 8191, default: false },
};

function defaults() {
  return {
    project: 'rularr',
    installDir: '/opt/rularr',
    mediaDir: '/srv/media',
    timezone: 'Europe/Stockholm',
    puid: 1000, pgid: 1000,
    services: Object.fromEntries(Object.entries(SERVICES).map(([k, v]) => [k, !!(v.required || v.default)])),
    username: 'admin',
    password: '',
    portOffset: 0,
    vpn: { enabled: false, provider: 'mullvad', privateKey: '', addresses: '', countries: 'Sweden' },
    indexers: { public: true, private: [] },
    friends: [],                                // invite codes (rularr1:…) for friends' libraries, joined at the end   // public indexers + private ones with the user's details
    hwaccel: { dri: false, renderGid: null },
    rularrImage: 'ghcr.io/linusnyren/rularr:latest',
  };
}

// Windows paths (C:\Users\…) are written with forward slashes – Docker Desktop understands that
const isWinPath = p => /^[A-Za-z]:[\\/]/.test(String(p || ''));
const normPath = p => (isWinPath(p) ? String(p).replace(/\\/g, '/').replace(/\/+$/, '') : String(p || '').replace(/\/+$/, '') || '/');
const isAbs = p => String(p || '').startsWith('/') || isWinPath(p);

const q = s => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function validate(a) {
  const errors = [];
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(a.project)) errors.push('Projektnamnet får bara innehålla små bokstäver, siffror, - och _');
  if (!a.installDir || !a.installDir.startsWith('/')) errors.push('installDir måste vara en absolut sökväg');
  if (!isAbs(a.mediaDir)) errors.push('Mediamappen måste vara en hel sökväg, t.ex. /srv/media eller D:\\Media');
  if (a.hostDir && !isAbs(a.hostDir)) errors.push('hostDir måste vara en absolut sökväg');
  if (!a.username || !/^[\w.-]{2,}$/.test(a.username)) errors.push('Användarnamnet måste vara minst 2 tecken (bokstäver, siffror, . - _)');
  if (!a.password || a.password.length < 8) errors.push('Lösenordet måste vara minst 8 tecken');
  if (a.vpn.enabled && (!a.vpn.privateKey || !a.vpn.addresses)) errors.push('VPN: WireGuard-nyckel och adress krävs');
  return errors;
}

// Radarr/Sonarr (.NET) can't sign in to qBittorrent with a password containing å/ä/ö etc.
// Then qBittorrent gets its own random password that the rest of the stack uses.
function qbitPassword(a) {
  if (a.qbitPassword) return a.qbitPassword;
  if (/^[\x21-\x7e]+$/.test(a.password)) return a.password;
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  return Array.from(require('node:crypto').randomBytes(20), b => chars[b % chars.length]).join('');
}

function generate(a) {
  a.qbitPassword = qbitPassword(a);
  a.mediaDir = normPath(a.mediaDir);
  if (a.hostDir) a.hostDir = normPath(a.hostDir);
  // install folder: relative (./) when the installer sees it at the same path as the computer (Linux/macOS),
  // otherwise via RULARR_HOME (Windows: C:/Users/…/rularr) so the compose file works both there and from the installer
  const home = a.hostDir && a.hostDir !== a.installDir ? '${RULARR_HOME}' : '.';
  // Windows/Docker Desktop: the services' settings (SQLite databases) in Docker volumes. On Windows
  // drives (C:\, D:\) SQLite's file locking doesn't work – that gives "database is locked" and corrupted databases.
  const vol = !!a.configVolumes;
  const cfg = (id, target) => vol ? `      - ${id}-config:${target}` : `      - ${home}/config/${id}:${target}`;
  const volumes = [];
  const useVol = id => { if (vol) volumes.push(`${id}-config`); };
  const on = id => !!a.services[id] || !!SERVICES[id].required;
  const P = id => SERVICES[id].port + Number(a.portOffset || 0);
  // one torrent client: Deluge if chosen, otherwise qBittorrent
  const useDeluge = on('deluge');
  const qbOn = on('qbittorrent') && !useDeluge;
  const vpn = a.vpn.enabled && (qbOn || useDeluge);
  const tp = 6881 + Number(a.portOffset || 0); // torrentport
  const qbHost = vpn ? 'gluetun' : 'qbittorrent';
  const delugeHost = vpn ? 'gluetun' : 'deluge';
  const L = [];
  const lsio = (id, image, extra = []) => {
    L.push(`  ${id}:`, `    image: ${image}`, '    restart: unless-stopped', '    environment:', '      PUID: ${PUID}', '      PGID: ${PGID}', '      TZ: ${TZ}', '      UMASK: "002"', ...extra);
  };

  L.push('# Created by the Rularr installer. Feel free to change it – then run `docker compose up -d`.', 'name: ' + a.project, 'services:');

  // Jellyfin (official image, runs as your user)
  L.push('  jellyfin:', '    image: jellyfin/jellyfin:latest', '    restart: unless-stopped');
  if (!vol) L.push('    user: "${PUID}:${PGID}"');   // with volumes Jellyfin runs as the image's default user (who owns the volume)
  if (a.hwaccel.dri) L.push('    devices:', '      - /dev/dri:/dev/dri', ...(a.hwaccel.renderGid != null ? ['    group_add:', `      - "${a.hwaccel.renderGid}"`] : []));
  L.push('    environment:', '      TZ: ${TZ}', '    ports:', `      - "${P('jellyfin')}:8096"`, '    volumes:', cfg('jellyfin', '/config'), vol ? '      - jellyfin-cache:/cache' : '      - '+home+'/cache/jellyfin:/cache', '      - ${MEDIA_DIR}/media:/data/media');
  useVol('jellyfin'); if (vol) volumes.push('jellyfin-cache');

  if (on('seerr')) {
    L.push('  seerr:', '    image: ghcr.io/seerr-team/seerr:latest', '    init: true', '    restart: unless-stopped', '    environment:', '      TZ: ${TZ}', '      LOG_LEVEL: info',
      '    ports:', `      - "${P('seerr')}:5055"`, '    volumes:', cfg('seerr', '/app/config'));
    useVol('seerr');
  }
  for (const id of ['radarr', 'sonarr']) {
    if (!on(id)) continue;
    lsio(id, `lscr.io/linuxserver/${id}:latest`);
    L.push('    ports:', `      - "${P(id)}:${SERVICES[id].port}"`, '    volumes:', cfg(id, '/config'), '      - ${MEDIA_DIR}:/data');
    useVol(id);
  }
  if (on('prowlarr')) { lsio('prowlarr', 'lscr.io/linuxserver/prowlarr:latest'); L.push('    ports:', `      - "${P('prowlarr')}:9696"`, '    volumes:', cfg('prowlarr', '/config')); useVol('prowlarr'); }
  // fixed hostname: otherwise Bazarr uses the container id as hostname, and an id like 297e83520417 is read as
  // a number (infinity) – then Bazarr refuses to save its settings
  if (on('bazarr')) { lsio('bazarr', 'lscr.io/linuxserver/bazarr:latest'); L.push('    hostname: bazarr','    ports:', `      - "${P('bazarr')}:6767"`, '    volumes:', cfg('bazarr', '/config'), '      - ${MEDIA_DIR}:/data'); useVol('bazarr'); }
  if (vpn) {
    L.push('  gluetun:', '    image: qmcgaw/gluetun:latest', '    restart: unless-stopped', '    cap_add: [NET_ADMIN]', '    devices:', '      - /dev/net/tun:/dev/net/tun',
      '    environment:', '      TZ: ${TZ}', `      VPN_SERVICE_PROVIDER: ${q(a.vpn.provider)}`, '      VPN_TYPE: wireguard', '      WIREGUARD_PRIVATE_KEY: ${WIREGUARD_PRIVATE_KEY}',
      `      WIREGUARD_ADDRESSES: ${q(a.vpn.addresses)}`, `      SERVER_COUNTRIES: ${q(a.vpn.countries)}`,
      '    ports:', useDeluge ? `      - "${P('deluge')}:8112"` : `      - "${P('qbittorrent')}:8080"`, `      - "${tp}:${tp}"`, `      - "${tp}:${tp}/udp"`);
  }
  if (useDeluge) {
    lsio('deluge', 'lscr.io/linuxserver/deluge:latest');
    if (vpn) L.push('    network_mode: "service:gluetun"', '    depends_on: [gluetun]');
    else L.push('    ports:', `      - "${P('deluge')}:8112"`, `      - "${tp}:${tp}"`, `      - "${tp}:${tp}/udp"`);
    L.push('    volumes:', cfg('deluge', '/config'), '      - ${MEDIA_DIR}:/data');
    useVol('deluge');
  }
  if (qbOn) {
    lsio('qbittorrent', 'lscr.io/linuxserver/qbittorrent:latest', ['      WEBUI_PORT: 8080']);
    if (vpn) L.push('    network_mode: "service:gluetun"', '    depends_on: [gluetun]');
    else L.push('    ports:', `      - "${P('qbittorrent')}:8080"`, `      - "${tp}:${tp}"`, `      - "${tp}:${tp}/udp"`);
    L.push('    volumes:', cfg('qbittorrent', '/config'), '      - ${MEDIA_DIR}:/data');
    useVol('qbittorrent');
  }
  if (on('flaresolverr')) L.push('  flaresolverr:', '    image: ghcr.io/flaresolverr/flaresolverr:latest', '    restart: unless-stopped', '    environment:', '      TZ: ${TZ}', '      LOG_LEVEL: info');

  // Rularr – finds the API keys itself in ./config (mounted read-only)
  // Linux: Rularr on the host network – needed to open the router port for library sharing (UPnP) and to find
  // TVs (DLNA); it then reaches the services on their published ports. Docker Desktop (Windows/macOS) has no real
  // host networking, so there Rularr stays on the stack's network and is told the computer's address.
  const hostNet = !!a.hostNetwork;
  const svcUrl = (id, port) => hostNet ? `http://127.0.0.1:${P(id)}` : `http://${id}:${port}`;
  L.push('  rularr:', `    image: ${a.rularrImage}`, '    restart: unless-stopped');
  if (hostNet) L.push('    network_mode: host');
  L.push('    environment:', '      TZ: ${TZ}', `      JELLYFIN_URL: ${svcUrl('jellyfin', 8096)}`);
  if (!vol) L.push('      PUID: ${PUID}', '      PGID: ${PGID}');   // same owner for Rularr's data as the rest of the stack
  if (hostNet) L.push(`      PORT: "${P('rularr')}"`);
  else if (a.hostIp) L.push(`      PUBLIC_URL: http://${a.hostIp}:${P('rularr')}`);
  // Sonarr/Radarr call Rularr when a download is imported (subtitles ready at once) – on the stack's network by name
  if (!hostNet && (on('radarr') || on('sonarr'))) L.push('      RULARR_HOOK_URL: http://rularr:8585');
  if (on('seerr')) L.push(`      SEERR_URL: ${svcUrl('seerr', 5055)}`);
  if (qbOn) L.push(`      QBIT_URL: ${hostNet ? `http://127.0.0.1:${P('qbittorrent')}` : `http://${qbHost}:8080`}`, '      QBIT_USER: ${ADMIN_USER}', '      QBIT_PASS: ${QBIT_PASSWORD}');
  if (useDeluge) L.push(`      DELUGE_URL: ${hostNet ? `http://127.0.0.1:${P('deluge')}` : `http://${delugeHost}:8112`}`, '      DELUGE_PASS: ${QBIT_PASSWORD}');
  for (const id of ['radarr', 'sonarr', 'prowlarr', 'bazarr']) if (on(id)) L.push(`      ${id.toUpperCase()}_URL: ${svcUrl(id, SERVICES[id].port)}`);
  if (!hostNet) L.push('    ports:', `      - "${P('rularr')}:8585"`);
  L.push('    volumes:', '      - '+home+'/config/rularr:/data');
  // Rularr reads the API keys from the services' settings
  if (vol) for (const v of volumes.filter(v => v.endsWith('-config'))) L.push(`      - ${v}:/arr-config/${v.replace(/-config$/, '')}:ro`);
  else L.push('      - '+home+'/config:/arr-config:ro');
  const deps = ['jellyfin', 'seerr', 'radarr', 'sonarr', 'prowlarr', 'bazarr', qbOn ? 'qbittorrent' : null, useDeluge ? 'deluge' : null].filter(x => x && on(x));
  L.push(`    depends_on: [${deps.join(', ')}]`);
  if (volumes.length) L.push('', '# the services\' settings (back up with e.g. `docker run --rm -v <volume>:/v -v .:/b alpine tar czf /b/<volume>.tgz -C /v .`)', 'volumes:', ...volumes.map(v => `  ${v}:`));

  const env = [
    '# The Rularr stack. This file contains passwords – do not share it.',
    `PUID=${a.puid}`, `PGID=${a.pgid}`, `TZ=${a.timezone}`, `MEDIA_DIR=${a.mediaDir}`, ...(home !== '.' ? [`RULARR_HOME=${a.hostDir}`] : []),
    `ADMIN_USER=${a.username}`, `ADMIN_PASSWORD=${a.password}`, `QBIT_PASSWORD=${a.qbitPassword}`,
    ...(vpn ? [`WIREGUARD_PRIVATE_KEY=${a.vpn.privateKey}`] : []),
  ].join('\n') + '\n';

  return { compose: L.join('\n') + '\n', env, qbHost, delugeHost, useDeluge, torrentPort: tp, volumes, ports: Object.fromEntries(Object.keys(SERVICES).filter(on).map(id => [id, P(id)])) };
}

module.exports = { SERVICES, defaults, validate, generate, qbitPassword, isWinPath, normPath, isAbs };
