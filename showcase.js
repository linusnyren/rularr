// Biblioteksvisning på inloggningssidan: bakgrundsbilder, logotyper och affischer från Jellyfin.
// Ingen inloggning krävs, så den visas bara där administratören tillåtit det (standard: bara hemnätet),
// och bilder lämnas bara ut för titlarna som just nu ingår i visningen.
'use strict';

const ADULT = /^(18|R18|X|XXX|NC-17|AO|DE-18|FSK-18|FR-18)$/i;
const KINDS = { backdrop: 'Backdrop', logo: 'Logo', poster: 'Primary' };
const WIDTH = { backdrop: 1920, logo: 800, poster: 300 };

function isLan(req) {
  const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1$|f[cd][0-9a-f]{2}:|fe80:)/i.test(ip);
}

module.exports = function createShowcase({ CFG, jfAdmin, send }) {
  let cache = { t: 0, data: null };
  let allowed = new Set();

  const enabledFor = req => {
    const mode = String(CFG.loginShowcase || 'lan').toLowerCase();
    if (!CFG.jellyfinKey || /^(av|off|nej|false|0)$/.test(mode)) return false;
    if (/^(alltid|always|on|ja|true|1)$/.test(mode)) return true;
    return isLan(req);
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
    if (!enabledFor(req)) return send(res, 200, { enabled: false });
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
