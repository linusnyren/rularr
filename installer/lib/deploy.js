// Installerar stacken: mappar, förinställd qBittorrent, compose-filer, `docker compose up`, ihopkoppling.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawn, execFileSync } = require('node:child_process');
const { generate, SERVICES } = require('./compose');
const wire = require('./wire');

// qBittorrent lagrar lösenord som PBKDF2-SHA512 (100 000 varv, 16 byte salt)
function qbitHash(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512');
  return `@ByteArray(${salt.toString('base64')}:${key.toString('base64')})`;
}

function run(cmd, args, opts, log) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { ...opts, env: { ...process.env, ...(opts.env || {}) } });
    const out = d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => log('cmd', l));
    p.stdout.on('data', out); p.stderr.on('data', out);
    p.on('error', reject);
    p.on('close', code => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} avslutades med kod ${code}`))));
  });
}

function detectEnv() {
  const env = { docker: false, compose: false, dri: fs.existsSync('/dev/dri/renderD128') || process.env.RULARR_HAS_DRI === '1', renderGid: process.env.RULARR_RENDER_GID ? Number(process.env.RULARR_RENDER_GID) : null, uid: null, gid: null, inContainer: fs.existsSync('/.dockerenv') };
  try { execFileSync('docker', ['version', '--format', '{{.Server.Version}}'], { stdio: 'pipe' }); env.docker = true; } catch {}
  try { execFileSync('docker', ['compose', 'version'], { stdio: 'pipe' }); env.compose = true; } catch {}
  try { if (env.renderGid == null) env.renderGid = fs.statSync('/dev/dri/renderD128').gid; } catch {}
  // installationsmappens ägare = användaren som ska äga filerna
  const hostDir = process.env.RULARR_DIR;
  try { if (hostDir) { const st = fs.statSync(hostDir); env.uid = st.uid; env.gid = st.gid; } } catch {}
  if (env.uid == null && process.getuid) { env.uid = process.getuid(); env.gid = process.getgid(); }
  return env;
}

async function deploy(a, log) {
  const dir = a.installDir;
  const on = id => !!a.services[id] || !!SERVICES[id].required;
  const g = generate(a);
  log('step', 'Skapar mappar');
  const mk = p => fs.mkdirSync(p, { recursive: true });
  for (const id of Object.keys(SERVICES)) if (on(id)) mk(path.join(dir, 'config', id));
  mk(path.join(dir, 'cache', 'jellyfin'));
  if (on('qbittorrent')) mk(path.join(dir, 'config', 'qbittorrent', 'qBittorrent'));

  // mediamappar enligt TRaSH Guides – skapas med en hjälpcontainer så att det fungerar även när
  // mediamappen inte är monterad i installationsprogrammet
  const sub = ['media/movies', 'media/tv', 'torrents/movies', 'torrents/tv', 'torrents/incomplete'];
  try {
    if (fs.existsSync(a.mediaDir) || !detectEnv().inContainer) { sub.forEach(s => mk(path.join(a.mediaDir, s))); }
    else throw new Error('extern');
  } catch {
    await run('docker', ['run', '--rm', '-v', `${a.mediaDir}:/m`, 'alpine:3.20', 'sh', '-c', `mkdir -p ${sub.map(s => '/m/' + s).join(' ')} && chown -R ${a.puid}:${a.pgid} /m/media /m/torrents`], {}, log);
  }

  // qBittorrent: samma inloggning som allt annat, rätt nedladdningsmappar
  if (on('qbittorrent')) {
    const conf = path.join(dir, 'config', 'qbittorrent', 'qBittorrent', 'qBittorrent.conf');
    if (!fs.existsSync(conf)) {
      fs.writeFileSync(conf, [
        '[BitTorrent]', `Session\\Port=${g.torrentPort}`, 'Session\\DefaultSavePath=/data/torrents', 'Session\\TempPath=/data/torrents/incomplete', 'Session\\TempPathEnabled=true', '',
        '[LegalNotice]', 'Accepted=true', '',
        '[Preferences]', 'WebUI\\Address=*', `WebUI\\Username=${a.username}`, `WebUI\\Password_PBKDF2="${qbitHash(a.qbitPassword)}"`,
        'WebUI\\HostHeaderValidation=false', 'WebUI\\CSRFProtection=false', 'WebUI\\LocalHostAuth=true', '',
      ].join('\n'));
    }
  }

  log('step', 'Skriver docker-compose.yml och .env');
  fs.writeFileSync(path.join(dir, 'docker-compose.yml'), g.compose);
  fs.writeFileSync(path.join(dir, '.env'), g.env, { mode: 0o600 });
  // ge allt till rätt användare (installationsprogrammet kör som root i sin container)
  try { execFileSync('chown', ['-R', `${a.puid}:${a.pgid}`, path.join(dir, 'config'), path.join(dir, 'cache'), path.join(dir, '.env'), path.join(dir, 'docker-compose.yml')]); } catch {}

  log('step', 'Hämtar och startar tjänsterna (första gången kan ta några minuter)');
  await run('docker', ['compose', '--project-directory', dir, '-f', path.join(dir, 'docker-compose.yml'), '--env-file', path.join(dir, '.env'), 'up', '-d', '--remove-orphans'], { cwd: dir }, log);

  // nå tjänsterna: kör vi i en container ansluter vi till stackens nätverk, annars via värdens portar
  const env = detectEnv();
  let base = id => `http://127.0.0.1:${g.ports[id] ?? SERVICES[id].port + Number(a.portOffset || 0)}`;
  if (env.inContainer) {
    try {
      execFileSync('docker', ['network', 'connect', `${a.project}_default`, os.hostname()], { stdio: 'pipe' });
    } catch { /* redan ansluten */ }
    const internal = { qbittorrent: g.qbHost };
    base = id => `http://${internal[id] || id}:${SERVICES[id].port}`;
  }
  log('step', 'Kopplar ihop tjänsterna');
  const result = await wire(a, { dir, qbHost: g.qbHost, on, base }, log);
  if (env.inContainer) { try { execFileSync('docker', ['network', 'disconnect', `${a.project}_default`, os.hostname()], { stdio: 'pipe' }); } catch {} }
  return { ...result, ports: g.ports, qbitPassword: a.qbitPassword !== a.password ? a.qbitPassword : null };
}

module.exports = { deploy, detectEnv, qbitHash };
