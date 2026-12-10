#!/usr/bin/env node
// A stand-in for Rularr used by the Apple TV app's UI tests in CI: the same endpoints the app calls, with fictional
// titles, generated artwork, a friend's shared library and a short HLS stream with subtitles.
//   node mock-server.js [port]      (default 8585)
// TV sign-in: the code is "approved" after a few polls, like someone typing it on their phone. Password: demo / demo.
// Also usable as the demo server for App Review (docs/app-store.md) – everything in it is fictional or generated.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.argv[2] || 8585);
// Streams saved by codec-check.sh (EXPORT=…): every format exactly as Jellyfin + Rularr send it to an Apple TV. Each is
// a title "c-…" here, for the app's playback test (ScreensTests.testCodecs).
const CODEC_DIR = process.env.CODEC_DIR || '';
const CASES = (() => { try { return JSON.parse(fs.readFileSync(path.join(CODEC_DIR, 'cases.json'), 'utf8')); } catch { return []; } })();
const codecCase = id => CASES.find(c => c.id === id);
const MEDIA = path.join(__dirname, 'media');
const TITLES = JSON.parse(fs.readFileSync(path.join(__dirname, 'titles.json'), 'utf8'));
const USER = 'u0000000000000000000000000000001';
const name = id => (TITLES.find(t => t.id === id) || { name: id }).name;

const OVERVIEW = {
  m1: 'A meteorologist on a remote island discovers the aurora is sending messages – and only she can read them.',
  m2: 'Two estranged brothers drive their late father\'s truck from Kiruna to Malmö, one argument at a time.',
  m3: 'In a harbour city made of glass, a smuggler must move a secret nobody can see through.',
  m4: 'Every night at twelve the orchard remembers who planted it. This year it wants something back.',
  m5: 'A school class builds a satellite out of paper for a competition – and it actually reaches orbit.',
  m6: 'A retired engineer restores a silent locomotive and uncovers what the town buried with it.',
  s1: 'A research station at the end of a fjord, eight scientists and a winter that will not end.',
  s2: 'A mining family, three generations and a hill full of copper – and secrets.',
  p1: 'A radio host starts receiving calls from listeners who do not exist yet.',
  p2: 'A gardener spends one winter keeping a greenhouse alive for a stranger.',
};
const PEOPLE = [
  ['person1', 'Alva Lindqvist', 'Mira'], ['person2', 'Jonas Ek', 'Erik'], ['person3', 'Sara Holm', 'Liv'],
  ['person4', 'David Moreau', 'Captain Vale'], ['person5', 'Nora Berg', 'The Keeper'], ['person6', 'Oskar Wall', 'Sven'],
].map(([Id, Name, Role]) => ({ Id, Name, Role, Type: 'Actor', PrimaryImageTag: 't' }));

const TICKS = 1e7;
function movie(id, extra = {}) {
  const i = Number(id.slice(1));
  return {
    Id: id, Name: name(id), Type: 'Movie', ProductionYear: 2018 + i, OfficialRating: i % 2 ? '11' : '15',
    CommunityRating: 6.5 + i * 0.3, RunTimeTicks: (95 + i * 7) * 60 * TICKS, Overview: OVERVIEW[id], Genres: ['Drama', i % 2 ? 'Mystery' : 'Adventure'],
    ImageTags: { Primary: 't' }, BackdropImageTags: ['t'], ProviderIds: { Imdb: `tt000000${i}`, Tmdb: String(1000 + i) },
    UserData: { PlaybackPositionTicks: 0, Played: false, IsFavorite: false }, People: PEOPLE,
    Studios: [{ Name: 'Rularr Pictures' }], ...extra,
  };
}
function series(id) {
  const i = Number(id.slice(1));
  return {
    Id: id, Name: name(id), Type: 'Series', ProductionYear: 2021 + i, OfficialRating: '15', CommunityRating: 8.1, Status: 'Continuing',
    ChildCount: 2, Overview: OVERVIEW[id], Genres: ['Drama', 'Thriller'], ImageTags: { Primary: 't' }, BackdropImageTags: ['t'],
    ProviderIds: { Imdb: `tt00000${i}0`, Tmdb: String(2000 + i) }, UserData: { UnplayedItemCount: 6 }, People: PEOPLE, Studios: [{ Name: 'Nordic Streams' }],
  };
}
const EP_NAMES = ['Arrival', 'The Signal', 'White Nights', 'Thaw', 'Below the Ice', 'Departures'];
function episodes(sid, season) {
  return EP_NAMES.slice(0, 4).map((n, k) => ({
    Id: `${sid}s${season}e${k + 1}`, Name: n, Type: 'Episode', SeriesId: sid, SeriesName: name(sid), SeasonId: `${sid}-season${season}`,
    ParentIndexNumber: season, IndexNumber: k + 1, RunTimeTicks: 52 * 60 * TICKS, Overview: `${n}: ${OVERVIEW[sid]}`,
    ImageTags: { Primary: 't' }, ParentBackdropItemId: sid, ParentBackdropImageTags: ['t'], SeriesPrimaryImageTag: 't',
    UserData: { PlaybackPositionTicks: season === 1 && k === 1 ? 2 * TICKS : 0, Played: season === 1 && k === 0, PlayedPercentage: season === 1 && k === 1 ? 38 : 0 },
  }));
}
// resume points are a few seconds in – the test video is only 20 s long
const OWN = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'].map(id => movie(id, id === 'm2' ? { UserData: { PlaybackPositionTicks: 2 * TICKS, PlayedPercentage: 40 } } : {}))
  .concat(['s1', 's2'].map(series));
const FRIEND = [movie('p1'), movie('p2')];
const find = id => OWN.concat(FRIEND).find(x => x.Id === id) || ['s1', 's2'].flatMap(s => [1, 2].flatMap(n => episodes(s, n))).find(x => x.Id === id);

function withMedia(it) {
  return {
    ...it, MediaSources: [{ Id: it.Id, MediaStreams: streams() }], MediaStreams: streams(),
  };
}
function streams() {
  return [
    { Index: 0, Type: 'Video', Codec: 'h264', VideoRangeType: 'SDR', Width: 1280 },
    { Index: 1, Type: 'Audio', Codec: 'aac', Language: 'eng', Channels: 2, IsDefault: true, DisplayTitle: 'English - AAC - Stereo' },
    { Index: 2, Type: 'Subtitle', Codec: 'subrip', Language: 'eng', DisplayTitle: 'English', IsExternal: true },
    { Index: 3, Type: 'Audio', Codec: 'truehd', Language: 'eng', Channels: 8, DisplayTitle: 'English - TrueHD - 7.1' },
    { Index: 4, Type: 'Subtitle', Codec: 'PGSSUB', Language: 'swe', DisplayTitle: 'Svenska' },
  ];
}

let polls = 0;
// the same cookie the real Rularr sets (server.js createSession) – the app must keep it across restarts
const COOKIE = 'mh_sid=mock; Path=/; HttpOnly; SameSite=Lax; Max-Age=7776000';
const signedIn = req => /mh_sid=mock/.test(req.headers.cookie || '');
const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };

const TYPES = { '.m3u8': 'application/vnd.apple.mpegurl', '.mp4': 'video/mp4', '.m4s': 'video/iso.segment', '.vtt': 'text/vtt' };
/** a file with byte ranges (AVPlayer asks for ranges of MP4 files it plays directly) */
function sendFile(req, res, f) {
  if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  const size = fs.statSync(f).size;
  const type = TYPES[path.extname(f)] || 'application/octet-stream';
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m) {
    const start = m[1] ? Number(m[1]) : size - Number(m[2]);
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    res.writeHead(206, { 'Content-Type': type, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' });
    return fs.createReadStream(f, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
  fs.createReadStream(f).pipe(res);
}

function codecJellyfin(req, res, sub, c) {
  const item = { Id: c.id, Name: c.label, Type: 'Movie', RunTimeTicks: 6 * 1e7, UserData: { PlaybackPositionTicks: 0 },
                 MediaStreams: c.mediaStreams, MediaSources: [{ Id: c.id, MediaStreams: c.mediaStreams }] };
  if (/\/PlaybackInfo$/.test(sub)) {
    return json(res, 200, { PlaySessionId: 'codec-' + c.id, MediaSources: [{ Id: c.id, MediaStreams: c.mediaStreams, SupportsDirectPlay: c.direct,
      ...(c.direct ? {} : { TranscodingUrl: `/videos/codec/${c.dir}/master.m3u8?MediaSourceId=${c.id}` }) }] });
  }
  if (/\/stream$/.test(sub)) return sendFile(req, res, path.join(CODEC_DIR, c.dir, 'file.mp4'));
  if (/\/Images\//.test(sub)) { res.writeHead(404); return res.end(); }
  return json(res, 200, item);
}

function jellyfin(req, res, sub, q, peer) {
  const pool = peer ? FRIEND : OWN;
  let m;
  if ((m = sub.match(/^\/videos\/codec\/([\w.-]+)\/([\w.]+)$/i))) return sendFile(req, res, path.join(CODEC_DIR, m[1], m[2]));
  if ((m = sub.match(/^\/(?:Items|Videos)\/(c-[\w-]+)/)) && codecCase(m[1])) return codecJellyfin(req, res, sub, codecCase(m[1]));
  if (sub === '/UserViews') return json(res, 200, { Items: [{ Id: 'lib-movies', Name: 'Movies', Type: 'CollectionFolder', CollectionType: 'movies' }, { Id: 'lib-shows', Name: 'Shows', Type: 'CollectionFolder', CollectionType: 'tvshows' }] });
  if (sub === '/UserItems/Resume') return json(res, 200, { Items: peer ? [] : [OWN[1], episodes('s1', 1)[1]] });
  if (sub === '/Shows/NextUp') return json(res, 200, { Items: peer ? [] : [episodes('s2', 1)[0]] });
  if (sub === '/Items') {
    let items = pool;
    const parent = q.get('ParentId');
    if (parent === 'lib-movies') items = OWN.filter(i => i.Type === 'Movie');
    if (parent === 'lib-shows') items = OWN.filter(i => i.Type === 'Series');
    const types = (q.get('IncludeItemTypes') || '').split(',').filter(Boolean);
    if (types.length) items = items.filter(i => types.includes(i.Type));
    const term = (q.get('searchTerm') || '').toLowerCase();
    if (term) items = items.filter(i => i.Name.toLowerCase().includes(term));
    return json(res, 200, { Items: items, TotalRecordCount: items.length });
  }
  if ((m = sub.match(/^\/Items\/([\w-]+)\/Images\/(\w+)$/))) {
    let [, id, type] = m;
    if (/s\d+e\d+$/.test(id)) { id = id.replace(/s\d+e\d+$/, ''); type = 'Backdrop'; }      // episode stills = series backdrop
    if (type === 'Logo' || type === 'Thumb') type = 'Backdrop';
    const f = path.join(MEDIA, 'img', `${id}-${type}.jpg`);
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=3600' });
    return fs.createReadStream(f).pipe(res);
  }
  if ((m = sub.match(/^\/Items\/([\w-]+)\/Similar$/))) return json(res, 200, { Items: pool.filter(i => i.Id !== m[1]).slice(0, 5) });
  if ((m = sub.match(/^\/Items\/([\w-]+)\/PlaybackInfo$/))) {
    return json(res, 200, {
      PlaySessionId: 'mock-session',
      MediaSources: [{ Id: m[1], MediaStreams: streams(), TranscodingUrl: `/videos/hls/master.m3u8?MediaSourceId=${m[1]}`, SupportsDirectPlay: false, DefaultSubtitleStreamIndex: 2 }],
    });
  }
  if ((m = sub.match(/^\/Items\/([\w-]+)$/))) { const it = find(m[1]); return it ? json(res, 200, withMedia(it)) : json(res, 404, { error: 'not found' }); }
  if ((m = sub.match(/^\/Shows\/([\w-]+)\/Seasons$/))) return json(res, 200, { Items: [1, 2].map(n => ({ Id: `${m[1]}-season${n}`, Name: `Season ${n}`, Type: 'Season', IndexNumber: n, UserData: { UnplayedItemCount: 3 } })) });
  if ((m = sub.match(/^\/Shows\/([\w-]+)\/Episodes$/))) {
    const season = Number(((q.get('seasonId') || '').match(/season(\d)/) || [0, 1])[1]);
    return json(res, 200, { Items: q.get('seasonId') ? episodes(m[1], season) : episodes(m[1], 1).concat(episodes(m[1], 2)) });
  }
  if ((m = sub.match(/^\/Users\/(\w+)$/))) return json(res, 200, { Id: USER, Name: 'Demo', Configuration: { SubtitleMode: 'Always', SubtitleLanguagePreference: 'eng' } });
  if (sub === '/Persons') return json(res, 200, { Items: PEOPLE.map(p => ({ Id: p.Id, Name: p.Name, ImageTags: { Primary: 't' }, ProviderIds: {} })) });
  if ((m = sub.match(/^\/videos\/hls\/([\w.]+)$/i))) {
    const f = path.join(MEDIA, 'hls', m[1]);
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    let text = fs.readFileSync(f);
    // like Rularr does for the Apple TV: the chosen subtitle is FORCED so it shows
    if (m[1] === 'master.m3u8') text = Buffer.from(text.toString().replace('FORCED=NO', 'FORCED=YES'));
    const type = { '.m3u8': 'application/vnd.apple.mpegurl', '.mp4': 'video/mp4', '.m4s': 'video/iso.segment', '.vtt': 'text/vtt' }[path.extname(f)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': text.length });
    return res.end(text);
  }
  if (/^\/Sessions\/Playing/.test(sub) || /^\/Videos\/ActiveEncodings/.test(sub) || /^\/User(Played|Favorite)Items\//.test(sub)) { res.writeHead(204); return res.end(); }
  return json(res, 404, { error: `mock: ${sub}` });
}

const SEERR = ['Ocean Clock', 'The Lantern Year', 'Small Hours', 'Iron Meadow', 'Ninth Floor', 'Blue Summit'].map((title, k) => ({
  id: 501 + k, mediaType: k % 3 === 2 ? 'tv' : 'movie', title, name: title, posterPath: null, overview: 'A fictional title from the mock server.',
  releaseDate: `202${k}-05-01`, voteAverage: 7 + k * 0.2,
  // Small Hours (503, a series): season 1 requested but not downloaded yet – Seerr then has it only in the requests,
  // and the whole series reads "processing"; seasons 2 and 3 must still be requestable
  mediaInfo: k === 1 ? { status: 2 } : k === 4 ? { status: 5 } : k === 2 ? { status: 3, seasons: [], requests: [{ status: 2, seasons: [{ seasonNumber: 1 }] }] } : null,
}));

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname, q = url.searchParams;
  console.log(req.method, req.url);
  if (p === '/api/health') return json(res, 200, { ok: true });
  if (p === '/codec/cases.json') return json(res, 200, CASES.map(({ mediaStreams, ...c }) => c));
  if (p === '/api/tv/pair' && req.method === 'POST') { polls = 0; return json(res, 200, { pairId: 'a'.repeat(32), code: '482913', expiresIn: 600 }); }
  if (p.startsWith('/api/tv/pair/')) {
    if (++polls < 4) return json(res, 202, { pending: true });
    return json(res, 200, me(), { 'Set-Cookie': COOKIE });
  }
  if (p === '/api/login' && req.method === 'POST') {
    // demo account for App Review: demo / demo
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e4) req.destroy(); });
    req.on('end', () => {
      let b = {}; try { b = JSON.parse(body); } catch {}
      if (String(b.username).toLowerCase() === 'demo' && b.password === 'demo') return json(res, 200, me(), { 'Set-Cookie': COOKIE });
      json(res, 401, { error: 'Wrong username or password (the demo account is demo / demo)' });
    });
    return;
  }
  if (p === '/api/logout') return json(res, 200, { ok: true }, { 'Set-Cookie': 'mh_sid=; Path=/; Max-Age=0' });
  if (!signedIn(req) && !/\/videos\/|\/stream$/i.test(p)) return json(res, 401, { error: 'Not signed in' });
  if (p === '/api/me') return json(res, 200, me());
  if (p === '/api/fed/peers') return json(res, 200, [{ id: 'anna', name: "Anna's Rularr", online: true, libraries: [{ Id: 'plib', Name: 'Movies', CollectionType: 'movies' }] }]);
  if (p === '/api/ratings') return json(res, 200, { imdb: { rating: 7.9, votes: 18342 }, rt: { critics: 91, audience: 87 } });
  if (p.startsWith('/api/seerr/discover/')) return json(res, 200, { results: SEERR, totalResults: SEERR.length });
  // the "Popular on …" rows Rularr's server decides for the home screen (fictional services here)
  if (p === '/api/seerr/home') return json(res, 200, { rows: [
    { title: 'Popular on Fjord+', name: 'Fjord+', mediaType: 'tv', path: '/api/seerr/browse/provider/tv/9001' },
    { title: 'Popular on Northline Play', name: 'Northline Play', mediaType: 'tv', path: '/api/seerr/browse/provider/tv/9002' },
  ] });
  if (/^\/api\/seerr\/browse\/(network|studio|moviegenre|tvgenre|provider\/(tv|movie))\/\d+$/.test(p)) {
    const page = Number(q.get('page') || 1);
    return json(res, 200, { page, totalPages: 2, results: SEERR.map(s => ({ ...s, id: s.id + page * 100, title: `${s.title} ${page}`, name: `${s.title} ${page}` })) });
  }
  // fictional networks and studios (Rularr works these out from what's popular)
  if (p === '/api/seerr/browse') return json(res, 200, {
    networks: [{ id: 901, name: 'Fjord TV' }, { id: 902, name: 'Northline' }, { id: 903, name: 'Harbour Channel' }, { id: 904, name: 'Copper Media' }],
    studios: [{ id: 801, name: 'Lantern Pictures' }, { id: 802, name: 'Glasshouse Films' }, { id: 803, name: 'Satellite Animation' }],
  });
  if (/^\/api\/seerr\/genres\/(movie|tv)$/.test(p)) return json(res, 200, [{ id: 18, name: 'Drama' }, { id: 35, name: 'Comedy' }, { id: 16, name: 'Animation' }]);
  if (p === '/api/seerr/search') return json(res, 200, { results: SEERR.filter(s => s.title.toLowerCase().includes((q.get('query') || '').toLowerCase())), totalResults: 1 });
  if (/^\/api\/seerr\/(movie|tv)\/\d+$/.test(p)) {
    const s = SEERR.find(x => p.endsWith('/' + x.id)) || SEERR[0];
    const tv = p.startsWith('/api/seerr/tv/');
    const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    return json(res, 200, { ...s, runtime: 112, externalIds: { imdbId: 'tt0000009' },
      ...(tv ? { nextEpisodeToAir: { seasonNumber: 2, episodeNumber: 5, name: 'Below the Ice', airDate: day(3) },
                 seasons: [{ seasonNumber: 1, name: 'Season 1', episodeCount: 6, airDate: day(-400) }, { seasonNumber: 2, name: 'Season 2', episodeCount: 8, airDate: day(-20) },
                           { seasonNumber: 3, name: 'Season 3', episodeCount: 8, airDate: day(160) }] } : {}) });
  }
  // skip intro: every title has an "intro" over its first minutes, so the UI tests see the button
  if (/^\/api\/segments\/[\w-]+$/.test(p)) return json(res, 200, { intro: { start: 0, end: 600 }, recap: null, credits: null, autoSkip: false });
  if (p === '/api/prefs') return json(res, 200, { autoSkipIntro: false });
  if (p === '/api/upcoming') {
    const at = (d, h) => new Date(Date.now() + d * 864e5 + h * 3600e3).toISOString();
    return json(res, 200, { enabled: true, episodes: [
      { seriesTitle: 'Fjord Station', tvdbId: 1, tmdbId: 2001, season: 2, episode: 5, title: 'Below the Ice', airDateUtc: at(0, 3), hasFile: false, poster: null, fanart: null },
      { seriesTitle: 'Copper Hills', tvdbId: 2, tmdbId: 2002, season: 1, episode: 7, title: 'Deep Shaft', airDateUtc: at(1, 2), hasFile: false, poster: null, fanart: null },
      { seriesTitle: 'Fjord Station', tvdbId: 1, tmdbId: 2001, season: 2, episode: 6, title: 'Departures', airDateUtc: at(7, 3), hasFile: false, poster: null, fanart: null },
    ] });
  }
  if (/^\/api\/seerr\/person\/\d+$/.test(p)) return json(res, 200, { name: 'Alva Lindqvist', biography: 'A fictional actor from the mock server.' });
  if (/^\/api\/seerr\/person\/\d+\/combined_credits$/.test(p)) return json(res, 200, { cast: [] });
  if (p === '/api/seerr/request') return json(res, 200, { id: 1 });
  if (p === '/api/seerr/requests') {
    // one of each: on its way (progress + time left), waiting for approval, looking for it, ready to watch
    const eta = new Date(Date.now() + 23 * 60e3).toISOString();
    const r = (id, status, mstatus, title, type, extra = {}) => ({ id, status, type, createdAt: new Date().toISOString(),
      media: { tmdbId: 500 + id, status: mstatus, downloadStatus: [], ...extra }, title, year: '2024', posterPath: null });
    return json(res, 200, { pageInfo: { results: 4 }, results: [
      r(1, 2, 3, 'Ocean Clock', 'movie', { downloadStatus: [{ title: 'Ocean.Clock.2024.2160p', size: 30e9, sizeLeft: 16.5e9, timeLeft: '00:23:00', estimatedCompletionTime: eta }] }),
      r(2, 1, 2, 'The Lantern Year', 'movie'),
      r(3, 2, 3, 'Small Hours', 'tv'),
      r(4, 5, 5, 'Northern Lights', 'movie', { jellyfinMediaId: 'm1' }),
    ] });
  }
  // ---- admin (iOS app's settings screens): only with MOCK_ADMIN=1 ----
  if (p.startsWith('/api/admin/') || p === '/api/fed/admin/state') {
    if (process.env.MOCK_ADMIN !== '1') return json(res, 403, { error: 'Requires an administrator' });
    const svcs = ['jellyfin', 'seerr', 'radarr', 'sonarr', 'prowlarr', 'bazarr', 'qbittorrent'];
    if (p === '/api/admin/config') return json(res, 200, { arrConfigMounted: true,
      general: { publicHost: { value: 'rularr.example.com', label: 'Public address', type: 'text' }, fedUrl: { value: '', label: 'Own addresses', type: 'text' } },
      services: Object.fromEntries(svcs.map(id => [id, { name: id[0].toUpperCase() + id.slice(1), required: id === 'jellyfin', enabled: true,
        fields: { url: { value: 'http://127.0.0.1:1', source: 'auto' }, apiKey: { secret: true, set: true, source: 'config' } } }])) });
    if (p === '/api/admin/status') return json(res, 200, Object.fromEntries(svcs.map(id => [id, { ok: id !== 'bazarr', version: '1.2.3', ms: 12, error: id === 'bazarr' ? 'ECONNREFUSED' : undefined }])));
    if (p === '/api/admin/subprep') return json(res, 200, { total: 120, done: 87, current: 'Frost', paused: false });
    if (p === '/api/fed/admin/state') return json(res, 200, { me: { name: 'homeserver', urls: ['https://rularr.example.com:8585'], ownUrls: '' },
      network: { publicHost: 'rularr.example.com', port: 8585, upnp: {} }, libraries: [{ Id: 'lib1', Name: 'Movies' }, { Id: 'lib2', Name: 'Series' }],
      invites: [], peers: [{ id: 'anna', name: "Anna's Rularr", lastSeen: Date.now(), share: { libraries: ['lib1'], allowTranscode: true }, remote: { libraries: [{ Name: 'Movies' }] }, viewers: [] }] });
    let am;
    if ((am = p.match(/^\/api\/admin\/svc\/(\w+)(\/.*)$/))) {
      const [, id, rest] = am;
      if (req.method !== 'GET') return json(res, 200, {});
      if (id === 'jellyfin' && rest === '/Users') return json(res, 200, [
        { Id: USER, Name: 'Demo', LastActivityDate: new Date().toISOString(), Policy: { IsAdministrator: true, IsDisabled: false, EnableRemoteAccess: true, EnableVideoPlaybackTranscoding: true, EnableContentDownloading: true, EnableAllFolders: true } },
        { Id: 'u2', Name: 'Anna', Policy: { IsAdministrator: false, IsDisabled: false, EnableRemoteAccess: true, EnableVideoPlaybackTranscoding: false, EnableContentDownloading: false, EnableAllFolders: false } }]);
      if (id === 'jellyfin' && rest === '/System/Configuration/encoding') return json(res, 200, { HardwareAccelerationType: 'qsv', EnableHardwareEncoding: true, AllowHevcEncoding: true,
        EnableTonemapping: true, EnableVppTonemapping: false, EncodingThreadCount: -1, TranscodingTempPath: '/config/transcodes', DownMixAudioBoost: 2, H264Crf: 23, EncoderPreset: 'auto' });
      if (id === 'jellyfin' && rest === '/System/Configuration') return json(res, 200, { ServerName: 'homeserver', PreferredMetadataLanguage: 'sv', MetadataCountryCode: 'SE', LibraryMonitorDelay: 60, EnableFolderView: false, CachePath: '/cache' });
      if (id === 'seerr' && rest === '/settings/main') return json(res, 200, { applicationTitle: 'Rularr', hideAvailable: true, partialRequestsEnabled: true, locale: 'sv', apiKey: 'secret' });
      if (id === 'seerr' && rest.startsWith('/user')) return json(res, 200, { results: [{ id: 1, jellyfinUserId: 'u2', permissions: 32 }] });
      return json(res, 404, { error: 'mock: no ' + rest });
    }
  }
  let m;
  if ((m = req.url.match(/^\/peer\/(\w+)\/jf(\/[^?]*)/))) return jellyfin(req, res, m[2], q, m[1]);
  if ((m = req.url.match(/^\/jf(\/[^?]*)/))) return jellyfin(req, res, m[1], q, null);
  json(res, 404, { error: 'mock: unknown ' + p });
}).listen(PORT, "127.0.0.1", () => console.log(`mock Rularr on 127.0.0.1:${PORT}`));   // loopback only: no firewall prompt on a Mac

function me() { return { name: 'Demo', userId: USER, isAdmin: process.env.MOCK_ADMIN === '1', deviceId: 'mock-tv', streamToken: 'mocktoken', features: { seerr: true, sharing: true } }; }
