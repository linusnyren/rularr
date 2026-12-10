// Library showcase on the sign-in page: backdrops, logos and posters from Jellyfin.
// No sign-in is required, so it's only shown where the administrator allows it (default: home network only),
// and images are only served for the titles currently in the showcase.
'use strict';

const ADULT = /^(18|R18|X|XXX|NC-17|AO|DE-18|FSK-18|FR-18)$/i;
const KINDS = { backdrop: 'Backdrop', logo: 'Logo', poster: 'Primary' };
const WIDTH = { backdrop: 1920, logo: 800, poster: 300 };

const dns = require('node:dns').promises;
const privateIp = ip => /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|f[cd][0-9a-f]{2}:|fe80:)/i.test(ip);
// behind a reverse proxy/tunnel on the home network every request comes from the proxy: use the address it passes on
const clientIp = req => {
  const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim().replace(/^::ffff:/, '')).filter(Boolean);
  return privateIp(ip) && xff.length && require('node:net').isIP(xff[xff.length - 1]) ? xff[xff.length - 1] : ip;
};

// Visiting your own public domain from home (e.g. a home-screen app saved from https://your.domain) loops back through
// the router, so the request arrives from your *public* IP. If that IP is what the public domain points at, the
// visitor is on the home network too.
let homeIp = { host: '', ips: [], t: 0 };
async function homeIps(host) {
  if (!host) return [];
  if (homeIp.host !== host || Date.now() - homeIp.t > 10 * 60e3) {
    try { homeIp = { host, ips: (await dns.lookup(host, { all: true })).map(a => a.address), t: Date.now() }; }
    catch { homeIp = { host, ips: [], t: Date.now() }; }
  }
  return homeIp.ips;
}
async function isLan(req, publicHost) {
  const ip = clientIp(req);
  return privateIp(ip) || (await homeIps(publicHost)).includes(ip);
}

module.exports = function createShowcase({ CFG, jfAdmin, send }) {
  let cache = { t: 0, data: null };
  let allowed = new Set();

  const enabledFor = async req => {
    const mode = String(CFG.loginShowcase || 'lan').toLowerCase();
    if (!CFG.jellyfinKey || /^(av|off|nej|false|0)$/.test(mode)) return false;
    if (/^(alltid|always|on|ja|true|1)$/.test(mode)) return true;
    return isLan(req, CFG.publicHost);
  };

  async function build() {
    const users = await jfAdmin('/Users');
    const admin = users.find(u => u.Policy?.IsAdministrator) || users[0];
    const q = `userId=${admin.Id}&Recursive=true&IncludeItemTypes=Movie,Series&SortBy=Random&EnableTotalRecordCount=false` +
      '&Fields=Overview,Genres,OfficialRating,ProductionYear,CommunityRating,RunTimeTicks,ChildCount,ImageTags,BackdropImageTags';
    const [pool, counts] = await Promise.all([
      jfAdmin(`/Items?${q}&Limit=120`),
      jfAdmin(`/Items/Counts?userId=${admin.Id}`).catch(() => ({})),
    ]);
    const ok = (pool.Items || []).filter(i => !ADULT.test(i.OfficialRating || ''));
    const heroes = ok.filter(i => i.BackdropImageTags?.length && i.Overview)
      .sort((a, b) => (b.ImageTags?.Logo ? 1 : 0) - (a.ImageTags?.Logo ? 1 : 0))
      .slice(0, 8)
      .map(i => ({
        id: i.Id, name: i.Name, type: i.Type, year: i.ProductionYear, rating: i.CommunityRating,
        genres: (i.Genres || []).slice(0, 3), overview: i.Overview.length > 240 ? i.Overview.slice(0, 237).replace(/\s+\S*$/, '') + '…' : i.Overview,
        runtime: i.RunTimeTicks ? Math.round(i.RunTimeTicks / 6e8) : null, seasons: i.Type === 'Series' ? i.ChildCount : null,
        logo: !!i.ImageTags?.Logo,
      }))
      .sort(() => Math.random() - .5);
    const posters = ok.filter(i => i.ImageTags?.Primary).slice(0, 28).map(i => ({ id: i.Id, name: i.Name }));
    allowed = new Set([...heroes.map(h => h.id), ...posters.map(p => p.id)]);
    return { enabled: true, heroes, posters, counts: { movies: counts.MovieCount || 0, series: counts.SeriesCount || 0, episodes: counts.EpisodeCount || 0 } };
  }

  async function handle(req, res, p) {
    if (!(await enabledFor(req))) return send(res, 200, { enabled: false });
    if (p === '/api/showcase') {
      if (!cache.data || Date.now() - cache.t > 30 * 60e3) {
        try { cache = { t: Date.now(), data: await build() }; }
        catch { return send(res, 200, { enabled: false }); }
      }
      return send(res, 200, cache.data);
    }
    const m = p.match(/^\/api\/showcase\/img\/([0-9a-f]{32})\/(backdrop|logo|poster)$/);
    if (!m || !allowed.has(m[1])) return send(res, 404, { error: 'Finns inte' });
    const r = await fetch(`${CFG.jellyfin}/Items/${m[1]}/Images/${KINDS[m[2]]}?maxWidth=${WIDTH[m[2]]}&quality=82`, {
      headers: { Authorization: `MediaBrowser Token="${CFG.jellyfinKey}"` }, signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return send(res, 404, { error: 'Ingen bild' });
    res.writeHead(200, { 'Content-Type': r.headers.get('content-type') || 'image/jpeg', 'Cache-Control': 'public, max-age=86400' });
    res.end(Buffer.from(await r.arrayBuffer()));
  }

  return { handle };
};
