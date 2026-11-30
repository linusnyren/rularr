// Bygger docker-compose.yml + .env för en komplett arr-stack med Rularr.
// Mappstruktur enligt TRaSH Guides: <media>/torrents/{movies,tv} och <media>/media/{movies,tv}
// på EN montering (/data) så att Radarr/Sonarr kan hårdlänka i stället för att kopiera.
'use strict';

const SERVICES = {
  jellyfin: { name: 'Jellyfin', desc: 'Mediaserver – ditt bibliotek och uppspelningen', port: 8096, required: true },
  rularr: { name: 'Rularr', desc: 'Allt på ett ställe – titta, beställ, följ nedladdningar, administrera', port: 8585, required: true },
  seerr: { name: 'Seerr', desc: 'Beställ filmer och serier', port: 5055, default: true },
  radarr: { name: 'Radarr', desc: 'Hämtar filmer automatiskt', port: 7878, default: true },
  sonarr: { name: 'Sonarr', desc: 'Hämtar serier automatiskt', port: 8989, default: true },
  prowlarr: { name: 'Prowlarr', desc: 'Hanterar indexerare (sökkällor) åt Radarr och Sonarr', port: 9696, default: true },
  qbittorrent: { name: 'qBittorrent', desc: 'Nedladdningsklient', port: 8080, default: true },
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
    hwaccel: { dri: false, renderGid: null },
    rularrImage: 'ghcr.io/linusnyren/rularr:latest',
  };
}

const q = s => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function validate(a) {
  const errors = [];
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(a.project)) errors.push('Projektnamnet får bara innehålla små bokstäver, siffror, - och _');
  for (const k of ['installDir', 'mediaDir']) if (!a[k] || !a[k].startsWith('/')) errors.push(`${k} måste vara en absolut sökväg`);
  if (!a.username || !/^[\w.-]{2,}$/.test(a.username)) errors.push('Användarnamnet måste vara minst 2 tecken (bokstäver, siffror, . - _)');
  if (!a.password || a.password.length < 8) errors.push('Lösenordet måste vara minst 8 tecken');
  if (a.vpn.enabled && (!a.vpn.privateKey || !a.vpn.addresses)) errors.push('VPN: WireGuard-nyckel och adress krävs');
  return errors;
}

// Radarr/Sonarr (.NET) kan inte logga in i qBittorrent med lösenord som innehåller å/ä/ö m.m.
// Då får qBittorrent ett eget slumpat lösenord som resten av stacken använder.
function qbitPassword(a) {
  if (a.qbitPassword) return a.qbitPassword;
  if (/^[\x21-\x7e]+$/.test(a.password)) return a.password;
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  return Array.from(require('node:crypto').randomBytes(20), b => chars[b % chars.length]).join('');
}

function generate(a) {
  a.qbitPassword = qbitPassword(a);
  const on = id => !!a.services[id] || !!SERVICES[id].required;
  const P = id => SERVICES[id].port + Number(a.portOffset || 0);
  const vpn = a.vpn.enabled && on('qbittorrent');
  const tp = 6881 + Number(a.portOffset || 0); // torrentport
  const qbHost = vpn ? 'gluetun' : 'qbittorrent';
  const L = [];
  const lsio = (id, image, extra = []) => {
    L.push(`  ${id}:`, `    image: ${image}`, '    restart: unless-stopped', '    environment:', '      PUID: ${PUID}', '      PGID: ${PGID}', '      TZ: ${TZ}', '      UMASK: "002"', ...extra);
  };

  L.push('# Skapad av Rularr-installationen. Ändra gärna – kör sedan `docker compose up -d`.', 'name: ' + a.project, 'services:');

  // Jellyfin (officiell image, körs som din användare)
  L.push('  jellyfin:', '    image: jellyfin/jellyfin:latest', '    restart: unless-stopped', '    user: "${PUID}:${PGID}"');
  if (a.hwaccel.dri) L.push('    devices:', '      - /dev/dri:/dev/dri', ...(a.hwaccel.renderGid != null ? ['    group_add:', `      - "${a.hwaccel.renderGid}"`] : []));
  L.push('    environment:', '      TZ: ${TZ}', '    ports:', `      - "${P('jellyfin')}:8096"`, '    volumes:', '      - ./config/jellyfin:/config', '      - ./cache/jellyfin:/cache', '      - ${MEDIA_DIR}/media:/data/media');

  if (on('seerr')) {
    L.push('  seerr:', '    image: ghcr.io/seerr-team/seerr:latest', '    init: true', '    restart: unless-stopped', '    environment:', '      TZ: ${TZ}', '      LOG_LEVEL: info',
      '    ports:', `      - "${P('seerr')}:5055"`, '    volumes:', '      - ./config/seerr:/app/config');
  }
  for (const id of ['radarr', 'sonarr']) {
    if (!on(id)) continue;
    lsio(id, `lscr.io/linuxserver/${id}:latest`);
    L.push('    ports:', `      - "${P(id)}:${SERVICES[id].port}"`, '    volumes:', `      - ./config/${id}:/config`, '      - ${MEDIA_DIR}:/data');
  }
  if (on('prowlarr')) { lsio('prowlarr', 'lscr.io/linuxserver/prowlarr:latest'); L.push('    ports:', `      - "${P('prowlarr')}:9696"`, '    volumes:', '      - ./config/prowlarr:/config'); }
  if (on('bazarr')) { lsio('bazarr', 'lscr.io/linuxserver/bazarr:latest'); L.push('    ports:', `      - "${P('bazarr')}:6767"`, '    volumes:', '      - ./config/bazarr:/config', '      - ${MEDIA_DIR}:/data'); }
  if (vpn) {
    L.push('  gluetun:', '    image: qmcgaw/gluetun:latest', '    restart: unless-stopped', '    cap_add: [NET_ADMIN]', '    devices:', '      - /dev/net/tun:/dev/net/tun',
      '    environment:', '      TZ: ${TZ}', `      VPN_SERVICE_PROVIDER: ${q(a.vpn.provider)}`, '      VPN_TYPE: wireguard', '      WIREGUARD_PRIVATE_KEY: ${WIREGUARD_PRIVATE_KEY}',
      `      WIREGUARD_ADDRESSES: ${q(a.vpn.addresses)}`, `      SERVER_COUNTRIES: ${q(a.vpn.countries)}`,
      '    ports:', `      - "${P('qbittorrent')}:8080"`, `      - "${tp}:${tp}"`, `      - "${tp}:${tp}/udp"`);
  }
  if (on('qbittorrent')) {
    lsio('qbittorrent', 'lscr.io/linuxserver/qbittorrent:latest', ['      WEBUI_PORT: 8080']);
    if (vpn) L.push('    network_mode: "service:gluetun"', '    depends_on: [gluetun]');
    else L.push('    ports:', `      - "${P('qbittorrent')}:8080"`, `      - "${tp}:${tp}"`, `      - "${tp}:${tp}/udp"`);
    L.push('    volumes:', '      - ./config/qbittorrent:/config', '      - ${MEDIA_DIR}:/data');
  }
  if (on('flaresolverr')) L.push('  flaresolverr:', '    image: ghcr.io/flaresolverr/flaresolverr:latest', '    restart: unless-stopped', '    environment:', '      TZ: ${TZ}', '      LOG_LEVEL: info');

  // Rularr – hittar API-nycklarna själv i ./config (monteras läsbart)
  L.push('  rularr:', `    image: ${a.rularrImage}`, '    restart: unless-stopped', '    environment:', '      TZ: ${TZ}', '      JELLYFIN_URL: http://jellyfin:8096');
  if (on('seerr')) L.push('      SEERR_URL: http://seerr:5055');
  if (on('qbittorrent')) L.push(`      QBIT_URL: http://${qbHost}:8080`, '      QBIT_USER: ${ADMIN_USER}', '      QBIT_PASS: ${QBIT_PASSWORD}');
  for (const id of ['radarr', 'sonarr', 'prowlarr', 'bazarr']) if (on(id)) L.push(`      ${id.toUpperCase()}_URL: http://${id}:${SERVICES[id].port}`);
  L.push('    ports:', `      - "${P('rularr')}:8585"`, '    volumes:', '      - ./config/rularr:/data', '      - ./config:/arr-config:ro');
  const deps = ['jellyfin', 'seerr', 'radarr', 'sonarr', 'prowlarr', 'bazarr', 'qbittorrent'].filter(on);
  L.push(`    depends_on: [${deps.join(', ')}]`);

  const env = [
    '# Rularr-stacken. Den här filen innehåller lösenord – dela den inte.',
    `PUID=${a.puid}`, `PGID=${a.pgid}`, `TZ=${a.timezone}`, `MEDIA_DIR=${a.mediaDir}`,
    `ADMIN_USER=${a.username}`, `ADMIN_PASSWORD=${a.password}`, `QBIT_PASSWORD=${a.qbitPassword}`,
    ...(vpn ? [`WIREGUARD_PRIVATE_KEY=${a.vpn.privateKey}`] : []),
  ].join('\n') + '\n';

  return { compose: L.join('\n') + '\n', env, qbHost, torrentPort: tp, ports: Object.fromEntries(Object.keys(SERVICES).filter(on).map(id => [id, P(id)])) };
}

module.exports = { SERVICES, defaults, validate, generate, qbitPassword };
