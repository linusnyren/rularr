// Plugins: more of the *arr ecosystem, installed and wired by Rularr itself – a small marketplace in the admin.
// Needs the Docker socket (/var/run/docker.sock mounted into Rularr). New containers are laid out like the stack that
// is already running – read from Radarr/Sonarr/Jellyfin: its network, its config folders or named volumes, its media
// mounts, user and time zone – so hardlinks, categories and API-key discovery work the same. It copes with the common
// layouts: container_name stacks (radarr), compose-named ones (rularr-radarr-1), bind-mounted config folders or named
// volumes, one /data tree or separate media folders, Rularr on the host network or on the stack's network.
// Whatever can be set up is (root folders, download client, Prowlarr, Jellyfin libraries …); what can't – a key for an
// outside service – is asked for in the admin.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const SOCK = process.env.DOCKER_SOCK || '/var/run/docker.sock';
const STACK = ['radarr', 'sonarr', 'prowlarr', 'jellyfin', 'bazarr', 'seerr', 'qbittorrent', 'deluge'];
const PORTS = { radarr: 7878, sonarr: 8989, lidarr: 8686, prowlarr: 9696, jellyfin: 8096 };

// ---------------- the catalog ----------------
// fields: settings the admin can change (stored, applied on install/update); needs: outside keys the user must give
const CATALOG = {
  lidarr: {
    name: 'Lidarr', category: 'Musik', icon: '🎵', image: 'lscr.io/linuxserver/lidarr:latest', port: 8686,
    desc: 'Musik: bevakar artister och album och hämtar dem som Radarr gör med filmer.',
    website: 'https://lidarr.audio', data: true,
    fields: { musicFolder: { label: 'Musikmapp', def: '/data/media/music' } },
  },
  flaresolverr: {
    name: 'FlareSolverr', category: 'Indexerare', icon: '🛡', image: 'ghcr.io/flaresolverr/flaresolverr:latest', port: 8191,
    desc: 'Tar sig förbi Cloudflare-skydd på indexerare. Läggs in som proxy i Prowlarr (taggen "flaresolverr").',
    website: 'https://github.com/FlareSolverr/FlareSolverr', env: { LOG_LEVEL: 'info' }, noConfig: true,
  },
  unpackerr: {
    name: 'Unpackerr', category: 'Nedladdning', icon: '📦', image: 'golift/unpackerr:latest', port: null,
    desc: 'Packar upp rar-arkiv i nedladdningar så att Radarr, Sonarr och Lidarr kan importera dem.',
    website: 'https://unpackerr.zip', data: true, noConfig: true,
  },
  recyclarr: {
    name: 'Recyclarr', category: 'Kvalitet', icon: '♻', image: 'ghcr.io/recyclarr/recyclarr:7', port: null,
    desc: 'Håller Radarrs och Sonarrs kvalitetsdefinitioner i synk med TRaSH Guides – varje natt.',
    website: 'https://recyclarr.dev',
  },
  notifiarr: {
    name: 'Notifiarr', category: 'Notiser', icon: '🔔', image: 'golift/notifiarr:latest', port: 5454,
    desc: 'Notiser från hela stacken till Discord m.m. Kräver ett konto och en API-nyckel från notifiarr.com.',
    website: 'https://notifiarr.com',
    needs: { apiKey: { label: 'Notifiarr API-nyckel', help: 'notifiarr.com → Profile → API Keys' } },
  },
};

const err = (msg, status) => Object.assign(new Error(msg), { status });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const short = m => String(m).replace(/\s+/g, ' ').replace(/.*"errorMessage":\s*"([^"]+)".*/, '$1').slice(0, 200);

// prefix/contextOverride: tests run a sandbox stack whose containers are named <prefix>…; only those count as the
// stack then, and new containers get the prefix too (with the usual name as network alias)
module.exports = function createPlugins({ CFG = {}, dataDir, arrConfigDir = '/arr-config', jfApi, svcUrl = () => '', svcKey = () => '', log = console.log, prefix = '', contextOverride = null, publish = true }) {
  const cname = id => prefix + id;
  const FILE = path.join(dataDir, 'plugins.json');
  let st = { installed: {} };
  try { st = { installed: {}, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* first start */ }
  const save = () => fs.writeFileSync(FILE, JSON.stringify(st, null, 1), { mode: 0o600 });
  const jobs = new Map();    // id → { running, log: [], failed: [] }

  // ---------------- Docker Engine API over the socket ----------------
  function docker(method, p, body, { raw = false, timeout = 120000 } = {}) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const req = http.request({ socketPath: SOCK, path: '/v1.43' + p, method, timeout,
        headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': data.length } : {}) } }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 400) return reject(err(`Docker ${res.statusCode}: ${(text.match(/"message":"([^"]+)"/) || [])[1] || text.slice(0, 200)}`, res.statusCode));
          if (raw) return resolve(text);
          try { resolve(text ? JSON.parse(text) : null); } catch { resolve(text); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('Docker svarar inte')));
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  }
  const dockerOk = () => fs.existsSync(SOCK);
  async function execOut(container, cmd) {
    const e = await docker('POST', `/containers/${container}/exec`, { Cmd: cmd, AttachStdout: true, AttachStderr: true, Tty: true });
    return docker('POST', `/exec/${e.Id}/start`, { Detach: false, Tty: true }, { raw: true, timeout: 30000 });
  }

  // ---------------- which container is which service ----------------
  const cName = c => c.Names[0].replace(/^\//, '');
  // compose service name (rularr-radarr-1 → radarr), else the container name
  function svcOf(c) {
    const n = cName(c);
    if (prefix && !n.startsWith(prefix)) return null;
    const labels = c.Labels || {};
    if (labels['rularr.plugin']) return labels['rularr.plugin'];
    return labels['com.docker.compose.service'] || n.slice(prefix.length);
  }
  async function containers() { return docker('GET', '/containers/json?all=1'); }
  async function findSvc(id, list) {
    list = list || await containers();
    // prefer exactly the name we'd use ourselves, then any container that is that service
    return list.find(c => cName(c) === cname(id)) || list.find(c => svcOf(c) === id) || null;
  }

  // ---------------- how the existing stack is laid out ----------------
  let ctxCache = null;
  async function context() {
    if (contextOverride) return contextOverride;
    if (ctxCache && Date.now() - ctxCache.t < 60e3) return ctxCache.v;
    const list = await containers();
    let ref = null;
    for (const id of ['radarr', 'sonarr', 'prowlarr', 'bazarr', 'jellyfin']) { ref = await findSvc(id, list.filter(c => !(c.Labels || {})['rularr.plugin'])); if (ref) break; }
    if (!ref) throw new Error('hittar inte stacken – ingen Radarr, Sonarr, Prowlarr eller Jellyfin i Docker');
    const info = await docker('GET', `/containers/${ref.Id}/json`);
    const refSvc = svcOf(ref);
    const mounts = info.Mounts || [];
    const cfgMount = mounts.find(m => m.Destination === '/config');
    const env = Object.fromEntries((info.Config.Env || []).map(e => [e.split('=')[0], e.slice(e.indexOf('=') + 1)]));
    const nets = Object.keys((info.NetworkSettings && info.NetworkSettings.Networks) || {}).filter(n => !['host', 'none', 'bridge'].includes(n));
    let config;
    if (cfgMount && cfgMount.Type === 'volume') {
      const name = cfgMount.Name;
      const volPrefix = name.endsWith(`${refSvc}-config`) ? name.slice(0, -`${refSvc}-config`.length) : name.endsWith(refSvc) ? name.slice(0, -refSvc.length) : `${(info.Config.Labels || {})['com.docker.compose.project'] || 'rularr'}_`;
      config = { kind: 'volume', volPrefix, volSuffix: name.endsWith('-config') ? '-config' : '' };
    } else if (cfgMount) config = { kind: 'bind', root: path.dirname(cfgMount.Source) };
    else config = { kind: 'volume', volPrefix: 'rularr_', volSuffix: '-config' };
    // the media: one /data tree (TRaSH layout), else whatever the reference container has besides /config
    const dataMounts = mounts.filter(m => m.Destination !== '/config' && m.Type === 'bind' && !/\.sock$|^\/(dev|etc|proc|sys)\b/.test(m.Destination)).map(m => ({ src: m.Source, dst: m.Destination }));
    const data = dataMounts.find(m => m.dst === '/data');
    const v = {
      network: nets[0] || (info.HostConfig.NetworkMode === 'host' ? 'host' : 'bridge'),
      config, configRoot: config.kind === 'bind' ? config.root : '',
      dataDir: data ? data.src : '', mounts: data ? [data] : dataMounts,
      puid: env.PUID || (info.Config.User || '').split(':')[0] || '1000',
      pgid: env.PGID || (info.Config.User || '').split(':')[1] || env.PUID || '1000',
      tz: env.TZ || process.env.TZ || 'Europe/Stockholm',
      ref: cName(ref),
    };
    ctxCache = { t: Date.now(), v };
    return v;
  }
  // where a plugin keeps its settings: a folder next to the others, or a named volume like the others
  function configSource(id, ctx) {
    const c = ctx.config || { kind: 'bind', root: ctx.configRoot };
    return c.kind === 'volume' ? `${c.volPrefix}${id}${c.volSuffix}` : path.join(c.root, id);
  }
  // music folder default: inside /data when the stack has it, else a "music" folder next to the first media folder
  function dataBinds(id, ctx, settings) {
    const binds = ctx.mounts.map(m => `${m.src}:${m.dst}`);
    if (id === 'lidarr' && !ctx.dataDir) {
      const folder = settings.musicFolder;
      if (!ctx.mounts.some(m => folder === m.dst || folder.startsWith(m.dst + '/'))) {
        const base = ctx.mounts[0] ? path.dirname(ctx.mounts[0].src) : '';
        if (base) binds.push(`${path.join(base, 'music')}:${folder}`);
      }
    }
    return binds;
  }
  function defaults(id, ctx) {
    if (id === 'lidarr' && ctx && !ctx.dataDir) return { musicFolder: '/music' };
    return {};
  }

  // ---------------- status ----------------
  async function status(id, list) {
    const c = await findSvc(id, list).catch(() => null);
    if (!c) return { exists: false, running: false, state: 'inte installerad' };
    const pub = (c.Ports || []).find(p => p.PublicPort && (!CATALOG[id] || !CATALOG[id].port || p.PrivatePort === CATALOG[id].port));
    return { exists: true, name: cName(c), running: c.State === 'running', state: c.State, image: c.Image, started: c.Created ? new Date(c.Created * 1000).toISOString() : '', managed: (c.Labels || {})['rularr.plugin'] === id, hostPort: pub ? pub.PublicPort : null };
  }

  // ---------------- install / update / remove ----------------
  function settingsFor(id, given = {}, ctx = null) {
    const p = CATALOG[id], saved = (st.installed[id] && st.installed[id].settings) || {}, def = defaults(id, ctx);
    const out = {};
    for (const [k, f] of Object.entries(p.fields || {})) out[k] = (given[k] !== undefined && given[k] !== '' ? given[k] : undefined) ?? saved[k] ?? def[k] ?? f.def;
    for (const k of Object.keys(p.needs || {})) out[k] = given[k] || saved[k] || '';
    // folders go into a shell command and a Docker bind ("src:dst") – a plain absolute path only
    for (const k of Object.keys(p.fields || {})) {
      if (/folder$/i.test(k) && out[k] != null && (!/^\/[\p{L}\p{N} ._\/-]*$/u.test(String(out[k])) || /(^|\/)\.\.(\/|$)/.test(String(out[k])))) throw err(`Ogiltig mapp: ${String(out[k]).slice(0, 80)}`, 400);
    }
    return out;
  }

  async function pull(image, say) {
    say(`Hämtar ${image} …`);
    const [from, tag = 'latest'] = image.split(/:(?=[^/]+$)/);
    await docker('POST', `/images/create?fromImage=${encodeURIComponent(from)}&tag=${encodeURIComponent(tag)}`, undefined, { raw: true, timeout: 900000 });
  }

  async function containerSpec(id, ctx, settings, hostPort) {
    const p = CATALOG[id];
    const env = { PUID: ctx.puid, PGID: ctx.pgid, TZ: ctx.tz, ...(p.env || {}) };
    const binds = [];
    if (!p.noConfig) binds.push(`${configSource(id, ctx)}:/config`);
    if (p.data) binds.push(...dataBinds(id, ctx, settings));
    if (id === 'unpackerr') Object.assign(env, await unpackerrEnv(ctx));
    if (id === 'notifiarr' && settings.apiKey) env.DN_API_KEY = settings.apiKey;
    if (id === 'recyclarr') env.CRON_SCHEDULE = '@daily';
    const hostNet = ctx.network === 'host';
    return {
      Image: p.image, Env: Object.entries(env).map(([k, v]) => `${k}=${v}`), Labels: { 'rularr.plugin': id }, ...(p.cmd ? { Cmd: p.cmd } : {}),
      ExposedPorts: p.port ? { [`${p.port}/tcp`]: {} } : {},
      HostConfig: {
        Binds: binds, RestartPolicy: { Name: 'unless-stopped' }, NetworkMode: ctx.network,
        PortBindings: p.port && hostPort && !hostNet ? { [`${p.port}/tcp`]: [{ HostPort: String(hostPort) }] } : {},
      },
      // reachable by its usual name in the stack's network (Prowlarr → http://lidarr:8686 …)
      ...(hostNet ? {} : { NetworkingConfig: { EndpointsConfig: { [ctx.network]: { Aliases: [id] } } } }),
    };
  }

  async function createAndStart(id, ctx, settings, say) {
    const p = CATALOG[id];
    await pull(p.image, say);
    const old = await status(id);
    if (old.exists && !old.managed) throw new Error(`det finns redan en ${p.name}-container (${old.name}) som inte är från Rularr – Rularr rör den inte; använd "Koppla ihop" i stället`);
    if (!p.noConfig) await prepareConfig(id, ctx, settings, say);
    if (old.exists) { say('Ersätter den gamla containern …'); await docker('DELETE', `/containers/${old.name}?force=1`); }
    say('Skapar och startar …');
    // the usual port, or the next free one when something else on the machine already has it
    let port = publish && p.port ? (st.installed[id] && st.installed[id].hostPort) || p.port : null;
    for (let i = 0; ; i++) {
      await docker('POST', `/containers/create?name=${cname(id)}`, await containerSpec(id, ctx, settings, port));
      try { await docker('POST', `/containers/${cname(id)}/start`, undefined, { raw: true }); break; } catch (e) {
        await docker('DELETE', `/containers/${cname(id)}?force=1`).catch(() => {});
        if (!port || i >= 20 || !/port is already allocated|address already in use|bind for/i.test(e.message)) throw e;
        say(`Port ${port} är upptagen – provar ${port + 1}`);
        port++;
      }
    }
    if (port && port !== p.port) say(`${p.name} nås på port ${port}`);
    return port;
  }

  // files a plugin needs before its first start (written through a helper container – the folders belong to PUID)
  async function prepareConfig(id, ctx, settings, say) {
    if (id !== 'recyclarr') return;
    say('Skriver Recyclarrs inställningar (Radarr/Sonarr med TRaSH-mallar) …');
    const kr = await key('radarr'), ks = await key('sonarr');
    if (!kr && !ks) throw new Error('hittar ingen nyckel till Radarr eller Sonarr');
    const yml = [
      '# written by Rularr – quality definitions from TRaSH Guides, synced every night',
      ...(kr ? ['radarr:', '  movies:', `    base_url: ${arrUrl('radarr')}`, `    api_key: ${kr}`, '    quality_definition:', '      type: movie'] : []),
      ...(ks ? ['sonarr:', '  series:', `    base_url: ${arrUrl('sonarr')}`, `    api_key: ${ks}`, '    quality_definition:', '      type: series'] : []),
      '',
    ].join('\n');
    await writeIntoConfig(configSource(id, ctx), 'recyclarr.yml', yml, ctx);
  }
  async function writeIntoConfig(src, file, content, ctx) {
    await pull('alpine:3.20', () => {});
    const c = await docker('POST', '/containers/create', {
      Image: 'alpine:3.20', Cmd: ['sh', '-c', `mkdir -p /c && printf '%s' "$CONTENT" > /c/${file} && chown -R ${ctx.puid}:${ctx.pgid} /c`],
      Env: [`CONTENT=${content}`], HostConfig: { Binds: [`${src}:/c`] },
    });
    await docker('POST', `/containers/${c.Id}/start`, undefined, { raw: true });
    await docker('POST', `/containers/${c.Id}/wait`, undefined, { timeout: 60000 });
    await docker('DELETE', `/containers/${c.Id}?force=1`).catch(() => {});
  }
  async function execIn(id, cmd) {
    const c = await findSvc(id);
    const e = await docker('POST', `/containers/${cName(c)}/exec`, { Cmd: cmd, AttachStdout: false, AttachStderr: false });
    await docker('POST', `/exec/${e.Id}/start`, { Detach: true }, { raw: true });
  }

  // ---------------- the stack's addresses and keys ----------------
  // inside the stack's network every service is reached by its service name
  const arrUrl = id => `http://${id}:${PORTS[id]}`;
  // API key: the mounted config folders (as Rularr already reads them), Rularr's own settings, else straight from the
  // container (a new plugin's config volume isn't mounted into Rularr)
  const keys = new Map();
  async function key(id) {
    if (keys.has(id)) return keys.get(id);
    let k = '';
    try { k = (fs.readFileSync(path.join(arrConfigDir, id, 'config.xml'), 'utf8').match(/<ApiKey>([^<]+)<\/ApiKey>/) || [])[1] || ''; } catch { /* not mounted */ }
    if (!k && !prefix) k = svcKey(id) || '';
    if (!k && dockerOk()) {
      const c = await findSvc(id).catch(() => null);
      if (c && c.State === 'running') { try { k = ((await execOut(cName(c), ['cat', '/config/config.xml'])).match(/<ApiKey>([^<]+)<\/ApiKey>/) || [])[1] || ''; } catch { /* no exec */ } }
    }
    if (k) keys.set(id, k);
    return k;
  }
  async function waitKey(id, ms = 180000) {
    const end = Date.now() + ms;
    keys.delete(id);
    while (Date.now() < end) { const k = await key(id); if (k) return k; await sleep(3000); }
    throw new Error(`${id}: ingen API-nyckel (startade den?)`);
  }
  // From Rularr's side: the address configured in Rularr, the container's published port on this machine (Rularr on
  // the host network) or its service name (Rularr on the stack's network) – whichever answers as that service
  const reach = new Map();
  async function hostUrl(id) {
    if (reach.has(id)) return reach.get(id);
    const c = await findSvc(id).catch(() => null);
    const pub = c && (c.Ports || []).find(p => p.PublicPort && p.PrivatePort === PORTS[id]);
    const cands = [prefix ? '' : svcUrl(id), pub ? `http://127.0.0.1:${pub.PublicPort}` : '', `http://${id}:${PORTS[id]}`, prefix ? '' : `http://127.0.0.1:${PORTS[id]}`].filter(Boolean);
    for (const u of cands) {
      try {
        const r = await fetch(u.replace(/\/+$/, '') + '/ping', { signal: AbortSignal.timeout(3000) });
        if (r.ok && /ok/i.test(await r.text())) { reach.set(id, u.replace(/\/+$/, '')); return reach.get(id); }
      } catch { /* next */ }
    }
    throw new Error(`${id} svarar inte (provade ${cands.join(', ')})`);
  }
  // saving a client/proxy/app makes the *arr test the connection first – that can take a while (FlareSolverr starts a
  // browser), so writes get more time than reads
  async function arr(id, apiBase, method, p, body) {
    const r = await fetch(await hostUrl(id) + apiBase + p, { method, headers: { 'X-Api-Key': await key(id), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(method === 'GET' ? 30000 : 150000) });
    const t = await r.text();
    if (!r.ok) throw new Error(`${id} ${method} ${p}: ${r.status} ${t.slice(0, 160)}`);
    try { return t ? JSON.parse(t) : null; } catch { return t; }
  }
  async function waitUp(id, apiBase) {
    reach.delete(id);
    let last;
    for (let i = 0; i < 90; i++) { try { await arr(id, apiBase, 'GET', '/system/status'); return; } catch (e) { last = e; reach.delete(id); await sleep(2000); } }
    throw new Error(`${id} startade inte: ${last && last.message}`);
  }
  async function unpackerrEnv() {
    const env = {};
    let n = 0;
    const list = await containers();
    for (const id of ['sonarr', 'radarr', 'lidarr']) {
      // only services that run – a config left behind by an uninstalled Lidarr must not send Unpackerr to a missing door
      const c = await findSvc(id, list);
      if (!c || c.State !== 'running') continue;
      const k = await key(id);
      if (!k) continue;
      env[`UN_${id.toUpperCase()}_0_URL`] = arrUrl(id);
      env[`UN_${id.toUpperCase()}_0_API_KEY`] = k;
      env[`UN_${id.toUpperCase()}_0_PATHS_0`] = await downloadsPath(id).catch(() => '/data/torrents');
      n++;
    }
    if (!n) throw new Error('hittar inga nycklar till Radarr/Sonarr');
    return env;
  }
  // where the download client puts finished downloads, as the *arr sees them (from its remote path mappings / client)
  async function downloadsPath(id) {
    const ctx = await context();
    if (ctx.dataDir) return '/data/torrents';
    const dl = ctx.mounts.find(m => /download|torrent/i.test(m.dst));
    return dl ? dl.dst : ctx.mounts[0] ? ctx.mounts[0].dst : '/downloads';
  }
  // A freshly started container needs a moment before others can connect to it: retry while the *arr says it can't
  // connect – but never after our own request timed out (it may have been saved anyway), and check `exists` first
  async function retryConnect(fn, ms = 90000, exists = async () => false) {
    const end = Date.now() + ms;
    for (let i = 0; ; i++) {
      if (i && await exists()) return;
      try { return await fn(); } catch (e) {
        if (e.name === 'TimeoutError' || e.name === 'AbortError' || Date.now() > end || !/: 400 [\s\S]*(connect|refused|unavailable|resolve)/i.test(e.message)) throw e;
        await sleep(3000);
      }
    }
  }

  // ---------------- wiring per plugin ----------------
  async function wire(id, ctx, settings, say, step) {
    if (id === 'lidarr') {
      await waitKey('lidarr');
      await waitUp('lidarr', '/api/v1');
      const folder = settings.musicFolder || '/data/media/music';
      await step(`Musikmapp ${folder}`, async () => {
        await execIn('lidarr', ['sh', '-c', `mkdir -p '${folder}' && chown ${ctx.puid}:${ctx.pgid} '${folder}'`]).catch(() => {});
        await sleep(1500);
        const roots = await arr('lidarr', '/api/v1', 'GET', '/rootfolder');
        if (roots.some(r => r.path === folder)) return;
        const qp = (await arr('lidarr', '/api/v1', 'GET', '/qualityprofile'))[0];
        const mp = (await arr('lidarr', '/api/v1', 'GET', '/metadataprofile'))[0];
        await arr('lidarr', '/api/v1', 'POST', '/rootfolder', { name: 'Musik', path: folder, defaultQualityProfileId: qp && qp.id, defaultMetadataProfileId: mp && mp.id, defaultMonitorOption: 'all', defaultNewItemMonitorOption: 'all' });
      });
      await step('Nedladdningsklient', () => addDownloadClient('lidarr', '/api/v1', 'musicCategory', say));
      await step('Prowlarr synkar indexerare till Lidarr', () => addToProwlarr('lidarr', 'Lidarr', say));
      await step('Musikbibliotek i Jellyfin', () => jellyfinLibrary('Musik', 'music', 'lidarr', folder, say));
    }
    if (id === 'flaresolverr') {
      if (!(await key('prowlarr'))) { say('Prowlarr saknas – lägg in FlareSolverr som proxy själv'); return; }
      await step('Prowlarr: FlareSolverr som proxy (taggen "flaresolverr")', async () => {
        const proxies = await arr('prowlarr', '/api/v1', 'GET', '/indexerProxy');
        if (proxies.some(p => p.implementation === 'FlareSolverr')) return say('Finns redan i Prowlarr');
        const tags = await arr('prowlarr', '/api/v1', 'GET', '/tag');
        const tag = tags.find(t => t.label === 'flaresolverr') || await arr('prowlarr', '/api/v1', 'POST', '/tag', { label: 'flaresolverr' });
        const schema = (await arr('prowlarr', '/api/v1', 'GET', '/indexerProxy/schema')).find(s => s.implementation === 'FlareSolverr');
        schema.fields.forEach(f => { if (f.name === 'host') f.value = 'http://flaresolverr:8191/'; if (f.name === 'requestTimeout') f.value = 60; });
        await retryConnect(() => arr('prowlarr', '/api/v1', 'POST', '/indexerProxy?forceSave=true', { ...schema, name: 'FlareSolverr', tags: [tag.id] }), 90000,
          async () => (await arr('prowlarr', '/api/v1', 'GET', '/indexerProxy')).some(p => p.implementation === 'FlareSolverr'));
      });
    }
  }

  // Deluge: Radarr/Sonarr/Lidarr sort downloads by label, which needs Deluge's Label plugin
  async function delugeLabelPlugin() {
    const J = CFG.deluge.replace(/\/+$/, '') + '/json';
    let cookie = '';
    const rpc = async (method, params = []) => {
      const r = await fetch(J, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ method, params, id: 1 }), signal: AbortSignal.timeout(15000) });
      const c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0];
      const j = await r.json(); if (j.error) throw new Error(`Deluge ${method}: ${j.error.message}`); return j.result;
    };
    if (!(await rpc('auth.login', [CFG.delugePass || 'deluge']))) throw new Error('Deluge nekade lösenordet');
    for (let i = 0; i < 10 && !(await rpc('web.connected')); i++) {
      const hosts = await rpc('web.get_hosts');
      if (hosts && hosts[0]) await rpc('web.connect', [hosts[0][0]]).catch(() => {});
      await sleep(1000);
    }
    await rpc('core.enable_plugin', ['Label']);
  }
  // The download client exactly as Radarr/Sonarr already reach it (qBittorrent behind a VPN container is not at
  // "qbittorrent"), with the password Rularr knows (the *arrs only show it masked). Rularr's own settings otherwise.
  async function addDownloadClient(id, apiBase, catField, say) {
    const clients = await arr(id, apiBase, 'GET', '/downloadclient');
    if (clients.some(c => ['QBittorrent', 'Deluge'].includes(c.implementation))) return say('Nedladdningsklienten finns redan');
    const want = CFG.qbit ? 'QBittorrent' : CFG.deluge ? 'Deluge' : '';
    let template = null;
    for (const src of ['radarr', 'sonarr']) {
      if (template || !(await key(src))) continue;
      try { template = (await arr(src, '/api/v3', 'GET', '/downloadclient')).find(c => c.enable && (!want || c.implementation === want) && ['QBittorrent', 'Deluge'].includes(c.implementation)); } catch { /* not reachable */ }
      if (template) template.from = src;
    }
    const impl = template ? template.implementation : want;
    if (!impl) throw new Error('ingen qBittorrent eller Deluge hittad – lägg in nedladdningsklienten själv');
    const s = (await arr(id, apiBase, 'GET', '/downloadclient/schema')).find(x => x.implementation === impl);
    const set = {};
    if (template) {
      for (const f of template.fields) if (['host', 'port', 'useSsl', 'urlBase', 'username'].includes(f.name)) set[f.name] = f.value;
    } else {
      const u = new URL(impl === 'Deluge' ? CFG.deluge : CFG.qbit);
      const local = ['127.0.0.1', 'localhost'].includes(u.hostname);
      Object.assign(set, { host: local ? (impl === 'Deluge' ? 'deluge' : 'qbittorrent') : u.hostname, port: Number(u.port) || (impl === 'Deluge' ? 8112 : 8080) });
      if (impl === 'QBittorrent') set.username = CFG.qbitUser || '';
    }
    set.password = impl === 'Deluge' ? (CFG.delugePass || 'deluge') : (CFG.qbitPass || '');
    set[catField] = id;
    if (impl === 'Deluge' && CFG.deluge) await delugeLabelPlugin().catch(e => say(`Deluge: ${e.message}`));
    say(`Nedladdningsklient: ${impl} på ${set.host}:${set.port}${template ? ` (som i ${template.from === 'radarr' ? 'Radarr' : 'Sonarr'})` : ''}`);
    s.fields.forEach(f => { if (f.name in set) f.value = set[f.name]; });
    await retryConnect(() => arr(id, apiBase, 'POST', '/downloadclient?forceSave=true', { ...s, name: impl === 'Deluge' ? 'Deluge' : 'qBittorrent', enable: true, priority: 1, removeCompletedDownloads: true, removeFailedDownloads: true }), 30000,
      async () => (await arr(id, apiBase, 'GET', '/downloadclient')).some(c => c.implementation === impl));
  }
  async function addToProwlarr(id, implementation, say) {
    if (!(await key('prowlarr'))) return say('Prowlarr saknas – hoppar över');
    const apps = await arr('prowlarr', '/api/v1', 'GET', '/applications');
    if (apps.some(a => a.implementation === implementation)) return say('Finns redan i Prowlarr');
    const schema = (await arr('prowlarr', '/api/v1', 'GET', '/applications/schema')).find(s => s.implementation === implementation);
    const set = { prowlarrUrl: 'http://prowlarr:9696', baseUrl: arrUrl(id), apiKey: await key(id) };
    schema.fields.forEach(f => { if (f.name in set) f.value = set[f.name]; });
    await retryConnect(() => arr('prowlarr', '/api/v1', 'POST', '/applications?forceSave=true', { ...schema, name: implementation, syncLevel: 'fullSync' }), 90000,
      async () => (await arr('prowlarr', '/api/v1', 'GET', '/applications')).some(a => a.implementation === implementation));
  }
  // The folder as Jellyfin sees it: plugin path → host path (the plugin's mounts) → Jellyfin path (Jellyfin's mounts)
  async function jellyfinPath(pluginId, folder) {
    const list = await containers();
    const pc = await findSvc(pluginId, list), jc = await findSvc('jellyfin', list);
    if (!pc || !jc) return null;
    const pi = await docker('GET', `/containers/${pc.Id}/json`), ji = await docker('GET', `/containers/${jc.Id}/json`);
    const under = (p, base) => p === base || p.startsWith(base.replace(/\/+$/, '') + '/');
    const pm = (pi.Mounts || []).filter(m => under(folder, m.Destination)).sort((a, b) => b.Destination.length - a.Destination.length)[0];
    if (!pm) return null;
    const host = path.join(pm.Source, path.relative(pm.Destination, folder));
    const jm = (ji.Mounts || []).filter(m => m.Type === 'bind' && under(host, m.Source)).sort((a, b) => b.Source.length - a.Source.length)[0];
    return jm ? path.join(jm.Destination, path.relative(jm.Source, host)) : null;
  }
  async function jellyfinLibrary(name, type, pluginId, folder, say) {
    if (!jfApi) return say('Jellyfin saknas – hoppar över');
    const jfFolder = await jellyfinPath(pluginId, folder);
    if (!jfFolder) throw new Error(`Jellyfin har inte tillgång till ${folder} – lägg till mappen i Jellyfin själv`);
    const libs = await jfApi('GET', '/Library/VirtualFolders');
    if ((libs || []).some(l => (l.Locations || []).includes(jfFolder))) return say('Biblioteket finns redan');
    say(`Jellyfin: biblioteket ${name} (${jfFolder})`);
    const taken = (libs || []).some(l => l.Name === name);
    await jfApi('POST', `/Library/VirtualFolders?name=${encodeURIComponent(taken ? `${name} (Lidarr)` : name)}&collectionType=${type}&refreshLibrary=true&paths=${encodeURIComponent(jfFolder)}`, { LibraryOptions: {} });
  }

  // ---------------- jobs (install takes minutes – run in the background, report progress) ----------------
  // a failed wiring step doesn't stop the others: the log ends with what is left to do by hand
  function runJob(id, what, fn) {
    if (jobs.get(id) && jobs.get(id).running) throw err('pågår redan', 409);
    const job = { running: true, what, log: [], started: Date.now(), ok: null, failed: [] };
    jobs.set(id, job);
    const say = m => { job.log.push(`${new Date().toISOString().slice(11, 19)} ${m}`); log(`plugins: ${id}: ${m}`); };
    const step = async (name, f) => {
      say(`${name} …`);
      try { await f(); } catch (e) { job.failed.push(name); say(`✗ ${name}: ${short(e.message)}`); }
    };
    fn(say, step).then(() => {
      job.ok = !job.failed.length;
      say(job.ok ? 'Klart ✓' : `Installerat, men gör detta för hand: ${job.failed.join('; ')}`);
    }, e => { job.ok = false; say(`Fel: ${short(e.message)}`); }).finally(() => { job.running = false; });
    return job;
  }
  const known = id => { if (!CATALOG[id]) throw err('okänt tillägg', 404); };
  const needDocker = () => { if (!dockerOk()) throw err('Rularr har ingen åtkomst till Docker (/var/run/docker.sock)', 400); };

  async function install(id, given) {
    known(id); needDocker();
    const pre = settingsFor(id, given);
    for (const [k, n] of Object.entries(CATALOG[id].needs || {})) if (!pre[k]) throw err(`${n.label} saknas`, 400);
    return runJob(id, 'install', async (say, step) => {
      const ctx = await context();
      const settings = settingsFor(id, given, ctx);
      say(`Stacken: nätverk ${ctx.network}, inställningar ${ctx.config.kind === 'volume' ? 'i Docker-volymer' : `i ${ctx.configRoot}`}, media ${ctx.mounts.map(m => `${m.src} → ${m.dst}`).join(', ') || '–'}`);
      const hostPort = await createAndStart(id, ctx, settings, say);
      st.installed[id] = { installedAt: Date.now(), settings, hostPort };
      save();
      await wire(id, ctx, settings, say, step);
    });
  }
  async function update(id) {
    known(id); needDocker();
    if (!st.installed[id]) {
      // Rularr's own container, but Rularr's data was reset: take it back
      if (!(await status(id)).managed) throw err('inte installerat', 404);
      st.installed[id] = { installedAt: Date.now(), settings: settingsFor(id) }; save();
    }
    if (st.installed[id].adopted) throw err('installerad utanför Rularr – uppdatera den där', 400);
    return runJob(id, 'update', async (say, step) => {
      const ctx = await context();
      const hostPort = await createAndStart(id, ctx, settingsFor(id, {}, ctx), say);
      st.installed[id].hostPort = hostPort; save();
      await wire(id, ctx, settingsFor(id, {}, ctx), say, step);
    });
  }
  // a container the user set up themselves: wire it, show it in the menu – but never recreate or remove it
  async function wireOnly(id) {
    known(id); needDocker();
    return runJob(id, 'wire', async (say, step) => { const ctx = await context(); await wire(id, ctx, settingsFor(id, {}, ctx), say, step); });
  }
  async function adopt(id, on) {
    known(id);
    if (on) {
      const s = await status(id);
      if (!s.exists) throw err('det finns ingen sådan container att visa', 404);
      st.installed[id] = { ...(st.installed[id] || {}), adopted: true, installedAt: Date.now(), settings: settingsFor(id) };
    } else if (st.installed[id] && st.installed[id].adopted) delete st.installed[id];
    save();
    return { ok: true };
  }
  async function restart(id) {
    known(id); needDocker();
    const s = await status(id);
    if (!s.exists) throw err('containern finns inte', 404);
    await docker('POST', `/containers/${s.name}/restart`, undefined, { raw: true });
    return { ok: true };
  }
  async function remove(id) {
    known(id);
    if (st.installed[id] && st.installed[id].adopted) return adopt(id, false);
    const s = dockerOk() ? await status(id) : { exists: false };
    if (s.exists && !s.managed) throw err('containern installerades inte av Rularr', 400);
    if (s.exists) await docker('DELETE', `/containers/${s.name}?force=1`);
    delete st.installed[id];
    save();
    return { ok: true, kept: 'inställningarna ligger kvar' };
  }

  // ---------------- admin API ----------------
  async function handle(req, res, send, readJson, sub) {
    let m;
    if (req.method === 'GET' && sub === '') {
      const ok = dockerOk();
      let ctx = null, ctxErr = '', list = null;
      if (ok) {
        try { list = await containers(); ctx = await context(); } catch (e) { ctxErr = e.message; }
      }
      const items = await Promise.all(Object.entries(CATALOG).map(async ([id, p]) => { const s = list ? await status(id, list) : null; return {
        id, name: p.name, category: p.category, icon: p.icon, desc: p.desc, website: p.website, port: p.port,
        fields: p.fields || {}, needs: p.needs || {}, defaults: defaults(id, ctx),
        // a container with Rularr's label counts as installed even if Rularr's own record is gone
        installed: !!st.installed[id] || !!(s && s.managed), adopted: !!(st.installed[id] && st.installed[id].adopted),
        settings: st.installed[id] ? Object.fromEntries(Object.entries(st.installed[id].settings || {}).map(([k, v]) => [k, (p.needs || {})[k] ? (v ? '••••••' : '') : v])) : {},
        status: s, job: jobs.get(id) || null,
      }; }));
      return send(res, 200, { docker: ok, context: ctx && { network: ctx.network, config: ctx.config.kind === 'volume' ? 'Docker-volymer' : ctx.configRoot, media: ctx.mounts.map(x => x.src).join(', ') }, contextError: ctxErr, plugins: items });
    }
    if ((m = sub.match(/^\/(\w+)\/(install|update|restart|wire|adopt)$/)) && req.method === 'POST') {
      const b = await readJson(req).catch(() => ({}));
      const r = m[2] === 'install' ? await install(m[1], (b && b.settings) || {}) : m[2] === 'update' ? await update(m[1])
        : m[2] === 'wire' ? await wireOnly(m[1]) : m[2] === 'adopt' ? await adopt(m[1], true) : await restart(m[1]);
      return send(res, 200, r && r.log ? { started: true } : r);
    }
    if ((m = sub.match(/^\/(\w+)\/job$/)) && req.method === 'GET') { known(m[1]); return send(res, 200, jobs.get(m[1]) || null); }
    if ((m = sub.match(/^\/(\w+)$/)) && req.method === 'DELETE') return send(res, 200, await remove(m[1]));
    return send(res, 404, { error: 'okänd väg' });
  }

  return { handle, CATALOG, installed: () => Object.keys(st.installed), dockerOk };
};
