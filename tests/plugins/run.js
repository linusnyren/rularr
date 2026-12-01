// Plugin scenarios against sandbox stacks – started by tests/plugins/sandbox.sh, one scenario per run (SCEN=A|B|D|E).
//   A  container_name stack, bind-mounted config folders, one /data tree (like a hand-made TRaSH setup)
//   B  compose-named stack (rtb-radarr-1), named config volumes, Jellyfin sees /data/media – like Rularr's installer
//   D  separate /movies + /downloads mounts, no Prowlarr, no download client anywhere
//   E  no stack at all
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const createPlugins = require('/app/plugins.js');
const SCEN = process.env.SCEN;
const W = process.env.W;
const QBPASS = process.env.QBPASS || '';
const ARR = '/arr-config';
const PREFIX = { A: 'rt-', B: 'rtb-', D: 'rtd-', E: 'rte-' }[SCEN];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push([name, !!ok]); console.log(`${ok ? '✓' : '✗'} ${SCEN} ${name}${extra ? ' – ' + String(extra).slice(0, 300) : ''}`); };

// ---- Docker ----
function docker(method, p, body, raw) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({ socketPath: '/var/run/docker.sock', path: '/v1.43' + p, method, headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': data.length } : {}) } }, res => {
      let t = ''; res.on('data', c => t += c); res.on('end', () => { if (res.statusCode >= 400) return reject(new Error(`${res.statusCode} ${t.slice(0, 200)}`)); if (raw) return resolve(t); try { resolve(t ? JSON.parse(t) : null); } catch { resolve(t); } });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}
const inspect = n => docker('GET', `/containers/${n}/json`).catch(() => null);
async function execOut(name, cmd) {
  const e = await docker('POST', `/containers/${name}/exec`, { Cmd: cmd, AttachStdout: true, AttachStderr: true, Tty: true });
  return docker('POST', `/exec/${e.Id}/start`, { Detach: false, Tty: true }, true);
}
async function svcName(id) {   // the sandbox container that is service <id>
  const list = await docker('GET', '/containers/json?all=1');
  const c = list.find(c => c.Names[0] === `/${PREFIX}${id}`) || list.find(c => c.Names[0].startsWith(`/${PREFIX}`) && (c.Labels || {})['com.docker.compose.service'] === id);
  return c && c.Names[0].slice(1);
}

// ---- arr (keys from the mounted config, else from the container) ----
const PORT = { radarr: 7878, sonarr: 8989, prowlarr: 9696, lidarr: 8686 };
async function key(id) {
  try { return fs.readFileSync(`${ARR}/${id}/config.xml`, 'utf8').match(/<ApiKey>([^<]+)/)[1]; } catch {}
  const n = await svcName(id); return n ? ((await execOut(n, ['cat', '/config/config.xml'])).match(/<ApiKey>([^<]+)/) || [])[1] : '';
}
async function arr(id, api, p, method = 'GET', body) {
  const r = await fetch(`http://${id}:${PORT[id]}${api}${p}`, { method, headers: { 'X-Api-Key': await key(id), 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const t = await r.text(); if (!r.ok) throw new Error(`${id} ${p} ${r.status} ${t.slice(0, 150)}`); return t ? JSON.parse(t) : null;
}
async function arrTest(id, api, client, pass) {
  const r = await fetch(`http://${id}:${PORT[id]}${api}/downloadclient/test`, { method: 'POST', headers: { 'X-Api-Key': await key(id), 'Content-Type': 'application/json' }, body: JSON.stringify({ ...client, fields: client.fields.map(f => f.name === 'password' ? { ...f, value: pass } : f) }) });
  return r.ok ? '' : (await r.text()).slice(0, 200) || String(r.status);
}
async function radarrClient(impl, set) {
  for (const c of await arr('radarr', '/api/v3', '/downloadclient')) await arr('radarr', '/api/v3', `/downloadclient/${c.id}`, 'DELETE');
  if (!impl) return;
  const s = (await arr('radarr', '/api/v3', '/downloadclient/schema')).find(s => s.implementation === impl);
  s.fields.forEach(f => { if (f.name in set) f.value = set[f.name]; });
  await arr('radarr', '/api/v3', '/downloadclient', 'POST', { ...s, name: impl, enable: true, priority: 1 });
}

// ---- Jellyfin ----
let jfToken = '';
const JF = 'http://jellyfin:8096';
const auth = () => `MediaBrowser Client="ptest", Device="ptest", DeviceId="ptest", Version="1"${jfToken ? `, Token="${jfToken}"` : ''}`;
async function jfApi(method, p, body) {
  const r = await fetch(JF + p, { method, headers: { Authorization: auth(), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); if (!r.ok) throw new Error(`Jellyfin ${p}: ${r.status} ${t.slice(0, 120)}`); try { return t ? JSON.parse(t) : null; } catch { return t; }
}
async function jellyfinSetup() {
  for (let i = 0; i < 90; i++) { const r = await fetch(JF + '/Startup/Configuration', { headers: { Authorization: auth() } }).catch(() => null); if (r && r.status !== 503) break; await sleep(2000); }
  const pub = await (await fetch(JF + '/System/Info/Public')).json();
  if (!pub.StartupWizardCompleted) {
    await jfApi('POST', '/Startup/Configuration', { UICulture: 'en-US', MetadataCountryCode: 'SE', PreferredMetadataLanguage: 'sv' });
    await jfApi('GET', '/Startup/User');
    await jfApi('POST', '/Startup/User', { Name: 'ptest', Password: 'ptest' });
    await jfApi('POST', '/Startup/Complete');
  }
  jfToken = (await jfApi('POST', '/Users/AuthenticateByName', { Username: 'ptest', Pw: 'ptest' })).AccessToken;
  // a non-admin too, for the HTTP test
  const users = await jfApi('GET', '/Users');
  if (!users.some(u => u.Name === 'vanlig')) { const u = await jfApi('POST', '/Users/New', { Name: 'vanlig', Password: 'vanlig' }); await jfApi('POST', `/Users/${u.Id}/Password`, { NewPw: 'vanlig' }).catch(() => {}); }
  fs.writeFileSync('/out/jftoken', jfToken);
}

// ---- the engine under test ----
function engine(CFG, dir) {
  fs.mkdirSync(dir, { recursive: true });
  return createPlugins({ CFG, dataDir: dir, arrConfigDir: ARR, jfApi, log: () => {}, prefix: PREFIX });
}
async function call(P, method, sub, body) {
  const out = {};
  const send = (res, code, b) => { res.code = code; res.body = b; };
  try { await P.handle({ method }, out, send, async () => body || {}, sub); } catch (e) { out.code = e.status || 500; out.body = { error: e.message }; }
  return out;
}
async function job(P, id) { for (;;) { const r = await call(P, 'GET', `/${id}/job`); if (!r.body || !r.body.running) return r.body; await sleep(2000); } }
async function list(P) { return (await call(P, 'GET', '')).body; }
async function plugin(P, id) { return (await list(P)).plugins.find(p => p.id === id); }
async function runOp(P, id, op, body) {
  const r = await call(P, 'POST', `/${id}/${op}`, body);
  if (r.code !== 200) return { ok: false, log: [`HTTP ${r.code}: ${r.body && r.body.error}`] };
  return job(P, id);
}
const tail = (j, n = 3) => (j && j.log || []).slice(-n).join(' | ');
const env = c => (c && c.Config.Env) || [];

// ======================================================================
async function scenarioA() {
  await jellyfinSetup();
  await radarrClient('QBittorrent', { host: 'qbittorrent', port: 8080, username: 'admin', password: QBPASS, movieCategory: 'radarr' });
  const PQ = engine({ qbit: 'http://127.0.0.1:8080', qbitUser: 'admin', qbitPass: QBPASS }, '/tmp/sa-q');
  const L = await list(PQ);
  check('stacken hittas', L.context && L.context.network === 'rpt' && L.context.config === `${W}/config` && L.context.media === `${W}/data`, JSON.stringify(L.context) + L.contextError);
  check('befintlig FlareSolverr i en annan stack räknas inte', !L.plugins.find(p => p.id === 'flaresolverr').status.exists);

  // a port that's taken on the machine
  await docker('POST', '/containers/create?name=rt-blocker', { Image: 'alpine:3.20', Cmd: ['sleep', '900'], ExposedPorts: { '80/tcp': {} }, HostConfig: { PortBindings: { '80/tcp': [{ HostPort: '8686' }] } } }).catch(() => {});
  const blockerUp = await docker('POST', '/containers/rt-blocker/start', undefined, true).then(() => true, () => false);

  // two installs at once → the second is refused
  const r1 = await call(PQ, 'POST', '/lidarr/install', {});
  const r2 = await call(PQ, 'POST', '/lidarr/install', {});
  check('samtidig installation vägras (409)', r1.code === 200 && r2.code === 409, `${r1.code}/${r2.code}`);
  let j = await job(PQ, 'lidarr');
  check('Lidarr installeras (qBittorrent)', j && j.ok, tail(j));
  let p = await plugin(PQ, 'lidarr');
  check('upptagen port 8686 → nästa lediga', !blockerUp || (p.status.hostPort && p.status.hostPort !== 8686), `port ${p.status.hostPort}, ${tail(j, 20).match(/Port \d+[^|]*/) || ''}`);
  await docker('DELETE', '/containers/rt-blocker?force=1').catch(() => {});
  const roots = await arr('lidarr', '/api/v1', '/rootfolder');
  check('musikmapp /data/media/music', roots.some(r => r.path === '/data/media/music'));
  let dcs = await arr('lidarr', '/api/v1', '/downloadclient');
  check('qBittorrent kopierad från Radarr', dcs.length === 1 && dcs[0].implementation === 'QBittorrent' && dcs[0].fields.find(f => f.name === 'host').value === 'qbittorrent');
  check('Lidarr når qBittorrent', !(await arrTest('lidarr', '/api/v1', dcs[0], QBPASS)));
  check('kategori lidarr', dcs[0].fields.find(f => f.name === 'musicCategory').value === 'lidarr');
  check('Prowlarr synkar till Lidarr', (await arr('prowlarr', '/api/v1', '/applications')).some(a => a.implementation === 'Lidarr'));
  let libs = await jfApi('GET', '/Library/VirtualFolders');
  check('Jellyfin: /media/music', libs.some(l => l.CollectionType === 'music' && l.Locations.includes('/media/music')), libs.map(l => l.Locations).join(','));
  const li = await inspect('rt-lidarr');
  check('container: nätverk, alias, etikett, /data, PUID/TZ', li.HostConfig.NetworkMode === 'rpt' && li.NetworkSettings.Networks.rpt.Aliases.includes('lidarr') && li.Config.Labels['rularr.plugin'] === 'lidarr' && li.HostConfig.Binds.includes(`${W}/data:/data`) && ['PUID=1000', 'TZ=Europe/Stockholm'].every(e => env(li).includes(e)), li.HostConfig.Binds.join(' '));
  j = await runOp(PQ, 'lidarr', 'update');
  check('uppdatera: behåller porten', j.ok && (await plugin(PQ, 'lidarr')).status.hostPort === p.status.hostPort, tail(j));
  check('uppdatera: inga dubbletter', (await arr('lidarr', '/api/v1', '/downloadclient')).length === 1 && (await arr('prowlarr', '/api/v1', '/applications')).filter(a => a.implementation === 'Lidarr').length === 1 && (await jfApi('GET', '/Library/VirtualFolders')).filter(l => l.CollectionType === 'music').length === 1);
  j = await runOp(PQ, 'lidarr', 'install', { settings: { musicFolder: '/data/media/musik2' } });
  check('ändrad musikmapp', j.ok && (await arr('lidarr', '/api/v1', '/rootfolder')).some(r => r.path === '/data/media/musik2') && (await plugin(PQ, 'lidarr')).settings.musicFolder === '/data/media/musik2', tail(j));
  libs = await jfApi('GET', '/Library/VirtualFolders');
  check('andra musikmappen blir eget bibliotek', libs.some(l => l.Locations.includes('/media/musik2')), libs.map(l => `${l.Name}:${l.Locations}`).join(','));
  let r = await call(PQ, 'DELETE', '/lidarr');
  check('avinstallera: container borta, config kvar', r.code === 200 && !(await inspect('rt-lidarr')) && fs.existsSync(`${ARR}/lidarr/config.xml`));

  // Deluge, fresh Lidarr, nothing in Radarr → Rularr's own settings
  fs.rmSync(`${ARR}/lidarr`, { recursive: true, force: true });
  for (const a of await arr('prowlarr', '/api/v1', '/applications')) if (a.implementation === 'Lidarr') await arr('prowlarr', '/api/v1', `/applications/${a.id}`, 'DELETE');
  await radarrClient(null);
  const PD = engine({ deluge: 'http://deluge:8112', delugePass: 'deluge' }, '/tmp/sa-d');
  j = await runOp(PD, 'lidarr', 'install', {});
  check('Lidarr installeras (Deluge)', j.ok, tail(j));
  dcs = await arr('lidarr', '/api/v1', '/downloadclient');
  check('Deluge från Rularrs inställningar', dcs.length === 1 && dcs[0].implementation === 'Deluge' && dcs[0].fields.find(f => f.name === 'host').value === 'deluge');
  check('Lidarr når Deluge', !(await arrTest('lidarr', '/api/v1', dcs[0], 'deluge')));
  check('biblioteket fanns redan – ingen dubblett', (await jfApi('GET', '/Library/VirtualFolders')).filter(l => l.Locations.includes('/media/music')).length === 1, tail(j, 8));
  await call(PD, 'DELETE', '/lidarr');

  // FlareSolverr: the real one (another stack) has 8191 on this machine
  const PF = engine({}, '/tmp/sa-f');
  j = await runOp(PF, 'flaresolverr', 'install', {});
  p = await plugin(PF, 'flaresolverr');
  check('FlareSolverr installeras', j.ok, tail(j));
  check('FlareSolverr: port', p.status.hostPort, `port ${p.status.hostPort}`);
  let px = await arr('prowlarr', '/api/v1', '/indexerProxy');
  const tg = (await arr('prowlarr', '/api/v1', '/tag')).find(t => t.label === 'flaresolverr');
  check('Prowlarr: proxy + tagg', px.length === 1 && tg && px[0].tags.includes(tg.id));
  const pt = await fetch('http://prowlarr:9696/api/v1/indexerProxy/test', { method: 'POST', headers: { 'X-Api-Key': await key('prowlarr'), 'Content-Type': 'application/json' }, body: JSON.stringify(px[0]) });
  check('Prowlarr når FlareSolverr', pt.ok);
  j = await runOp(PF, 'flaresolverr', 'update');
  check('uppdatera: ingen dubblett', j.ok && (await arr('prowlarr', '/api/v1', '/indexerProxy')).length === 1);
  await call(PF, 'DELETE', '/flaresolverr');

  // a container the user made themselves
  await docker('POST', '/containers/create?name=rt-unpackerr', { Image: 'alpine:3.20', Cmd: ['sleep', '600'], HostConfig: { NetworkMode: 'rpt' } });
  await docker('POST', '/containers/rt-unpackerr/start', undefined, true);
  const PE = engine({}, '/tmp/sa-e');
  p = await plugin(PE, 'unpackerr');
  check('egen container: finns, inte Rularrs', p.status.exists && !p.status.managed && !p.installed);
  j = await runOp(PE, 'unpackerr', 'install', {});
  check('egen container: installation vägras', j.ok === false && /inte är från Rularr/.test(tail(j)), tail(j));
  check('egen container: orörd', (await inspect('rt-unpackerr')).State.Running && !(await inspect('rt-unpackerr')).Config.Labels['rularr.plugin']);
  r = await call(PE, 'POST', '/unpackerr/adopt');
  check('visa i menyn', r.code === 200 && (await plugin(PE, 'unpackerr')).adopted);
  r = await call(PE, 'POST', '/unpackerr/restart');
  check('starta om egen container', r.code === 200);
  r = await call(PE, 'POST', '/unpackerr/update');
  check('uppdatera egen vägras', r.code === 400);
  r = await call(PE, 'DELETE', '/unpackerr');
  check('ta bort från menyn – containern lever', r.code === 200 && !(await plugin(PE, 'unpackerr')).installed && (await inspect('rt-unpackerr')).State.Running);
  await docker('DELETE', '/containers/rt-unpackerr?force=1');
  r = await call(PE, 'POST', '/lidarr/adopt');
  check('visa i menyn utan container → 404', r.code === 404);

  j = await runOp(PE, 'unpackerr', 'install', {});
  const ue = env(await inspect('rt-unpackerr'));
  check('Unpackerr: Radarr+Sonarr, inte borttagna Lidarr', j.ok && ue.includes(`UN_RADARR_0_API_KEY=${await key('radarr')}`) && ue.includes('UN_SONARR_0_URL=http://sonarr:8989') && !ue.some(e => e.startsWith('UN_LIDARR')) && ue.includes('UN_RADARR_0_PATHS_0=/data/torrents'), tail(j));
  await sleep(6000);
  const ul = String(await docker('GET', '/containers/rt-unpackerr/logs?stdout=1&stderr=1&tail=60', undefined, true));
  check('Unpackerr når Radarr/Sonarr', !/\[ERROR\]|unauthori|refused/i.test(ul), ul.split('\n').filter(l => /error/i.test(l)).slice(0, 2).join(' / '));
  await call(PE, 'DELETE', '/unpackerr');

  j = await runOp(PE, 'recyclarr', 'install', {});
  check('Recyclarr installeras', j.ok, tail(j));
  check('recyclarr.yml med nycklar, ägd av PUID', fs.readFileSync(`${ARR}/recyclarr/recyclarr.yml`, 'utf8').includes(await key('sonarr')) && fs.statSync(`${ARR}/recyclarr/recyclarr.yml`).uid === 1000);
  await sleep(4000);
  const sync = (await execOut('rt-recyclarr', ['recyclarr', 'sync'])).replace(/\x1b\[[0-9;]*m/g, '');
  check('recyclarr sync', !/\b(ERR|error|exception)\b/i.test(sync) && /Completed/i.test(sync), sync.split('\n').filter(Boolean).slice(-2).join(' / '));
  await call(PE, 'DELETE', '/recyclarr');

  r = await call(PE, 'POST', '/notifiarr/install', {});
  check('Notifiarr utan nyckel → 400', r.code === 400);
  j = await runOp(PE, 'notifiarr', 'install', { settings: { apiKey: 'test-0000-key' } });
  check('Notifiarr med nyckel', j.ok && env(await inspect('rt-notifiarr')).includes('DN_API_KEY=test-0000-key'), tail(j));
  check('nyckeln döljs', (await plugin(PE, 'notifiarr')).settings.apiKey === '••••••');
  j = await runOp(PE, 'notifiarr', 'install', { settings: {} });
  check('nyckeln behålls', j.ok && env(await inspect('rt-notifiarr')).includes('DN_API_KEY=test-0000-key'));
  await call(PE, 'DELETE', '/notifiarr');

  r = await call(PE, 'POST', '/finnsinte/install', {});
  const r3 = await call(PE, 'POST', '/finnsinte/adopt');
  const r4 = await call(PE, 'GET', '/finnsinte/job');
  check('okänt tillägg → 404 överallt', r.code === 404 && r3.code === 404 && r4.code === 404, `${r.code}/${r3.code}/${r4.code}`);
  check('plugins.json 0600', (fs.statSync('/tmp/sa-e/plugins.json').mode & 0o077) === 0);
}

// ======================================================================
async function scenarioB() {
  await jellyfinSetup();
  await radarrClient('QBittorrent', { host: 'qbittorrent', port: 8080, username: 'admin', password: QBPASS, movieCategory: 'radarr' });
  const P = engine({ qbit: 'http://qbittorrent:8080', qbitUser: 'admin', qbitPass: QBPASS }, '/tmp/sb');
  const L = await list(P);
  check('stacken hittas (compose-namn, volymer)', L.context && L.context.network === 'rtb_default' && L.context.config === 'Docker-volymer' && L.context.media === `${W}/b/data`, JSON.stringify(L.context) + L.contextError);
  const f = L.plugins.find(p => p.id === 'flaresolverr');
  check('stackens FlareSolverr (rtb-flaresolverr-1) känns igen', f.status.exists && !f.status.managed && f.status.name === 'rtb-flaresolverr-1', JSON.stringify(f.status));
  let j = await runOp(P, 'flaresolverr', 'install', {});
  check('ingen dubblett-FlareSolverr', j.ok === false && !(await inspect('rtb-flaresolverr')), tail(j));
  j = await runOp(P, 'flaresolverr', 'wire');
  check('stackens FlareSolverr kopplas in i Prowlarr', j.ok && (await arr('prowlarr', '/api/v1', '/indexerProxy')).length === 1, tail(j));

  j = await runOp(P, 'lidarr', 'install', {});
  check('Lidarr installeras', j.ok, tail(j, 12));
  const li = await inspect('rtb-lidarr');
  check('Lidarr i volymen rtb_lidarr-config', li && li.HostConfig.Binds.includes('rtb_lidarr-config:/config') && li.HostConfig.Binds.includes(`${W}/b/data:/data`), li && li.HostConfig.Binds.join(' '));
  check('Lidarrs nyckel lästs ur containern', !!(await key('lidarr')) && !fs.existsSync(`${ARR}/lidarr`));
  check('Prowlarr synkar till Lidarr', (await arr('prowlarr', '/api/v1', '/applications')).some(a => a.implementation === 'Lidarr'));
  const dcs = await arr('lidarr', '/api/v1', '/downloadclient');
  check('qBittorrent kopierad från Radarr', dcs.length === 1 && !(await arrTest('lidarr', '/api/v1', dcs[0], QBPASS)));
  const libs = await jfApi('GET', '/Library/VirtualFolders');
  check('Jellyfin: /data/media/music (installerarens upplägg)', libs.some(l => l.CollectionType === 'music' && l.Locations.includes('/data/media/music')), libs.map(l => l.Locations).join(','));

  j = await runOp(P, 'recyclarr', 'install', {});
  check('Recyclarr i volym', j.ok && (await inspect('rtb-recyclarr')).HostConfig.Binds.includes('rtb_recyclarr-config:/config'), tail(j));
  await sleep(4000);
  const sync = (await execOut('rtb-recyclarr', ['recyclarr', 'sync'])).replace(/\x1b\[[0-9;]*m/g, '');
  check('recyclarr sync (volym)', /Completed/i.test(sync) && !/\b(ERR|error)\b/.test(sync), sync.split('\n').filter(Boolean).slice(-2).join(' / '));
  j = await runOp(P, 'unpackerr', 'install', {});
  const ue = env(await inspect('rtb-unpackerr'));
  check('Unpackerr med Radarr, Sonarr och Lidarr', j.ok && ['RADARR', 'SONARR', 'LIDARR'].every(s => ue.some(e => e.startsWith(`UN_${s}_0_API_KEY=`) && e.split('=')[1])), ue.filter(e => e.startsWith('UN_')).map(e => e.split('=')[0]).join(','));
  // leave Lidarr installed for the HTTP test; the rest goes
  await call(P, 'DELETE', '/recyclarr'); await call(P, 'DELETE', '/unpackerr');
}

// ======================================================================
async function scenarioD() {
  await jellyfinSetup();
  const P = engine({}, '/tmp/sd');
  const L = await list(P);
  check('stack utan /data hittas', L.context && L.context.media.includes(`${W}/d/movies`) && L.context.media.includes(`${W}/d/downloads`), JSON.stringify(L.context) + L.contextError);
  const lp = L.plugins.find(p => p.id === 'lidarr');
  check('musikmapp föreslås som /music', lp.defaults.musicFolder === '/music', JSON.stringify(lp.defaults));
  const j = await runOp(P, 'lidarr', 'install', {});
  const li = await inspect('rtd-lidarr');
  check('Lidarr får samma mappar som Radarr + musik', li && ['/movies', '/downloads', '/music'].every(d => li.HostConfig.Binds.some(b => b.endsWith(':' + d))), li && li.HostConfig.Binds.join(' '));
  check('rotmapp /music', (await arr('lidarr', '/api/v1', '/rootfolder')).some(r => r.path === '/music'));
  check('installerat men med saker att göra för hand', j.ok === false && /gör detta för hand/.test(tail(j, 1)) && /Nedladdningsklient/.test(tail(j, 1)), tail(j, 1));
  check('Prowlarr saknas → hoppas över utan fel', !/Prowlarr synkar[^|]*;/.test(tail(j, 1)) && j.log.some(l => /Prowlarr saknas/.test(l)));
  const libs = await jfApi('GET', '/Library/VirtualFolders');
  check('Jellyfin: musik via sin egen mapp (/musik-jf)', libs.some(l => l.Locations.includes('/musik-jf')), libs.map(l => l.Locations).join(',') + ' ' + j.log.filter(l => /Jellyfin/.test(l)).join(' / '));
  const u = await runOp(P, 'unpackerr', 'install', {});
  const ue = env(await inspect('rtd-unpackerr'));
  check('Unpackerr bevakar /downloads', u.ok && ue.includes('UN_RADARR_0_PATHS_0=/downloads') && ue.includes('UN_LIDARR_0_PATHS_0=/downloads'), ue.filter(e => /PATHS/.test(e)).join(','));
  await call(P, 'DELETE', '/unpackerr'); await call(P, 'DELETE', '/lidarr');
}

// ======================================================================
async function scenarioE() {
  const P = engine({}, '/tmp/se');
  const L = await list(P);
  check('ingen stack: tydligt fel i listan', L.docker && !L.context && /hittar inte stacken/.test(L.contextError), L.contextError);
  const j = await runOp(P, 'lidarr', 'install', {});
  check('ingen stack: installationen stoppar med samma fel', j.ok === false && /hittar inte stacken/.test(tail(j)), tail(j));
  check('ingen stack: inget skapat', !(await inspect('rte-lidarr')));
}

// ======================================================================
// G: a real Rularr (rtb-rularr) on stack B's network, over HTTP like the admin page does it
async function scenarioG() {
  await jellyfinSetup();
  const R = 'http://rtb-rularr:8585';
  for (let i = 0; i < 60; i++) { const r = await fetch(R + '/api/health').catch(() => null); if (r && r.ok) break; await sleep(2000); }
  const login = async (u, pw) => { const r = await fetch(R + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: pw }) }); return r.ok ? (r.headers.get('set-cookie') || '').split(';')[0] : ''; };
  const api = async (cookie, method, p, body) => { const r = await fetch(R + '/api/admin/plugins' + p, { method, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); let j = null; try { j = await r.json(); } catch {} return { code: r.status, body: j }; };
  check('utan inloggning → 401', (await api('', 'GET', '')).code === 401);
  const user = await login('vanlig', 'vanlig');
  check('vanlig användare loggar in', !!user);
  check('vanlig användare → 403 (lista)', (await api(user, 'GET', '')).code === 403);
  check('vanlig användare → 403 (installera)', (await api(user, 'POST', '/lidarr/install', {})).code === 403);
  check('vanlig användare → 403 (avinstallera)', (await api(user, 'DELETE', '/lidarr')).code === 403);
  const admin = await login('ptest', 'ptest');
  check('admin loggar in', !!admin);
  let L = (await api(admin, 'GET', '')).body;
  check('Rularr (på stackens nätverk) ser stacken', L.docker && L.context && L.context.network === 'rtb_default' && L.context.config === 'Docker-volymer', JSON.stringify(L.context) + (L.contextError || ''));
  const li = L.plugins.find(p => p.id === 'lidarr'), fl = L.plugins.find(p => p.id === 'flaresolverr');
  check('Lidarr från scenario B visas som installerad (etiketten)', li.installed && li.status.managed && li.status.hostPort, JSON.stringify(li.status));
  check('stackens FlareSolverr: finns, inte Rularrs', fl.status.exists && !fl.status.managed && !fl.installed);
  const follow = async id => { for (;;) { const j = (await api(admin, 'GET', `/${id}/job`)).body; if (!j || !j.running) return j; await sleep(2000); } };
  let r = await api(admin, 'POST', '/lidarr/update');
  let j = await follow('lidarr');
  check('uppdatera Lidarr via HTTP (Rularr kopplar via tjänstnamn)', r.code === 200 && j && j.ok, j && j.log.slice(-4).join(' | '));
  r = await api(admin, 'POST', '/notifiarr/install', { settings: {} });
  check('Notifiarr utan nyckel → 400 via HTTP', r.code === 400, JSON.stringify(r.body));
  r = await api(admin, 'POST', '/notifiarr/install', { settings: { apiKey: 'abc-123' } });
  j = await follow('notifiarr');
  check('Notifiarr installeras via HTTP', r.code === 200 && j.ok, j && j.log.slice(-2).join(' | '));
  L = (await api(admin, 'GET', '')).body;
  check('nyckeln syns inte i svaret', JSON.stringify(L).indexOf('abc-123') < 0);
  r = await api(admin, 'POST', '/lidarr/restart');
  check('starta om via HTTP', r.code === 200);
  r = await api(admin, 'POST', '/../../etc/install');
  check('konstig sökväg avvisas', r.code === 404, String(r.code));
  // leave Lidarr + Notifiarr for the browser test, which then uninstalls Notifiarr from its own tab
}

(async () => {
  fs.mkdirSync('/out', { recursive: true });
  await ({ A: scenarioA, B: scenarioB, D: scenarioD, E: scenarioE, G: scenarioG })[SCEN]();
  const bad = results.filter(r => !r[1]);
  console.log(`${SCEN}: ${results.length - bad.length}/${results.length} OK`);
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error('KRASCH', SCEN, e.stack); process.exit(2); });
