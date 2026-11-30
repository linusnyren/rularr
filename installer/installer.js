#!/usr/bin/env node
// The Rularr installer.
//   node installer.js web    – wizard in the browser (default), port 8590
//   node installer.js cli    – the same questions in the terminal
//   node installer.js apply <answers.json> – no questions (for automation)
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline/promises');
const { SERVICES, defaults, validate } = require('./lib/compose');
const { deploy, detectEnv } = require('./lib/deploy');
const { PUBLIC_INDEXERS } = require('./lib/wire');
const createT = require('./lib/i18n');
const loadIndexers = () => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'web', 'indexers.json'), 'utf8')); } catch { return []; } };

const mode = process.argv[2] || 'web';

function baseAnswers() {
  const a = defaults();
  const env = detectEnv();
  if (process.env.RULARR_DIR) a.installDir = process.env.RULARR_DIR;
  // the computer's path to the install folder (differs from RULARR_DIR on Windows)
  a.hostDir = process.env.RULARR_HOST_DIR || a.installDir;
  // language and country from the computer (install.sh/install.ps1 pass e.g. sv_SE.UTF-8 or en-GB)
  const loc = String(process.env.RULARR_LANG || process.env.LANG || '').replace(/\..*$/, '');
  a.lang = /^sv/i.test(loc) ? 'sv' : 'en';
  const reg = /[-_]([A-Za-z]{2})$/.exec(loc);
  a.region = reg ? reg[1].toUpperCase() : (a.lang === 'sv' ? 'SE' : 'US');
  if (process.env.RULARR_MEDIA_DIR) a.mediaDir = process.env.RULARR_MEDIA_DIR;
  // Windows (Docker Desktop): the services' databases in Docker volumes instead of on the Windows drive
  a.configVolumes = process.env.RULARR_HOST_OS === 'windows' || process.env.RULARR_CONFIG_VOLUMES === '1';
  // host networking for Rularr only where Docker has it for real (Linux)
  a.hostNetwork = !['windows', 'mac'].includes(process.env.RULARR_HOST_OS || '') && process.env.RULARR_HOST_NETWORK !== '0';
  a.hostIp = process.env.RULARR_HOST || '';
  if (process.env.RULARR_IMAGE) a.rularrImage = process.env.RULARR_IMAGE;
  if (process.env.RULARR_PROJECT) a.project = process.env.RULARR_PROJECT;
  if (process.env.RULARR_PORT_OFFSET) a.portOffset = Number(process.env.RULARR_PORT_OFFSET);
  if (process.env.TZ) a.timezone = process.env.TZ;
  if (env.uid != null) { a.puid = env.uid; a.pgid = env.gid; }
  a.hwaccel = { dri: env.dri, renderGid: env.renderGid };
  return { a, env };
}

function summary(res, host) {
  const L = ['', '✅ Klart!', ''];
  L.push(`  Rularr:    http://${host}:${res.ports.rularr}   ← börja här, logga in med ditt konto`);
  for (const [id, p] of Object.entries(res.ports)) if (id !== 'rularr' && id !== 'flaresolverr') L.push(`  ${SERVICES[id].name.padEnd(10)} http://${host}:${p}`);
  if (res.qbitPassword) L.push('', `  qBittorrent har fått ett eget lösenord (ditt innehåller tecken som Radarr/Sonarr inte klarar): ${res.qbitPassword}`, '  Det står också i .env (QBIT_PASSWORD).');
  if (res.manual.length) { L.push('', '⚠️  Gör detta för hand:'); res.manual.forEach(m => L.push('   - ' + m)); }
  L.push('', 'Nästa steg: öppna Rularr och börja beställa filmer och serier. Fler sökkällor lägger du till under ⚙︎ → Prowlarr.');
  return L.join('\n');
}
function hostIp() {
  for (const list of Object.values(os.networkInterfaces())) for (const x of list || []) if (x.family === 'IPv4' && !x.internal && !/^172\.(1[7-9]|2\d|3[01])\./.test(x.address)) return x.address;
  return 'localhost';
}

// ---------------------------------------------------------------- terminal
async function cli() {
  const { a, env } = baseAnswers();
  const t = createT(a.lang);
  const say = s => console.log(t(s));
  // real terminal: ask one at a time. Answers via a pipe (automation): read all lines up front.
  let rl = null, piped = null;
  if (process.stdin.isTTY) rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  else { let all = ''; for await (const c of process.stdin) all += c; piped = all.split(/\r?\n/); }
  const ask = async (qq, def) => {
    const prompt = `${t(qq)}${def !== undefined && def !== '' ? ` [${def}]` : ''}: `;
    let v;
    if (rl) v = (await rl.question(prompt)).trim();
    else { v = (piped.length ? piped.shift() : '').trim(); console.log(prompt + (/(lösen|nyckel|password|cookie|key|token)/i.test(qq) ? '••••' : v)); }
    return v || def;
  };
  const yes = async (qq, def) => /^(j|ja|y|yes)$/i.test(await ask(qq + ' (j/n)', def ? (a.lang === 'en' ? 'y' : 'j') : 'n'));
  say('\n🜂  Rularr – installation av hela arr-stacken\n');
  if (!env.docker || !env.compose) { say('❌ Docker med Compose behövs. Se https://docs.docker.com/get-docker/'); process.exit(1); }
  if (process.env.RULARR_DIR) say(`Installationsmapp: ${a.hostDir}`);   // monterad av install.sh/install.ps1
  else { a.installDir = await ask('Installationsmapp (config och docker-compose.yml)', a.installDir); a.hostDir = a.installDir; }
  a.mediaDir = await ask(`Mediamapp (filmer, serier och nedladdningar)${process.env.RULARR_HOST_OS === 'windows' ? ', t.ex. D:\\Media' : ''}`, a.mediaDir);
  a.timezone = await ask('Tidszon', a.timezone);
  say('\nVilka tjänster vill du ha? (Jellyfin och Rularr ingår alltid)');
  for (const [id, s] of Object.entries(SERVICES)) if (!s.required) a.services[id] = await yes(`  ${s.name} – ${t(s.desc)}`, a.services[id]);
  say('\nKonto – används för Jellyfin, qBittorrent och Seerr (och därmed Rularr)');
  a.username = await ask('Användarnamn', a.username);
  a.password = await ask('Lösenord (minst 8 tecken)', '');
  if (a.services.qbittorrent && await yes('Skicka nedladdningar via VPN (WireGuard, t.ex. Mullvad/Proton)?', false)) {
    a.vpn.enabled = true;
    a.vpn.provider = await ask('  VPN-leverantör (gluetun-namn)', a.vpn.provider);
    a.vpn.privateKey = await ask('  WireGuard privat nyckel', '');
    a.vpn.addresses = await ask('  WireGuard-adress (t.ex. 10.64.1.2/32)', '');
    a.vpn.countries = await ask('  Land', a.vpn.countries);
  }
  if (a.services.prowlarr) {
    say('\nSökkällor – Prowlarr letar efter filmer och serier hos dem');
    a.indexers.public = await yes(`Lägg till öppna sökkällor automatiskt (${PUBLIC_INDEXERS.slice(0, 4).join(', ')} …)?`, true);
    const list = loadIndexers();
    for (;;) {
      const n = await ask('Privat sökkälla att lägga till, t.ex. TorrentLeech (tomt = klar)', '');
      if (!n) break;
      const lc = n.toLowerCase();
      const hits = list.filter(d => d.name.toLowerCase() === lc);
      const def = hits[0] || (list.filter(d => d.name.toLowerCase().includes(lc)).length === 1 ? list.find(d => d.name.toLowerCase().includes(lc)) : null);
      if (!def) {
        const sug = list.filter(d => d.name.toLowerCase().includes(lc)).slice(0, 8).map(d => d.name);
        say(sug.length ? `  Menade du: ${sug.join(', ')}?` : '  Hittade ingen sådan sökkälla.');
        continue;
      }
      const fields = {};
      for (const f of def.fields) fields[f.name] = await ask(`  ${def.name} – ${f.label}${f.type === 'password' ? ' (nyckel)' : ''}`, '');
      a.indexers.private.push({ name: def.name, fields });
    }
  }
  say('\nVänners bibliotek – har en vän med Rularr skickat en inbjudan?');
  for (;;) {
    const code = await ask('Inbjudan (rularr1:…, tomt = klar)', '');
    if (!code) break;
    if (!code.startsWith('rularr1:')) { say('  Det där ser inte ut som en Rularr-inbjudan – den börjar med rularr1:'); continue; }
    a.friends.push(code);
  }
  const errors = validate(a);
  if (errors.length) { console.log('\n❌ ' + errors.map(t).join('\n❌ ')); process.exit(1); }
  if (!(await yes('\nInstallera nu?', true))) process.exit(0);
  if (rl) rl.close();
  const res = await deploy(a, (type, msg) => { msg = type === 'cmd' ? msg : t(msg); console.log(type === 'step' ? `\n▶ ${msg}` : type === 'ok' ? `  ✓ ${msg}` : type === 'warn' ? `  ⚠ ${msg}` : `    ${type === 'cmd' && /^(Sökkällor|Svarade|Datorns)/.test(msg) ? t(msg) : msg}`); });
  console.log(t(summary(res, process.env.RULARR_HOST || hostIp())));
}

// ---------------------------------------------------------------- webbguide
function web() {
  const port = Number(process.env.INSTALLER_PORT || 8590);
  const WEB = path.join(__dirname, 'web');
  let running = null; const events = []; const clients = new Set();
  const push = (type, msg) => { const e = { type, msg, t: Date.now() }; events.push(e); for (const c of clients) c.write(`data: ${JSON.stringify(e)}\n\n`); };
  http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/api/defaults') { const { a, env } = baseAnswers(); return json(200, { answers: a, env: { ...env, os: process.env.RULARR_HOST_OS || 'linux' }, services: SERVICES, publicIndexers: PUBLIC_INDEXERS, host: process.env.RULARR_HOST || hostIp() }); }
    if (url.pathname === '/api/install' && req.method === 'POST') {
      if (running) return json(409, { error: 'Installationen pågår redan' });
      let body = ''; for await (const c of req) body += c;
      const { a } = baseAnswers(); const inp = JSON.parse(body || '{}');
      if (inp.friends && !Array.isArray(inp.friends)) inp.friends = [];
    const ans = { ...a, ...inp, services: { ...a.services, ...(inp.services || {}) }, vpn: { ...a.vpn, ...(inp.vpn || {}) }, indexers: { ...a.indexers, ...(inp.indexers || {}) }, hwaccel: a.hwaccel, configVolumes: a.configVolumes, hostNetwork: a.hostNetwork, hostIp: a.hostIp };
      if (process.env.RULARR_DIR) { ans.installDir = process.env.RULARR_DIR; ans.hostDir = a.hostDir; } // the folder is mounted – must not change here
      const errors = validate(ans);
      if (errors.length) return json(400, { errors });
      events.length = 0;
      running = deploy(ans, push).then(r => { push('done', JSON.stringify({ ...r, host: process.env.RULARR_HOST || hostIp() })); }).catch(e => push('error', e.message)).finally(() => { running = null; });
      return json(202, { ok: true });
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      events.forEach(e => res.write(`data: ${JSON.stringify(e)}\n\n`));
      clients.add(res); req.on('close', () => clients.delete(res));
      return;
    }
    const f = path.join(WEB, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
    if (!f.startsWith(WEB) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  }).listen(port, () => console.log('\n' + createT(baseAnswers().a.lang)(`🜂  Rularr-installationen: öppna http://${process.env.RULARR_HOST || hostIp()}:${port} i webbläsaren`) + '\n'));
}

// ---------------------------------------------------------------- no questions
async function apply(file) {
  const { a } = baseAnswers();
  const inp = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ans = { ...a, ...inp, services: { ...a.services, ...(inp.services || {}) }, vpn: { ...a.vpn, ...(inp.vpn || {}) }, hwaccel: inp.hwaccel || a.hwaccel };
  const errors = validate(ans);
  if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
  const res = await deploy(ans, (type, msg) => console.log(`[${type}] ${msg}`));
  console.log(createT(ans.lang)(summary(res, process.env.RULARR_HOST || hostIp())));
  if (res.manual.length) process.exitCode = 2;
}

if (mode === 'cli') cli().catch(e => { console.error('❌', e.message); process.exit(1); });
else if (mode === 'apply') apply(process.argv[3]).catch(e => { console.error('❌', e.message); process.exit(1); });
else web();
