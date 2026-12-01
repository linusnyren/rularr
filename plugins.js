// Plugins: more of the *arr ecosystem, installed and wired by Rularr itself – a small marketplace in the admin.
// Needs the Docker socket (/var/run/docker.sock mounted into Rularr). New containers are laid out like the stack that
// is already running (its network, config folder, /data, user and time zone – read from Radarr/Sonarr/Jellyfin), so
// hardlinks, categories and API-key discovery work the same. Whatever can be set up is (root folders, download
// client, Prowlarr, Jellyfin libraries …); what can't – a key for an outside service – is asked for in the admin.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const SOCK = process.env.DOCKER_SOCK || '/var/run/docker.sock';

// ---------------- the catalog ----------------
// fields: settings the admin can change (stored, applied on install/update); needs: outside keys the user must give
const CATALOG = {
  lidarr: {
    name: 'Lidarr', category: 'Musik', icon: '🎵', image: 'lscr.io/linuxserver/lidarr:latest', port: 8686,
    desc: 'Musik: bevakar artister och album och hämtar dem som Radarr gör med filmer.',
    website: 'https://lidarr.audio', data: true, arr: { api: '/api/v1', config: 'config.xml' },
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
    website: 'https://recyclarr.dev', configPath: '/config',
  },
  notifiarr: {
    name: 'Notifiarr', category: 'Notiser', icon: '🔔', image: 'golift/notifiarr:latest', port: 5454,
    desc: 'Notiser från hela stacken till Discord m.m. Kräver ett konto och en API-nyckel från notifiarr.com.',
    website: 'https://notifiarr.com', configPath: '/config',
    needs: { apiKey: { label: 'Notifiarr API-nyckel', help: 'notifiarr.com → Profile → API Keys' } },
  },
};

// prefix/contextOverride: for tests in a separate sandbox stack (container names rt-…, the usual names as aliases)
module.exports = function createPlugins({ CFG, dataDir, arrConfigDir = '/arr-config', jfApi, svcUrl = () => '', log = console.log, prefix = '', contextOverride = null }) {
  const cname = id => prefix + id;
  const FILE = path.join(dataDir, 'plugins.json');
  let st = { installed: {} };
  try { st = { installed: {}, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* first start */ }
  const save = () => fs.writeFileSync(FILE, JSON.stringify(st, null, 1), { mode: 0o600 });
  const jobs = new Map();    // id → { running, log: [] }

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
          if (res.statusCode >= 400) return reject(Object.assign(new Error(`Docker ${res.statusCode}: ${(text.match(/"message":"([^"]+)"/) || [])[1] || text.slice(0, 200)}`), { status: res.statusCode }));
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

  // ---------------- how the existing stack is laid out ----------------
  let ctxCache = null;
  async function context() {
    if (contextOverride) return contextOverride;
    if (ctxCache && Date.now() - ctxCache.t < 60e3) return ctxCache.v;
    const list = await docker('GET', '/containers/json?all=1');
    const find = names => list.find(c => c.Names.some(n => names.includes(n.replace(/^\//, ''))));
    const ref = find(['radarr', 'sonarr', 'prowlarr', 'jellyfin', 'bazarr']);
    if (!ref) throw new Error('hittar inte stacken (Radarr/Sonarr/Jellyfin) i Docker');
    const info = await docker('GET', `/containers/${ref.Id}/json`);
    const mounts = info.Mounts || [];
    const cfgMount = mounts.find(m => m.Destination === '/config');
    const dataMount = mounts.find(m => m.Destination === '/data');
    const mediaMount = mounts.find(m => m.Destination === '/media');
    const env = Object.fromEntries((info.Config.Env || []).map(e => [e.split('=')[0], e.slice(e.indexOf('=') + 1)]));
    const nets = Object.keys((info.NetworkSettings && info.NetworkSettings.Networks) || {}).filter(n => !['host', 'none'].includes(n));
    const v = {
      network: nets[0] || info.HostConfig.NetworkMode || 'bridge',
      configRoot: cfgMount ? path.dirname(cfgMount.Source) : '',
      dataDir: dataMount ? dataMount.Source : mediaMount ? path.dirname(mediaMount.Source) : '',
      puid: env.PUID || '1000', pgid: env.PGID || '1000', tz: env.TZ || process.env.TZ || 'Europe/Stockholm',
      existing: list.map(c => c.Names[0].replace(/^\//, '')),
    };
    ctxCache = { t: Date.now(), v };
    return v;
  }

  // ---------------- status ----------------
  async function status(id) {
    try {
      const info = await docker('GET', `/containers/${cname(id)}/json`);
      return { exists: true, running: !!info.State.Running, state: info.State.Status, image: info.Config.Image, started: info.State.StartedAt, managed: (info.Config.Labels || {})['rularr.plugin'] === id };
    } catch (e) { return { exists: false, running: false, state: e.status === 404 ? 'inte installerad' : e.message }; }
  }

  // ---------------- install / update / remove ----------------
  function settingsFor(id, given = {}) {
    const p = CATALOG[id], saved = (st.installed[id] && st.installed[id].settings) || {};
    const out = {};
    for (const [k, f] of Object.entries(p.fields || {})) out[k] = given[k] ?? saved[k] ?? f.def;
    for (const k of Object.keys(p.needs || {})) out[k] = given[k] || saved[k] || '';
    return out;
  }

  async function pull(image, say) {
    say(`Hämtar ${image} …`);
    const [from, tag = 'latest'] = image.split(/:(?=[^/]+$)/);
    await docker('POST', `/images/create?fromImage=${encodeURIComponent(from)}&tag=${encodeURIComponent(tag)}`, undefined, { raw: true, timeout: 900000 });
  }

  async function containerSpec(id, ctx, settings) {
    const p = CATALOG[id];
    const env = { PUID: ctx.puid, PGID: ctx.pgid, TZ: ctx.tz, ...(p.env || {}) };
    const binds = [];
    if (!p.noConfig) binds.push(`${path.join(ctx.configRoot, id)}:${p.configPath || '/config'}`);
    if (p.data && ctx.dataDir) binds.push(`${ctx.dataDir}:/data`);
    if (id === 'unpackerr') Object.assign(env, await unpackerrEnv());
    if (id === 'notifiarr' && settings.apiKey) env.DN_API_KEY = settings.apiKey;
    if (id === 'recyclarr') env.CRON_SCHEDULE = '@daily';
    const ports = p.port ? { [`${p.port}/tcp`]: [{ HostPort: String(p.port) }] } : {};
    return {
      Image: p.image, Env: Object.entries(env).map(([k, v]) => `${k}=${v}`), Labels: { 'rularr.plugin': id }, ...(p.cmd ? { Cmd: p.cmd } : {}),
      ExposedPorts: p.port ? { [`${p.port}/tcp`]: {} } : {},
      HostConfig: { Binds: binds, PortBindings: prefix ? {} : ports, RestartPolicy: { Name: 'unless-stopped' }, NetworkMode: ctx.network },
      // reachable by its usual name in the stack's network (Prowlarr → http://lidarr:8686 …)
      NetworkingConfig: { EndpointsConfig: { [ctx.network]: { Aliases: [id] } } },
    };
  }

  async function createAndStart(id, ctx, settings, say) {
    const p = CATALOG[id];
    await pull(p.image, say);
    if (!p.noConfig && ctx.configRoot) await prepareConfig(id, ctx, settings, say);
    const old = await status(id);
    if (old.exists) {
      if (!old.managed) throw new Error(`det finns redan en container som heter ${id} (inte från Rularr) – ta bort eller döp om den först`);
      say('Ersätter den gamla containern …');
      await docker('DELETE', `/containers/${cname(id)}?force=1`);
    }
    say('Skapar och startar …');
    await docker('POST', `/containers/create?name=${cname(id)}`, await containerSpec(id, ctx, settings));
    await docker('POST', `/containers/${cname(id)}/start`, undefined, { raw: true });
  }

  // files a plugin needs before its first start (written through a helper container – the folders belong to PUID)
  async function prepareConfig(id, ctx, settings, say) {
    if (id !== 'recyclarr') return;
    say('Skriver Recyclarrs inställningar (Radarr/Sonarr med TRaSH-mallar) …');
    const k = keyOf;
    const yml = [
      '# written by Rularr – quality definitions from TRaSH Guides, synced every night',
      ...(k('radarr') ? ['radarr:', '  movies:', `    base_url: ${arrUrl('radarr')}`, `    api_key: ${k('radarr')}`, '    quality_definition:', '      type: movie'] : []),
      ...(k('sonarr') ? ['sonarr:', '  series:', `    base_url: ${arrUrl('sonarr')}`, `    api_key: ${k('sonarr')}`, '    quality_definition:', '      type: series'] : []),
      '',
    ].join('\n');
    await writeIntoConfig(path.join(ctx.configRoot, id), 'recyclarr.yml', yml, ctx);
  }
  async function writeIntoConfig(hostDir, file, content, ctx) {
    await pull('alpine:3.20', () => {});
    const c = await docker('POST', '/containers/create', {
      Image: 'alpine:3.20', Cmd: ['sh', '-c', `mkdir -p /c && printf '%s' "$CONTENT" > /c/${file} && chown -R ${ctx.puid}:${ctx.pgid} /c`],
      Env: [`CONTENT=${content}`], HostConfig: { Binds: [`${hostDir}:/c`], AutoRemove: false },
    });
    await docker('POST', `/containers/${c.Id}/start`, undefined, { raw: true });
    await docker('POST', `/containers/${c.Id}/wait`, undefined, { timeout: 60000 });
    await docker('DELETE', `/containers/${c.Id}?force=1`).catch(() => {});
  }
  async function execIn(id, cmd) {
    const e = await docker('POST', `/containers/${cname(id)}/exec`, { Cmd: cmd, AttachStdout: false, AttachStderr: false });
    await docker('POST', `/exec/${e.Id}/start`, { Detach: true }, { raw: true });
  }

  // ---------------- the stack's addresses and keys ----------------
  // inside the stack's network every service is reached by its container name
  const arrUrl = id => `http://${id}:${{ radarr: 7878, sonarr: 8989, lidarr: 8686, prowlarr: 9696 }[id]}`;
  function keyOf(id) {
    try { return (fs.readFileSync(path.join(arrConfigDir, id, 'config.xml'), 'utf8').match(/<ApiKey>([^<]+)<\/ApiKey>/) || [])[1] || ''; } catch { return ''; }
  }
  async function waitKey(id, say, ms = 180000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { const k = keyOf(id); if (k) return k; await sleep(3000); }
    throw new Error(`${id}: ingen API-nyckel (startade den?)`);
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // From Rularr's side: the address configured in Rularr, else the published port on this machine (Rularr on the host
  // network) or the container name (Rularr on the stack's network) – whichever answers
  const reach = new Map();
  async function hostUrl(id) {
    if (reach.has(id)) return reach.get(id);
    const port = { radarr: 7878, sonarr: 8989, lidarr: 8686, prowlarr: 9696 }[id];
    for (const u of [svcUrl(id), `http://127.0.0.1:${port}`, `http://${id}:${port}`].filter(Boolean)) {
      try { const r = await fetch(u.replace(/\/+$/, '') + '/ping', { signal: AbortSignal.timeout(3000) }); if (r.status < 500) { reach.set(id, u.replace(/\/+$/, '')); return reach.get(id); } } catch { /* next */ }
    }
    return `http://127.0.0.1:${port}`;
  }
  async function arr(id, apiBase, method, p, body) {
    const r = await fetch(await hostUrl(id) + apiBase + p, { method, headers: { 'X-Api-Key': keyOf(id), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    const t = await r.text();
    if (!r.ok) throw new Error(`${id} ${method} ${p}: ${r.status} ${t.slice(0, 160)}`);
    try { return t ? JSON.parse(t) : null; } catch { return t; }
  }
  async function waitUp(id, apiBase, say) {
    for (let i = 0; i < 90; i++) { try { await arr(id, apiBase, 'GET', '/system/status'); return; } catch { await sleep(2000); } }
    throw new Error(`${id} startade inte`);
  }
  async function unpackerrEnv() {
    const env = {};
    let n = 0;
    for (const id of ['sonarr', 'radarr', 'lidarr']) {
      const k = keyOf(id);
      if (!k) continue;
      // a config left behind by an uninstalled Lidarr must not make Unpackerr knock on a missing door
      if (id === 'lidarr' && !(await status('lidarr')).running) continue;
      env[`UN_${id.toUpperCase()}_0_URL`] = arrUrl(id);
      env[`UN_${id.toUpperCase()}_0_API_KEY`] = k;
      env[`UN_${id.toUpperCase()}_0_PATHS_0`] = '/data/torrents';
      n++;
    }
    if (!n) throw new Error('hittar inga nycklar till Radarr/Sonarr');
    return env;
  }
  // a freshly started container needs a moment before others can connect to it
  async function retryConnect(fn, ms = 90000) {
    const end = Date.now() + ms;
    for (;;) {
      try { return await fn(); } catch (e) {
        if (Date.now() > end || !/connect|refused|timed? ?out|unavailable|ECONN/i.test(e.message)) throw e;
        await sleep(3000);
      }
    }
  }
  const short = m => String(m).replace(/\s+/g, ' ').replace(/.*"errorMessage":\s*"([^"]+)".*/, '$1').slice(0, 200);

  // ---------------- wiring per plugin ----------------
  async function wire(id, ctx, settings, say, step) {
    if (id === 'lidarr') {
      await waitKey('lidarr', say);
      await waitUp('lidarr', '/api/v1', say);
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
      await step('Musikbibliotek i Jellyfin', () => jellyfinLibrary('Musik', 'music', folder.replace(/^\/data\/media/, '/media'), say));
    }
    if (id === 'flaresolverr') {
      if (!keyOf('prowlarr')) { say('Prowlarr saknas – lägg in FlareSolverr som proxy själv'); return; }
      await step('Prowlarr: FlareSolverr som proxy (taggen "flaresolverr")', async () => {
        const proxies = await arr('prowlarr', '/api/v1', 'GET', '/indexerProxy');
        if (proxies.some(p => p.implementation === 'FlareSolverr')) return;
        const tags = await arr('prowlarr', '/api/v1', 'GET', '/tag');
        const tag = tags.find(t => t.label === 'flaresolverr') || await arr('prowlarr', '/api/v1', 'POST', '/tag', { label: 'flaresolverr' });
        const schema = (await arr('prowlarr', '/api/v1', 'GET', '/indexerProxy/schema')).find(s => s.implementation === 'FlareSolverr');
        schema.fields.forEach(f => { if (f.name === 'host') f.value = 'http://flaresolverr:8191/'; if (f.name === 'requestTimeout') f.value = 60; });
        await retryConnect(() => arr('prowlarr', '/api/v1', 'POST', '/indexerProxy?forceSave=true', { ...schema, name: 'FlareSolverr', tags: [tag.id] }));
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
      if (template || !keyOf(src)) continue;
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
    await retryConnect(() => arr(id, apiBase, 'POST', '/downloadclient?forceSave=true', { ...s, name: impl === 'Deluge' ? 'Deluge' : 'qBittorrent', enable: true, priority: 1, removeCompletedDownloads: true, removeFailedDownloads: true }), 30000);
  }
  async function addToProwlarr(id, implementation, say) {
    if (!keyOf('prowlarr')) return say('Prowlarr saknas – hoppar över');
    const apps = await arr('prowlarr', '/api/v1', 'GET', '/applications');
    if (apps.some(a => a.implementation === implementation)) return;
    const schema = (await arr('prowlarr', '/api/v1', 'GET', '/applications/schema')).find(s => s.implementation === implementation);
    const set = { prowlarrUrl: 'http://prowlarr:9696', baseUrl: arrUrl(id), apiKey: keyOf(id) };
    schema.fields.forEach(f => { if (f.name in set) f.value = set[f.name]; });
    await retryConnect(() => arr('prowlarr', '/api/v1', 'POST', '/applications?forceSave=true', { ...schema, name: implementation, syncLevel: 'fullSync' }));
  }
  async function jellyfinLibrary(name, type, folder, say) {
    if (!jfApi) return say('Jellyfin saknas – hoppar över');
    const libs = await jfApi('GET', '/Library/VirtualFolders');
    if ((libs || []).some(l => l.CollectionType === type || (l.Locations || []).includes(folder))) return;
    await jfApi('POST', `/Library/VirtualFolders?name=${encodeURIComponent(name)}&collectionType=${type}&refreshLibrary=true&paths=${encodeURIComponent(folder)}`, { LibraryOptions: {} });
  }

  // ---------------- jobs (install takes minutes – run in the background, report progress) ----------------
  // a failed wiring step doesn't stop the others: the log ends with what is left to do by hand
  function runJob(id, what, fn) {
    if (jobs.get(id) && jobs.get(id).running) throw Object.assign(new Error('pågår redan'), { status: 409 });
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

  async function install(id, given) {
    if (!CATALOG[id]) throw Object.assign(new Error('okänt tillägg'), { status: 404 });
    if (!dockerOk()) throw Object.assign(new Error('Rularr har ingen åtkomst till Docker (/var/run/docker.sock)'), { status: 400 });
    const settings = settingsFor(id, given);
    for (const [k, n] of Object.entries(CATALOG[id].needs || {})) if (!settings[k]) throw Object.assign(new Error(`${n.label} saknas`), { status: 400 });
    return runJob(id, 'install', async (say, step) => {
      const ctx = await context();
      say(`Stacken: nätverk ${ctx.network}, inställningar i ${ctx.configRoot || '–'}, media i ${ctx.dataDir || '–'}`);
      await createAndStart(id, ctx, settings, say);
      st.installed[id] = { installedAt: Date.now(), settings };
      save();
      await wire(id, ctx, settings, say, step);
    });
  }
  async function update(id) {
    if (!st.installed[id]) throw Object.assign(new Error('inte installerat'), { status: 404 });
    if (st.installed[id].adopted) throw Object.assign(new Error('installerad utanför Rularr – uppdatera den där'), { status: 400 });
    return runJob(id, 'update', async (say, step) => { const ctx = await context(); await createAndStart(id, ctx, settingsFor(id), say); await wire(id, ctx, settingsFor(id), say, step); });
  }
  // a container the user set up themselves: wire it, show it in the menu – but never recreate or remove it
  async function wireOnly(id) {
    if (!CATALOG[id]) throw Object.assign(new Error('okänt tillägg'), { status: 404 });
    return runJob(id, 'wire', async (say, step) => { const ctx = await context(); await wire(id, ctx, settingsFor(id), say, step); });
  }
  function adopt(id, on) {
    if (on) st.installed[id] = { ...(st.installed[id] || {}), adopted: true, installedAt: Date.now(), settings: settingsFor(id) };
    else if (st.installed[id] && st.installed[id].adopted) delete st.installed[id];
    save();
    return { ok: true };
  }
  async function restart(id) { await docker('POST', `/containers/${cname(id)}/restart`, undefined, { raw: true }); return { ok: true }; }
  async function remove(id) {
    if (st.installed[id] && st.installed[id].adopted) return adopt(id, false);
    const s = await status(id);
    if (s.exists && !s.managed) throw Object.assign(new Error('containern installerades inte av Rularr'), { status: 400 });
    if (s.exists) await docker('DELETE', `/containers/${cname(id)}?force=1`);
    delete st.installed[id];
    save();
    return { ok: true, kept: 'inställningarna ligger kvar i config-mappen' };
  }

  // ---------------- admin API ----------------
  async function handle(req, res, send, readJson, sub) {
    let m;
    if (req.method === 'GET' && sub === '') {
      const ok = dockerOk();
      let ctx = null, ctxErr = '';
      if (ok) { try { ctx = await context(); } catch (e) { ctxErr = e.message; } }
      const items = await Promise.all(Object.entries(CATALOG).map(async ([id, p]) => ({
        id, name: p.name, category: p.category, icon: p.icon, desc: p.desc, website: p.website, port: p.port,
        fields: p.fields || {}, needs: p.needs || {},
        installed: !!st.installed[id], adopted: !!(st.installed[id] && st.installed[id].adopted), settings: st.installed[id] ? Object.fromEntries(Object.entries(st.installed[id].settings || {}).map(([k, v]) => [k, (p.needs || {})[k] ? (v ? '••••••' : '') : v])) : {},
        status: ok ? await status(id) : null, job: jobs.get(id) || null,
      })));
      return send(res, 200, { docker: ok, context: ctx, contextError: ctxErr, plugins: items });
    }
    if ((m = sub.match(/^\/(\w+)\/(install|update|restart|wire|adopt)$/)) && req.method === 'POST') {
      const b = await readJson(req).catch(() => ({}));
      const r = m[2] === 'install' ? await install(m[1], b.settings || {}) : m[2] === 'update' ? await update(m[1])
        : m[2] === 'wire' ? await wireOnly(m[1]) : m[2] === 'adopt' ? adopt(m[1], true) : await restart(m[1]);
      return send(res, 200, r && r.log ? { started: true } : r);
    }
    if ((m = sub.match(/^\/(\w+)\/job$/)) && req.method === 'GET') return send(res, 200, jobs.get(m[1]) || null);
    if ((m = sub.match(/^\/(\w+)$/)) && req.method === 'DELETE') return send(res, 200, await remove(m[1]));
    return send(res, 404, { error: 'okänd väg' });
  }

  return { handle, CATALOG, installed: () => Object.keys(st.installed), dockerOk };
};
