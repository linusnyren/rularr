// Installs the stack: folders, pre-configured qBittorrent, compose files, `docker compose up`, wiring.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawn, execFileSync } = require('node:child_process');
const { generate, SERVICES, isWinPath } = require('./compose');
const wire = require('./wire');

// qBittorrent stores passwords as PBKDF2-SHA512 (100,000 iterations, 16-byte salt)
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
  // owner of the install folder = the user who should own the files
  const hostDir = process.env.RULARR_DIR;
  try { if (hostDir) { const st = fs.statSync(hostDir); env.uid = st.uid; env.gid = st.gid; } } catch {}
  if (env.uid == null && process.getuid) { env.uid = process.getuid(); env.gid = process.getgid(); }
  return env;
}

// The installer runs in a Linux container and starts the stack from there. Docker then needs
// the computer's own paths. On Linux/macOS they're the same as in here; with Docker Desktop on Windows
// C:\Users\… lives somewhere else in Docker's virtual machine. We try the known places and use the one
// where a test file we just wrote actually shows up.
const WIN_ROOTS = ['/run/desktop/mnt/host', '/host_mnt', '/mnt'];
const winTo = root => p => `${root}/${p[0].toLowerCase()}${p.slice(2)}`;
async function hostPathMapper(a, log) {
  if (!a.hostDir || a.hostDir === a.installDir) return p => p;
  const marker = `.rularr-probe-${crypto.randomBytes(6).toString('hex')}`;
  fs.writeFileSync(path.join(a.installDir, marker), 'ok');
  const candidates = isWinPath(a.hostDir) ? WIN_ROOTS.map(winTo) : [p => p];
  try {
    for (const map of candidates) {
      try {
        execFileSync('docker', ['run', '--rm', '-v', `${map(a.hostDir)}:/h:ro`, 'alpine:3.20', 'test', '-f', `/h/${marker}`], { stdio: 'pipe', timeout: 120000 });
        const m = p => (isWinPath(p) ? map(p) : p);
        log('cmd', `Datorns mappar nås via ${m(a.hostDir)}`);
        return m;
      } catch { /* try the next */ }
    }
  } finally { try { fs.unlinkSync(path.join(a.installDir, marker)); } catch {} }
  throw new Error(`Docker kommer inte åt installationsmappen ${a.hostDir}. Kontrollera att mappen är delad med Docker (Docker Desktop → Settings → Resources → File sharing).`);
}

async function deploy(a, log) {
  const dir = a.installDir;
  const on = id => !!a.services[id] || !!SERVICES[id].required;
  const g = generate(a);
  log('step', 'Skapar mappar');
  try { await run('docker', ['pull', '-q', 'alpine:3.20'], {}, () => {}); } catch {}
  const host = await hostPathMapper(a, log);
  const mk = p => fs.mkdirSync(p, { recursive: true });
  const vol = !!a.configVolumes;
  if (vol) mk(path.join(dir, 'config', 'rularr'));   // the other services' settings live in Docker volumes
  else {
    for (const id of Object.keys(SERVICES)) if (on(id)) mk(path.join(dir, 'config', id));
    mk(path.join(dir, 'cache', 'jellyfin'));
    if (on('qbittorrent')) mk(path.join(dir, 'config', 'qbittorrent', 'qBittorrent'));
  }

  // media folders per the TRaSH Guides – created with a helper container so it also works when
  // the media folder isn't mounted in the installer
  const sub = ['media/movies', 'media/tv', 'torrents/movies', 'torrents/tv', 'torrents/incomplete'];
  // ownership is only set on these folders – never recursively, so an existing library is left alone
  const owned = ['media', 'torrents', ...sub];
  try {
    if (!isWinPath(a.mediaDir) && (fs.existsSync(a.mediaDir) || !detectEnv().inContainer)) {
      sub.forEach(s => mk(path.join(a.mediaDir, s)));
      for (const s of owned) { try { fs.chownSync(path.join(a.mediaDir, s), a.puid, a.pgid); } catch {} }
    } else throw new Error('extern');
  } catch {
    await run('docker', ['run', '--rm', '-v', `${host(a.mediaDir)}:/m`, 'alpine:3.20', 'sh', '-c', `mkdir -p ${sub.map(s => '/m/' + s).join(' ')} && chown ${a.puid}:${a.pgid} ${owned.map(s => '/m/' + s).join(' ')}`], {}, log);
  }

  // qBittorrent: the same sign-in as everything else, the right download folders
  let qbConf = null;
  if (on('qbittorrent')) {
    const conf = path.join(dir, 'config', 'qbittorrent', 'qBittorrent', 'qBittorrent.conf');
    if (vol || !fs.existsSync(conf)) {
      qbConf = [
        '[BitTorrent]', `Session\\Port=${g.torrentPort}`, 'Session\\DefaultSavePath=/data/torrents', 'Session\\TempPath=/data/torrents/incomplete', 'Session\\TempPathEnabled=true', '',
        '[LegalNotice]', 'Accepted=true', '',
        '[Preferences]', 'WebUI\\Address=*', `WebUI\\Username=${a.username}`, `WebUI\\Password_PBKDF2="${qbitHash(a.qbitPassword)}"`,
        'WebUI\\HostHeaderValidation=false', 'WebUI\\CSRFProtection=false', 'WebUI\\LocalHostAuth=true', '',
      ].join('\n');
      if (!vol) fs.writeFileSync(conf, qbConf);
    }
  }
  // Deluge: its Web UI password = the same one qBittorrent would have had (salted SHA-1, as Deluge stores it)
  let delugeConf = null;
  if (g.useDeluge) {
    const conf = path.join(dir, 'config', 'deluge', 'web.conf');
    if (vol || !fs.existsSync(conf)) {
      const salt = require('crypto').randomBytes(20).toString('hex');
      const sha1 = require('crypto').createHash('sha1').update(salt + a.qbitPassword).digest('hex');
      delugeConf = JSON.stringify({ file: 2, format: 1 }, null, 4) + JSON.stringify({ pwd_salt: salt, pwd_sha1: sha1, first_login: false }, null, 4);
      if (!vol) { fs.mkdirSync(path.dirname(conf), { recursive: true }); fs.writeFileSync(conf, delugeConf); }
    }
  }
  const volName = id => `${a.project}_${id}-config`;

  log('step', 'Skriver docker-compose.yml och .env');
  fs.writeFileSync(path.join(dir, 'docker-compose.yml'), g.compose);
  fs.writeFileSync(path.join(dir, '.env'), g.env, { mode: 0o600 });
  // hand everything to the right user (the installer runs as root in its container)
  try { execFileSync('chown', ['-R', `${a.puid}:${a.pgid}`, path.join(dir, 'config'), path.join(dir, 'cache'), path.join(dir, '.env'), path.join(dir, 'docker-compose.yml')]); } catch {}

  log('step', 'Hämtar och startar tjänsterna (första gången kan ta några minuter)');
  // RULARR_HOME/MEDIA_DIR in the environment win over .env – in here Docker's own paths are used,
  // .env has the computer's (so `docker compose up` also works directly on the computer)
  const hostEnv = a.hostDir && a.hostDir !== a.installDir ? { RULARR_HOME: host(a.hostDir), MEDIA_DIR: host(a.mediaDir) } : {};
  const compose = (...args) => run('docker', ['compose', '--project-directory', dir, '-f', path.join(dir, 'docker-compose.yml'), '--env-file', path.join(dir, '.env'), ...args], { cwd: dir, env: hostEnv }, log);
  if (vol && delugeConf) {
    await compose('create', '--remove-orphans');
    execFileSync('docker', ['run', '--rm', '-i', '-v', `${volName('deluge')}:/c`, 'alpine:3.20', 'sh', '-c',
      `[ -f /c/web.conf ] || { cat > /c/web.conf && chown -R ${a.puid}:${a.pgid} /c; }`], { input: delugeConf, stdio: ['pipe', 'pipe', 'pipe'] });
  }
  if (vol && qbConf) {
    // create containers and volumes without starting, put qBittorrent's settings in its volume (first time only)
    await compose('create', '--remove-orphans');
    execFileSync('docker', ['run', '--rm', '-i', '-v', `${volName('qbittorrent')}:/c`, 'alpine:3.20', 'sh', '-c',
      `mkdir -p /c/qBittorrent && [ -f /c/qBittorrent/qBittorrent.conf ] || { cat > /c/qBittorrent/qBittorrent.conf && chown -R ${a.puid}:${a.pgid} /c; }`], { input: qbConf, stdio: ['pipe', 'pipe', 'pipe'] });
  }
  await compose('up', '-d', '--remove-orphans');

  // reach the services: in a container we join the stack's network, otherwise via the host's ports
  const env = detectEnv();
  let base = id => `http://127.0.0.1:${g.ports[id] ?? SERVICES[id].port + Number(a.portOffset || 0)}`;
  if (env.inContainer) {
    try {
      execFileSync('docker', ['network', 'connect', `${a.project}_default`, os.hostname()], { stdio: 'pipe' });
    } catch { /* already connected */ }
    const internal = { qbittorrent: g.qbHost, deluge: g.delugeHost };
    base = id => `http://${internal[id] || id}:${SERVICES[id].port}`;
  }
  log('step', 'Kopplar ihop tjänsterna');
  // read a service's settings file (API keys) – from the folder or from the Docker volume
  const readConfig = (id, rel) => vol
    ? execFileSync('docker', ['run', '--rm', '-v', `${volName(id)}:/c:ro`, 'alpine:3.20', 'cat', `/c/${rel}`], { stdio: ['ignore', 'pipe', 'ignore'] }).toString()
    : fs.readFileSync(path.join(dir, 'config', id, rel), 'utf8');
  // Rularr itself: on the host network (Linux) via the computer's address, otherwise inside the stack network
  const rularrUrl = a.hostNetwork ? `http://${a.hostIp || '127.0.0.1'}:${g.ports.rularr}` : base('rularr');
  const result = await wire(a, { dir, qbHost: g.qbHost, g, on, base, readConfig, rularrUrl }, log);
  if (env.inContainer) { try { execFileSync('docker', ['network', 'disconnect', `${a.project}_default`, os.hostname()], { stdio: 'pipe' }); } catch {} }
  return { ...result, ports: g.ports, qbitPassword: a.qbitPassword !== a.password ? a.qbitPassword : null };
}

module.exports = { deploy, detectEnv, qbitHash };
