// Rularr — one place to rule them all: Jellyfin, Seerr, qBittorrent and the *arr stack on one page.
// Inga beroenden: Node 22 (fetch, streams).
'use strict';
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');

const os = require('node:os');
const createConfig = require('./config');
const hls = require('./hls');
const createPlugins = require('./plugins');
const createAdmin = require('./admin');
const createSubprep = require('./subprep');
const createSubOcr = require('./subocr');
const createEpisodePrio = require('./episodeprio');
const createArrHooks = require('./arrhooks');
const createShowcase = require('./showcase');
const createRatings = require('./ratings');
const createFed = require('./fed');
const createUpnp = require('./upnp');

const CFG = {
  port: Number(process.env.PORT || 8585),
  dataDir: process.env.DATA_DIR || '/data',
  publicDir: path.join(__dirname, 'public'),
  secureCookie: process.env.SECURE_COOKIE === 'true',
};
const config = createConfig({ dataDir: CFG.dataDir });

// home network address: configured, otherwise the machine's first regular IPv4 address
function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a.address) && !/^172\.(1[7-9]|2\d|3[01])\./.test(a.address)) return a.address;
    }
  }
  return '127.0.0.1';
}
// Copy the effective settings into CFG (read on every request, so changes apply immediately)
function applyConfig() {
  const e = config.effective();
  const s = e.services;
  Object.assign(CFG, {
    jellyfin: s.jellyfin.url, jellyfinKey: s.jellyfin.apiKey,
    seerr: s.seerr.enabled ? s.seerr.url : '', seerrKey: s.seerr.apiKey,
    qbit: s.qbittorrent.enabled ? s.qbittorrent.url : '', qbitUser: s.qbittorrent.username, qbitPass: s.qbittorrent.password,
    deluge: s.deluge && s.deluge.enabled && !s.qbittorrent.enabled ? s.deluge.url : '', delugePass: s.deluge && s.deluge.password,
    sonarr: s.sonarr && s.sonarr.enabled !== false && s.sonarr.apiKey ? s.sonarr.url : '', sonarrKey: s.sonarr && s.sonarr.apiKey,
    radarr: s.radarr && s.radarr.enabled !== false && s.radarr.apiKey ? s.radarr.url : '', radarrKey: s.radarr && s.radarr.apiKey,
    haUrl: s.homeassistant.enabled ? s.homeassistant.url : '', haToken: s.homeassistant.token,
    publicUrl: (e.general.lanUrl || `http://${lanIp()}:${CFG.port}`).replace(/\/+$/, ''),
    publicHost: (e.general.publicHost || '').toLowerCase(),
    streamLog: !!e.general.streamLog,
    defaultQuality: e.general.defaultQuality || 'auto',
    loginShowcase: e.general.loginShowcase || 'lan',
    homeServices: e.general.homeServices == null ? 'Netflix, HBO Max, Amazon Prime Video, Apple TV' : String(e.general.homeServices),
    watchRegion: String(e.general.watchRegion || 'SE').toUpperCase().slice(0, 2),
    imdbRatings: e.general.imdbRatings !== false && e.general.imdbRatings !== 'false',
    fedUpnp: e.general.fedUpnp !== false && e.general.fedUpnp !== 'false',
    fedPort: Number(e.general.fedPort) || 0,
    fedUrl: e.general.fedUrl || '',
    setupDone: e.setupDone,
  });
  try { CFG.castIface = process.env.CAST_IFACE || new URL(CFG.publicUrl).hostname; } catch {}
  try { qbSid = null; } catch { /* defined further down on the first run */ }
}
applyConfig();
{ const save = config.save; config.save = p => { const r = save(p); applyConfig(); return r; }; }
const VERSION = '2.4.0';
const createCast = require('./cast');

// ---------- sessions (stored on disk so a restart doesn't sign anyone out) ----------
const SESS_FILE = path.join(CFG.dataDir, 'sessions.json');
let sessions = new Map();
try {
  sessions = new Map(Object.entries(JSON.parse(fs.readFileSync(SESS_FILE, 'utf8'))));
} catch { /* first start */ }
let saveTimer = null;
function saveSessions() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(CFG.dataDir, { recursive: true });
      fs.writeFileSync(SESS_FILE, JSON.stringify(Object.fromEntries(sessions)), { mode: 0o600 });
    } catch (e) { console.error('Could not save sessions:', e.message); }
  }, 500);
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { const v = part.slice(i + 1).trim(); try { out[part.slice(0, i).trim()] = decodeURIComponent(v); } catch { out[part.slice(0, i).trim()] = v; } }
  }
  return out;
}
const SESSION_MAX_AGE = 90 * 24 * 3600e3;
const sessionValid = s => s && (!s.created || Date.now() - s.created < SESSION_MAX_AGE);
function getSession(req) {
  const sid = parseCookies(req).mh_sid;
  const s = sid ? sessions.get(sid) : null;
  if (s && !sessionValid(s)) { sessions.delete(sid); saveSessions(); return null; }
  return s || null;
}
// old sessions are dropped once a day (and at start)
function pruneSessions() { let n = 0; for (const [k, v] of sessions) if (!sessionValid(v)) { sessions.delete(k); n++; } if (n) saveSessions(); }
setTimeout(pruneSessions, 10e3); setInterval(pruneSessions, 24 * 3600e3);

function jfAuthHeader(s) {
  const parts = [`Client="${(s && s.client) || 'Rularr'}"`, `Device="${(s && s.device) || 'Rularr Web'}"`, `DeviceId="${s ? s.deviceId : 'rularr-login'}"`, `Version="${VERSION}"`];
  if (s && s.token) parts.push(`Token="${s.token}"`);
  return 'MediaBrowser ' + parts.join(', ');
}

// ---------- helpers ----------
function send(res, status, body, headers = {}) {
  const isObj = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
  const data = isObj ? JSON.stringify(body) : body ?? '';
  res.writeHead(status, {
    'Content-Type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(data);
}
async function readBody(req, limit = 1e6) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('För stor förfrågan'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
async function readJson(req) {
  const b = await readBody(req);
  if (!b.length) return {};
  try { return JSON.parse(b.toString('utf8')); } catch { throw Object.assign(new Error('Ogiltig JSON'), { status: 400 }); }
}

// sent with every answer: no MIME sniffing, no framing by other sites (clickjacking), and no Referer – stream URLs
// carry the user's Jellyfin token
const SEC_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "frame-ancestors 'self'", 'Referrer-Policy': 'no-referrer' };

// The visitor's address. Behind a reverse proxy/tunnel on this machine or the home network every request comes from
// the proxy, so take the address it passes on in X-Forwarded-For (only from a local proxy – anyone else could fake it).
const isPrivateIp = ip => ip === '127.0.0.1' || ip === '::1' || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|f[cd][0-9a-f]{2}:|fe80:)/i.test(ip);
function clientIp(req) {
  const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim().replace(/^::ffff:/, '')).filter(Boolean);
  if (isPrivateIp(ip) && xff.length && net.isIP(xff[xff.length - 1])) return xff[xff.length - 1];
  return ip;
}

const PASS_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag', 'last-modified', 'expires', 'content-disposition'];

// Streams a response from upstream to the client (supports Range for video).
async function pipeUpstream(req, res, url, init) {
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  let up;
  try {
    up = await fetch(url, { ...init, signal: ac.signal, redirect: 'manual' });
  } catch (e) {
    if (!res.headersSent && !ac.signal.aborted) send(res, 502, { error: 'Tjänsten svarar inte', detail: e.message });
    return;
  }
  const headers = {};
  for (const h of PASS_HEADERS) {
    const v = up.headers.get(h);
    if (v) headers[h] = v;
  }
  if (up.headers.get('content-encoding')) delete headers['content-length'];
  if (up.status >= 300 && up.status < 400 && up.headers.get('location')) headers.location = up.headers.get('location');
  res.writeHead(up.status, headers);
  if (!up.body || req.method === 'HEAD') return res.end();
  Readable.fromWeb(up.body).on('error', () => res.destroy()).pipe(res);
}

// A tunnel or reverse proxy on this machine or the home network (cloudflared, Caddy, nginx, NetBird's proxy …) that
// terminated https and passes the request on as http says so with X-Forwarded-Proto – library sharing accepts that
// (the connection from outside was encrypted; peers authenticate with their token)
function fromLocalHttpsProxy(req) {
  const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return isPrivateIp(ip) && String(req.headers['x-forwarded-proto'] || '').toLowerCase().split(',')[0].trim() === 'https';
}

// ---------- HLS segments: survive impatient players ----------
// Starting a stream deep into a big file (4K remux, audio converted) can take Jellyfin longer than an Apple TV waits
// for the first segment: AVPlayer gives up after ~3 s and asks again, five times, then fails ("Cannot open"). Aborting
// our upstream request with each attempt made Jellyfin start over every time. Instead the fetch carries on, and a new
// request for the same segment joins it (or gets it from a short cache).
const segFlights = new Map();            // url → { promise, done, t }
const SEG_RE = /\/hls1\/[^/]+\/-?\d+\.(mp4|m4s|ts)$/i;
function fetchSegmentShared(url, headers) {
  const now = Date.now();
  for (const [k, v] of segFlights) if (v.done && now - v.t > 30e3) segFlights.delete(k);
  let f = segFlights.get(url);
  if (!f) {
    f = { done: false, t: now };
    f.promise = (async () => {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(120e3) });
      const buf = Buffer.from(await r.arrayBuffer());
      const h = {};
      for (const n of PASS_HEADERS) { const v = r.headers.get(n); if (v) h[n] = v; }
      h['content-length'] = String(buf.length);
      return { status: r.status, headers: h, buf };
    })();
    f.promise.then(() => {}, () => {}).finally(() => {
      f.done = true; f.t = Date.now();
      // keep only small ones around (a 4K segment can be tens of MB): drop big ones once delivered
      setTimeout(() => { if (segFlights.get(url) === f) segFlights.delete(url); }, 30e3);
    });
    segFlights.set(url, f);
  }
  return f.promise;
}

// ---------- Jellyfin proxy (/jf/*) — uses the user's own token ----------
const DLNA_FEATURES = {
  seek: 'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000',
  stream: 'DLNA.ORG_OP=00;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=01100000000000000000000000000000',
};
// Diagnostics: log video/subtitle requests (short form)
const STREAM_LOG = true; // controlled by CFG.streamLog (Settings → Rularr)
// Playback log lines ([stream] requests, [player] client events) are also written to /data/logs/playback.log
// (rotated at 5 MB) so they survive restarts – that's where to look when something didn't play.
const PLAYLOG = path.join(CFG.dataDir, 'logs', 'playback.log');
try { fs.mkdirSync(path.dirname(PLAYLOG), { recursive: true }); } catch {}
function playlog(line) {
  console.log(line);
  try {
    if (fs.statSync(PLAYLOG).size > 5e6) fs.renameSync(PLAYLOG, PLAYLOG + '.1');
  } catch { /* no file yet */ }
  try { fs.appendFileSync(PLAYLOG, `${new Date().toISOString()} ${line}\n`); } catch {}
}
function logStream(req, s, subpath, status, ms, bytes) {
  if (!CFG.streamLog) return;
  const p = subpath.split('?')[0].replace(/^\/videos\/[0-9a-f-]+\//i, '').replace(/[0-9a-f]{32}\//i, '');
  if (!/m3u8|\.mp4|\.vtt|\.ts|stream/i.test(p)) return;
  const rawUa = req.headers['user-agent'] || '';
  // Apple TV / iPhone are recognised; unknown receivers (e.g. Samsung's AirPlay) are logged with their own identity
  const ua = /AppleTV|Apple TV/i.test(rawUa) ? 'AppleTV'
    : /iPhone|iPad|Macintosh/i.test(rawUa) ? 'Safari'
    : `OTHER(${rawUa.slice(0, 60)}) ${req.socket.remoteAddress}`;
  playlog(`[stream] ${s ? s.name : '?'} ${ua} ${req.method} ${p} ${req.headers.range ? '(' + req.headers.range + ') ' : ''}→ ${status} ${bytes != null ? Math.round(bytes / 1024) + 'kB ' : ''}${ms}ms`);
}

// GET without fetch's 5-minute header timeout: Jellyfin answers a first subtitle request only after reading the whole
// video file, and an aborted request can cancel that extraction – so it must be allowed to take as long as it takes.
function longGet(url, headers) {
  const http = url.startsWith('https:') ? require('node:https') : require('node:http');
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

async function jellyfinProxy(req, res, s, subpath, opts = {}) {
  const t0 = Date.now();
  const pi = subpath.match(/^\/Items\/([0-9a-f]{32})(\/PlaybackInfo)?\?/i);
  if (pi) subprep.prioritize(pi[1]);
  else if (/^\/videos\//i.test(subpath)) subprep.streaming();
  let dlna = null;
  const m = subpath.match(/([?&])mhdlna=(seek|stream)(&?)/);
  if (m) {
    dlna = m[2];
    subpath = subpath.replace(m[0], m[3] ? m[1] : '');
    res.setHeader('transferMode.dlna.org', 'Streaming');
    res.setHeader('contentFeatures.dlna.org', DLNA_FEATURES[dlna]);
  }
  const url = CFG.jellyfin + subpath;
  // HLS subtitles: Jellyfin tags the WebVTT segments with MPEGTS:900000 (10 s, meant for its old TS format),
  // but the fMP4 video starts at 0 (-copyts -start_at_zero). Safari follows the tag → the text came 10 s late.
  if (req.method === 'GET' && /\/subtitles\/\d+\/stream\.vtt$/i.test(subpath.split('?')[0])) {
    // The first request for an embedded subtitle makes Jellyfin read the whole video file (minutes for a big MKV),
    // and AVPlayer won't start the film until the subtitle segment arrives – it just spins (and gives up on a request
    // after ~13 s and asks again). So: wait at most 6 s,
    // then answer an empty segment and let the film play; the request to Jellyfin is NOT aborted (that could cancel
    // the extraction), so it finishes in the background and later segments get the real text.
    const pending = longGet(url, { Authorization: jfAuthHeader(s), 'Accept-Encoding': 'identity' });
    pending.catch(e => playlog(`[stream] subtitle extraction failed: ${e.message}`));
    const r = await Promise.race([pending, new Promise(ok => setTimeout(() => ok(null), 6000))]).catch(() => null);
    if (!r) {
      logStream(req, s, subpath + ' (not extracted yet – empty segment, playback goes on)', 200, Date.now() - t0, 0);
      // a valid, empty segment – with the same timestamp mapping as the real ones (Apple's HLS needs it)
      return send(res, 200, 'WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000\n\n', { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store' });
    }
    const body = hls.fixVttTimestamps(r.text);
    logStream(req, s, subpath, r.status, Date.now() - t0, body.length);
    return send(res, r.status, body, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-cache' });
  }
  // HLS master playlist: with tone mapping on, Jellyfin adds SDR variants transcoded from 4K.
  // Safari/Apple TV like to switch to them → the copied stream is killed and everything stalls.
  // Apple devices tone-map HDR themselves, so we keep only the first variant (the original).
  if (req.method === 'GET' && /\/master\.m3u8$/i.test(subpath.split('?')[0])) {
    const r = await fetch(url, { headers: { Authorization: jfAuthHeader(s), 'Accept-Encoding': 'identity' } });
    let text = await r.text();
    const appleTv = /AppleTV|Apple TV|tvOS/i.test(req.headers['user-agent'] || '');
    if (r.ok) {
      const q = new URL(subpath, 'http://x').searchParams;
      const itemId = (subpath.match(/\/videos\/([^/]+)\/master\.m3u8/i) || [])[1];
      const m = hls.rewriteMaster(text, { appleTv, query: q, itemId });
      text = m.text;
      const notes = [m.removed ? `${m.removed} SDR variants removed` : '', m.addedSubtitle ? 'subtitle rendition added' : ''].filter(Boolean).join(', ');
      logStream(req, s, subpath + (notes ? ` (${notes})` : ''), r.status, Date.now() - t0, text.length);
    }
    return send(res, r.status, text, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-cache' });
  }
  const headers = {
    Authorization: jfAuthHeader(s),
    'Accept-Encoding': 'identity',
  };
  for (const h of ['range', 'accept', 'content-type', 'if-none-match', 'if-modified-since']) {
    if (req.headers[h]) headers[h] = req.headers[h];
  }
  let body;
  if (opts.body !== undefined) body = opts.body;
  else if (!['GET', 'HEAD'].includes(req.method)) body = await readBody(req, 5e6);
  let done = false;
  res.on('finish', () => { done = true; logStream(req, s, subpath, res.statusCode, Date.now() - t0, Number(res.getHeader('content-length')) || null); });
  res.on('close', () => { if (!done) logStream(req, s, subpath, 'ABORTED', Date.now() - t0, null); });
  if (req.method === 'GET' && !req.headers.range && SEG_RE.test(subpath.split('?')[0])) {
    try {
      const seg = await fetchSegmentShared(url, headers);
      if (!res.writableEnded && !res.destroyed) { res.writeHead(seg.status, seg.headers); res.end(seg.buf); }
    } catch (e) {
      if (!res.headersSent && !res.destroyed) send(res, 502, { error: 'Jellyfin svarar inte', detail: e.message });
    }
    return;
  }
  return pipeUpstream(req, res, url, { method: req.method, headers, body });
}

// ---------- skip intro / recap / credits ----------
// Where an episode's intro, recap and end credits are, in seconds – for the "Skip intro" and "Next episode" buttons
// in every app. From Jellyfin's media segments (filled by a segment plugin, e.g. Intro Skipper) and, where those are
// missing, from chapter names ("Intro", "Opening", "Credits" …). The user's own token: only what they may see.
const SEG_CHAPTER = {
  intro: /^(intro|opening|op|opening credits|title sequence|theme song|öppning|vinjett|signatur)\b/i,
  recap: /^(recap|previously( on)?|tidigare|sammanfattning)\b/i,
  credits: /^(credits|end credits|closing credits|ending|ed|outro|eftertexter|sluttexter)\b/i,
};
const segCache = new Map();   // itemId → { t, v }

// ---------- per-user playback preferences (all apps): /api/prefs ----------
// Stored by Jellyfin user id, so the choice follows the person to every device. autoSkipIntro: skip intros and
// recaps by itself instead of showing the button.
const PREFS_FILE = path.join(CFG.dataDir, 'prefs.json');
const PREF_DEFAULTS = { autoSkipIntro: false };
let prefs = {};
try { prefs = JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8')); } catch { /* none yet */ }
const userPrefs = uid => ({ ...PREF_DEFAULTS, ...(prefs[uid] || {}) });
function setUserPrefs(uid, patch) {
  const next = userPrefs(uid);
  for (const k of Object.keys(PREF_DEFAULTS)) if (typeof patch[k] === typeof PREF_DEFAULTS[k]) next[k] = patch[k];
  prefs[uid] = next;
  try { fs.writeFileSync(PREFS_FILE + '.tmp', JSON.stringify(prefs), { mode: 0o600 }); fs.renameSync(PREFS_FILE + '.tmp', PREFS_FILE); }
  catch (e) { console.error('Could not save preferences:', e.message); }
  return next;
}
async function mediaSegments(s, id) {
  const hit = segCache.get(id);
  if (hit && Date.now() - hit.t < 3600e3) return hit.v;
  const get = p => fetch(CFG.jellyfin + p, { headers: { Authorization: jfAuthHeader(s) }, signal: AbortSignal.timeout(8000) })
    .then(r => (r.ok ? r.json() : null)).catch(() => null);
  const [seg, item] = await Promise.all([get(`/MediaSegments/${id}`), get(`/Items/${id}?userId=${s.userId}&Fields=Chapters`)]);
  if (!item) return { intro: null, recap: null, credits: null };
  const runtime = item.RunTimeTicks ? item.RunTimeTicks / 1e7 : 0;
  const v = { intro: null, recap: null, credits: null };
  for (const x of (seg && seg.Items) || []) {
    const k = { Intro: 'intro', Recap: 'recap', Outro: 'credits' }[x.Type];
    if (k && !v[k] && x.EndTicks > x.StartTicks) v[k] = { start: x.StartTicks / 1e7, end: x.EndTicks / 1e7 };
  }
  const ch = (item.Chapters || []).map(c => ({ name: String(c.Name || '').trim(), start: (c.StartPositionTicks || 0) / 1e7 }));
  ch.forEach((c, i) => {
    const end = i + 1 < ch.length ? ch[i + 1].start : runtime;
    for (const k of Object.keys(SEG_CHAPTER)) {
      if (v[k] || !SEG_CHAPTER[k].test(c.name) || !(end > c.start)) continue;
      if (k !== 'credits' && end - c.start > 300) continue;           // longer than 5 minutes is no intro/recap
      v[k] = { start: c.start, end };
    }
  });
  // end credits sit at the end: a "credits" chapter in the first two thirds is something else
  if (v.credits && runtime && v.credits.start < runtime * 0.66) v.credits = null;
  segCache.set(id, { t: Date.now(), v });
  if (segCache.size > 2000) segCache.delete(segCache.keys().next().value);
  return v;
}

// ---------- upcoming episodes (Sonarr's calendar) ----------
// New episodes of the series in Sonarr over the next weeks – also seasons Sonarr doesn't fetch (unmonitored): you
// still want to know what's coming. For "Upcoming episodes" on Home (web and Apple TV).
let upcomingCache = { t: 0, v: null };
async function upcoming() {
  if (upcomingCache.v && Date.now() - upcomingCache.t < 15 * 60e3) return upcomingCache.v;
  if (!CFG.sonarr) return [];
  const start = new Date(Date.now() - 6 * 3600e3).toISOString(), end = new Date(Date.now() + 21 * 864e5).toISOString();
  const r = await fetch(`${CFG.sonarr.replace(/\/+$/, '')}/api/v3/calendar?${new URLSearchParams({ start, end, includeSeries: 'true', unmonitored: 'true' })}`,
    { headers: { 'X-Api-Key': CFG.sonarrKey }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw Object.assign(new Error(`Sonarr ${r.status}`), { status: 502 });
  const v = (await r.json()).filter(e => e.seasonNumber > 0).map(e => {
    const img = type => ((e.series && e.series.images) || []).find(i => i.coverType === type);
    return {
      seriesTitle: e.series && e.series.title, tvdbId: e.series && e.series.tvdbId, tmdbId: e.series && e.series.tmdbId,
      season: e.seasonNumber, episode: e.episodeNumber, title: e.title, airDateUtc: e.airDateUtc, hasFile: !!e.hasFile,
      poster: (img('poster') || {}).remoteUrl || null, fanart: (img('fanart') || {}).remoteUrl || null,
    };
  }).sort((a, b) => String(a.airDateUtc).localeCompare(String(b.airDateUtc)));
  upcomingCache = { t: Date.now(), v };
  return v;
}

// ---------- Seerr ----------
async function seerrFetch(p, { method = 'GET', body, userId } = {}) {
  const headers = { 'X-Api-Key': CFG.seerrKey, Accept: 'application/json' };
  if (userId) headers['X-Api-User'] = String(userId);
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(CFG.seerr + '/api/v1' + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
  if (!r.ok) throw Object.assign(new Error((data && data.message) || `Seerr ${r.status}`), { status: r.status, data });
  return data;
}

async function findSeerrUser(jellyfinUserId) {
  const d = await seerrFetch('/user?take=500');
  const u = d.results.find(x => x.jellyfinUserId === jellyfinUserId);
  return u ? u.id : null;
}

async function ensureSeerrUser(s) {
  if (s.seerrUserId) return s.seerrUserId;
  let id = await findSeerrUser(s.userId);
  if (!id) {
    // Import the Jellyfin user into Seerr (same as when they sign in to Seerr the first time)
    await seerrFetch('/user/import-from-jellyfin', { method: 'POST', body: { jellyfinUserIds: [s.userId] } });
    id = await findSeerrUser(s.userId);
  }
  if (!id) throw Object.assign(new Error('Hittade inget Seerr-konto för din användare'), { status: 403 });
  s.seerrUserId = id;
  saveSessions();
  return id;
}

// Small cache for titles in the request list
const titleCache = new Map();
// the user's language (set by the web app in the rularr_lang cookie) – Seerr returns titles and descriptions in it
// The language for texts from Seerr/TMDb: the web app's choice (cookie), else the device's (Accept-Language – the
// Apple TV app sends the TV's languages), else Swedish
function reqLang(req) {
  const m = /(?:^|;\s*)rularr_lang=(sv|en)/.exec(req.headers.cookie || '');
  if (m) return m[1];
  for (const part of String(req.headers['accept-language'] || '').split(',')) {
    const l = part.trim().slice(0, 2).toLowerCase();
    if (l === 'sv' || l === 'en') return l;
    if (/^(nb|nn|no|da)$/.test(l)) return 'sv';      // Scandinavian: Swedish reads easier than English
  }
  return req.headers['accept-language'] ? 'en' : 'sv';
}

async function mediaTitle(type, tmdbId, lang = 'sv') {
  const key = type + ':' + tmdbId + ':' + lang;
  const hit = titleCache.get(key);
  if (hit && hit.t > Date.now() - 6 * 3600e3) return hit.v;
  const d = await seerrFetch(`/${type}/${tmdbId}?language=${lang}`);
  const v = {
    title: d.title || d.name,
    year: (d.releaseDate || d.firstAirDate || '').slice(0, 4),
    posterPath: d.posterPath,
    backdropPath: d.backdropPath,
  };
  titleCache.set(key, { t: Date.now(), v });
  return v;
}

function seerrQuery(params) {
  // Seerr is picky about encoding (e.g. "!" and "'") — encode everything strictly.
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => k + '=' + encodeURIComponent(String(v)).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()))
    .join('&');
}

// Seerr reads ?language= on /discover/movies and /discover/tv (only those two) as the ORIGINAL language: with
// language=sv "Popular series" was Swedish-made series only and Apple TV+ had none. Elsewhere it's the display
// language (Lejonkungen instead of The Lion King) – so it's left out just for these two.
const langFor = (path, lang) => (/^\/discover\/(tv|movies)$/.test(path) ? undefined : lang);
const DISCOVER = {
  trending: '/discover/trending',
  movies: '/discover/movies',
  tv: '/discover/tv',
  upcoming: '/discover/movies/upcoming',
  upcomingtv: '/discover/tv/upcoming',
};

// Networks and studios to browse by – worked out from what's popular right now (the networks behind popular and
// trending series, the studios behind popular films), so no names are built in anywhere. Cached for 6 hours.
const browseSources = new Map();     // lang → { t, v }
async function findBrowseSources(lang) {
  const hit = browseSources.get(lang);
  if (hit && Date.now() - hit.t < 6 * 3600e3) return hit.v;
  const tv = new Set(), movie = new Set();
  const lists = [['/discover/tv', 1], ['/discover/tv', 2], ['/discover/tv', 3], ['/discover/trending', 1], ['/discover/trending', 2],
                 ['/discover/movies', 1], ['/discover/movies', 2], ['/discover/movies', 3]];
  for (const [p, page] of lists) {
    try {
      const d = await seerrFetch(p + '?' + seerrQuery({ page, language: langFor(p, lang) }));
      for (const r of d.results || []) {
        if (r.mediaType === 'tv' || p === '/discover/tv') tv.add(r.id);
        else if (r.mediaType === 'movie' || p === '/discover/movies') movie.add(r.id);
      }
    } catch { /* one list failing is fine */ }
  }
  const count = new Map();   // key → { id, name, n }
  const add = (kind, x) => { if (!x || !x.id || !x.name) return; const k = kind + x.id; const c = count.get(k) || { kind, id: x.id, name: x.name, n: 0 }; c.n++; count.set(k, c); };
  const jobs = [...[...tv].slice(0, 60).map(id => ['tv', id]), ...[...movie].slice(0, 60).map(id => ['movie', id])];
  for (let i = 0; i < jobs.length; i += 6) {
    await Promise.all(jobs.slice(i, i + 6).map(async ([type, id]) => {
      try {
        const d = await seerrFetch(`/${type}/${id}?language=${lang}`);
        if (type === 'tv') (d.networks || []).forEach(x => add('network', x));
        else (d.productionCompanies || []).forEach(x => add('studio', x));
      } catch { /* skip */ }
    }));
  }
  const top = kind => [...count.values()].filter(c => c.kind === kind && c.n >= 2).sort((a, b) => b.n - a.n).slice(0, 16).map(({ id, name }) => ({ id, name }));
  const v = { networks: top('network'), studios: top('studio') };
  browseSources.set(lang, { t: Date.now(), v });
  return v;
}

// "Popular on …" rows for the home screens: which streaming services is decided here, on the server (settings: general
// homeServices + watchRegion) – the apps just show the rows they get. Names are matched exactly against TMDb's provider
// list for the country, so "HBO Max" doesn't also pick "HBO Max Amazon Channel". Provider list cached for a day.
const providerLists = new Map();     // region → { t, v: [{ id, name }] }
async function homeRows(lang) {
  const names = String(CFG.homeServices || '').split(',').map(x => x.trim()).filter(Boolean);
  if (!names.length || !CFG.seerr) return [];
  const region = CFG.watchRegion || 'SE';
  let hit = providerLists.get(region);
  if (!hit || Date.now() - hit.t > 24 * 3600e3) {
    const list = await seerrFetch(`/watchproviders/tv?watchRegion=${region}`).catch(() => null);
    if (!Array.isArray(list)) return [];
    hit = { t: Date.now(), v: list.map(p => ({ id: p.id, name: p.name })) };
    providerLists.set(region, hit);
  }
  const rows = [];
  for (const n of names) {
    const p = hit.v.find(x => x.name.toLowerCase() === n.toLowerCase());
    if (!p) continue;
    rows.push({ title: (lang === 'en' ? 'Popular on ' : 'Populärt på ') + p.name, name: p.name, mediaType: 'tv', path: `/api/seerr/browse/provider/tv/${p.id}` });
  }
  return rows;
}

async function seerrApi(req, res, s, sub, url) {
  const q = url.searchParams;
  const lang = reqLang(req);
  const asUser = s.seerrUserId || undefined;
  if (req.method === 'GET' && sub.startsWith('/discover/')) {
    const key = sub.slice('/discover/'.length);
    if (!DISCOVER[key]) return send(res, 404, { error: 'Okänd lista' });
    return send(res, 200, await seerrFetch(DISCOVER[key] + '?' + seerrQuery({ page: q.get('page') || 1, language: langFor(DISCOVER[key], lang) }), { userId: asUser }));
  }
  if (req.method === 'GET' && sub === '/search') {
    return send(res, 200, await seerrFetch('/search?' + seerrQuery({ query: q.get('query') || '', page: q.get('page') || 1, language: lang }), { userId: asUser }));
  }
  let m;
  if (req.method === 'GET' && sub === '/browse') return send(res, 200, await findBrowseSources(lang));
  if (req.method === 'GET' && sub === '/home') return send(res, 200, { rows: await homeRows(lang) });
  // what's popular on one streaming service in the configured country (TMDb watch provider id), paged
  if (req.method === 'GET' && (m = sub.match(/^\/browse\/provider\/(tv|movie)\/(\d+)$/))) {
    return send(res, 200, await seerrFetch(`/discover/${m[1] === 'tv' ? 'tv' : 'movies'}?` + seerrQuery({
      page: Math.max(1, Number(q.get('page')) || 1), watchRegion: CFG.watchRegion || 'SE',   // no language here (see langFor)
      watchProviders: m[2], sortBy: 'popularity.desc' }), { userId: asUser }));
  }
  // browse by TV network, film studio or genre (TMDb ids), paged
  if (req.method === 'GET' && (m = sub.match(/^\/browse\/(network|studio|moviegenre|tvgenre)\/(\d+)$/))) {
    const path = { network: '/discover/tv/network/', studio: '/discover/movies/studio/', moviegenre: '/discover/movies/genre/', tvgenre: '/discover/tv/genre/' }[m[1]] + m[2];
    return send(res, 200, await seerrFetch(path + '?' + seerrQuery({ page: Math.max(1, Number(q.get('page')) || 1), language: lang }), { userId: asUser }));
  }
  if (req.method === 'GET' && (m = sub.match(/^\/genres\/(movie|tv)$/))) {
    return send(res, 200, await seerrFetch(`/genres/${m[1]}?language=${lang}`, { userId: asUser }));
  }
  if (req.method === 'GET' && (m = sub.match(/^\/(movie|tv)\/(\d+)$/))) {
    return send(res, 200, await seerrFetch(`/${m[1]}/${m[2]}?language=${lang}`, { userId: asUser }));
  }
  if (req.method === 'GET' && (m = sub.match(/^\/(movie|tv)\/(\d+)\/(recommendations|similar)$/))) {
    return send(res, 200, await seerrFetch(`/${m[1]}/${m[2]}/${m[3]}?` + seerrQuery({ page: 1, language: lang }), { userId: asUser }));
  }
  if (req.method === 'GET' && (m = sub.match(/^\/person\/(\d+)$/))) {
    // the biography is rarely in Swedish – take the English one then
    const [sv, en] = await Promise.all([seerrFetch(`/person/${m[1]}?language=${lang}`, { userId: asUser }), seerrFetch(`/person/${m[1]}?language=en`, { userId: asUser }).catch(() => ({}))]);
    return send(res, 200, { ...sv, biography: sv.biography || en.biography || '', biographyLang: sv.biography ? 'sv' : 'en' });
  }
  if (req.method === 'GET' && (m = sub.match(/^\/person\/(\d+)\/combined_credits$/))) {
    return send(res, 200, await seerrFetch(`/person/${m[1]}/combined_credits?language=${lang}`, { userId: asUser }));
  }
  if (req.method === 'GET' && sub === '/requests') {
    const filter = q.get('mine') === '1' ? { requestedBy: await ensureSeerrUser(s) } : {};
    const fl = ['all', 'pending', 'approved', 'processing', 'available', 'unavailable', 'failed'].includes(q.get('filter')) ? q.get('filter') : 'all';
    const d = await seerrFetch('/request?' + seerrQuery({ take: Math.min(Number(q.get('take') || 20), 50), skip: q.get('skip') || 0, sort: 'added', filter: fl, ...filter }), { userId: asUser });
    const results = await Promise.all(d.results.map(async r => {
      let info = {};
      try { info = await mediaTitle(r.type, r.media.tmdbId, lang); } catch { /* titel saknas */ }
      return {
        id: r.id,
        status: r.status, // 1 waiting for approval, 2 approved, 3 declined, 4 failed, 5 done
        type: r.type,
        createdAt: r.createdAt,
        requestedBy: r.requestedBy && (r.requestedBy.displayName || r.requestedBy.jellyfinUsername),
        seasons: (r.seasons || []).map(x => x.seasonNumber),
        media: {
          tmdbId: r.media.tmdbId,
          status: r.media.status,
          jellyfinMediaId: r.media.jellyfinMediaId,
          downloadStatus: (r.media.downloadStatus || []).map(ds => ({ title: ds.title, size: ds.size, sizeLeft: ds.sizeLeft, timeLeft: ds.timeLeft, estimatedCompletionTime: ds.estimatedCompletionTime, status: ds.status })),
        },
        ...info,
      };
    }));
    return send(res, 200, { pageInfo: d.pageInfo, results });
  }
  if (req.method === 'POST' && sub === '/request') {
    const b = await readJson(req);
    const body = { mediaType: b.mediaType === 'tv' ? 'tv' : 'movie', mediaId: Number(b.mediaId) };
    if (!body.mediaId) return send(res, 400, { error: 'mediaId saknas' });
    if (body.mediaType === 'tv') body.seasons = Array.isArray(b.seasons) && b.seasons.length ? b.seasons.map(Number) : 'all';
    const userId = await ensureSeerrUser(s);
    return send(res, 200, await seerrFetch('/request', { method: 'POST', body, userId }));
  }
  if (req.method === 'DELETE' && (m = sub.match(/^\/request\/(\d+)$/))) {
    const userId = await ensureSeerrUser(s);
    await seerrFetch(`/request/${m[1]}`, { method: 'DELETE', userId });
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'Okänd Seerr-väg' });
}

// ---------- qBittorrent ----------
let qbSid = null;
async function qbLogin() {
  const r = await fetch(CFG.qbit + '/api/v2/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: CFG.qbit },
    body: new URLSearchParams({ username: CFG.qbitUser, password: CFG.qbitPass }),
  });
  const cookie = r.headers.get('set-cookie') || '';
  const m = cookie.match(/(?:SID|QBT_SID_\d+)=[^;]+/);
  if (!m) throw Object.assign(new Error('Inloggning mot qBittorrent misslyckades'), { status: 502 });
  qbSid = m[0];
}
async function qbFetch(p, form) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!qbSid) await qbLogin();
    const r = await fetch(CFG.qbit + '/api/v2' + p, {
      method: form ? 'POST' : 'GET',
      headers: { Cookie: qbSid, Referer: CFG.qbit, ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form) : undefined,
    });
    if (r.status === 403 || r.status === 401) { qbSid = null; continue; }
    if (!r.ok) throw Object.assign(new Error(`qBittorrent ${r.status}`), { status: 502 });
    const t = await r.text();
    try { return JSON.parse(t); } catch { return t; }
  }
  throw Object.assign(new Error('qBittorrent nekade åtkomst'), { status: 502 });
}

// ---------- Deluge (instead of qBittorrent) ----------
// Its Web UI's JSON-RPC (/json): sign in with the password, make sure the web UI is connected to the daemon, then the
// same torrent list and actions as for qBittorrent – mapped to qBittorrent's shapes so the downloads panel is the same.
let delugeCookie = '';
async function delugeCall(method, params = [], retry = true) {
  const r = await fetch(CFG.deluge.replace(/\/+$/, '') + '/json', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: delugeCookie },
    body: JSON.stringify({ method, params, id: Date.now() }), signal: AbortSignal.timeout(15000),
  });
  const set = r.headers.get('set-cookie');
  if (set) delugeCookie = set.split(';')[0];
  const j = await r.json().catch(() => ({}));
  if (j.error) {
    // not signed in (code 1) → sign in once and try again
    if (retry && (j.error.code === 1 || /not authenticated/i.test(j.error.message || ''))) { await delugeLogin(); return delugeCall(method, params, false); }
    throw Object.assign(new Error(`Deluge: ${j.error.message || 'fel'}`), { status: 502 });
  }
  return j.result;
}
async function delugeLogin() {
  delugeCookie = '';
  const ok = await delugeCall('auth.login', [CFG.delugePass || 'deluge'], false);
  if (!ok) throw Object.assign(new Error('Deluge nekade lösenordet'), { status: 502 });
  // the web UI talks to a daemon; connect to the first one if it isn't already
  if (!(await delugeCall('web.connected', [], false))) {
    const hosts = await delugeCall('web.get_hosts', [], false);
    if (hosts && hosts[0]) await delugeCall('web.connect', [hosts[0][0]], false);
  }
}
const DELUGE_STATE = { Downloading: 'downloading', Seeding: 'uploading', Checking: 'checkingDL', Allocating: 'allocating', Moving: 'moving', Error: 'error' };
async function delugeTorrents() {
  const fields = ['name', 'state', 'progress', 'total_wanted', 'download_payload_rate', 'upload_payload_rate', 'eta', 'label',
    'num_seeds', 'num_peers', 'ratio', 'time_added', 'completed_time', 'total_remaining', 'is_finished'];
  const [list, stats] = await Promise.all([delugeCall('core.get_torrents_status', [{}, fields]), delugeCall('core.get_session_status', [['payload_download_rate', 'payload_upload_rate']]).catch(() => ({}))]);
  const torrents = Object.entries(list || {}).map(([hash, t]) => {
    const done = t.is_finished || t.progress >= 100;
    let state = DELUGE_STATE[t.state] || 'unknown';
    if (t.state === 'Paused') state = done ? 'pausedUP' : 'pausedDL';
    if (t.state === 'Queued') state = done ? 'queuedUP' : 'queuedDL';
    if (t.state === 'Downloading' && !t.download_payload_rate) state = 'stalledDL';
    return {
      hash, name: t.name, state, progress: (t.progress || 0) / 100, size: t.total_wanted || 0,
      dlspeed: t.download_payload_rate || 0, upspeed: t.upload_payload_rate || 0, eta: t.eta > 0 ? t.eta : 8640000, category: t.label || '',
      num_seeds: t.num_seeds || 0, num_leechs: t.num_peers || 0, ratio: t.ratio > 0 ? t.ratio : 0,
      added_on: t.time_added || 0, completion_on: t.completed_time || 0, amount_left: t.total_remaining || 0,
    };
  }).sort((a, b) => b.added_on - a.added_on);
  return { torrents, transfer: { dl: stats.payload_download_rate || 0, up: stats.payload_upload_rate || 0, status: 'connected' } };
}
async function delugeAction(action, hashes, deleteFiles) {
  if (action === 'stop') return delugeCall('core.pause_torrent', [hashes]);
  if (action === 'start') return delugeCall('core.resume_torrent', [hashes]);
  if (action === 'recheck') return delugeCall('core.force_recheck', [hashes]);
  if (action === 'delete') { for (const h of hashes) await delugeCall('core.remove_torrent', [h, !!deleteFiles]); return true; }
  throw Object.assign(new Error('Okänd åtgärd'), { status: 400 });
}

async function qbitApi(req, res, s, sub) {
  // Deluge instead of qBittorrent: the same two calls, the same answers
  if (!CFG.qbit && CFG.deluge) {
    if (req.method === 'GET' && sub === '/torrents') return send(res, 200, { ...(await delugeTorrents()), canControl: !!s.isAdmin, client: 'deluge' });
    if (req.method === 'POST' && sub === '/action') {
      if (!s.isAdmin) return send(res, 403, { error: 'Bara administratörer kan styra nedladdningar' });
      const b = await readJson(req);
      const hashes = (Array.isArray(b.hashes) ? b.hashes : [b.hashes]).filter(h => /^[a-f0-9]{40,64}$/i.test(String(h)));
      if (!hashes.length) return send(res, 400, { error: 'Inga giltiga torrents' });
      await delugeAction(b.action, hashes, b.deleteFiles);
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'Okänd nedladdningsväg' });
  }
  if (req.method === 'GET' && sub === '/torrents') {
    const [list, transfer] = await Promise.all([qbFetch('/torrents/info?sort=added_on&reverse=true'), qbFetch('/transfer/info')]);
    const torrents = list.map(t => ({
      hash: t.hash, name: t.name, state: t.state, progress: t.progress, size: t.size,
      dlspeed: t.dlspeed, upspeed: t.upspeed, eta: t.eta, category: t.category,
      num_seeds: t.num_seeds, num_leechs: t.num_leechs, ratio: t.ratio,
      added_on: t.added_on, completion_on: t.completion_on, amount_left: t.amount_left,
    }));
    return send(res, 200, {
      torrents,
      transfer: { dl: transfer.dl_info_speed, up: transfer.up_info_speed, status: transfer.connection_status },
      canControl: !!s.isAdmin,
    });
  }
  if (req.method === 'POST' && sub === '/action') {
    if (!s.isAdmin) return send(res, 403, { error: 'Bara administratörer kan styra nedladdningar' });
    const b = await readJson(req);
    const hashes = (Array.isArray(b.hashes) ? b.hashes : [b.hashes]).filter(h => /^[a-f0-9]{40,64}$/i.test(String(h))).join('|');
    if (!hashes) return send(res, 400, { error: 'Inga giltiga torrents' });
    const map = { stop: '/torrents/stop', start: '/torrents/start', delete: '/torrents/delete', recheck: '/torrents/recheck' };
    if (!map[b.action]) return send(res, 400, { error: 'Okänd åtgärd' });
    const form = { hashes };
    if (b.action === 'delete') form.deleteFiles = b.deleteFiles ? 'true' : 'false';
    await qbFetch(map[b.action], form);
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'Okänd qBittorrent-väg' });
}

// ---------- inloggning ----------
const loginAttempts = new Map();
setInterval(() => { for (const [k, a] of loginAttempts) if (Date.now() - a.t > 15 * 60e3) loginAttempts.delete(k); }, 10 * 60e3);
async function login(req, res) {
  const ip = clientIp(req);
  const a = loginAttempts.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60e3) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 10) return send(res, 429, { error: 'För många försök, vänta en stund' });
  const b = await readJson(req);
  const deviceId = crypto.randomBytes(12).toString('hex');
  const r = await fetch(CFG.jellyfin + '/Users/AuthenticateByName', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: jfAuthHeader({ deviceId }) },
    body: JSON.stringify({ Username: String(b.username || ''), Pw: String(b.password || '') }),
  });
  if (!r.ok) {
    a.n++; loginAttempts.set(ip, a);
    return send(res, 401, { error: 'Fel användarnamn eller lösenord' });
  }
  loginAttempts.delete(ip);
  const client = /^Rularr TV$/.test(b.client || '') ? 'Rularr TV' : undefined;
  return createSession(req, res, await r.json(), { deviceId, device: client ? String(b.device || 'Apple TV').replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40) : undefined, client });
}
// a Jellyfin authentication result → Rularr session + cookie (sign-in and TV pairing)
async function createSession(req, res, d, { deviceId, device, client } = {}) {
  const s = {
    token: d.AccessToken, userId: d.User.Id, name: d.User.Name,
    isAdmin: !!(d.User.Policy && d.User.Policy.IsAdministrator),
    serverId: d.ServerId, deviceId: deviceId || d.SessionInfo?.DeviceId, created: Date.now(), seerrUserId: null,
    ...(device ? { device } : {}), ...(client ? { client } : {}),
  };
  try { s.seerrUserId = await findSeerrUser(s.userId); } catch { /* Seerr down — try later */ }
  if (s.isAdmin && !CFG.jellyfinKey) {
    try {
      await fetch(CFG.jellyfin + '/Auth/Keys?app=Rularr', { method: 'POST', headers: { Authorization: jfAuthHeader(s) } });
      const keys = await (await fetch(CFG.jellyfin + '/Auth/Keys', { headers: { Authorization: jfAuthHeader(s) } })).json();
      const k = (keys.Items || []).filter(x => x.AppName === 'Rularr').pop();
      if (k) { config.save({ services: { jellyfin: { apiKey: k.AccessToken } }, setupDone: true }); console.log('Jellyfin API key created for Rularr'); }
    } catch (e) { console.log('could not create a Jellyfin API key:', e.message); }
  }
  const sid = crypto.randomBytes(24).toString('hex');
  sessions.set(sid, s);
  saveSessions();
  const maxAge = 60 * 60 * 24 * 90;
  send(res, 200, publicUser(s), {
    'Set-Cookie': `mh_sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${CFG.secureCookie || req.socket.encrypted ? '; Secure' : ''}`,
  });
}
function publicUser(s) {
  return {
    name: s.name, userId: s.userId, isAdmin: s.isAdmin, deviceId: s.deviceId, hasSeerr: !!s.seerrUserId, streamToken: s.token,
    // which parts are enabled – the page hides what isn't there
    features: { seerr: !!(CFG.seerr && CFG.seerrKey), downloads: !!(CFG.qbit || CFG.deluge), downloadClient: CFG.qbit ? 'qbittorrent' : CFG.deluge ? 'deluge' : null, activity: !!CFG.jellyfinKey, tvCast: true, sharing: fed.enabled() },
    defaultQuality: CFG.defaultQuality,
    prefs: userPrefs(s.userId),
  };
}
async function logout(req, res) {
  const sid = parseCookies(req).mh_sid;
  const s = sid && sessions.get(sid);
  if (s) {
    fetch(CFG.jellyfin + '/Sessions/Logout', { method: 'POST', headers: { Authorization: jfAuthHeader(s) } }).catch(() => {});
    sessions.delete(sid);
    saveSessions();
  }
  send(res, 200, { ok: true }, { 'Set-Cookie': `mh_sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${CFG.secureCookie || req.socket.encrypted ? '; Secure' : ''}` });
}

// ---------- statiska filer ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
function serveStatic(req, res, pathname) {
  let p = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(CFG.publicDir, p));
  if (!file.startsWith(CFG.publicDir + path.sep)) return send(res, 403, 'Nej');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      // SPA-fallback
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
      return fs.createReadStream(path.join(CFG.publicDir, 'index.html')).pipe(res);
    }
    const ext = path.extname(file);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': p.startsWith('/vendor/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    fs.createReadStream(file).pipe(res);
  });
}

// ---------- activity: what others are watching ----------
const ITEM_KEYS = ['Id', 'Name', 'Type', 'SeriesName', 'SeriesId', 'ParentIndexNumber', 'IndexNumber', 'ProductionYear', 'ImageTags', 'SeriesPrimaryImageTag', 'ParentThumbItemId', 'ParentThumbImageTag', 'BackdropImageTags', 'ParentBackdropItemId', 'ParentBackdropImageTags', 'RunTimeTicks'];
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
// Jellyfin API with Rularr's admin key (any method)
async function jfApi(method, p, body) {
  const r = await fetch(CFG.jellyfin + p, {
    method, headers: { Authorization: `MediaBrowser Client="Rularr", Device="Rularr", DeviceId="rularr-server", Version="${VERSION}", Token="${CFG.jellyfinKey}"`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw Object.assign(new Error(`Jellyfin ${r.status} ${(await r.text()).slice(0, 120)}`), { status: 502 });
  const t = await r.text();
  try { return t ? JSON.parse(t) : null; } catch { return t; }
}
async function jfAdmin(p) {
  const r = await fetch(CFG.jellyfin + p, { headers: { Authorization: `MediaBrowser Token="${CFG.jellyfinKey}"` } });
  if (!r.ok) throw Object.assign(new Error(`Jellyfin ${r.status}`), { status: 502 });
  return r.json();
}
const showcase = createShowcase({ CFG, jfAdmin, send });
const ratings = createRatings({ CFG, seerrFetch });
const createTv = require('./tv');
// the plugin marketplace (more of the *arr ecosystem, installed and wired by Rularr – needs the Docker socket)
const plugins = createPlugins({ CFG, dataDir: CFG.dataDir, jfApi, svcUrl: id => (config.effective().services[id] || {}).url || '', svcKey: id => (config.effective().services[id] || {}).apiKey || '',
  prefix: process.env.RULARR_PLUGIN_PREFIX || '' });   // tests only: a sandbox stack's container-name prefix
const tv = createTv({ CFG, send, readJson, createSession, VERSION });
let recentCache = { t: 0, data: [] };
async function recentlyWatched() {
  if (Date.now() - recentCache.t < 60e3) return recentCache.data;
  const users = (await jfAdmin('/Users')).filter(u => !u.Policy.IsDisabled);
  const per = await Promise.all(users.map(async u => {
    const d = await jfAdmin(`/Items?userId=${u.Id}&SortBy=DatePlayed&SortOrder=Descending&IncludeItemTypes=Movie,Episode&Recursive=true&Limit=15&EnableTotalRecordCount=false&EnableImageTypes=Primary,Backdrop,Thumb`).catch(() => ({ Items: [] }));
    const seen = new Set();
    const out = [];
    for (const it of d.Items) {
      const ud = it.UserData || {};
      if (!ud.LastPlayedDate) continue;
      const key = it.SeriesId || it.Id; // one row per series and person
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        user: u.Name, userId: u.Id, date: ud.LastPlayedDate, played: !!ud.Played,
        percent: ud.PlayedPercentage || (ud.PlaybackPositionTicks && it.RunTimeTicks ? ud.PlaybackPositionTicks / it.RunTimeTicks * 100 : 0),
        item: pick(it, ITEM_KEYS),
      });
      if (out.length >= 6) break;
    }
    return out;
  }));
  const data = per.flat().sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 30);
  recentCache = { t: Date.now(), data };
  return data;
}
async function nowPlaying() {
  const sessions = await jfAdmin('/Sessions?activeWithinSeconds=600');
  return sessions.filter(s => s.NowPlayingItem && s.UserName).map(s => {
    const ps = s.PlayState || {};
    const ti = s.TranscodingInfo;
    return {
      user: s.UserName, userId: s.UserId, client: s.Client, device: s.DeviceName,
      paused: !!ps.IsPaused, position: (ps.PositionTicks || 0) / 1e7,
      duration: (s.NowPlayingItem.RunTimeTicks || 0) / 1e7,
      method: ps.PlayMethod || null,
      transcode: ti ? { video: ti.IsVideoDirect ? 'kopia' : ti.VideoCodec, audio: ti.IsAudioDirect ? 'kopia' : ti.AudioCodec, reasons: ti.TranscodeReasons } : null,
      item: pick(s.NowPlayingItem, ITEM_KEYS),
    };
  });
}
async function activityApi(req, res, s) {
  if (!CFG.jellyfinKey) return send(res, 200, { nowPlaying: [], recent: [], disabled: true });
  const [now, recent] = await Promise.all([nowPlaying().catch(() => []), recentlyWatched().catch(() => [])]);
  send(res, 200, { nowPlaying: now, recent, me: s.userId });
}

const admin = createAdmin({ config, send, readBody });
const subprep = createSubprep({ CFG });
// picture-only subtitles (Blu-ray PGS) in a user's language → text subtitles with OCR, next to the file
const subocr = createSubOcr({ CFG, quiet: subprep.quiet });
// series download in watching order: the next episode first (qBittorrent only)
const episodeprio = createEpisodePrio({ qbFetch, enabled: () => !!(CFG.qbit && CFG.qbitUser) });
// Sonarr/Radarr tell Rularr about every import → Jellyfin and the subtitles at once (not at the next scan)
const arrhooks = createArrHooks({ CFG, subprep, subocr });
const fed = createFed({ CFG, jfApi, jellyfinProxy, send, readJson, readBody, VERSION });
// UPnP: read the public address regularly; open the port only when sharing is in use and there's no domain set up
// (with a domain, the port is assumed to be forwarded already)
const upnp = createUpnp();
async function upnpTick() {
  await upnp.refresh();
  fed.net.upnp = upnp.state;
  if (upnp.state.externalIp && !upnp.state.cgnat) fed.net.externalIp = upnp.state.externalIp;
  if (CFG.fedUpnp && !CFG.publicHost && fed.active()) {
    const lan = fed.lanAddr();
    if (lan) await upnp.map(Number(CFG.fedPort || lan.port), lan.host, lan.port);
  }
  fed.announce();
}
setTimeout(upnpTick, 15e3);
// Bonjour: the Apple TV app finds Rularr on the home network
const mdns = require('./mdns')({
  getInfo: () => {
    const lan = fed.lanAddr() || {};
    return { name: fed.myName ? fed.myName() : 'Rularr', host: `rularr-${(os.hostname() || 'server').replace(/[^a-z0-9-]/gi, '').toLowerCase()}`, ip: lan.host || '', port: lan.port || CFG.port, txt: { v: VERSION, url: lan.host ? `http://${lan.host}:${lan.port}` : '' } };
  },
});
mdns.start();
setInterval(() => mdns.announce(), 10 * 60e3);
setInterval(upnpTick, 30 * 60e3);

// ---------- casting ----------
const cast = createCast({ CFG, jfAuthHeader });
async function castApi(req, res, s, sub, url) {
  if (req.method === 'GET' && sub === '/devices') return send(res, 200, await cast.devices(url.searchParams.get('refresh') === '1'));
  if (req.method === 'GET' && sub === '/status') return send(res, 200, await cast.status(s));
  if (req.method === 'POST' && sub === '/play') {
    const b = await readJson(req);
    if (typeof b.deviceId !== 'string' || !/^[0-9a-f]{32}$/i.test(String(b.itemId || ''))) return send(res, 400, { error: 'Ogiltig förfrågan' });
    for (const k of ['audioIndex', 'subIndex']) if (b[k] != null && !Number.isInteger(Number(b[k]))) return send(res, 400, { error: 'Ogiltig förfrågan' });
    return send(res, 200, await cast.play(s, b));
  }
  if (req.method === 'POST' && sub === '/control') return send(res, 200, await cast.control(s, await readJson(req)));
  return send(res, 404, { error: 'Okänd cast-väg' });
}

// ---------- router ----------
const server = http.createServer(async (req, res) => {
  if (req.mhHandled) return; // already redirected to https
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return send(res, 400, 'Bad request'); }
  const p = url.pathname;
  for (const [k, v] of Object.entries(SEC_HEADERS)) res.setHeader(k, v);
  // Jellyfin path for the proxies: from the normalized URL (no "..", no encoded dots) so what's checked is what's fetched
  const safeSub = prefixLen => (/%2f|%5c|%2e/i.test(url.pathname) ? null : url.pathname.slice(prefixLen) + url.search);
  try {
    // Cross-site requests that change something (CSRF): browsers send Origin – it must be this server.
    // (Apps and other servers send no Origin; sign-in cookies are SameSite=Lax as well.)
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin && (p.startsWith('/api/') || p.startsWith('/jf/') || p.startsWith('/peer/'))) {
      let oh = '';
      try { oh = new URL(req.headers.origin).host.toLowerCase(); } catch {}
      const hosts = [req.headers.host, req.headers['x-forwarded-host']].filter(Boolean).map(h => String(h).split(',')[0].trim().toLowerCase());
      if (!hosts.includes(oh)) return send(res, 403, { error: 'Fel ursprung (Origin)' });
    }
    if (p === '/api/health') return send(res, 200, { ok: true });
    if (p === '/api/hooks/arr' && req.method === 'POST') return await arrhooks.request(req, res, url, readBody, send);
    if (p === '/api/showcase' || p.startsWith('/api/showcase/img/')) return await showcase.handle(req, res, p);
    // first start: only ask for Jellyfin's address, the rest is set up in the web interface
    if (p === '/api/setup' && req.method === 'GET') {
      let reachable = false, serverName = '';
      try { const r = await fetch(CFG.jellyfin + '/System/Info/Public', { signal: AbortSignal.timeout(4000) }); const j = await r.json(); reachable = !!j.Id; serverName = j.ServerName || ''; } catch {}
      const needsSetup = !reachable && !CFG.setupDone;
      return send(res, 200, { needsSetup, jellyfinUrl: needsSetup ? CFG.jellyfin : undefined, reachable, serverName });
    }
    if (p === '/api/setup' && req.method === 'POST') {
      // Without sign-in only on the very first start. Afterwards Jellyfin's address is changed by an administrator
      // (Settings), or – if Jellyfin can't be reached so nobody can sign in – with JELLYFIN_URL / data/config.json.
      // (Before, anyone could point Rularr at their own "Jellyfin" while the real one was down and collect passwords.)
      const s0 = getSession(req);
      if (CFG.setupDone && !(s0 && s0.isAdmin)) return send(res, 403, { error: 'Redan inställt – ändra under Inställningar' });
      const b = await readJson(req);
      const u = String(b.jellyfinUrl || '').trim().replace(/\/+$/, '');
      try {
        const j = await (await fetch(u + '/System/Info/Public', { signal: AbortSignal.timeout(6000) })).json();
        if (!j.Id) throw new Error('svarar inte som Jellyfin');
        config.save({ services: { jellyfin: { url: u } } });
        return send(res, 200, { ok: true, serverName: j.ServerName });
      } catch (e) { return send(res, 400, { error: `Når inte Jellyfin på ${u}: ${e.cause?.code || e.message}` }); }
    }
    // other Rularr servers (library sharing) – only over TLS
    if (p.startsWith('/fed/')) {
      if (!req.socket.encrypted && !fromLocalHttpsProxy(req)) return send(res, 403, { error: 'kräver https' });
      return await fed.handlePeer(req, res, p, url);
    }
    if (p === '/api/login' && req.method === 'POST') return await login(req, res);
    if (p === '/api/tv/pair' || /^\/api\/tv\/pair\/[0-9a-f]{32}$/.test(p)) return await tv.handle(req, res, p.slice('/api/tv'.length), null);
    if (p === '/api/logout' && req.method === 'POST') return await logout(req, res);

    if (p.startsWith('/api/') || p.startsWith('/jf/') || p.startsWith('/peer/')) {
      let s = getSession(req);
      // AirPlay/Chromecast receivers fetch the stream themselves without a cookie, but the URL
      // contains the user's Jellyfin token (like Jellyfin itself) — accept it for video paths.
      if (!s && /^\/(jf|peer\/[\w-]+\/jf)\/videos\//i.test(p)) {
        const t = url.searchParams.get('ApiKey') || url.searchParams.get('api_key') || url.searchParams.get('apiKey');
        if (t) for (const v of sessions.values()) if (v.token === t && sessionValid(v)) { s = v; break; }
        if (!s && t && p.startsWith('/peer/')) s = fed.sessionForStreamKey(t);
      }
      if (!s) return send(res, 401, { error: 'Inte inloggad' });
      if (p === '/api/me') return send(res, 200, publicUser(s));
      if (p === '/api/clientlog' && req.method === 'POST') {
        const b = await readJson(req);
        for (const e of (Array.isArray(b.events) ? b.events : []).slice(0, 200)) playlog(`[player] ${s.name} ${String(e).replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 400)}`);
        return send(res, 200, { ok: true });
      }
      if (p.startsWith('/jf/')) {
        const sub = safeSub(3);
        if (!sub) return send(res, 400, { error: 'Ogiltig sökväg' });
        return await jellyfinProxy(req, res, s, sub);
      }
      let pm;
      if ((pm = p.match(/^\/peer\/([\w-]+)\/jf\//))) {
        const sub = safeSub(pm[0].length - 1);
        if (!sub) return send(res, 400, { error: 'Ogiltig sökväg' });
        return await fed.proxyToPeer(req, res, s, pm[1], sub);
      }
      if (p === '/api/tv/approve') return await tv.handle(req, res, '/approve', s);
      if (p.startsWith('/api/fed/admin/')) return await fed.handleAdmin(req, res, s, p.slice('/api/fed/admin'.length));
      if (p.startsWith('/api/fed/')) return await fed.handleUser(req, res, s, p.slice('/api/fed'.length));
      if (p.startsWith('/api/seerr/')) return await seerrApi(req, res, s, p.slice('/api/seerr'.length), url);
      if (p.startsWith('/api/qbit/')) return await qbitApi(req, res, s, p.slice('/api/qbit'.length));
      if ((pm = p.match(/^\/api\/segments\/([0-9a-f]{32})$/i)) && req.method === 'GET') {
        // a friend's library: their server doesn't pass segments on (yet) – the apps then use the last minute
        const autoSkip = userPrefs(s.userId).autoSkipIntro;
        if (url.searchParams.get('peer')) return send(res, 200, { intro: null, recap: null, credits: null, autoSkip });
        return send(res, 200, { ...(await mediaSegments(s, pm[1].toLowerCase())), autoSkip });
      }
      if (p === '/api/prefs') {
        if (req.method === 'GET') return send(res, 200, userPrefs(s.userId));
        if (req.method === 'PUT' || req.method === 'POST') return send(res, 200, setUserPrefs(s.userId, await readJson(req)));
      }
      if (p === '/api/upcoming' && req.method === 'GET') return send(res, 200, { episodes: await upcoming(), enabled: !!CFG.sonarr });
      if (p === '/api/activity') return await activityApi(req, res, s);
      if (p === '/api/ratings') return await ratings.handle(req, res, url, send);
      if (p.startsWith('/api/cast/')) return await castApi(req, res, s, p.slice('/api/cast'.length), url);
      if (p === '/api/admin/subprep') return s.isAdmin ? send(res, 200, subprep.status()) : send(res, 403, { error: 'Kräver administratör' });
      if (p === '/api/admin/subocr') return s.isAdmin ? send(res, 200, subocr.status()) : send(res, 403, { error: 'Kräver administratör' });
      if (p === '/api/admin/arrhooks') return s.isAdmin ? send(res, 200, arrhooks.status()) : send(res, 403, { error: 'Kräver administratör' });
      if (p === '/api/admin/episodeprio') return s.isAdmin ? send(res, 200, episodeprio.status()) : send(res, 403, { error: 'Kräver administratör' });
      if (p === '/api/admin/plugins' || p.startsWith('/api/admin/plugins/')) {
        if (!s.isAdmin) return send(res, 403, { error: 'Kräver administratör' });
        return await plugins.handle(req, res, send, readJson, p.slice('/api/admin/plugins'.length));
      }
      if (p.startsWith('/api/admin/')) return await admin.handle(req, res, s, p.slice('/api/admin'.length), url);
      return send(res, 404, { error: 'Finns inte' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Metod ej tillåten');
    return serveStatic(req, res, p);
  } catch (e) {
    console.error(req.method, p, e.message);
    if (!res.headersSent) send(res, e.status && e.status < 600 ? e.status : 500, { error: e.message });
    else res.destroy();
  }
});
server.requestTimeout = 0; // long video streams

// ---------- http and https on the same port ----------
// The same port for http (home network) and https (from outside, if there's a certificate in /data/certs/rularr).
// The first byte decides: 0x16 = TLS handshake → https, otherwise plain http.
const CERT_DIR = process.env.CERT_DIR || path.join(CFG.dataDir, 'certs', 'rularr');
// Two certificates on the same port: Rularr's own self-signed one (default – used by friends' Rularr servers, which
// pin it) and, if present, the Let's Encrypt one for the public domain (browsers ask for it by name via SNI).
const tls = require('node:tls');
let httpsServer = null, certStamp = '', leContext = null;
function ensureHttps() {
  const own = fed.tlsContext();
  if (httpsServer || (!own && !leContext)) return;
  const ownContext = own ? tls.createSecureContext({ key: own.key, cert: own.cert }) : null;
  // without SNI (connecting by IP) the default certificate applies: our own if we have one
  const def = own ? { key: own.key, cert: own.cert } : { key: fs.readFileSync(path.join(CERT_DIR, 'privkey.pem')), cert: fs.readFileSync(path.join(CERT_DIR, 'fullchain.pem')) };
  httpsServer = https.createServer({
    ...def,
    SNICallback: (name, cb) => cb(null, leContext && CFG.publicHost && String(name).toLowerCase() === CFG.publicHost ? leContext : (ownContext || leContext)),
  }, (req, res) => server.emit('request', req, res));
  httpsServer.requestTimeout = 0;
}
function loadCert() {
  try {
    const crt = path.join(CERT_DIR, 'fullchain.pem'), key = path.join(CERT_DIR, 'privkey.pem');
    const stamp = String(fs.statSync(crt).mtimeMs) + String(fs.statSync(key).mtimeMs);
    if (stamp === certStamp) return;
    leContext = tls.createSecureContext({ cert: fs.readFileSync(crt), key: fs.readFileSync(key) });
    certStamp = stamp;
    console.log('https: certificate loaded');
  } catch (e) {
    if (!leContext) console.log('https: no Let\'s Encrypt certificate (' + e.code + ')' + (fed.tlsContext() ? ' – own certificate for sharing' : ''));
  }
  ensureHttps();
}
loadCert();
setInterval(loadCert, 60e3); // cheap check; only reloads when the file changed
// plain http to the public name → send to https
server.prependListener('request', (req, res) => {
  const host = (req.headers.host || '').split(':')[0].toLowerCase();
  if (!req.socket.encrypted && CFG.publicHost && host === CFG.publicHost && leContext) {
    res.writeHead(301, { Location: `https://${req.headers.host}${req.url}` });
    res.end();
    req.mhHandled = true;
  }
});
net.createServer(socket => {
  socket.on('error', () => socket.destroy());
  socket.once('data', buf => {
    socket.pause();
    socket.unshift(buf);
    (buf[0] === 0x16 && httpsServer ? httpsServer : server).emit('connection', socket);
    process.nextTick(() => socket.resume());
  });
}).listen(CFG.port, () => console.log(`Rularr listening on :${CFG.port} (http + https)`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); process.exit(0); });
