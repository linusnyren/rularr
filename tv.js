// Signing in on a TV without typing: the TV asks for a code, the user approves it in Rularr on their phone.
// Built on Jellyfin's Quick Connect, so the TV becomes its own device in Jellyfin (with its own session).
//   POST /api/tv/pair            (no sign-in)  { deviceId, deviceName } → { pairId, code }
//   GET  /api/tv/pair/<pairId>   (no sign-in)  202 while waiting, 200 { me } + session cookie when approved
//   POST /api/tv/approve         (signed in)   { code } – approve the code shown on the TV
'use strict';
const crypto = require('node:crypto');

module.exports = function createTv({ CFG, send, readJson, createSession, VERSION }) {
  const pairs = new Map();      // pairId → { secret, deviceId, deviceName, ip, created }
  const perIp = new Map();
  const header = p => `MediaBrowser Client="Rularr TV", Device="${p.deviceName}", DeviceId="${p.deviceId}", Version="${VERSION}"`;
  const clean = s => String(s || '').replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40);
  setInterval(() => { for (const [k, p] of pairs) if (Date.now() - p.created > 10 * 60e3) pairs.delete(k); }, 60e3);

  async function handle(req, res, sub, s) {
    if (sub === '/pair' && req.method === 'POST') {
      const ip = req.socket.remoteAddress;
      const n = (perIp.get(ip) || []).filter(t => Date.now() - t < 10 * 60e3);
      if (n.length >= 20) return send(res, 429, { error: 'För många försök, vänta en stund' });
      perIp.set(ip, [...n, Date.now()]);
      const b = await readJson(req);
      const p = { deviceId: clean(b.deviceId) || 'rularr-tv-' + crypto.randomBytes(8).toString('hex'), deviceName: clean(b.deviceName) || 'Apple TV', ip, created: Date.now() };
      const r = await fetch(CFG.jellyfin + '/QuickConnect/Initiate', { method: 'POST', headers: { Authorization: header(p) } });
      if (!r.ok) return send(res, 503, { error: 'Snabbinloggning (Quick Connect) är avstängd i Jellyfin' });
      const q = await r.json();
      p.secret = q.Secret;
      const pairId = crypto.randomBytes(16).toString('hex');
      pairs.set(pairId, p);
      return send(res, 200, { pairId, code: q.Code, expiresIn: 600 });
    }
    let m;
    if ((m = sub.match(/^\/pair\/([0-9a-f]{32})$/)) && req.method === 'GET') {
      const p = pairs.get(m[1]);
      if (!p) return send(res, 404, { error: 'koden har gått ut' });
      const st = await (await fetch(`${CFG.jellyfin}/QuickConnect/Connect?secret=${encodeURIComponent(p.secret)}`, { headers: { Authorization: header(p) } })).json().catch(() => ({}));
      if (!st.Authenticated) return send(res, 202, { pending: true });
      const r = await fetch(CFG.jellyfin + '/Users/AuthenticateWithQuickConnect', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: header(p) }, body: JSON.stringify({ Secret: p.secret }),
      });
      if (!r.ok) return send(res, 502, { error: 'Jellyfin godkände inte inloggningen' });
      pairs.delete(m[1]);
      return createSession(req, res, await r.json(), { deviceId: p.deviceId, device: p.deviceName, client: 'Rularr TV' });
    }
    if (sub === '/approve' && req.method === 'POST') {
      if (!s) return send(res, 401, { error: 'Inte inloggad' });
      const b = await readJson(req);
      const code = String(b.code || '').replace(/\D/g, '');
      const r = await fetch(`${CFG.jellyfin}/QuickConnect/Authorize?code=${code}&userId=${s.userId}`, {
        method: 'POST', headers: { Authorization: `MediaBrowser Client="Rularr", Device="Rularr Web", DeviceId="${s.deviceId}", Version="${VERSION}", Token="${s.token}"` },
      });
      if (!r.ok) return send(res, 400, { error: 'Fel eller gammal kod – kontrollera koden på tv:n' });
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'okänd väg' });
  }
  return { handle };
};
