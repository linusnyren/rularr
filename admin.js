// Rularr – administration (kräver Jellyfin-admin).
// - /api/admin/config           läs/spara Rularrs anslutningar och allmänna inställningar
// - /api/admin/test/:svc        testa en anslutning (även osparade värden)
// - /api/admin/status           status/version för alla tjänster
// - /api/admin/svc/:svc/<sökväg> skyddad mellanstation till tjänstens eget API (Jellyfin, Seerr,
//                                Radarr, Sonarr, Prowlarr, Bazarr, qBittorrent) – används av
//                                inställnings- och användarsidorna i webbgränssnittet.
'use strict';

module.exports = function createAdmin({ config, send, readBody }) {
  const err = (status, msg) => Object.assign(new Error(msg), { status });

  // ---- hur man pratar med varje tjänst ----
  const API = {
    jellyfin: { base: '', auth: c => ({ Authorization: `MediaBrowser Client="Rularr", Device="Rularr", DeviceId="rularr-admin", Version="2", Token="${c.apiKey}"` }), status: '/System/Info' },
    seerr: { base: '/api/v1', auth: c => ({ 'X-Api-Key': c.apiKey }), status: '/status' },
    radarr: { base: '/api/v3', auth: c => ({ 'X-Api-Key': c.apiKey }), status: '/system/status' },
    sonarr: { base: '/api/v3', auth: c => ({ 'X-Api-Key': c.apiKey }), status: '/system/status' },
    prowlarr: { base: '/api/v1', auth: c => ({ 'X-Api-Key': c.apiKey }), status: '/system/status' },
    bazarr: { base: '/api', auth: c => ({ 'X-API-KEY': c.apiKey }), status: '/system/status' },
    qbittorrent: { base: '/api/v2', auth: () => ({}), status: '/app/version' },
    homeassistant: { base: '/api', auth: c => ({ Authorization: `Bearer ${c.token}` }), status: '/' },
  };

  const hosts = name => [`http://${name}`, 'http://127.0.0.1', 'http://host.docker.internal', 'http://172.17.0.1'];
  const CANDIDATES = {
    jellyfin: hosts('jellyfin').map(h => h + ':8096'),
    seerr: [...['seerr', 'jellyseerr', 'overseerr'].map(n => `http://${n}:5055`), ...hosts('x').slice(1).map(h => h + ':5055')],
    qbittorrent: [...['qbittorrent', 'gluetun'].map(n => `http://${n}:8080`), ...hosts('x').slice(1).map(h => h + ':8080')],
    radarr: hosts('radarr').map(h => h + ':7878'),
    sonarr: hosts('sonarr').map(h => h + ':8989'),
    prowlarr: hosts('prowlarr').map(h => h + ':9696'),
    bazarr: hosts('bazarr').map(h => h + ':6767'),
  };

  // qBittorrent använder cookie-inloggning
  const qbSids = new Map(); // url+user -> SID
  async function qbCookie(c, force) {
    const k = c.url + '|' + c.username;
    if (!force && qbSids.get(k)) return qbSids.get(k);
    const r = await fetch(c.url + '/api/v2/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: c.url },
      body: new URLSearchParams({ username: c.username || '', password: c.password || '' }), signal: AbortSignal.timeout(10000),
    });
    const m = (r.headers.get('set-cookie') || '').match(/(?:SID|QBT_SID_\d+)=[^;]+/);
    if (!m) throw err(502, 'Inloggning mot qBittorrent misslyckades');
    qbSids.set(k, m[0]);
    return m[0];
  }

  async function call(id, c, method, pathAndQuery, body, contentType) {
    const api = API[id];
    if (!api) throw err(404, 'Okänd tjänst');
    if (!c.url) throw err(400, `${id}: adress saknas`);
    for (let attempt = 0; attempt < 2; attempt++) {
      const headers = { Accept: 'application/json', ...api.auth(c) };
      if (id === 'qbittorrent') { headers.Cookie = await qbCookie(c, attempt > 0); headers.Referer = c.url; }
      if (body !== undefined && body !== null) headers['Content-Type'] = contentType || 'application/json';
      const r = await fetch(c.url + api.base + pathAndQuery, { method, headers, body: body ?? undefined, signal: AbortSignal.timeout(60000) });
      if (id === 'qbittorrent' && r.status === 403 && attempt === 0) continue;
      return r;
    }
  }

  async function status(id, c) {
    const t0 = Date.now();
    try {
      const r = await call(id, c, 'GET', API[id].status);
      const text = await r.text();
      let data = null; try { data = JSON.parse(text); } catch { data = text; }
      if (!r.ok) return { ok: false, error: `HTTP ${r.status}`, ms: Date.now() - t0 };
      const version = typeof data === 'string' ? data.trim().slice(0, 20) : (data.version || data.Version || data.data?.bazarr_version || data.message || '');
      return { ok: true, version, ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: e.cause?.code || e.message, ms: Date.now() - t0 };
    }
  }

  async function handle(req, res, s, sub, url) {
    if (!s.isAdmin) return send(res, 403, { error: 'Kräver administratör' });

    if (sub === '/config' && req.method === 'GET') return send(res, 200, config.adminView());
    if (sub === '/config' && req.method === 'PUT') {
      const b = JSON.parse((await readBody(req)).toString() || '{}');
      config.save(b);
      return send(res, 200, config.adminView());
    }

    if (sub === '/status' && req.method === 'GET') {
      const e = config.effective();
      const ids = Object.keys(API).filter(id => e.services[id].enabled && e.services[id].url);
      const out = {};
      await Promise.all(ids.map(async id => { out[id] = await status(id, e.services[id]); }));
      return send(res, 200, out);
    }

    // Hitta adresser automatiskt: prova tjänstnamn (samma Docker-nätverk), localhost (host-nätverk)
    // och värddatorn. Sparar första som svarar för tjänster som inte redan fungerar.
    if (sub === '/autodetect' && req.method === 'POST') {
      const e = config.effective();
      const found = {}, patch = { services: {} };
      await Promise.all(Object.entries(CANDIDATES).map(async ([id, list]) => {
        const c = e.services[id];
        if ((await status(id, c)).ok) { found[id] = { url: c.url, ok: true, kept: true }; return; }
        for (const u of list) {
          const st = await status(id, { ...c, url: u });
          // svarar med 401 = rätt tjänst men nyckel saknas – bra nog att spara adressen
          if (st.ok || /HTTP 401|HTTP 403/.test(st.error || '')) { found[id] = { url: u, ok: st.ok }; patch.services[id] = { url: u }; return; }
        }
        found[id] = { ok: false };
      }));
      if (Object.keys(patch.services).length) config.save(patch);
      return send(res, 200, { found, config: config.adminView() });
    }

    let m;
    if ((m = sub.match(/^\/test\/(\w+)$/)) && req.method === 'POST') {
      const id = m[1];
      const b = JSON.parse((await readBody(req)).toString() || '{}');
      const cur = config.effective().services[id];
      if (!cur) return send(res, 404, { error: 'Okänd tjänst' });
      const c = { ...cur };
      for (const [k, v] of Object.entries(b)) if (v !== '' && v !== '••••••' && v != null) c[k] = String(v).replace(/\/+$/, '');
      return send(res, 200, await status(id, c));
    }

    if ((m = sub.match(/^\/svc\/(\w+)(\/.*)$/))) {
      const id = m[1];
      const c = config.effective().services[id];
      if (!c) return send(res, 404, { error: 'Okänd tjänst' });
      const body = ['GET', 'HEAD', 'DELETE'].includes(req.method) ? undefined : await readBody(req, 5e6);
      const r = await call(id, c, req.method, m[2] + (url.search || ''), body && body.length ? body : (req.method === 'POST' ? '' : undefined), req.headers['content-type']);
      const text = await r.text();
      res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(text);
    }
    return send(res, 404, { error: 'Okänd adminväg' });
  }

  return { handle, status, API };
};
