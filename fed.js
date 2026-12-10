// Library sharing between Rularr servers ("federation").
//
// Each Rularr has an identity (id, name) and its own self-signed TLS certificate. An invite code carries the
// inviting server's addresses, the certificate's SHA-256 fingerprint and a one-time token. The invited server
// checks the fingerprint on first contact and from then on only trusts that exact certificate (pinning) – no domain
// or certificate authority needed, and nobody in between can read or alter the traffic.
//
// Access control is Jellyfin's own: every person on a friend's server gets a hidden, restricted Jellyfin user here
// that can only see the libraries shared with that friend (and has its own watch history). Streams go
// friend's Jellyfin → friend's Rularr → this Rularr → the viewer's device, so devices only ever talk to their own
// Rularr (AirPlay, subtitles and the playlist rewrites keep working).
//
// Endpoints served to peers (https, Authorization: Bearer <token>):
//   GET  /fed/v1/hello                 identity (no auth – used to fetch/pin the certificate)
//   POST /fed/v1/pair                  accept an invite (invite token)
//   GET  /fed/v1/libraries             libraries shared with the caller
//   POST /fed/v1/update                caller's new name/addresses; answers with the caller's IP as we see it
//   POST /fed/v1/offer                 caller now shares (or changed what it shares) with us
//   POST /fed/v1/unpair                caller removed us
//   *    /fed/v1/jf/<jellyfin path>    Jellyfin API as the caller's mapped user (X-Rularr-User: viewer)
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const PROTO = 1;
const INVITE_PREFIX = 'rularr1:';
const b64u = buf => Buffer.from(buf).toString('base64url');
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const token = () => b64u(crypto.randomBytes(32));
const MAX_USERS_PER_PEER = 50;
const normFp = s => String(s || '').replace(/:/g, '').toUpperCase();

// Jellyfin paths a peer may use (as a restricted user). Everything else – admin, users, system – is refused.
const ALLOWED = [
  /^\/Items(\/|\?|$)/i, /^\/Users\/[0-9a-f]{32}\/Items(\/|\?|$)/i, /^\/UserItems\//i, /^\/Shows\//i, /^\/Genres(\?|$)/i,
  /^\/Videos\//i, /^\/Persons(\?|$)/i, /^\/UserPlayedItems\//i, /^\/UserFavoriteItems\//i,
  /^\/Sessions\/Playing(\/Progress|\/Stopped)?(\?|$)/i, /^\/Users\/[0-9a-f]{32}(\?|$)/i,
];

module.exports = function createFed({ CFG, jfApi, jellyfinProxy, send, readJson, readBody, VERSION, log = console.log }) {
  const DIR = path.join(CFG.dataDir, 'fed');
  fs.mkdirSync(DIR, { recursive: true });
  const FILE = path.join(DIR, 'state.json');
  const KEY = path.join(DIR, 'key.pem'), CRT = path.join(DIR, 'cert.pem');

  // ---------- state ----------
  let st = { id: '', name: '', peers: [], invites: [], users: {} };
  try { st = { ...st, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* first start */ }
  if (!st.id) st.id = b64u(crypto.randomBytes(12));
  const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(st, null, 1), { mode: 0o600 }); } catch (e) { log('fed: could not save state: ' + e.message); } };
  save();

  // ---------- own certificate (self-signed, 10 years) ----------
  function ensureCert() {
    if (fs.existsSync(KEY) && fs.existsSync(CRT)) return;
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '3650',
      '-subj', `/CN=rularr-${st.id}`, '-keyout', KEY, '-out', CRT], { stdio: 'pipe' });
    fs.chmodSync(KEY, 0o600);
    log('fed: created this server\'s certificate');
  }
  let cert = null;
  try {
    ensureCert();
    cert = { key: fs.readFileSync(KEY), cert: fs.readFileSync(CRT) };
    cert.fp = normFp(new crypto.X509Certificate(cert.cert).fingerprint256);
  } catch (e) { log('fed: no certificate (' + e.message + ') – sharing is disabled'); }

  const myName = () => st.name || CFG.serverName || `${os.hostname()}`;

  // ---------- our addresses (what peers use to reach us) ----------
  const net = { externalIp: '', seenIp: '', upnp: null };
  // the home-network address comes from Rularr's own address (PUBLIC_URL), which has the port as reachable from
  // outside the container; the external port is the same unless the router forwards another one (SHARING_PORT)
  function lanAddr() { try { const u = new URL(CFG.publicUrl); return { host: u.hostname, port: Number(u.port) || CFG.port }; } catch { return null; } }
  // Addresses on a VPN mesh this machine is part of – a friend on the same NetBird/Tailscale/ZeroTier/WireGuard network
  // reaches us there even when neither of us can open a port (CGNAT, a VPN for all traffic)
  const MESH_IF = /^(wt|nb|tailscale|ts|zt|wg|utun|nordlynx)/i;
  function meshAddrs() {
    const out = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      if (!MESH_IF.test(name)) continue;
      for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
    }
    return out;
  }
  function myUrls() {
    const lan = lanAddr();
    const port = Number(CFG.fedPort || (net.upnp && net.upnp.mapped && net.upnp.externalPort) || (lan && lan.port) || CFG.port);
    const urls = [];
    // own addresses first (several, comma separated): a Cloudflare Tunnel or reverse proxy, a VPN address …
    for (const u of String(CFG.fedUrl || '').split(/[\s,]+/)) if (/^https?:\/\//i.test(u)) urls.push(u.replace(/\/+$/, ''));
    if (CFG.publicHost) urls.push(`https://${CFG.publicHost}:${port}`);
    const ext = net.externalIp || net.seenIp;
    if (ext) urls.push(`https://${ext}:${port}`);
    for (const ip of meshAddrs()) urls.push(`https://${ip}:${(lan && lan.port) || CFG.port}`);
    if (lan) urls.push(`https://${lan.host}:${lan.port}`);
    return [...new Set(urls)].slice(0, 8);
  }

  // ---------- talking to a peer over pinned TLS ----------
  const agents = new Map();
  function agentFor(peer) {
    // Trust exactly the peer's certificate: it's the only CA, and the identity check is the fingerprint
    // (the certificate's name doesn't match the IP/host we connect to, and doesn't need to).
    const k = peer.fp;
    if (!agents.has(k)) {
      agents.set(k, new https.Agent({
        keepAlive: true, maxSockets: 32, ca: peer.certPem, servername: 'rularr-peer',
        checkServerIdentity: (host, c) => (normFp(c.fingerprint256) === peer.fp ? undefined : new Error('certificate mismatch')),
      }));
    }
    return agents.get(k);
  }
  // first contact: fetch the certificate, accept it only if it matches the fingerprint from the invite
  function fetchCert(url, fp) {
    return new Promise((resolve, reject) => {
      const u = new URL('/fed/v1/hello', url);
      const req = https.request(u, { method: 'GET', rejectUnauthorized: false, servername: 'rularr-peer', timeout: 8000 }, res => {
        const c = res.socket.getPeerCertificate();
        if (!c || normFp(c.fingerprint256) !== normFp(fp)) {
          res.destroy();
          // a tunnel or reverse proxy in front (Cloudflare Tunnel, Let's Encrypt): trust its certificate the usual way,
          // and check the server behind it by the certificate it reports against the invite
          if (isHostname(u.hostname)) return fetchHelloViaCa(u, fp).then(resolve, reject);
          return reject(new Error('fel certifikat – inbjudan stämmer inte med servern'));
        }
        let body = '';
        res.on('data', d => { body += d; });
        res.on('end', () => {
          const pem = `-----BEGIN CERTIFICATE-----\n${c.raw.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
          try { resolve({ pem, hello: JSON.parse(body) }); } catch (e) { reject(e); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('svarar inte')));
      req.on('error', reject);
      req.end();
    });
  }
  const isHostname = h => !!h && !/^[\d.]+$/.test(h) && !h.includes(':');
  function fetchHelloViaCa(u, fp) {
    return new Promise((resolve, reject) => {
      const req = https.request(u, { method: 'GET', timeout: 8000 }, res => {
        let body = '';
        res.on('data', d => { body += d; });
        res.on('end', () => {
          try {
            const hello = JSON.parse(body);
            const pem = String(hello.certPem || '');
            const real = pem && normFp(new crypto.X509Certificate(pem).fingerprint256);
            if (real !== normFp(fp)) return reject(new Error('fel certifikat – inbjudan stämmer inte med servern'));
            resolve({ pem, hello, ca: true });
          } catch (e) { reject(new Error('svarar inte som Rularr')); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('svarar inte')));
      req.on('error', reject);
      req.end();
    });
  }
  // addresses that sit behind a tunnel/proxy with a public certificate: plain CA-checked TLS (the token authenticates)
  const caAgent = new https.Agent({ keepAlive: true, maxSockets: 32 });
  const agentForUrl = (peer, url) => ((peer.caUrls || []).includes(url) ? caAgent : agentFor(peer));

  // a request to a peer; tries its addresses in order and remembers the one that works
  function peerRequest(peer, method, p, { headers = {}, body, timeout = 15000, stream = false } = {}) {
    const urls = [peer.activeUrl, ...(peer.urls || [])].filter((u, i, a) => u && a.indexOf(u) === i);
    const tryOne = i => new Promise((resolve, reject) => {
      if (i >= urls.length) return reject(new Error(`${peer.name} går inte att nå`));
      const u = new URL(p, urls[i]);
      const req = https.request(u, {
        method, agent: agentForUrl(peer, urls[i]), timeout,
        headers: { ...headers, Authorization: `Bearer ${peer.outToken}`, 'X-Rularr-Proto': String(PROTO) },
      }, res => {
        if (peer.activeUrl !== urls[i]) { peer.activeUrl = urls[i]; save(); }
        peer.lastSeen = Date.now(); peer.lastError = '';
        if (stream) return resolve(res);
        let data = '';
        res.setEncoding('utf8');
        res.on('data', d => { data += d; });
        res.on('end', () => {
          let json = null; try { json = data ? JSON.parse(data) : null; } catch {}
          if (res.statusCode >= 400) reject(Object.assign(new Error((json && json.error) || `${peer.name}: ${res.statusCode}`), { status: res.statusCode }));
          else resolve(json);
        });
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', e => {
        // our pinned certificate isn't what answers on a hostname: a tunnel/proxy (Cloudflare Tunnel, Let's Encrypt)
        // in front of the peer – use CA-checked TLS for that address from now on (the token authenticates)
        if (/certificate/.test(e.message) && isHostname(u.hostname) && !(peer.caUrls || []).includes(urls[i])) {
          peer.caUrls = [...(peer.caUrls || []), urls[i]].slice(-8); save();
          return tryOne(i).then(resolve, reject);
        }
        // other certificate problems are final; network problems → next address
        if (/certificate|CERT|self.signed/i.test(e.message) && !isHostname(u.hostname)) return reject(e);
        tryOne(i + 1).then(resolve, reject);
      });
      if (body !== undefined) req.write(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
      req.end();
    });
    return tryOne(0).catch(e => { peer.lastError = e.message; throw e; });
  }
  const peerJson = (peer, method, p, body) => peerRequest(peer, method, p, { headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body });

  // ---------- Jellyfin users for people on a friend's server ----------
  // One hidden, restricted Jellyfin user per person per friend, created on first use.
  const safeName = s => String(s).replace(/[^\p{L}\p{N} ._@'-]/gu, '').trim().slice(0, 40) || 'gäst';
  async function policyFor(peer, userId) {
    const share = peer.share || { libraries: [] };
    const cur = await jfApi('GET', `/Users/${userId}`);
    await jfApi('POST', `/Users/${userId}/Policy`, {
      ...cur.Policy, IsAdministrator: false, IsHidden: true, IsDisabled: !share.libraries.length,
      EnableAllFolders: false, EnabledFolders: share.libraries, EnableAllChannels: false,
      EnableRemoteAccess: true, EnableMediaPlayback: true, EnableAudioPlaybackTranscoding: true,
      EnableVideoPlaybackTranscoding: share.allowTranscode !== false, EnablePlaybackRemuxing: true,
      EnableContentDownloading: false, EnableContentDeletion: false, EnableContentDeletionFromFolders: [],
      EnableLiveTvAccess: false, EnableLiveTvManagement: false, EnableRemoteControlOfOtherUsers: false,
      EnableSharedDeviceControl: false, EnablePublicSharing: false, EnableUserPreferenceAccess: false,
      AuthenticationProviderId: cur.Policy.AuthenticationProviderId, PasswordResetProviderId: cur.Policy.PasswordResetProviderId,
    });
  }
  const pending = new Map();
  async function mappedUser(peer, viewer) {
    const key = `${peer.id}:${viewer.id}`;
    const u = st.users[key];
    if (u && u.token) return u;
    if (pending.has(key)) return pending.get(key);
    const p = (async () => {
      let rec = st.users[key];
      if (!rec) {
        // a friend's server decides its viewer ids – cap how many Jellyfin users it can make us create
        if (Object.values(st.users).filter(x => x.peer === peer.id).length >= MAX_USERS_PER_PEER) throw Object.assign(new Error('för många tittare från den här servern'), { status: 429 });
        const name = safeName(`${viewer.name} (${peer.name})`);
        const password = token();
        let created;
        try { created = await jfApi('POST', '/Users/New', { Name: name, Password: password }); }
        catch { created = await jfApi('POST', '/Users/New', { Name: `${name} ${crypto.randomBytes(2).toString('hex')}`, Password: password }); }
        rec = st.users[key] = { jfId: created.Id, password, peer: peer.id, viewer: viewer.name };
        await policyFor(peer, created.Id);
        save();
        log(`fed: Jellyfin user for ${viewer.name} at ${peer.name} created`);
      }
      const r = await fetch(`${CFG.jellyfin}/Users/AuthenticateByName`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `MediaBrowser Client="Rularr", Device="Rularr (${peer.name})", DeviceId="rularr-fed-${sha256(key).slice(0, 16)}", Version="${VERSION}"` },
        body: JSON.stringify({ Username: (await jfApi('GET', `/Users/${rec.jfId}`)).Name, Pw: rec.password }),
      });
      if (!r.ok) throw Object.assign(new Error('kunde inte logga in den delade användaren'), { status: 502 });
      rec.token = (await r.json()).AccessToken;
      save();
      return rec;
    })().finally(() => pending.delete(key));
    pending.set(key, p);
    return p;
  }
  async function refreshPolicies(peer) {
    for (const [key, u] of Object.entries(st.users)) if (u.peer === peer.id) { try { await policyFor(peer, u.jfId); } catch (e) { log('fed: policy: ' + e.message); } }
  }
  async function deleteUsers(peer) {
    for (const [key, u] of Object.entries(st.users)) {
      if (u.peer !== peer.id) continue;
      try { await jfApi('DELETE', `/Users/${u.jfId}`); } catch {}
      delete st.users[key];
    }
  }

  // ---------- libraries ----------
  async function allLibraries() {
    const v = await jfApi('GET', '/Library/VirtualFolders');
    return v.map(f => ({ Id: f.ItemId, Name: f.Name, CollectionType: f.CollectionType }));
  }
  async function sharedWith(peer) {
    const libs = await allLibraries();
    const ids = new Set((peer.share && peer.share.libraries) || []);
    return libs.filter(l => ids.has(l.Id));
  }
  async function refreshRemote(peer) {
    try { peer.remote = { libraries: (await peerJson(peer, 'GET', '/fed/v1/libraries')).libraries || [], at: Date.now() }; }
    catch (e) { peer.remote = { ...(peer.remote || { libraries: [] }), error: e.message }; }
    save();
    return peer.remote;
  }

  // ---------- handling requests from peers ----------
  const peerByToken = t => t && st.peers.find(p => p.inTokenHash === sha256(t));
  const clientIp = req => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');

  async function handlePeer(req, res, p, url = new URL(req.url, 'http://x')) {
    if (!cert) return send(res, 503, { error: 'delning är inte aktiverad' });
    if (p === '/fed/v1/hello') return send(res, 200, { id: st.id, name: myName(), version: VERSION, proto: PROTO, fp: cert.fp, certPem: cert.cert.toString() });
    if (p === '/fed/v1/pair' && req.method === 'POST') {
      const b = await readJson(req);
      const inv = st.invites.find(i => i.tokenHash === sha256(String(b.invite || '')));
      if (!inv || inv.expires < Date.now()) return send(res, 403, { error: 'inbjudan är ogiltig eller har gått ut' });
      if (!b.id || !b.certPem || !b.token) return send(res, 400, { error: 'ofullständig förfrågan' });
      let fp; try { fp = normFp(new crypto.X509Certificate(b.certPem).fingerprint256); } catch { return send(res, 400, { error: 'ogiltigt certifikat' }); }
      st.peers = st.peers.filter(x => x.id !== b.id);        // re-pairing replaces the old record
      const theirToken = token();
      const peer = {
        id: String(b.id), name: safeName(b.name || inv.label || 'Vän'), label: inv.label || '', urls: (b.urls || []).slice(0, 8), certPem: b.certPem, fp,
        outToken: String(b.token), inTokenHash: sha256(theirToken), share: { libraries: inv.libraries, allowTranscode: inv.allowTranscode !== false },
        addedAt: Date.now(), lastSeen: Date.now(), seenIp: clientIp(req),
      };
      st.peers.push(peer);
      st.invites = st.invites.filter(i => i !== inv);         // one-time
      save();
      log(`fed: ${peer.name} accepted an invite`);
      return send(res, 200, { id: st.id, name: myName(), token: theirToken, urls: myUrls(), libraries: await sharedWith(peer), yourIp: clientIp(req) });
    }
    const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const peer = peerByToken(auth);
    if (!peer) return send(res, 401, { error: 'okänd server' });
    peer.lastSeen = Date.now(); peer.seenIp = clientIp(req);
    if (p === '/fed/v1/libraries') return send(res, 200, { name: myName(), libraries: await sharedWith(peer) });
    if (p === '/fed/v1/update' && req.method === 'POST') {
      const b = await readJson(req);
      if (b.name) peer.name = safeName(b.name);
      if (Array.isArray(b.urls) && b.urls.length) peer.urls = b.urls.slice(0, 8);
      save();
      return send(res, 200, { ok: true, yourIp: clientIp(req), name: myName(), urls: myUrls() });
    }
    if (p === '/fed/v1/offer' && req.method === 'POST') { refreshRemote(peer); return send(res, 200, { ok: true }); }
    if (p === '/fed/v1/unpair' && req.method === 'POST') {
      st.peers = st.peers.filter(x => x !== peer);
      await deleteUsers(peer); save();
      log(`fed: ${peer.name} removed the connection`);
      return send(res, 200, { ok: true });
    }
    const m = p.match(/^\/fed\/v1\/jf(\/.*)$/);
    if (m) {
      if (!peer.share || !peer.share.libraries.length) return send(res, 403, { error: 'inget delas med dig' });
      let viewer;
      try { viewer = JSON.parse(Buffer.from(String(req.headers['x-rularr-user'] || ''), 'base64url').toString()); } catch {}
      if (!viewer || !viewer.id || !/^[\w-]{1,64}$/.test(String(viewer.id))) return send(res, 400, { error: 'tittare saknas' });
      viewer.name = safeName(viewer.name || 'Vän');
      // checked against the normalized path (no "..", no encoded dots or slashes): what's allowed is what's fetched
      if (/%2f|%5c|%2e/i.test(url.pathname)) return send(res, 403, { error: 'inte tillåtet' });
      let sub = url.pathname.slice('/fed/v1/jf'.length) + url.search;
      if (!ALLOWED.some(re => re.test(sub))) return send(res, 403, { error: 'inte tillåtet' });
      const u = await mappedUser(peer, viewer);
      // the viewer's own Jellyfin user id → the mapped user's id
      const deviceId = `rularr-fed-${sha256(`${peer.id}:${viewer.id}`).slice(0, 16)}`;
      sub = sub.replace(/([?&]user[iI]d=)[0-9a-f]{32}/g, `$1${u.jfId}`).replace(/\/Users\/[0-9a-f]{32}/gi, `/Users/${u.jfId}`)
        .replace(/([?&]device[iI]d=)[^&]*/g, `$1${deviceId}`);
      let body;
      if (!['GET', 'HEAD'].includes(req.method)) {
        body = await readBody(req, 5e6);
        if (/json/.test(req.headers['content-type'] || '') && body.length) {
          try { const j = JSON.parse(body.toString()); if (j.UserId) j.UserId = u.jfId; body = Buffer.from(JSON.stringify(j)); } catch {}
        }
      }
      const s = { token: u.token, deviceId, name: `${viewer.name}@${peer.name}`, userId: u.jfId };
      return jellyfinProxy(req, res, s, sub, { body });
    }
    return send(res, 404, { error: 'okänd väg' });
  }

  // ---------- proxy for our users to a peer: /peer/<id>/jf/... ----------
  // A friend's playback info contains stream addresses with *their* Jellyfin key. Devices that fetch streams without
  // our cookie (Apple TV app, AirPlay) only send that key – remember which of our sessions it belongs to.
  const streamKeys = new Map();   // key → { s, t }
  const sessionForStreamKey = k => { const e = k && streamKeys.get(k); return e && Date.now() - e.t < 24 * 3600e3 ? e.s : null; };
  async function proxyToPeer(req, res, s, peerId, sub) {
    const peer = st.peers.find(p => p.id === peerId);
    if (!peer) return send(res, 404, { error: 'okänd server' });
    const headers = { 'X-Rularr-User': b64u(JSON.stringify({ id: s.userId, name: s.name })) };
    for (const h of ['user-agent', 'range', 'accept', 'content-type', 'if-none-match', 'if-modified-since']) if (req.headers[h]) headers[h] = req.headers[h];
    let body;
    if (!['GET', 'HEAD'].includes(req.method)) body = await readBody(req, 5e6);
    let up;
    try { up = await peerRequest(peer, req.method, '/fed/v1/jf' + sub, { headers, body, stream: true, timeout: 120000 }); }
    catch (e) { return send(res, e.status || 502, { error: e.message }); }
    const out = {};
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag', 'last-modified']) if (up.headers[h]) out[h] = up.headers[h];
    if (/\/PlaybackInfo/i.test(sub)) {
      let body = '';
      up.setEncoding('utf8');
      up.on('data', d => { body += d; });
      up.on('end', () => {
        for (const m of body.matchAll(/(?:ApiKey|api_key)=([0-9a-f]{32})/gi)) streamKeys.set(m[1], { s, t: Date.now() });
        if (streamKeys.size > 2000) streamKeys.delete(streamKeys.keys().next().value);
        delete out['content-length'];
        res.writeHead(up.statusCode, out); res.end(body);
      });
      return;
    }
    res.writeHead(up.statusCode, out);
    res.on('close', () => up.destroy());
    up.pipe(res);
  }

  // ---------- our own admin API: /api/fed/admin/* ----------
  function parseInvite(code) {
    const s = String(code || '').trim();
    if (!s.startsWith(INVITE_PREFIX)) throw new Error('det där är ingen Rularr-inbjudan');
    const j = JSON.parse(Buffer.from(s.slice(INVITE_PREFIX.length), 'base64url').toString());
    if (!j.u || !j.f || !j.t) throw new Error('inbjudan är ofullständig');
    return j;
  }
  async function join(code) {
    const inv = parseInvite(code);
    let got, used;
    let lastErr;
    for (const url of inv.u) {
      try { got = await fetchCert(url, inv.f); used = url; break; } catch (e) { lastErr = e; }
    }
    if (!got) throw new Error(`når inte ${inv.n || 'servern'} (${lastErr ? lastErr.message : 'ingen adress'})`);
    if (got.hello.id === st.id) throw new Error('det där är din egen inbjudan');
    const peer = { id: got.hello.id, name: safeName(got.hello.name || inv.n), urls: inv.u, activeUrl: used, certPem: got.pem, fp: normFp(inv.f), outToken: '', inTokenHash: '', share: null, addedAt: Date.now(), caUrls: got.ca ? [used] : [] };
    const ourToken = token();
    const r = await peerRequest({ ...peer, outToken: 'pairing' }, 'POST', '/fed/v1/pair', {
      headers: { 'Content-Type': 'application/json' },
      body: { invite: inv.t, id: st.id, name: myName(), urls: myUrls(), certPem: cert.cert.toString(), token: ourToken },
    }).catch(e => { throw e; });
    const json = r;
    peer.outToken = json.token; peer.inTokenHash = sha256(ourToken); peer.name = safeName(json.name || peer.name);
    if (json.urls && json.urls.length) peer.urls = [...new Set([used, ...json.urls])];
    if (json.yourIp && !net.externalIp) net.seenIp = json.yourIp;
    peer.remote = { libraries: json.libraries || [], at: Date.now() };
    st.peers = st.peers.filter(x => x.id !== peer.id);
    st.peers.push(peer);
    save();
    log(`fed: connected to ${peer.name}`);
    return peer;
  }
  const publicPeer = p => ({
    id: p.id, name: p.name, label: p.label || '', urls: p.urls, activeUrl: p.activeUrl || '', lastSeen: p.lastSeen || 0, lastError: p.lastError || '',
    share: p.share, remote: p.remote || { libraries: [] }, addedAt: p.addedAt,
    viewers: Object.values(st.users).filter(u => u.peer === p.id).map(u => u.viewer),
  });

  async function handleAdmin(req, res, s, sub) {
    if (!s.isAdmin) return send(res, 403, { error: 'Kräver administratör' });
    if (!cert) return send(res, 503, { error: 'Delning är inte tillgänglig (certifikat saknas)' });
    if (sub === '/state' && req.method === 'GET') {
      st.invites = st.invites.filter(i => i.expires > Date.now());
      return send(res, 200, {
        me: { id: st.id, name: myName(), urls: myUrls(), fp: cert.fp, mesh: meshAddrs(), ownUrls: String(CFG.fedUrl || '') },
        network: { externalIp: net.externalIp, seenIp: net.seenIp, upnp: net.upnp, port: Number(CFG.fedPort || CFG.port), publicHost: CFG.publicHost || '' },
        libraries: await allLibraries().catch(() => []),
        peers: st.peers.map(publicPeer),
        invites: st.invites.map(i => ({ id: i.id, label: i.label, libraries: i.libraries, expires: i.expires })),
      });
    }
    if (sub === '/name' && req.method === 'PUT') {
      const b = await readJson(req);
      st.name = safeName(b.name || ''); save();
      announce();
      return send(res, 200, { ok: true, name: myName() });
    }
    if (sub === '/invite' && req.method === 'POST') {
      const b = await readJson(req);
      if (!Array.isArray(b.libraries) || !b.libraries.length) return send(res, 400, { error: 'Välj minst ett bibliotek' });
      const t = token();
      const inv = { id: b64u(crypto.randomBytes(6)), tokenHash: sha256(t), label: safeName(b.label || ''), libraries: b.libraries.map(String), allowTranscode: b.allowTranscode !== false, expires: Date.now() + 7 * 864e5 };
      st.invites.push(inv); save();
      const code = INVITE_PREFIX + b64u(JSON.stringify({ v: PROTO, n: myName(), u: myUrls(), f: cert.fp, t }));
      return send(res, 200, { code, expires: inv.expires, urls: myUrls() });
    }
    let m;
    if ((m = sub.match(/^\/invite\/([\w-]+)$/)) && req.method === 'DELETE') { st.invites = st.invites.filter(i => i.id !== m[1]); save(); return send(res, 200, { ok: true }); }
    if (sub === '/join' && req.method === 'POST') {
      const b = await readJson(req);
      try { const peer = await join(b.code); return send(res, 200, publicPeer(peer)); }
      catch (e) { return send(res, 400, { error: e.message }); }
    }
    if ((m = sub.match(/^\/peer\/([\w-]+)\/share$/)) && req.method === 'PUT') {
      const peer = st.peers.find(p => p.id === m[1]);
      if (!peer) return send(res, 404, { error: 'okänd server' });
      const b = await readJson(req);
      peer.share = { libraries: (b.libraries || []).map(String), allowTranscode: b.allowTranscode !== false };
      save();
      await refreshPolicies(peer);
      try { await peerJson(peer, 'POST', '/fed/v1/offer', {}); } catch (e) { return send(res, 200, { ok: true, warning: `${peer.name} kunde inte nås just nu – ändringen gäller när servern nås igen (${e.message})` }); }
      return send(res, 200, { ok: true });
    }
    if ((m = sub.match(/^\/peer\/([\w-]+)\/refresh$/)) && req.method === 'POST') {
      const peer = st.peers.find(p => p.id === m[1]);
      if (!peer) return send(res, 404, { error: 'okänd server' });
      await refreshRemote(peer);
      return send(res, 200, publicPeer(peer));
    }
    if ((m = sub.match(/^\/peer\/([\w-]+)$/)) && req.method === 'DELETE') {
      const peer = st.peers.find(p => p.id === m[1]);
      if (!peer) return send(res, 404, { error: 'okänd server' });
      try { await peerJson(peer, 'POST', '/fed/v1/unpair', {}); } catch { /* offline – removed here anyway */ }
      st.peers = st.peers.filter(p => p !== peer);
      await deleteUsers(peer); save();
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'okänd väg' });
  }

  // for every logged-in user: which friends share what with us
  async function handleUser(req, res, s, sub) {
    if (sub === '/peers' && req.method === 'GET') {
      const stale = st.peers.filter(p => p.outToken && (!p.remote || Date.now() - (p.remote.at || 0) > 10 * 60e3));
      await Promise.all(stale.map(p => refreshRemote(p).catch(() => {})));
      return send(res, 200, st.peers.filter(p => p.remote && p.remote.libraries && p.remote.libraries.length)
        .map(p => ({ id: p.id, name: p.name, online: !p.lastError, libraries: p.remote.libraries })));
    }
    return send(res, 404, { error: 'okänd väg' });
  }

  // ---------- keep peers up to date with our name/addresses ----------
  let lastAnnounced = '';
  async function announce(force) {
    const sig = JSON.stringify([myName(), myUrls()]);
    if (!force && sig === lastAnnounced) return;
    lastAnnounced = sig;
    for (const peer of st.peers) {
      try {
        const r = await peerJson(peer, 'POST', '/fed/v1/update', { name: myName(), urls: myUrls() });
        if (r && r.yourIp && !net.externalIp && !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(r.yourIp)) net.seenIp = r.yourIp;
        if (r && r.name) peer.name = safeName(r.name);
        if (r && Array.isArray(r.urls) && r.urls.length) peer.urls = r.urls.slice(0, 8);
      } catch { /* offline right now */ }
    }
    save();
  }
  setTimeout(() => announce(true), 20e3);
  setInterval(() => announce(), 10 * 60e3);

  return {
    enabled: () => !!cert,
    active: () => st.peers.length > 0 || st.invites.some(i => i.expires > Date.now()),
    tlsContext: () => cert,
    handlePeer, handleAdmin, handleUser, proxyToPeer, net, myUrls, announce, lanAddr, myName, sessionForStreamKey,
    peers: () => st.peers,
  };
};
