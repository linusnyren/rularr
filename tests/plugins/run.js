// Plugin matrix against the sandbox stack (network rpt, containers rt-*) – started by tests/plugins/sandbox.sh.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const createPlugins = require('/app/plugins.js');
const W = process.env.W;
const QBPASS = process.env.QBPASS;                  // host path of the sandbox
const ARR = '/arr-config';                // = W/config inside this container
const ctx = { network: 'rpt', configRoot: `${W}/config`, dataDir: `${W}/data`, puid: '1000', pgid: '1000', tz: 'Europe/Stockholm', existing: [] };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push([name, !!ok, extra]); console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' – ' + extra : ''}`); };

// ---- Docker helpers (socket) ----
function docker(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({ socketPath: '/var/run/docker.sock', path: '/v1.43' + p, method, headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': data.length } : {}) } }, res => {
      let t = ''; res.on('data', c => t += c); res.on('end', () => { if (res.statusCode >= 400) return reject(new Error(`${res.statusCode} ${t.slice(0, 200)}`)); try { resolve(t ? JSON.parse(t) : null); } catch { resolve(t); } });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}
const inspect = n => docker('GET', `/containers/${n}/json`).catch(() => null);
async function execOut(name, cmd) {
  const e = await docker('POST', `/containers/${name}/exec`, { Cmd: cmd, AttachStdout: true, AttachStderr: true });
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify({ Detach: false, Tty: true }));
    const req = http.request({ socketPath: '/var/run/docker.sock', path: `/v1.43/exec/${e.Id}/start`, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } }, res => {
      let t = ''; res.on('data', c => t += c); res.on('end', () => resolve(t));
    });
    req.on('error', reject); req.write(data); req.end();
  });
}

// ---- arr helpers ----
const key = id => (fs.readFileSync(`${ARR}/${id}/config.xml`, 'utf8').match(/<ApiKey>([^<]+)/) || [])[1];
const PORT = { radarr: 7878, sonarr: 8989, prowlarr: 9696, lidarr: 8686 };
async function arr(id, api, p, method = 'GET', body) {
  const r = await fetch(`http://${id}:${PORT[id]}${api}${p}`, { method, headers: { 'X-Api-Key': key(id), 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const t = await r.text(); if (!r.ok) throw new Error(`${id} ${p} ${r.status} ${t.slice(0, 150)}`); return t ? JSON.parse(t) : null;
}

// ---- Jellyfin: finish the wizard, get a token ----
let jfToken = '';
const JF = 'http://jellyfin:8096';
const auth = () => `MediaBrowser Client="ptest", Device="ptest", DeviceId="ptest", Version="1"${jfToken ? `, Token="${jfToken}"` : ''}`;
async function jfApi(method, p, body) {
  const r = await fetch(JF + p, { method, headers: { Authorization: auth(), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); if (!r.ok) throw new Error(`Jellyfin ${p}: ${r.status} ${t.slice(0, 120)}`); try { return t ? JSON.parse(t) : null; } catch { return t; }
}
async function jellyfinSetup() {
  for (let i = 0; i < 60; i++) { try { const r = await fetch(JF + '/System/Info/Public'); if (r.ok) break; } catch {} await sleep(2000); }
  // a brand-new Jellyfin answers 503 for a while after its first start
  for (let i = 0; i < 60; i++) { const r = await fetch(JF + '/Startup/Configuration', { headers: { Authorization: auth() } }).catch(() => null); if (r && r.status !== 503) break; await sleep(2000); }
  const pub = await (await fetch(JF + '/System/Info/Public')).json();
  if (!pub.StartupWizardCompleted) {
    await jfApi('POST', '/Startup/Configuration', { UICulture: 'en-US', MetadataCountryCode: 'SE', PreferredMetadataLanguage: 'sv' });
    await jfApi('GET', '/Startup/User');
    await jfApi('POST', '/Startup/User', { Name: 'ptest', Password: 'ptest' });
    await jfApi('POST', '/Startup/Complete');
  }
  const a = await jfApi('POST', '/Users/AuthenticateByName', { Username: 'ptest', Pw: 'ptest' });
  jfToken = a.AccessToken;
}

// ---- the engine under test ----
function engine(CFG, dataDir = '/tmp/pstate') {
  fs.mkdirSync(dataDir, { recursive: true });
  return createPlugins({ CFG, dataDir, arrConfigDir: ARR, jfApi, log: () => {}, prefix: 'rt-', contextOverride: ctx });
}
async function call(P, method, sub, body) {
  const out = {};
  const send = (res, code, b) => { res.code = code; res.body = b; };
  try { await P.handle({ method }, out, send, async () => body || {}, sub); } catch (e) { out.code = e.status || 500; out.body = { error: e.message }; }
  return out;
}
async function job(P, id) {
  for (;;) { const r = await call(P, 'GET', `/${id}/job`); if (!r.body || !r.body.running) return r.body; await sleep(2000); }
}
async function plugin(P, id) { const r = await call(P, 'GET', ''); return r.body.plugins.find(p => p.id === id); }
async function runOp(P, id, op, body) {
  const r = await call(P, 'POST', `/${id}/${op}`, body);
  if (r.code !== 200) return { ok: false, log: [`HTTP ${r.code}: ${r.body && r.body.error}`] };
  return job(P, id);
}
const tail = j => (j && j.log || []).slice(-3).join(' | ');

(async () => {
  await jellyfinSetup();
  check('Sandlådans Jellyfin uppsatt', !!jfToken);
  // clean slate: earlier runs' plugin configs, Prowlarr apps/proxies, the music library, Radarr's clients
  for (const d of ['lidarr', 'recyclarr', 'notifiarr', 'unpackerr', 'flaresolverr']) fs.rmSync(`${ARR}/${d}`, { recursive: true, force: true });
  for (const a of await arr('prowlarr', '/api/v1', '/applications')) if (a.implementation === 'Lidarr') await arr('prowlarr', '/api/v1', `/applications/${a.id}`, 'DELETE');
  for (const x of await arr('prowlarr', '/api/v1', '/indexerProxy')) await arr('prowlarr', '/api/v1', `/indexerProxy/${x.id}`, 'DELETE');
  for (const l of await jfApi('GET', '/Library/VirtualFolders')) if (l.CollectionType === 'music') await jfApi('DELETE', `/Library/VirtualFolders?name=${encodeURIComponent(l.Name)}`);
  for (const c of await arr('radarr', '/api/v3', '/downloadclient')) await arr('radarr', '/api/v3', `/downloadclient/${c.id}`, 'DELETE');
  // like the real stack: Radarr already reaches qBittorrent (here by its name; on the real server by IP via gluetun)
  const qs = (await arr('radarr', '/api/v3', '/downloadclient/schema')).find(s => s.implementation === 'QBittorrent');
  const qset = { host: 'qbittorrent', port: 8080, username: 'admin', password: QBPASS, movieCategory: 'radarr' };
  qs.fields.forEach(f => { if (f.name in qset) f.value = qset[f.name]; });
  await arr('radarr', '/api/v3', '/downloadclient', 'POST', { ...qs, name: 'qBittorrent', enable: true, priority: 1 });
  check('Test-Radarr har qBittorrent', (await arr('radarr', '/api/v3', '/downloadclient')).length === 1);

  // ===== 1: qBittorrent + Lidarr =====
  const PQ = engine({ qbit: 'http://127.0.0.1:8080', qbitUser: 'admin', qbitPass: QBPASS }, '/tmp/pstate-q');
  let j = await runOp(PQ, 'lidarr', 'install', {});
  check('1 Lidarr installeras (qBittorrent)', j && j.ok, tail(j));
  const roots = await arr('lidarr', '/api/v1', '/rootfolder').catch(e => (console.log(e.message), []));
  check('1 Lidarr: musikmapp /data/media/music', roots.some(r => r.path === '/data/media/music'));
  let dcs = await arr('lidarr', '/api/v1', '/downloadclient').catch(() => []);
  check('1 Lidarr: qBittorrent som klient', dcs.length === 1 && dcs[0].implementation === 'QBittorrent', dcs.map(d => `${d.implementation}@${(d.fields.find(f => f.name === 'host') || {}).value}`).join(','));
  const qtest = await fetch('http://lidarr:8686/api/v1/downloadclient/test', { method: 'POST', headers: { 'X-Api-Key': key('lidarr'), 'Content-Type': 'application/json' }, body: JSON.stringify({ ...dcs[0], fields: dcs[0] ? dcs[0].fields.map(f => f.name === 'password' ? { ...f, value: QBPASS } : f) : [] }) });
  check('1 Lidarr når qBittorrent (test i Lidarr)', qtest.ok, qtest.ok ? '' : (await qtest.text()).slice(0, 200));
  check('1 Lidarr: kategori "lidarr"', dcs[0] && (dcs[0].fields.find(f => f.name === 'musicCategory') || {}).value === 'lidarr');
  const apps = await arr('prowlarr', '/api/v1', '/applications');
  check('1 Prowlarr: Lidarr som app', apps.some(a => a.implementation === 'Lidarr'), apps.map(a => a.implementation).join(','));
  const libs = await jfApi('GET', '/Library/VirtualFolders');
  check('1 Jellyfin: musikbibliotek /media/music', libs.some(l => l.CollectionType === 'music' && l.Locations.includes('/media/music')), libs.map(l => `${l.Name}:${l.CollectionType}:${l.Locations}`).join(','));
  const li = await inspect('rt-lidarr');
  check('1 Container: nätverk/alias/etikett/binds', li && li.HostConfig.NetworkMode === 'rpt' && li.NetworkSettings.Networks.rpt.Aliases.includes('lidarr') && li.Config.Labels['rularr.plugin'] === 'lidarr' && li.HostConfig.Binds.includes(`${W}/data:/data`), li && li.HostConfig.Binds.join(' '));
  check('1 Container: PUID/PGID/TZ', li && ['PUID=1000', 'PGID=1000', 'TZ=Europe/Stockholm'].every(e => li.Config.Env.includes(e)));
  // reinstall/update must not duplicate anything
  j = await runOp(PQ, 'lidarr', 'update');
  check('1 Uppdatera Lidarr', j && j.ok, tail(j));
  dcs = await arr('lidarr', '/api/v1', '/downloadclient');
  const apps2 = await arr('prowlarr', '/api/v1', '/applications');
  const libs2 = await jfApi('GET', '/Library/VirtualFolders');
  const roots2 = await arr('lidarr', '/api/v1', '/rootfolder');
  check('1 Inga dubbletter efter uppdatering', dcs.length === 1 && apps2.filter(a => a.implementation === 'Lidarr').length === 1 && libs2.filter(l => l.CollectionType === 'music').length === 1 && roots2.length === 1);
  // changed setting: another music folder
  j = await runOp(PQ, 'lidarr', 'install', { settings: { musicFolder: '/data/media/musik2' } });
  const roots3 = await arr('lidarr', '/api/v1', '/rootfolder');
  check('1 Ändrad musikmapp tillämpas', j && j.ok && roots3.some(r => r.path === '/data/media/musik2'), roots3.map(r => r.path).join(','));
  const pl = await plugin(PQ, 'lidarr');
  check('1 Inställningen sparas', pl.settings.musicFolder === '/data/media/musik2');
  // uninstall: container away, config kept
  let r = await call(PQ, 'DELETE', '/lidarr');
  check('1 Avinstallera Lidarr', r.code === 200 && !(await inspect('rt-lidarr')) && fs.existsSync(`${ARR}/lidarr/config.xml`), JSON.stringify(r.body));

  // ===== 2: Deluge + Lidarr (fresh config) =====
  fs.rmSync(`${ARR}/lidarr`, { recursive: true, force: true });
  for (const c of await arr('radarr', '/api/v3', '/downloadclient')) await arr('radarr', '/api/v3', `/downloadclient/${c.id}`, 'DELETE');
  const pa = await arr('prowlarr', '/api/v1', '/applications');
  for (const a of pa.filter(a => a.implementation === 'Lidarr')) await arr('prowlarr', '/api/v1', `/applications/${a.id}`, 'DELETE');
  const PD = engine({ deluge: 'http://deluge:8112', delugePass: 'deluge' }, '/tmp/pstate-d');
  j = await runOp(PD, 'lidarr', 'install', {});
  check('2 Lidarr installeras (Deluge)', j && j.ok, tail(j));
  dcs = await arr('lidarr', '/api/v1', '/downloadclient').catch(() => []);
  check('2 Lidarr: Deluge som klient', dcs.length === 1 && dcs[0].implementation === 'Deluge' && (dcs[0].fields.find(f => f.name === 'host') || {}).value === 'deluge', dcs.map(d => d.implementation).join(','));
  const test = await fetch('http://lidarr:8686/api/v1/downloadclient/test', { method: 'POST', headers: { 'X-Api-Key': key('lidarr'), 'Content-Type': 'application/json' }, body: JSON.stringify({ ...dcs[0], fields: dcs[0] ? dcs[0].fields.map(f => f.name === 'password' ? { ...f, value: 'deluge' } : f) : [] }) });
  check('2 Lidarr når Deluge (test i Lidarr)', test.ok, test.ok ? '' : (await test.text()).slice(0, 200));
  const apps3 = await arr('prowlarr', '/api/v1', '/applications');
  check('2 Prowlarr: Lidarr som app igen', apps3.filter(a => a.implementation === 'Lidarr').length === 1);
  await call(PD, 'DELETE', '/lidarr');

  // ===== 3: FlareSolverr =====
  const PF = engine({}, '/tmp/pstate-f');
  j = await runOp(PF, 'flaresolverr', 'install', {});
  check('3 FlareSolverr installeras', j && j.ok, tail(j));
  let px = await arr('prowlarr', '/api/v1', '/indexerProxy');
  const tags = await arr('prowlarr', '/api/v1', '/tag');
  const tg = tags.find(t => t.label === 'flaresolverr');
  check('3 Prowlarr: proxy + tagg', px.length === 1 && px[0].implementation === 'FlareSolverr' && tg && px[0].tags.includes(tg.id), JSON.stringify(px.map(p => [p.name, (p.fields.find(f => f.name === 'host') || {}).value])));
  const ptest = await fetch('http://prowlarr:9696/api/v1/indexerProxy/test', { method: 'POST', headers: { 'X-Api-Key': key('prowlarr'), 'Content-Type': 'application/json' }, body: JSON.stringify(px[0]) });
  check('3 Prowlarr når FlareSolverr (test i Prowlarr)', ptest.ok, ptest.ok ? '' : (await ptest.text()).slice(0, 200));
  check('3 FlareSolverr: ingen config-mapp', !(await inspect('rt-flaresolverr')).HostConfig.Binds?.length);
  j = await runOp(PF, 'flaresolverr', 'update');
  px = await arr('prowlarr', '/api/v1', '/indexerProxy');
  check('3 Ingen dubblett vid uppdatering', j && j.ok && px.length === 1 && (await arr('prowlarr', '/api/v1', '/tag')).filter(t => t.label === 'flaresolverr').length === 1);
  await call(PF, 'DELETE', '/flaresolverr');

  // ===== 4: a container the user made themselves =====
  await docker('POST', '/containers/create?name=rt-unpackerr', { Image: 'alpine:3.20', Cmd: ['sleep', '600'], HostConfig: { NetworkMode: 'rpt' } });
  await docker('POST', '/containers/rt-unpackerr/start');
  const PE = engine({}, '/tmp/pstate-e');
  let p = await plugin(PE, 'unpackerr');
  check('4 Egen container syns som "finns, inte Rularrs"', p.status.exists && !p.status.managed && !p.installed);
  j = await runOp(PE, 'unpackerr', 'install', {});
  check('4 Installation vägras', j && j.ok === false && /inte från Rularr/.test(tail(j)), tail(j));
  r = await call(PE, 'POST', '/unpackerr/adopt');
  p = await plugin(PE, 'unpackerr');
  check('4 Visa i menyn (adopt)', r.code === 200 && p.installed && p.adopted);
  r = await call(PE, 'POST', '/unpackerr/update');
  check('4 Uppdatera vägras för egen container', r.code === 400, JSON.stringify(r.body));
  r = await call(PE, 'DELETE', '/unpackerr');
  p = await plugin(PE, 'unpackerr');
  check('4 Ta bort från menyn – containern lever', r.code === 200 && !p.installed && (await inspect('rt-unpackerr')).State.Running);
  await docker('DELETE', '/containers/rt-unpackerr?force=1');

  // ===== 5: Unpackerr =====
  j = await runOp(PE, 'unpackerr', 'install', {});
  check('5 Unpackerr installeras', j && j.ok, tail(j));
  const ui = await inspect('rt-unpackerr');
  const env = ui ? ui.Config.Env : [];
  check('5 Unpackerr: Radarr+Sonarr med nycklar', env.includes(`UN_RADARR_0_API_KEY=${key('radarr')}`) && env.includes(`UN_SONARR_0_API_KEY=${key('sonarr')}`) && env.includes('UN_RADARR_0_URL=http://radarr:7878'), env.filter(e => e.startsWith('UN_')).map(e => e.split('=')[0]).join(','));
  await sleep(8000);
  const ulog = await docker('GET', '/containers/rt-unpackerr/logs?stdout=1&stderr=1&tail=40').catch(() => '');
  const ulogTxt = String(ulog).replace(/[\x00-\x08]/g, '');
  check('5 Unpackerr utan Lidarr (avinstallerad)', !env.some(e => e.startsWith('UN_LIDARR')));
  check('5 Unpackerr når Radarr/Sonarr', /Radarr/i.test(ulogTxt) && !/\[ERROR\]|unauthori|refused/i.test(ulogTxt), ulogTxt.split('\n').filter(l => /radarr|sonarr|error/i.test(l)).slice(0, 3).join(' / ').slice(0, 300));
  await call(PE, 'DELETE', '/unpackerr');

  // ===== 6: Recyclarr =====
  j = await runOp(PE, 'recyclarr', 'install', {});
  check('6 Recyclarr installeras', j && j.ok, tail(j));
  const yml = fs.existsSync(`${ARR}/recyclarr/recyclarr.yml`) ? fs.readFileSync(`${ARR}/recyclarr/recyclarr.yml`, 'utf8') : '';
  check('6 recyclarr.yml skriven med nycklar', yml.includes(key('radarr')) && yml.includes(key('sonarr')));
  const st = yml ? fs.statSync(`${ARR}/recyclarr/recyclarr.yml`) : { uid: -1 };
  check('6 recyclarr.yml ägs av PUID', st.uid === 1000, `uid ${st.uid}`);
  await sleep(5000);
  const sync = (await inspect('rt-recyclarr')) ? await execOut('rt-recyclarr', ['recyclarr', 'sync']) : 'ingen container';
  const syncTxt = sync.replace(/\x1b\[[0-9;]*m/g, '');
  check('6 recyclarr sync mot Radarr+Sonarr', !/\b(ERR|error|exception)\b/i.test(syncTxt) && /(radarr|movies)/i.test(syncTxt), syncTxt.split('\n').filter(Boolean).slice(-6).join(' / ').slice(0, 400));
  await call(PE, 'DELETE', '/recyclarr');

  // ===== 7: Notifiarr =====
  r = await call(PE, 'POST', '/notifiarr/install', {});
  check('7 Notifiarr utan nyckel vägras', r.code === 400 && /API-nyckel/.test(r.body.error), JSON.stringify(r.body));
  j = await runOp(PE, 'notifiarr', 'install', { settings: { apiKey: 'test-0000-key' } });
  check('7 Notifiarr med nyckel installeras', j && j.ok, tail(j));
  const ni = await inspect('rt-notifiarr');
  check('7 Nyckeln i miljön', ni && ni.Config.Env.includes('DN_API_KEY=test-0000-key'));
  p = await plugin(PE, 'notifiarr');
  check('7 Nyckeln döljs i listan', p.settings.apiKey === '••••••');
  // re-apply without retyping the key keeps it
  j = await runOp(PE, 'notifiarr', 'install', { settings: {} });
  const ni2 = await inspect('rt-notifiarr');
  check('7 Nyckeln behålls vid ny tillämpning', j && j.ok && ni2.Config.Env.includes('DN_API_KEY=test-0000-key'));
  await call(PE, 'DELETE', '/notifiarr');

  // ===== 8/9: misc =====
  r = await call(PE, 'POST', '/finnsinte/install', {});
  check('9 Okänt tillägg → 404', r.code === 404);
  r = await call(PE, 'GET', '/lidarr/job');
  const st2 = fs.statSync('/tmp/pstate-e/plugins.json');
  check('8 plugins.json bara läsbar för ägaren', (st2.mode & 0o077) === 0, (st2.mode & 0o777).toString(8));
  const left = (await docker('GET', '/containers/json?all=1')).filter(c => c.Labels['rularr.plugin'] && c.Names[0].startsWith('/rt-'));
  check('8 Inga tilläggscontainrar kvar', left.length === 0, left.map(c => c.Names[0]).join(','));

  const bad = results.filter(r => !r[1]);
  console.log(`\n${results.length - bad.length}/${results.length} OK`);
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error('KRASCH', e.stack); process.exit(2); });
