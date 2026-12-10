'use strict';
/* Rularr – Jellyfin + Seerr + qBittorrent on one page */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  me: null,
  views: [],
  lib: { viewId: null, type: 'Movie', start: 0, total: 0, loading: false },
  disc: { key: 'trending', page: 1, total: 1, path: null, type: null },
  reqMine: false,
};

// ---------------- API ----------------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
async function api(path, { method = 'GET', body, raw } = {}) {
  const r = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401 && !path.startsWith('/api/login')) { showLogin(); throw new HttpError(401, 'Inte inloggad'); }
  if (!r.ok) {
    let msg = `Fel ${r.status}`;
    try {
      const d = await r.json();
      // the *arr services answer with a list of validation errors: [{ propertyName, errorMessage }]
      if (Array.isArray(d)) msg = d.map(x => x.errorMessage || x.message).filter(Boolean).join(' · ') || msg;
      else msg = d.error || d.message || msg;
    } catch {}
    throw new HttpError(r.status, msg);
  }
  if (raw) return r;
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
// Jellyfin through Rularr – our own (/jf) or a friend's shared library (/peer/<id>/jf, see fed.js)
const jfBase = peer => (peer ? `/peer/${peer}/jf` : '/jf');
const jf = (path, opts = {}) => api(jfBase(opts.peer) + path, opts);
// items from a friend's server carry _peer so images, details and playback go to the right place
const tagPeer = (items, peer) => { if (peer) for (const i of items || []) i._peer = peer; return items; };
const uid = () => state.me.userId;
const qs = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();

// ---------------- formatering ----------------
const fmtBytes = b => {
  if (!b && b !== 0) return '–';
  const u = ['B', 'kB', 'MB', 'GB', 'TB']; let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return (b >= 100 || i === 0 ? Math.round(b) : b.toFixed(1)).toString().replace('.', DEC) + ' ' + u[i];
};
const fmtSpeed = b => fmtBytes(b) + '/s';
const fmtEta = s => {
  if (!s || s >= 8640000 || s < 0) return '∞';
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min`;
  return `${Math.round(s)} s`;
};
const ticksToMin = t => Math.round((t || 0) / 6e8);
const fmtRuntime = t => { const m = ticksToMin(t); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
const fmtClock = sec => { sec = Math.max(0, Math.floor(sec)); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0'); };
const relTime = iso => {
  const d = (Date.now() - new Date(iso)) / 1000;
  if (d < 3600) return `${Math.max(1, Math.round(d / 60))} min sedan`;
  if (d < 86400) return `${Math.round(d / 3600)} h sedan`;
  if (d < 86400 * 30) return `${Math.round(d / 86400)} d sedan`;
  return new Date(iso).toLocaleDateString(LOCALE);
};

let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('bad', bad);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

// ---------------- bilder ----------------
const jfImg = (id, type = 'Primary', w = 300, tag, peer) => `${jfBase(peer)}/Items/${id}/Images/${type}?fillWidth=${w}&quality=88${tag ? '&tag=' + tag : ''}`;
const tmdbImg = (p, size = 'w342') => p ? `https://image.tmdb.org/t/p/${size}${p}` : '';

function posterFor(item) {
  if (item.ImageTags && item.ImageTags.Primary) return jfImg(item.Id, 'Primary', 300, item.ImageTags.Primary, item._peer);
  if (item.SeriesPrimaryImageTag && item.SeriesId) return jfImg(item.SeriesId, 'Primary', 300, item.SeriesPrimaryImageTag, item._peer);
  return '';
}
function thumbFor(item) {
  // landscape image for "continue watching"
  if (item.Type === 'Episode' && item.ImageTags && item.ImageTags.Primary) return jfImg(item.Id, 'Primary', 560, item.ImageTags.Primary, item._peer);
  if (item.ParentThumbItemId && item.ParentThumbImageTag) return jfImg(item.ParentThumbItemId, 'Thumb', 560, item.ParentThumbImageTag, item._peer);
  if (item.ImageTags && item.ImageTags.Thumb) return jfImg(item.Id, 'Thumb', 560, item.ImageTags.Thumb, item._peer);
  if (item.BackdropImageTags && item.BackdropImageTags.length) return jfImg(item.Id, 'Backdrop', 560, item.BackdropImageTags[0], item._peer);
  if (item.ParentBackdropItemId && item.ParentBackdropImageTags) return jfImg(item.ParentBackdropItemId, 'Backdrop', 560, item.ParentBackdropImageTags[0], item._peer);
  return posterFor(item);
}
function backdropFor(item) {
  if (item.BackdropImageTags && item.BackdropImageTags.length) return jfImg(item.Id, 'Backdrop', 1400, item.BackdropImageTags[0], item._peer);
  if (item.ParentBackdropItemId && item.ParentBackdropImageTags) return jfImg(item.ParentBackdropItemId, 'Backdrop', 1400, item.ParentBackdropImageTags[0], item._peer);
  return '';
}
const imgTag = (src, alt) => src ? `<img loading="lazy" src="${esc(src)}" alt="" onerror="this.remove()">` + `<div class="noimg" aria-hidden="true">${esc(alt)}</div>` : `<div class="noimg">${esc(alt)}</div>`;

// ---------------- kort ----------------
function libCard(item, { wide = false } = {}) {
  const ud = item.UserData || {};
  const title = item.Type === 'Episode' ? item.SeriesName : item.Name;
  let sub = item.ProductionYear || '';
  if (item.Type === 'Episode') sub = `S${item.ParentIndexNumber ?? '?'}:E${item.IndexNumber ?? '?'} · ${item.Name}`;
  else if (item.Type === 'Series') sub = [item.ProductionYear, item.Status === 'Continuing' ? 'pågående' : ''].filter(Boolean).join(' · ');
  const pct = ud.PlayedPercentage || (ud.PlaybackPositionTicks && item.RunTimeTicks ? ud.PlaybackPositionTicks / item.RunTimeTicks * 100 : 0);
  const marker = ud.Played ? '<span class="check-mark">✓</span>' : (item.Type === 'Series' && ud.UnplayedItemCount ? `<span class="unplayed">${ud.UnplayedItemCount}</span>` : '');
  // The image must come after the noimg text; noimg sits behind the image
  const src = wide ? thumbFor(item) : posterFor(item);
  return `<button class="card" data-jf="${esc(item.Id)}" data-type="${esc(item.Type)}" ${item._peer ? `data-peer="${esc(item._peer)}"` : ''} ${wide ? 'data-play="1"' : ''}>
    <div class="poster">${src ? `<div class="noimg">${esc(title)}</div><img loading="lazy" src="${esc(src)}" alt="" onerror="this.remove()">` : `<div class="noimg">${esc(title)}</div>`}
      ${marker}
      ${pct > 0 && !ud.Played ? `<div class="progress"><i style="width:${Math.min(100, pct).toFixed(1)}%"></i></div>` : ''}
      ${wide ? '<div class="play-overlay"><span>▶</span></div>' : ''}
    </div>
    <div class="card-title">${esc(title)}</div>
    <div class="card-sub">${esc(sub)}</div>
  </button>`;
}

const MEDIA_STATUS = {
  2: ['Beställd', 'warn'],
  3: ['Bearbetas', 'info'],
  4: ['Delvis', 'ok'],
  5: ['Finns', 'ok'],
};
function seerrCard(r) {
  const title = r.title || r.name;
  const year = (r.releaseDate || r.firstAirDate || '').slice(0, 4);
  const mi = r.mediaInfo || {};
  let st = MEDIA_STATUS[mi.status];
  if (mi.status === 3 && mi.downloadStatus && mi.downloadStatus.length) st = ['Laddas ner', 'info'];
  return `<button class="card" data-tmdb="${esc(r.id)}" data-mt="${esc(r.mediaType)}">
    <div class="poster"><div class="noimg">${esc(title)}</div>${r.posterPath ? `<img loading="lazy" src="${esc(tmdbImg(r.posterPath))}" alt="" onerror="this.remove()">` : ''}
      ${st ? `<span class="badge ${st[1]}">${st[0]}</span>` : ''}
      <span class="badge type">${r.mediaType === 'tv' ? 'Serie' : 'Film'}</span>
    </div>
    <div class="card-title">${esc(title)}</div>
    <div class="card-sub">${esc([year, r.voteAverage ? '★ ' + r.voteAverage.toFixed(1).replace('.', DEC) : ''].filter(Boolean).join(' · '))}</div>
  </button>`;
}
const skeletons = (n, wide) => Array.from({ length: n }, () => `<div class="card"><div class="poster skeleton" ${wide ? '' : ''}></div><div class="card-title skeleton" style="height:12px;border-radius:4px;margin-top:9px"></div></div>`).join('');

// ---------------- inloggning ----------------
function showLogin() {
  $('#app').hidden = true;
  $('#login').hidden = false;
  stopPolling();
  loadShowcase();
}

// the library as background on the sign-in page (if the administrator allows it)
const LG = { data: null, i: 0, timer: null, slide: 0, loaded: false };
function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'God natt' : h < 10 ? 'God morgon' : h < 17 ? 'Hej igen' : 'God kväll';
}
async function loadShowcase() {
  $('#lgGreeting').textContent = greeting();
  if (LG.loaded) return;
  LG.loaded = true;
  let d;
  try { d = await (await fetch('/api/showcase')).json(); } catch { d = { enabled: false }; }
  if (!d.enabled || !d.heroes?.length) { $('#login').classList.add('lg-plain'); return; }
  LG.data = d;
  $('#login').classList.add('lg-rich');
  const img = (id, kind) => `/api/showcase/img/${id}/${kind}`;
  const c = d.counts, nf = n => n.toLocaleString(LOCALE);
  $('#lgStats').innerHTML = [c.movies && `<span><b>${nf(c.movies)}</b> filmer</span>`, c.series && `<span><b>${nf(c.series)}</b> serier</span>`, c.episodes && `<span><b>${nf(c.episodes)}</b> avsnitt</span>`].filter(Boolean).join('<i></i>');
  if (d.posters.length >= 8) {
    const row = d.posters.map(p => `<img src="${esc(img(p.id, 'poster'))}" alt="" loading="lazy" decoding="async">`).join('');
    $('#lgMarquee').innerHTML = `<div class="lg-track">${row}${row}</div>`;
  }
  const show = i => {
    const h = d.heroes[i];
    const pre = new Image(); pre.src = img(h.id, 'backdrop');
    const go = () => {
      const slides = document.querySelectorAll('.lg-slide');
      LG.slide ^= 1;
      const s = slides[LG.slide];
      s.style.backgroundImage = `url("${pre.src}")`;
      s.classList.remove('on'); void s.offsetWidth; s.classList.add('on');
      slides[LG.slide ^ 1].classList.remove('on');
      const meta = [h.year, h.type === 'Series' ? (h.seasons ? `${h.seasons} ${h.seasons === 1 ? 'säsong' : 'säsonger'}` : 'Serie') : h.runtime ? `${Math.floor(h.runtime / 60) ? Math.floor(h.runtime / 60) + ' h ' : ''}${h.runtime % 60} min` : '', h.rating ? '★ ' + h.rating.toFixed(1).replace('.', DEC) : ''].filter(Boolean);
      $('#lgShow').innerHTML = `
        <div class="lg-kicker">I biblioteket</div>
        ${h.logo ? `<img class="lg-logo" src="${esc(img(h.id, 'logo'))}" alt="${esc(h.name)}" data-title="${esc(h.name)}">` : `<h2 class="lg-title">${esc(h.name)}</h2>`}
        <div class="lg-meta">${meta.map(m => `<span>${esc(String(m))}</span>`).join('')}</div>
        ${h.genres.length ? `<div class="lg-genres">${h.genres.map(esc).join(' · ')}</div>` : ''}
        <p class="lg-overview">${esc(h.overview)}</p>
        <div class="lg-dots">${d.heroes.map((_, j) => `<button type="button" data-i="${j}" class="${j === i ? 'on' : ''}" aria-label="Visa titel ${j + 1}"></button>`).join('')}</div>`;
      // logos that are too small or broken get blurry when enlarged – show the title as text instead
      const l = $('#lgShow .lg-logo');
      if (l) {
        const check = () => { if (l.isConnected && (!l.naturalWidth || l.naturalWidth < 320)) l.outerHTML = `<h2 class="lg-title">${esc(l.dataset.title)}</h2>`; };
        l.complete ? check() : (l.onload = check, l.onerror = check);
      }
    };
    pre.complete ? go() : (pre.onload = go, pre.onerror = go);
    LG.i = i;
    clearTimeout(LG.timer);
    LG.timer = setTimeout(() => { if (!$('#login').hidden) show((LG.i + 1) % d.heroes.length); }, 9000);
  };
  $('#lgShow').addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (b) show(Number(b.dataset.i)); });
  show(0);
}
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('#loginError').textContent = '';
  const btn = e.target.querySelector('button');
  btn.disabled = true;
  try {
    state.me = await api('/api/login', { method: 'POST', body: { username: f.get('username'), password: f.get('password') } });
    e.target.reset();
    start();
  } catch (err) {
    $('#loginError').textContent = err.message;
  } finally { btn.disabled = false; }
});
$('#setupForm').addEventListener('submit', async e => {
  e.preventDefault();
  $('#setupError').textContent = '';
  try {
    const r = await api('/api/setup', { method: 'POST', body: { jellyfinUrl: new FormData(e.target).get('jellyfinUrl') } });
    toast(`Ansluten till ${r.serverName || 'Jellyfin'} – logga in med ett administratörskonto`);
    $('#setupForm').hidden = true; $('#loginForm').hidden = false;
  } catch (err) { $('#setupError').textContent = err.message; }
});
$('#userBtn').addEventListener('click', e => { e.stopPropagation(); $('#userMenu').hidden = !$('#userMenu').hidden; });
document.addEventListener('click', () => { $('#userMenu').hidden = true; });
// Apple TV app: approve the code the TV shows (Jellyfin Quick Connect, see tv.js)
$('#tvBtn').addEventListener('click', async () => {
  const code = prompt('Skriv koden som visas på tv:n');
  if (!code) return;
  try { await api('/api/tv/approve', { method: 'POST', body: { code } }); toast('Klart – tv:n loggas in nu'); }
  catch (e) { toast(e.message, true); }
});
$('#langSel').value = window.LANG_PREF || 'auto';
$('#langSel').addEventListener('change', e => setLanguage(e.target.value));
// "Always skip intro": stored for the user on the server – the same choice in every app
$('#autoSkipSel').addEventListener('change', async e => {
  try { state.me.prefs = await api('/api/prefs', { method: 'PUT', body: { autoSkipIntro: e.target.checked } }); toast(e.target.checked ? 'Intron hoppas över' : 'Intron visas'); }
  catch (err) { e.target.checked = !e.target.checked; toast('Kunde inte spara: ' + err.message, true); }
});
$('#langSel').addEventListener('click', e => e.stopPropagation());
$('#logoutBtn').addEventListener('click', async () => { await api('/api/logout', { method: 'POST' }).catch(() => {}); location.reload(); });

async function boot() {
  try {
    const st = await (await fetch('/api/setup')).json();
    if (st.needsSetup) { $('#login').hidden = false; $('#login').classList.add('lg-plain'); $('#loginForm').hidden = true; $('#setupForm').hidden = false; $('#setupForm [name=jellyfinUrl]').value = st.jellyfinUrl || ''; return; }
  } catch {}
  try {
    state.me = await api('/api/me');
    start();
  } catch { /* showLogin is called by api() */ }
}

async function start() {
  jf(`/Users/${state.me.userId}`).then(u => {
    const c = u.Configuration || {};
    state.me.subtitlePref = { mode: c.SubtitleMode, lang: c.SubtitleLanguagePreference || '' };
  }).catch(() => {});
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#userBtn').textContent = (state.me.name || '?').slice(0, 1).toUpperCase();
  $('#userName').textContent = state.me.name + (state.me.isAdmin ? ' · admin' : '');
  $('#autoSkipSel').checked = !!(state.me.prefs && state.me.prefs.autoSkipIntro);
  $('#adminBtn').hidden = !state.me.isAdmin;
  if (P.qualityFromServer && QUALITY[state.me.defaultQuality]) { P.quality = state.me.defaultQuality; $('#pQuality').value = P.quality; }
  // hide parts that aren't configured (e.g. without Seerr or qBittorrent)
  const f = state.me.features || {};
  $('#discoverSec').hidden = !f.seerr; $('#requestsSec').hidden = !f.seerr;
  $('#dlToggle').hidden = !f.downloads; $('#dlPanel').hidden = !f.downloads;
  document.body.classList.toggle('no-downloads', !f.downloads);
  loadHero();
  loadResume();
  loadLatest();
  loadUpcoming();
  state.peersP = f.sharing ? api('/api/fed/peers').catch(() => []) : Promise.resolve([]);
  loadPeerRows();
  loadViews();
  loadDiscover(true); loadBrowse();
  loadRequests();
  loadActivity();
  startPolling();
  pollCast();
}

// ---------------- bibliotek ----------------
const ITEM_FIELDS = 'PrimaryImageAspectRatio,ProductionYear,Status,ParentId';

async function loadResume() {
  try {
    const [resume, nextUp] = await Promise.all([
      jf(`/UserItems/Resume?${qs({ userId: uid(), Limit: 16, MediaTypes: 'Video', Fields: ITEM_FIELDS, EnableImageTypes: 'Primary,Backdrop,Thumb' })}`),
      jf(`/Shows/NextUp?${qs({ userId: uid(), Limit: 16, Fields: ITEM_FIELDS, EnableResumable: false })}`),
    ]);
    const seen = new Set(resume.Items.map(i => i.SeriesId || i.Id));
    const items = [...resume.Items, ...nextUp.Items.filter(i => !seen.has(i.SeriesId))];
    $('#resumeSec').hidden = !items.length;
    $('#resumeRow').innerHTML = items.map(i => libCard(i, { wide: true })).join('');
  } catch (e) { console.warn('resume', e); }
}

// Upcoming episodes of the series in the library (Sonarr's calendar through Rularr) – one card per series
function airText(iso) {
  if (!iso) return '';
  const d = new Date(iso), now = new Date();
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(now)) / 864e5);
  const time = d.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
  if (diff === 0) return `I dag ${time}`;
  if (diff === 1) return `I morgon ${time}`;
  if (diff > 1 && diff < 7) return d.toLocaleDateString(LOCALE, { weekday: 'long' }) + ' ' + time;
  return d.toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });
}
async function loadUpcoming() {
  try {
    const d = await api('/api/upcoming');
    const seen = new Set();
    const eps = (d.episodes || []).filter(e => !e.tvdbId || (!seen.has(e.tvdbId) && seen.add(e.tvdbId)));
    $('#upcomingSec').hidden = !eps.length;
    $('#upcomingRow').innerHTML = eps.map(e => `<button class="card" ${e.tmdbId ? `data-tmdb="${esc(e.tmdbId)}" data-mt="tv"` : ''}>
      <div class="poster"><div class="noimg">${esc(e.seriesTitle || '')}</div>${e.fanart || e.poster ? `<img loading="lazy" src="${esc(e.fanart || e.poster)}" alt="" onerror="this.remove()">` : ''}
        <span class="badge info">${esc(airText(e.airDateUtc))}</span></div>
      <div class="card-title">${esc(e.seriesTitle || '')}</div>
      <div class="card-sub">${esc(`S${e.season}:E${e.episode}${e.title ? ' · ' + e.title : ''}`)}</div>
    </button>`).join('');
  } catch { $('#upcomingSec').hidden = true; }
}

async function loadLatest() {
  $('#latestRow').innerHTML = skeletons(10);
  try {
    const items = await jf(`/Items/Latest?${qs({ userId: uid(), Limit: 24, Fields: ITEM_FIELDS, IncludeItemTypes: 'Movie,Episode,Series' })}`);
    $('#latestRow').innerHTML = items.length ? items.map(i => libCard(i)).join('') : '<div class="empty">Inget nytt.</div>';
  } catch (e) { $('#latestRow').innerHTML = `<div class="empty">Kunde inte hämta: ${esc(e.message)}</div>`; }
}

// ---------------- friends' libraries ----------------
// One row per friend: what you're in the middle of there, then what's new in what they share
async function loadPeerRows() {
  const peers = await state.peersP;
  const box = $('#peerRows');
  box.innerHTML = peers.map(p => `<section class="reveal" data-peer-row="${esc(p.id)}">
    <div class="section-head"><h2><span class="peer-dot ${p.online ? 'ok' : ''}"></span>Från ${esc(p.name)}</h2><span class="muted">${esc(p.libraries.map(l => l.Name).join(' · '))}</span></div>
    <div class="row">${skeletons(8)}</div></section>`).join('');
  for (const p of peers) {
    const row = $(`[data-peer-row="${CSS.escape(p.id)}"] .row`, box);
    try {
      const o = { peer: p.id };
      const [resume, ...latest] = await Promise.all([
        jf(`/UserItems/Resume?${qs({ userId: uid(), Limit: 8, MediaTypes: 'Video', Fields: ITEM_FIELDS })}`, o).catch(() => ({ Items: [] })),
        // newest first – incl. what you've already seen (Jellyfin's "latest" hides watched titles)
        ...p.libraries.map(l => jf(`/Items?${qs({ userId: uid(), ParentId: l.Id, Recursive: true, IncludeItemTypes: 'Movie,Series', SortBy: 'DateCreated', SortOrder: 'Descending', Limit: 20, Fields: ITEM_FIELDS })}`, o).then(d => d.Items).catch(() => [])),
      ]);
      const seen = new Set();
      const items = [...tagPeer(resume.Items, p.id), ...latest.flatMap(x => tagPeer(x, p.id))].filter(i => { const k = i.SeriesId || i.Id; if (seen.has(k)) return false; seen.add(k); return true; });
      row.innerHTML = items.length ? items.map(i => libCard(i)).join('') : '<div class="empty">Inget delat ännu.</div>';
    } catch (e) { row.innerHTML = `<div class="empty">${esc(p.name)} går inte att nå just nu.</div>`; }
  }
}

async function loadViews() {
  const d = await jf(`/UserViews?${qs({ userId: uid() })}`);
  state.views = d.Items.filter(v => ['movies', 'tvshows'].includes(v.CollectionType));
  // friends' shared libraries become extra tabs
  // (library ids are derived from the folder path, so a friend's "Movies" can have the same id as ours → key by peer too)
  state.views.forEach(v => { v.key = v.Id; });
  for (const p of await state.peersP) for (const l of p.libraries) if (['movies', 'tvshows'].includes(l.CollectionType)) state.views.push({ ...l, Name: `${l.Name} · ${p.name}`, peer: p.id, key: `${p.id}:${l.Id}` });
  $('#libTabs').innerHTML = state.views.map((v, i) => `<button data-id="${esc(v.key)}" class="${i ? '' : 'on'}${v.peer ? ' peer-tab' : ''}">${esc(v.Name)}</button>`).join('');
  if (state.views.length) selectView(state.views[0].key);
  else $('#librarySec').hidden = true;
}
$('#libTabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  $$('#libTabs button').forEach(x => x.classList.toggle('on', x === b));
  selectView(b.dataset.id);
});
async function selectView(key) {
  const v = state.views.find(x => x.key === key);
  const id = v.Id;
  state.lib.viewId = id;
  state.lib.peer = v.peer || null;
  state.lib.type = v.CollectionType === 'tvshows' ? 'Series' : 'Movie';
  $('#libGenre').innerHTML = '<option value="">Alla genrer</option>';
  jf(`/Genres?${qs({ userId: uid(), ParentId: id, SortBy: 'SortName' })}`, { peer: v.peer }).then(g => {
    $('#libGenre').innerHTML = '<option value="">Alla genrer</option>' + g.Items.map(x => `<option>${esc(x.Name)}</option>`).join('');
  }).catch(() => {});
  loadLibrary(true);
}
['libSort', 'libGenre', 'libUnwatched'].forEach(id => $('#' + id).addEventListener('change', () => loadLibrary(true)));
$('#libMore').addEventListener('click', () => loadLibrary(false));

async function loadLibrary(reset) {
  const L = state.lib;
  if (L.loading) return;
  L.loading = true;
  if (reset) { L.start = 0; $('#libGrid').innerHTML = skeletons(18); }
  const [sortBy, sortOrder] = $('#libSort').value.split(',');
  const limit = 60;
  try {
    const d = await jf(`/Items?${qs({
      userId: uid(), ParentId: L.viewId, Recursive: true, IncludeItemTypes: L.type,
      SortBy: sortBy === 'SortName' ? 'SortName' : sortBy + ',SortName', SortOrder: sortOrder,
      StartIndex: L.start, Limit: limit, Fields: ITEM_FIELDS, EnableTotalRecordCount: true,
      Genres: $('#libGenre').value, Filters: $('#libUnwatched').checked ? 'IsUnplayed' : '',
    })}`, { peer: L.peer });
    tagPeer(d.Items, L.peer);
    const html = d.Items.map(i => libCard(i)).join('');
    if (reset) $('#libGrid').innerHTML = html || '<div class="empty">Inga titlar matchar.</div>';
    else $('#libGrid').insertAdjacentHTML('beforeend', html);
    L.start += d.Items.length;
    L.total = d.TotalRecordCount;
    $('#libCount').textContent = `${L.total} titlar`;
    $('#libMore').hidden = L.start >= L.total;
  } catch (e) {
    $('#libGrid').innerHTML = `<div class="empty">Kunde inte hämta biblioteket: ${esc(e.message)}</div>`;
  } finally { L.loading = false; }
}

// ---------------- Seerr: discover ----------------
$('#discTabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  $$('#discTabs button').forEach(x => x.classList.toggle('on', x === b));
  $$('#discBrowse .chip').forEach(x => x.classList.toggle('on', false));
  state.disc.key = b.dataset.k; state.disc.path = null;
  loadDiscover(true); loadBrowse();
});
// Browse by TV network, film studio or genre – Rularr works out which networks and studios from what's popular
$('#discBrowse').addEventListener('click', e => {
  const b = e.target.closest('[data-path]'); if (!b) return;
  $$('#discTabs button').forEach(x => x.classList.toggle('on', false));
  $$('#discBrowse .chip').forEach(x => x.classList.toggle('on', x === b));
  state.disc.path = b.dataset.path; state.disc.type = b.dataset.type;
  loadDiscover(true); loadBrowse();
});
async function loadBrowse() {
  if (loadBrowse.done) return;
  loadBrowse.done = true;
  try {
    const [b, mg, tg, home] = await Promise.all([api('/api/seerr/browse'), api('/api/seerr/genres/movie').catch(() => []), api('/api/seerr/genres/tv').catch(() => []),
      api('/api/seerr/home').catch(() => ({ rows: [] }))]);
    // streaming services first – which ones is decided by the server (Settings → general), like in the Apple TV app
    const services = (home.rows || []).map(r => ({ path: r.path, name: r.name, type: r.mediaType }));
    const rows = [['Strömningstjänster', null, 'tv', services], ['Kanaler', 'network', 'tv', b.networks], ['Studior', 'studio', 'movie', b.studios],
                  ['Filmgenrer', 'moviegenre', 'movie', mg], ['Seriegenrer', 'tvgenre', 'tv', tg]].filter(r => (r[3] || []).length);
    $('#discBrowse').innerHTML = rows.map(([label, kind, type, list]) => `<div class="browse-row"><span class="browse-label">${label}</span>
      <div class="browse-chips">${list.map(x => `<button class="chip" data-path="${esc(x.path || `/api/seerr/browse/${kind}/${x.id}`)}" data-type="${esc(x.type || type)}">${esc(x.name)}</button>`).join('')}</div></div>`).join('');
    $('#discBrowse').hidden = !rows.length;
  } catch { loadBrowse.done = false; }
}
$('#discMore').addEventListener('click', () => loadDiscover(false));
async function loadDiscover(reset) {
  const D = state.disc;
  if (reset) { D.page = 1; $('#discGrid').innerHTML = skeletons(18); }
  try {
    const d = await api(D.path ? `${D.path}?page=${D.page}` : `/api/seerr/discover/${D.key}?page=${D.page}`);
    // a network's or genre's list doesn't say film or series on each title
    const html = d.results.filter(r => r.mediaType !== 'person').map(r => seerrCard(D.path && !r.mediaType ? { ...r, mediaType: D.type } : r)).join('');
    if (reset) $('#discGrid').innerHTML = html; else $('#discGrid').insertAdjacentHTML('beforeend', html);
    D.total = d.totalPages; D.page++;
    $('#discMore').hidden = D.page > D.total;
  } catch (e) {
    $('#discGrid').innerHTML = `<div class="empty">Seerr svarar inte: ${esc(e.message)}</div>`;
  }
}

// ---------------- Seerr: requests ----------------
const REQ_STATUS = { 1: ['Väntar på godkännande', 'warn'], 2: ['Godkänd', 'info'], 3: ['Nekad', 'bad'], 4: ['Misslyckades', 'bad'], 5: ['Klar', 'ok'] };
$('#reqTabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  $$('#reqTabs button').forEach(x => x.classList.toggle('on', x === b));
  state.reqMine = b.dataset.k === 'mine';
  loadRequests();
});
$('#reqList').addEventListener('click', e => { if (e.target.closest('[data-approve],[data-decline]')) { e.stopPropagation(); handleRequestDecision(e); } }, true);
async function loadRequests() {
  try {
    const d = await api(`/api/seerr/requests?take=12${state.reqMine ? '&mine=1' : ''}`);
    if (!d.results.length) { $('#reqList').innerHTML = '<div class="empty">Inga beställningar.</div>'; return; }
    $('#reqList').innerHTML = d.results.map(r => {
      let [label, cls] = REQ_STATUS[r.status] || ['Okänd', ''];
      const m = r.media;
      if (m.status === 5) [label, cls] = ['Finns i biblioteket', 'ok'];
      else if (m.status === 4) [label, cls] = ['Delvis tillgänglig', 'ok'];
      let bar = '';
      const ds = m.downloadStatus && m.downloadStatus[0];
      if (ds && ds.size) {
        const pct = (1 - ds.sizeLeft / ds.size) * 100;
        label = `Laddar ner ${Math.round(pct)} %`; cls = 'info';
        bar = `<div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div>`;
      } else if (r.status === 2 && m.status === 3) { label = 'Söker efter release'; cls = 'info'; }
      const seasons = r.type === 'tv' && r.seasons.length ? ` · säsong ${r.seasons.join(', ')}` : '';
      return `<div class="req" data-tmdb="${esc(m.tmdbId)}" data-mt="${esc(r.type)}">
        ${r.posterPath ? `<img loading="lazy" src="${esc(tmdbImg(r.posterPath, 'w92'))}" alt="">` : '<div class="ph"></div>'}
        <div style="min-width:0">
          <div class="req-title">${esc(r.title || 'Okänd titel')} <span class="muted">${esc(r.year || '')}</span></div>
          <div class="req-meta">${esc(r.requestedBy || '')} · ${relTime(r.createdAt)}${seasons}</div>
          ${bar}
        </div>
        ${state.me.isAdmin && r.status === 1 ? `<span class="req-admin" data-rid="${esc(r.id)}"><button class="btn sm" data-approve>Godkänn</button><button class="btn ghost sm btn-danger" data-decline>Neka</button></span>` : `<span class="pill ${cls}">${esc(label)}</span>`}
      </div>`;
    }).join('');
  } catch (e) {
    $('#reqList').innerHTML = `<div class="empty">Kunde inte hämta beställningar: ${esc(e.message)}</div>`;
  }
}

// ---------------- search ----------------
let searchTimer, searchSeq = 0;
$('#search').addEventListener('input', e => {
  clearTimeout(searchTimer);
  const q = e.target.value.trim();
  if (!q) { $('#searchResults').hidden = true; $('#home').hidden = false; document.body.classList.toggle('has-hero', HERO.items.length > 0); return; }
  document.body.classList.remove('has-hero');
  searchTimer = setTimeout(() => doSearch(q), 300);
});
$('#search').addEventListener('keydown', e => { if (e.key === 'Escape') { e.target.value = ''; e.target.dispatchEvent(new Event('input')); } });
async function doSearch(q) {
  const seq = ++searchSeq;
  $('#home').hidden = true;
  $('#searchResults').hidden = false;
  $('#searchLib').innerHTML = skeletons(6);
  $('#searchSeerr').innerHTML = skeletons(12);
  const libP = jf(`/Items?${qs({ userId: uid(), searchTerm: q, IncludeItemTypes: 'Movie,Series', Recursive: true, Limit: 40, Fields: ITEM_FIELDS })}`);
  const seerrP = api(`/api/seerr/search?query=${encodeURIComponent(q)}`);
  $('#searchPeers').innerHTML = '';
  (state.peersP || Promise.resolve([])).then(peers => peers.forEach(async p => {
    try {
      const d = await jf(`/Items?${qs({ userId: uid(), searchTerm: q, IncludeItemTypes: 'Movie,Series', Recursive: true, Limit: 40, Fields: ITEM_FIELDS })}`, { peer: p.id });
      if (seq !== searchSeq || !d.Items.length) return;
      tagPeer(d.Items, p.id);
      $('#searchPeers').insertAdjacentHTML('beforeend', `<div class="section-head"><h2>Hos ${esc(p.name)}</h2><span class="muted">${d.Items.length} träffar</span></div><div class="row">${d.Items.map(i => libCard(i)).join('')}</div>`);
    } catch { /* friend offline */ }
  }));
  libP.then(d => {
    if (seq !== searchSeq) return;
    $('#libHits').textContent = d.Items.length ? `${d.Items.length} träffar` : '';
    $('#searchLib').innerHTML = d.Items.length ? d.Items.map(i => libCard(i)).join('') : '<div class="empty">Inget i biblioteket.</div>';
  }).catch(e => { if (seq === searchSeq) $('#searchLib').innerHTML = `<div class="empty">${esc(e.message)}</div>`; });
  seerrP.then(d => {
    if (seq !== searchSeq) return;
    const res = d.results.filter(r => r.mediaType === 'movie' || r.mediaType === 'tv');
    $('#seerrHits').textContent = res.length ? `${d.totalResults} träffar hos TMDB` : '';
    $('#searchSeerr').innerHTML = res.length ? res.map(seerrCard).join('') : '<div class="empty">Inga träffar.</div>';
  }).catch(e => { if (seq === searchSeq) $('#searchSeerr').innerHTML = `<div class="empty">Seerr: ${esc(e.message)}</div>`; });
}
$('#homeLink').addEventListener('click', e => {
  e.preventDefault();
  $('#search').value = '';
  $('#searchResults').hidden = true;
  $('#home').hidden = false;
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

// ---------------- clicks on cards ----------------
document.addEventListener('click', e => {
  const c = e.target.closest('[data-jf],[data-tmdb]');
  if (!c || c.closest('#modal .actions')) return;
  if (c.dataset.jf) {
    // wide cards (continue watching): the image plays, the text below opens the details
    const onText = !!e.target.closest('.card-title, .card-sub');
    const peer = c.dataset.peer || null;
    if (c.dataset.play && c.dataset.type !== 'Series' && !onText) playItem(c.dataset.jf, { peer });
    else openLibraryItem(c.dataset.jf, false, peer);
  } else if (c.dataset.tmdb) openSeerrItem(c.dataset.mt, c.dataset.tmdb);
});

// ---------------- overlays and the back button ----------------
const overlays = [];
function pushOverlay(name, close) {
  overlays.push({ name, close });
  history.pushState({ overlay: overlays.length }, '');
}
function closeTop() { if (overlays.length) history.back(); }
window.addEventListener('popstate', () => {
  // back may jump several steps (e.g. ✕ closing every view in the popup) – close down to the right level
  const target = (history.state && history.state.overlay) || 0;
  const many = overlays.length - target > 1;
  while (overlays.length > target) overlays.pop().close(many);
});
// Navigation inside the popup: movie → actor → another movie … Back shows the previous view, ✕ closes everything.
let modalCurrent = null;
function navModal(reopen) {
  if (!$('#modal').hidden && modalCurrent) {
    const prev = modalCurrent;
    pushOverlay('modal-back', many => { if (!many) { modalCurrent = prev; prev(); } });
  }
  modalCurrent = reopen;
}
function closeModalAll() {
  let n = 0;
  for (let i = overlays.length - 1; i >= 0 && overlays[i].name.startsWith('modal'); i--) n++;
  if (n) history.go(-n);
}

function openModal(html) {
  $('#modalBody').innerHTML = html;
  const m = $('#modal');
  const wasOpen = !m.hidden;
  m.hidden = false;
  m.scrollTop = 0;
  document.body.style.overflow = 'hidden';
  if (!wasOpen) pushOverlay('modal', () => { m.hidden = true; document.body.style.overflow = ''; $('#modalBody').innerHTML = ''; modalCurrent = null; });
}
$('#modal').addEventListener('click', e => { if (e.target.closest('[data-close]')) closeModalAll(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('#modal').hidden && $('#player').hidden) closeTop();
});

// ---------------- detalj: bibliotek ----------------
async function openLibraryItem(id, replay, peer = null) {
  if (!replay) navModal(() => openLibraryItem(id, true, peer));
  const o = { peer };
  openModal('<div class="hero"><div class="hero-inner"><div class="spinner"></div></div></div>');
  let item;
  try {
    item = await jf(`/Items/${id}?${qs({ userId: uid() })}`, o);
  } catch (e) { $('#modalBody').innerHTML = `<div class="detail-body" style="padding-top:60px">Kunde inte öppna: ${esc(e.message)}</div>`; return; }
  if (item.Type === 'Episode') { item = await jf(`/Items/${item.SeriesId}?${qs({ userId: uid() })}`, o); }
  item._peer = peer;
  const ud = item.UserData || {};
  const facts = [
    item.ProductionYear,
    item.OfficialRating,
    item.RunTimeTicks ? fmtRuntime(item.RunTimeTicks) : '',
    item.Type === 'Series' && item.ChildCount ? `${item.ChildCount} ${item.ChildCount === 1 ? 'säsong' : 'säsonger'}` : '',
    item.Type === 'Series' ? (item.Status === 'Continuing' ? 'Pågående' : 'Avslutad') : '',
  ].filter(Boolean);
  const resume = ud.PlaybackPositionTicks > 0 && item.Type === 'Movie';
  const html = `
    <div class="hero" style="background-image:url('${esc(backdropFor(item))}')">
      <div class="hero-inner">
        <img class="hero-poster" src="${esc(posterFor(item))}" alt="" onerror="this.style.visibility='hidden'">
        <div>
          <h1>${esc(item.Name)}</h1>
          <div class="facts">${facts.map(f => `<span>${esc(f)}</span>`).join('')}</div>
          <div class="ratings" id="dRatings"></div>
          <div class="actions">
            ${item.Type === 'Movie' ? `<button class="btn btn-primary" id="dPlay">▶ ${resume ? 'Fortsätt ' + fmtClock(ud.PlaybackPositionTicks / 1e7) : 'Spela'}</button>
              ${resume ? '<button class="btn" id="dRestart">Från början</button>' : ''}` : '<button class="btn btn-primary" id="dPlayNext">▶ Spela</button>'}
            ${peer ? '' : '<button class="btn" id="dCast" title="Spela på tv">📺 Spela på tv</button>'}
            <button class="btn" id="dPlayed">${ud.Played ? '✓ Sedd' : 'Markera som sedd'}</button>
            <button class="btn" id="dFav">${ud.IsFavorite ? '♥ Favorit' : '♡ Favorit'}</button>
            ${item.RemoteTrailers && item.RemoteTrailers[0] ? `<a class="btn" target="_blank" rel="noopener" href="${esc(item.RemoteTrailers[0].Url)}">Trailer ↗</a>` : ''}
          </div>
        </div>
      </div>
    </div>
    <div class="detail-body">
      ${item.Taglines && item.Taglines[0] ? `<p class="muted"><em>${esc(item.Taglines[0])}</em></p>` : ''}
      <p class="overview">${esc(item.Overview || '')}</p>
      <div class="chips">${mediaBadges(item.MediaStreams).map(b => `<span class="chip chip-av">${esc(b)}</span>`).join('')}${(item.Genres || []).map(g => `<span class="chip">${esc(g)}</span>`).join('')}</div>
      ${item.Type === 'Series' ? '<div class="seasons"><div class="seg" id="seasonTabs"></div><div id="episodes" style="margin-top:12px"></div></div>' : ''}
      <div id="dExtra"></div>
    </div>`;
  if ($('#modal').hidden) return; // closed while we were loading
  $('#modalBody').innerHTML = html;
  const pid = item.ProviderIds || {};
  fillRatings($('#dRatings'), { imdb: pid.Imdb, tmdb: pid.Tmdb, type: item.Type === 'Series' ? 'tv' : 'movie', tmdbScore: item.CommunityRating });
  libraryExtras(item);

  $('#dPlay')?.addEventListener('click', () => playItem(item.Id, { startTicks: ud.PlaybackPositionTicks, peer }));
  $('#dRestart')?.addEventListener('click', () => playItem(item.Id, { startTicks: 0, peer }));
  $('#dCast')?.addEventListener('click', async () => {
    if (item.Type === 'Movie') return openCastPicker({ itemId: item.Id, startSec: (ud.PlaybackPositionTicks || 0) / 1e7 });
    const n = await jf(`/Shows/NextUp?${qs({ userId: uid(), SeriesId: item.Id, Limit: 1 })}`, o);
    let ep = n.Items[0];
    if (!ep) { const all = await jf(`/Shows/${item.Id}/Episodes?${qs({ userId: uid(), Limit: 1 })}`, o); ep = all.Items[0]; }
    if (ep) openCastPicker({ itemId: ep.Id, startSec: (ep.UserData?.PlaybackPositionTicks || 0) / 1e7 });
  });
  $('#dPlayed').addEventListener('click', async e => {
    const played = !(item.UserData && item.UserData.Played);
    await jf(`/UserPlayedItems/${item.Id}?userId=${uid()}`, { method: played ? 'POST' : 'DELETE', peer });
    item.UserData.Played = played;
    e.target.textContent = played ? '✓ Sedd' : 'Markera som sedd';
    loadResume();
  });
  $('#dFav').addEventListener('click', async e => {
    const fav = !item.UserData.IsFavorite;
    await jf(`/UserFavoriteItems/${item.Id}?userId=${uid()}`, { method: fav ? 'POST' : 'DELETE', peer });
    item.UserData.IsFavorite = fav;
    e.target.textContent = fav ? '♥ Favorit' : '♡ Favorit';
  });

  if (item.Type === 'Series') {
    $('#dPlayNext').addEventListener('click', async () => {
      const n = await jf(`/Shows/NextUp?${qs({ userId: uid(), SeriesId: item.Id, Limit: 1 })}`, o);
      let ep = n.Items[0];
      if (!ep) { const all = await jf(`/Shows/${item.Id}/Episodes?${qs({ userId: uid(), Limit: 1 })}`, o); ep = all.Items[0]; }
      if (ep) playItem(ep.Id, { startTicks: ep.UserData?.PlaybackPositionTicks || 0, peer });
    });
    const seasons = await jf(`/Shows/${item.Id}/Seasons?${qs({ userId: uid() })}`, o);
    const tabs = $('#seasonTabs');
    if (!tabs) return;
    tabs.innerHTML = seasons.Items.map(s => `<button data-id="${esc(s.Id)}">${esc(s.Name)}${s.UserData?.UnplayedItemCount ? ` <span class="muted">(${s.UserData.UnplayedItemCount})</span>` : ''}</button>`).join('');
    const pick = seasons.Items.find(s => s.UserData && s.UserData.UnplayedItemCount && s.IndexNumber > 0) || seasons.Items.find(s => s.IndexNumber > 0) || seasons.Items[0];
    tabs.addEventListener('click', e => { const b = e.target.closest('button'); if (b) showSeason(item.Id, b.dataset.id, peer); });
    if (pick) showSeason(item.Id, pick.Id, peer);
  }
}

async function showSeason(seriesId, seasonId, peer = null) {
  $$('#seasonTabs button').forEach(b => b.classList.toggle('on', b.dataset.id === seasonId));
  const box = $('#episodes');
  box.innerHTML = '<div class="spinner" style="margin:20px auto"></div>';
  const d = await jf(`/Shows/${seriesId}/Episodes?${qs({ userId: uid(), seasonId, Fields: 'Overview,PrimaryImageAspectRatio,MediaStreams,ProviderIds' })}`, { peer });
  box.innerHTML = d.Items.map(ep => {
    const ud = ep.UserData || {};
    const pct = ud.PlaybackPositionTicks && ep.RunTimeTicks ? ud.PlaybackPositionTicks / ep.RunTimeTicks * 100 : 0;
    const src = ep.ImageTags && ep.ImageTags.Primary ? jfImg(ep.Id, 'Primary', 400, ep.ImageTags.Primary, peer) : '';
    const imdbId = ep.ProviderIds && ep.ProviderIds.Imdb;
    return `<div class="ep" data-ep="${esc(ep.Id)}" data-pos="${esc(ud.PlaybackPositionTicks || 0)}" ${imdbId ? `data-imdb="${esc(imdbId)}"` : ''}>
      <div class="poster"><div class="noimg">${esc(ep.Name)}</div>${src ? `<img loading="lazy" src="${esc(src)}" alt="" onerror="this.remove()">` : ''}
        ${ud.Played ? '<span class="check-mark">✓</span>' : ''}
        ${pct ? `<div class="progress"><i style="width:${pct.toFixed(1)}%"></i></div>` : ''}
        <div class="play-overlay"><span>▶</span></div>
      </div>
      <div style="min-width:0">
        <div class="ep-title">${ep.IndexNumber ?? ''}. ${esc(ep.Name)}</div>
        <div class="muted" style="font-size:.8rem"><span class="ep-imdb" hidden></span>${[ep.RunTimeTicks ? fmtRuntime(ep.RunTimeTicks) : '', ep.PremiereDate ? new Date(ep.PremiereDate).toLocaleDateString(LOCALE) : '', ...mediaBadges(ep.MediaStreams)].filter(Boolean).join(' · ')}</div>
        <div class="ep-ov">${esc(ep.Overview || '')}</div>
      </div>
    </div>`;
  }).join('') || '<div class="empty">Inga avsnitt.</div>';
  fillEpisodeRatings(box);
  box.onclick = e => {
    const ep = e.target.closest('[data-ep]');
    if (ep) playItem(ep.dataset.ep, { startTicks: Number(ep.dataset.pos), peer });
  };
}

// ---------------- detalj: Seerr ----------------
async function openSeerrItem(type, tmdbId, replay) {
  if (!replay) navModal(() => openSeerrItem(type, tmdbId, true));
  openModal('<div class="hero"><div class="hero-inner"><div class="spinner"></div></div></div>');
  let d;
  try { d = await api(`/api/seerr/${type}/${tmdbId}`); }
  catch (e) { $('#modalBody').innerHTML = `<div class="detail-body" style="padding-top:60px">Kunde inte hämta: ${esc(e.message)}</div>`; return; }
  if ($('#modal').hidden) return;
  const mi = d.mediaInfo || {};
  const title = d.title || d.name;
  const year = (d.releaseDate || d.firstAirDate || '').slice(0, 4);
  const facts = [
    year,
    d.runtime ? `${Math.floor(d.runtime / 60) ? Math.floor(d.runtime / 60) + ' h ' : ''}${d.runtime % 60} min` : '',
    type === 'tv' && d.numberOfSeasons ? `${d.numberOfSeasons} säsonger` : '',
    type === 'tv' ? 'Serie' : 'Film',
  ].filter(Boolean);
  const inLib = mi.jellyfinMediaId && (mi.status === 5 || mi.status === 4);

  // season status for series
  const seasonStatus = {};
  (mi.seasons || []).forEach(s => { seasonStatus[s.seasonNumber] = s.status; });
  (mi.requests || []).forEach(r => (r.seasons || []).forEach(s => { if (!seasonStatus[s.seasonNumber] || seasonStatus[s.seasonNumber] < 2) seasonStatus[s.seasonNumber] = 2; }));
  const seasons = type === 'tv' ? (d.seasons || []).filter(s => s.seasonNumber > 0) : [];
  const requestable = type === 'tv' ? seasons.filter(s => !(seasonStatus[s.seasonNumber] >= 2)) : (!mi.status || mi.status === 1 ? [1] : []);

  let statusLine = '';
  const ds = (mi.downloadStatus || [])[0];
  if (ds && ds.size) {
    const pct = (1 - ds.sizeLeft / ds.size) * 100;
    statusLine = `<div style="max-width:420px;margin-top:12px"><div class="muted" style="font-size:.85rem">Laddar ner ${Math.round(pct)} % ${ds.timeLeft ? '· ' + esc(ds.timeLeft) + ' kvar' : ''}</div><div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div></div>`;
  } else if (MEDIA_STATUS[mi.status]) {
    statusLine = `<div style="margin-top:12px"><span class="pill ${MEDIA_STATUS[mi.status][1]}">${MEDIA_STATUS[mi.status][0] === 'Finns' ? 'Finns i biblioteket' : MEDIA_STATUS[mi.status][0]}</span></div>`;
  }

  $('#modalBody').innerHTML = `
    <div class="hero" style="background-image:url('${esc(tmdbImg(d.backdropPath, 'w1280'))}')">
      <div class="hero-inner">
        <img class="hero-poster" src="${esc(tmdbImg(d.posterPath))}" alt="" onerror="this.style.visibility='hidden'">
        <div>
          <h1>${esc(title)}</h1>
          <div class="facts">${facts.map(f => `<span>${esc(f)}</span>`).join('')}</div>
          <div class="ratings" id="dRatings"></div>
          ${statusLine}
          <div class="actions">
            ${inLib ? '<button class="btn btn-primary" id="sOpenLib">▶ Öppna i biblioteket</button>' : ''}
            ${requestable.length ? `<button class="btn ${inLib ? '' : 'btn-primary'}" id="sRequest">＋ Beställ${type === 'tv' ? ' valda säsonger' : ''}</button>` : ''}
            ${d.relatedVideos && d.relatedVideos.find(v => v.type === 'Trailer') ? `<a class="btn" target="_blank" rel="noopener" href="${esc(d.relatedVideos.find(v => v.type === 'Trailer').url)}">Trailer ↗</a>` : ''}
          </div>
        </div>
      </div>
    </div>
    <div class="detail-body">
      ${d.tagline ? `<p class="muted"><em>${esc(d.tagline)}</em></p>` : ''}
      <p class="overview">${esc(d.overview || 'Ingen beskrivning.')}</p>
      <div class="chips">${(d.genres || []).map(g => `<span class="chip">${esc(g.name)}</span>`).join('')}</div>
      ${type === 'tv' && seasons.length ? `
        <h2 style="margin-top:18px; display:flex; align-items:center; gap:12px">Säsonger
          ${requestable.length > 1 ? '<button class="btn ghost sm" id="sAllSeasons" type="button">Välj alla</button>' : ''}</h2>
        <div class="season-pick">${seasons.map(s => {
          const st = seasonStatus[s.seasonNumber];
          const lbl = st === 5 ? '<span class="pill ok">Finns</span>' : st === 4 ? '<span class="pill ok">Delvis</span>' : st >= 2 ? '<span class="pill warn">Beställd</span>' : '';
          return `<label><span>${st >= 2 ? '' : `<input type="checkbox" value="${esc(s.seasonNumber)}">`}${esc(s.name)} <span class="muted">${s.episodeCount} avs.</span></span>${lbl}</label>`;
        }).join('')}</div>` : ''}
      <div id="dExtra"></div>
    </div>`;
  fillRatings($('#dRatings'), { imdb: (d.externalIds && d.externalIds.imdbId) || d.imdbId, tmdb: tmdbId, type, tmdbScore: d.voteAverage });
  seerrExtras(d, type);

  $('#sOpenLib')?.addEventListener('click', () => openLibraryItem(mi.jellyfinMediaId));
  // nothing is picked by default – choose the seasons you want, or all of them
  $('#sAllSeasons')?.addEventListener('click', () => {
    const boxes = $$('.season-pick input[type=checkbox]');
    const all = boxes.every(b => b.checked);
    boxes.forEach(b => { b.checked = !all; });
    $('#sAllSeasons').textContent = all ? 'Välj alla' : 'Avmarkera alla';
  });
  $('#sRequest')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    const body = { mediaType: type, mediaId: Number(tmdbId) };
    if (type === 'tv') {
      body.seasons = $$('.season-pick input:checked').map(i => Number(i.value));
      if (!body.seasons.length) return toast('Välj minst en säsong', true);
    }
    btn.disabled = true;
    try {
      await api('/api/seerr/request', { method: 'POST', body });
      toast(`${title} är beställd`);
      btn.textContent = '✓ Beställd';
      loadRequests();
      // update the cards showing this title
      $$(`.card[data-tmdb="${esc(tmdbId)}"][data-mt="${esc(type)}"] .poster`).forEach(p => {
        if (!p.querySelector('.badge:not(.type)')) p.insertAdjacentHTML('beforeend', '<span class="badge warn">Beställd</span>');
      });
    } catch (err) {
      btn.disabled = false;
      toast('Kunde inte beställa: ' + err.message, true);
    }
  });
}

// ---------------- nedladdningar (qBittorrent or Deluge) ----------------
const dlClientName = () => (state.me && state.me.features && state.me.features.downloadClient === 'deluge') ? 'Deluge' : 'qBittorrent';
const TOR_STATE = {
  downloading: ['Laddar ner', ''], forcedDL: ['Laddar ner', ''], metaDL: ['Hämtar metadata', ''], forcedMetaDL: ['Hämtar metadata', ''],
  stalledDL: ['Väntar på peers', 'paused'], queuedDL: ['I kö', 'paused'], pausedDL: ['Pausad', 'paused'], stoppedDL: ['Pausad', 'paused'],
  checkingDL: ['Kontrollerar', 'paused'], checkingUP: ['Kontrollerar', 'paused'], checkingResumeData: ['Kontrollerar', 'paused'], allocating: ['Allokerar', 'paused'],
  uploading: ['Seedar', 'ok'], forcedUP: ['Seedar', 'ok'], stalledUP: ['Seedar', 'ok'], queuedUP: ['Klar', 'ok'], pausedUP: ['Klar', 'ok'], stoppedUP: ['Klar', 'ok'],
  moving: ['Flyttar', ''], error: ['Fel', 'bad'], missingFiles: ['Filer saknas', 'bad'], unknown: ['Okänt', 'paused'],
};
const isDone = t => t.progress >= 1;
function torRow(t, canControl) {
  const [label, cls] = TOR_STATE[t.state] || [t.state, ''];
  const pct = (t.progress * 100);
  const stopped = /^(paused|stopped)/.test(t.state);
  const meta = isDone(t)
    ? `<span>${label} · ${fmtBytes(t.size)}</span><span>${t.upspeed ? '↑ ' + fmtSpeed(t.upspeed) : 'ratio ' + t.ratio.toFixed(2).replace('.', DEC)}</span>`
    : `<span>${label} · ${pct.toFixed(1).replace('.', DEC)} % av ${fmtBytes(t.size)}</span><span>${t.dlspeed ? '↓ ' + fmtSpeed(t.dlspeed) + ' · ' + fmtEta(t.eta) : t.num_seeds + ' seeds'}</span>`;
  return `<div class="tor" data-hash="${esc(t.hash)}">
    <div class="tor-name">${esc(t.name)}</div>
    ${isDone(t) ? '' : `<div class="bar ${cls}"><i style="width:${pct.toFixed(1)}%"></i></div>`}
    <div class="tor-meta">${meta}</div>
    ${canControl ? `<div class="tor-actions">
      <button data-act="${stopped ? 'start' : 'stop'}">${stopped ? 'Starta' : 'Pausa'}</button>
      <button data-act="delete">Ta bort</button>
      ${t.category ? `<span class="muted" style="font-size:.72rem;margin-left:auto;align-self:center">${esc(t.category)}</span>` : ''}
    </div>` : ''}
  </div>`;
}
let lastTorrents = null;
async function loadTorrents() {
  try {
    const d = await api('/api/qbit/torrents');
    lastTorrents = d;
    const active = d.torrents.filter(t => !isDone(t)).sort((a, b) => (b.dlspeed - a.dlspeed) || (b.progress - a.progress));
    const done = d.torrents.filter(isDone).sort((a, b) => (b.completion_on || 0) - (a.completion_on || 0));
    const st = d.transfer.status;
    const conn = st === 'connected' ? ['ok', 'Ansluten via VPN'] : st === 'firewalled' ? ['warn', 'Brandvägg (begränsad)'] : ['bad', 'Frånkopplad'];
    $('#dlStats').innerHTML = `
      <div class="stat"><b>${fmtSpeed(d.transfer.dl)}</b><span>Ned</span></div>
      <div class="stat"><b>${fmtSpeed(d.transfer.up)}</b><span>Upp</span></div>
      <div class="stat wide"><span class="dot ${conn[0]}"></span>${conn[1]} · ${active.length} aktiva · ${done.length} klara</div>`;
    $('#dlActive').innerHTML = active.length ? active.map(t => torRow(t, d.canControl)).join('') : '<div class="empty">Inget laddas ner just nu.</div>';
    $('#dlDoneCount').textContent = `(${done.length})`;
    $('#dlDone').innerHTML = done.slice(0, 40).map(t => torRow(t, d.canControl)).join('');
    const downloading = active.filter(t => t.dlspeed > 0).length;
    $('#dlPillText').textContent = active.length ? `${fmtSpeed(d.transfer.dl)} · ${active.length}` : 'Inget laddas';
    $('#dlToggle').classList.toggle('idle', !downloading);
  } catch (e) {
    $('#dlStats').innerHTML = `<div class="stat wide"><span class="dot bad"></span>${dlClientName()}: ${esc(e.message)}</div>`;
    $('#dlPillText').textContent = '!';
  }
}
$('#dlPanel').addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const hash = b.closest('[data-hash]').dataset.hash;
  const t = lastTorrents?.torrents.find(x => x.hash === hash);
  const body = { action: b.dataset.act, hashes: [hash] };
  if (body.action === 'delete') {
    if (!confirm(`Ta bort "${t?.name}" från ${dlClientName()}?\n\nFilerna ligger kvar på disken (Radarr/Sonarr har redan importerat dem om de är klara).`)) return;
  }
  b.disabled = true;
  try { await api('/api/qbit/action', { method: 'POST', body }); await loadTorrents(); }
  catch (err) { toast(err.message, true); b.disabled = false; }
});
// Downloads: a side panel on wide screens (can be hidden – remembered), a sheet on narrow ones
const narrow = () => matchMedia('(max-width: 1100px)').matches;
const setDlCollapsed = on => {
  document.body.classList.toggle('dl-collapsed', on);
  try { localStorage.setItem('rularr_dl_collapsed', on ? '1' : '0'); } catch { /* private mode */ }
};
try { if (localStorage.getItem('rularr_dl_collapsed') === '1') document.body.classList.add('dl-collapsed'); } catch { /* ignore */ }
$('#dlToggle').addEventListener('click', () => {
  if (narrow()) {
    $('#dlPanel').classList.add('open');
    pushOverlay('dl', () => $('#dlPanel').classList.remove('open'));
  } else if (document.body.classList.contains('dl-collapsed')) setDlCollapsed(false);
  else $('#dlPanel').scrollTo({ top: 0, behavior: 'smooth' });
});
$('#dlClose').addEventListener('click', () => {
  if (!narrow()) return setDlCollapsed(true);
  // close through the history if it's ours, otherwise directly – it must never get stuck open
  if (overlays.length && overlays[overlays.length - 1].name === 'dl') closeTop();
  else $('#dlPanel').classList.toggle('open', false);
});

// ---------------- pollning ----------------
let pollTimers = [];
function startPolling() {
  stopPolling();
  loadTorrents();
  const tick = () => {
    if (document.visibilityState === 'visible' && $('#player').hidden) loadTorrents();
  };
  pollTimers.push(setInterval(tick, 3000));
  pollTimers.push(setInterval(() => { if (document.visibilityState === 'visible' && $('#player').hidden) loadRequests(); }, 30000));
  pollTimers.push(setInterval(() => { if (document.visibilityState === 'visible' && $('#player').hidden) loadActivity(); }, 10000));
}
function stopPolling() { pollTimers.forEach(clearInterval); pollTimers = []; }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.me) loadTorrents(); });

// ================= SPELARE =================
const video = $('#video');
const P = {
  item: null, ms: null, playSessionId: null, playMethod: null, hls: null,
  audioIndex: null, subIndex: -1, burnedSub: null, bitrate: 20000000,
  progressTimer: null, nextEp: null, nextTimer: null, idleTimer: null, opening: false,
};

// ---- AirPlay ----
if (window.WebKitPlaybackTargetAvailabilityEvent) {
  video.addEventListener('webkitplaybacktargetavailabilitychanged', e => {
    $('#pAirplay').hidden = e.availability !== 'available';
  });
  $('#pAirplay').addEventListener('click', () => video.webkitShowPlaybackTargetPicker());
  video.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => {
    const wireless = !!video.webkitCurrentPlaybackTargetIsWireless;
    $('#pAirplay').classList.toggle('on', wireless);
    // The stream is NOT switched here – the Apple TV takes over the same HLS address, and the subtitles
    // are HLS renditions in the stream (marked for the Apple TV by the server), so they follow along.
    if (wireless && P.ms && !P.hlsSubs && P.subIndex >= 0) toast('Undertexterna följer inte med till Apple TV för den här filen');
    if (!wireless && P.ms) setTimeout(applySubtitleTrack, 500);   // back on the device: our <track> again
    AP.since = wireless ? Date.now() : 0; AP.lastT = -1; AP.stuck = 0; AP.progressed = false;
    // the fallback was only for the receiver – on the phone again, back to the original
    if (!wireless && P.airplayCompat && P.ms) { P.airplayCompat = false; diag('AIRPLAY off → original stream'); reloadAt(video.currentTime); }
  });
}
// ---- what can this device do? ----
const CAPS = (() => {
  const v = document.createElement('video');
  const can = t => { try { return !!v.canPlayType(t).replace('no', ''); } catch { return false; } };
  // Apple's engine (Safari on Mac, every browser on iPhone/iPad). Chrome has built-in HLS too nowadays,
  // so canPlayType isn't enough – look at the vendor.
  const apple = /^Apple/.test(navigator.vendor || '') && can('application/vnd.apple.mpegurl');
  return {
    apple,
    hevc: can('video/mp4; codecs="hvc1.2.4.L153.B0"') || can('video/mp4; codecs="hvc1.1.6.L120.90"'),
    dv: can('video/mp4; codecs="dvh1.08.06"') || can('video/mp4; codecs="dvh1.05.06"'),
    av1: can('video/mp4; codecs="av01.0.08M.08"'),
    vp9: can('video/mp4; codecs="vp09.00.10.08"'),
    eac3: can('audio/mp4; codecs="ec-3"'),
    ac3: can('audio/mp4; codecs="ac-3"'),
    alac: can('audio/mp4; codecs="alac"'),
    flac: can('audio/mp4; codecs="flac"'),
    opus: can('audio/mp4; codecs="opus"'),
    hdrScreen: matchMedia('(dynamic-range: high)').matches,
  };
})();
const IMAGE_SUBS = ['pgssub', 'pgs', 'dvdsub', 'dvbsub', 'vobsub', 'sub'];
const TEXT_SUBS = ['vtt', 'srt', 'subrip', 'ass', 'ssa', 'mov_text', 'webvtt'];

// Original by default on the home network – otherwise 4K/Dolby Vision would be transcoded for nothing
// Quality options: Original, or a cap on resolution + bitrate (for Wi-Fi/AirPlay with 4K remuxes
// peaking at 70+ Mbit/s). Quick Sync does 4K→1080p at ~3× real time; Jellyfin then tone-maps to SDR.
const QUALITY = { orig: { bitrate: 120000000, width: 0 }, '1080-20': { bitrate: 20000000, width: 1920 }, '1080-12': { bitrate: 12000000, width: 1920 }, '720-6': { bitrate: 6000000, width: 1280 } };
QUALITY.auto = QUALITY.orig;
const AUTO_LADDER = ['orig', '1080-20', '1080-12', '720-6'];
const LEVEL_NAME = { orig: 'Original', '1080-20': '1080p 20 Mbit/s', '1080-12': '1080p 12 Mbit/s', '720-6': '720p 6 Mbit/s' };
P.quality = 'auto';
P.autoLevel = 0;
try { const q = localStorage.getItem('mh_quality2'); if (QUALITY[q]) P.quality = q; else P.qualityFromServer = true; } catch {}
$('#pQuality').value = P.quality;
function imageSubSelected() {
  const s = P.item && (P.item.MediaStreams || []).find(x => x.Type === 'Subtitle' && x.Index === P.subIndex);
  return !!(s && IMAGE_SUBS.includes((s.Codec || '').toLowerCase()));
}
// The level actually used: the auto step, or the manual choice. Burned-in image subtitles need
// transcoding, and Quick Sync can't do 4K in real time → at least 1080p then.
function effLevel() {
  let q = P.quality === 'auto' ? AUTO_LADDER[P.autoLevel] : P.quality;
  if (imageSubSelected() && !QUALITY[q].width) q = '1080-20';
  return q;
}
Object.defineProperty(P, 'bitrate', { get: () => QUALITY[effLevel()].bitrate, configurable: true });

function widthCap() {
  const w = QUALITY[effLevel()].width;
  return w ? [{ Condition: 'LessThanEqual', Property: 'Width', Value: String(w), IsRequired: true }] : [];
}
// AirPlay fallback: a receiver that isn't an Apple TV (Samsung, LG, Sony … with AirPlay 2) can't take what the
// phone itself plays – HEVC/Dolby Vision, Apple Lossless, MP4 files with their index at the end. When it fails,
// the stream switches to what every AirPlay receiver plays: HLS with H.264 (SDR, tone-mapped by Quick Sync) and
// AAC 5.1 – at the same bitrate as before (MaxStreamingBitrate unchanged; Jellyfin never goes above the source).
function airplayProfile(maxBitrate) {
  const subs = [{ Format: 'vtt', Method: 'Hls' }, { Format: 'ass', Method: 'External' }, { Format: 'ssa', Method: 'External' },
    ...IMAGE_SUBS.map(f => ({ Format: f, Method: 'External' }))];
  return {
    MaxStreamingBitrate: maxBitrate, MaxStaticBitrate: maxBitrate, MusicStreamingTranscodingBitrate: 384000,
    DirectPlayProfiles: [],
    TranscodingProfiles: [{ Container: 'mp4', Type: 'Video', Protocol: 'hls', Context: 'Streaming', VideoCodec: 'h264',
      AudioCodec: 'aac', MaxAudioChannels: '6', MinSegments: '2', BreakOnNonKeyFrames: true }],
    ContainerProfiles: [],
    CodecProfiles: [{ Type: 'Video', Codec: 'h264', Conditions: [
      { Condition: 'EqualsAny', Property: 'VideoProfile', Value: 'high|main', IsRequired: false },   // else Jellyfin labels it Baseline
      { Condition: 'LessThanEqual', Property: 'VideoLevel', Value: '52', IsRequired: false },
      { Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8', IsRequired: false },
      { Condition: 'EqualsAny', Property: 'VideoRangeType', Value: 'SDR', IsRequired: false },
      ...widthCap(),
    ] }],
    SubtitleProfiles: subs,
  };
}
function deviceProfile(maxBitrate) {
  if (P.airplayCompat) return airplayProfile(maxBitrate);
  const hq = maxBitrate >= 20000000;
  const selSub = P.item && (P.item.MediaStreams || []).find(s => s.Type === 'Subtitle' && s.Index === P.subIndex);
  const burnImage = !!(selSub && IMAGE_SUBS.includes((selSub.Codec || '').toLowerCase()));
  // Subtitles: text is always delivered separately (WebVTT). Image subtitles (PGS) are only burned in
  // when chosen – otherwise Jellyfin 12 burns in the default subtitle and forces a transcode.
  // Text subtitles are also offered as HLS renditions in the stream (for AirPlay; the player itself uses a <track>).
  // Image subtitles (PGS) are only burned in when the user picked one.
  const subs = [
    { Format: 'vtt', Method: 'Hls' },
    // ASS/SSA can't be converted inside the stream – without these Jellyfin burns them in (a full video transcode).
    // Delivered separately they're shown as WebVTT like every other text subtitle (and added to HLS by Rularr).
    { Format: 'ass', Method: 'External' }, { Format: 'ssa', Method: 'External' },
    ...(burnImage ? [] : IMAGE_SUBS.map(f => ({ Format: f, Method: 'External' }))),
  ];
  const video = ['h264', ...(CAPS.hevc ? ['hevc'] : []), ...(CAPS.av1 ? ['av1'] : [])];
  const audioCopy = ['aac', 'mp3', 'ac3', 'eac3', 'alac', 'flac', ...(CAPS.opus ? ['opus'] : [])];
  // Audio that must be converted (TrueHD, DTS): lossless Apple Lossless 7.1 at high quality, otherwise compact
  const audioOut = hq ? ['alac', 'eac3', 'ac3', 'aac'] : ['aac', 'eac3', 'ac3'];
  const ranges = ['SDR', 'HDR10', 'HDR10Plus', 'HLG'];
  // Dolby Vision profile 5 and 8.x. For profile 7 (dual layer) Jellyfin removes the DV layer and sends HDR10.
  if (CAPS.dv) ranges.push('DOVI', 'DOVIWithHDR10', 'DOVIWithHLG', 'DOVIWithSDR', 'DOVIWithHDR10Plus');
  return {
    MaxStreamingBitrate: maxBitrate,
    MaxStaticBitrate: 120000000,
    MusicStreamingTranscodingBitrate: 384000,
    DirectPlayProfiles: [{ Container: 'mp4,m4v,mov', Type: 'Video', VideoCodec: video.join(','), AudioCodec: audioCopy.join(',') }],
    TranscodingProfiles: [{
      Container: 'mp4', Type: 'Video', Protocol: 'hls', Context: 'Streaming',
      VideoCodec: (CAPS.hevc ? ['hevc', 'h264'] : ['h264']).join(','),
      // no MP3 here: Apple's HLS refuses MP3 inside fMP4 segments (it's fine in plain MP4 files, above)
      AudioCodec: [...audioOut, ...audioCopy.filter(x => !audioOut.includes(x) && x !== 'mp3')].join(','),
      MaxAudioChannels: '8', MinSegments: '2', BreakOnNonKeyFrames: true,
    }],
    ContainerProfiles: [],
    CodecProfiles: [
      { Type: 'Video', Codec: 'hevc', Conditions: [
        { Condition: 'EqualsAny', Property: 'VideoRangeType', Value: ranges.join('|'), IsRequired: false },
        ...widthCap(),
      ] },
      { Type: 'Video', Codec: 'h264', Conditions: [
        { Condition: 'LessThanEqual', Property: 'VideoLevel', Value: '52', IsRequired: false },
        { Condition: 'EqualsAny', Property: 'VideoRangeType', Value: 'SDR', IsRequired: false },
        ...widthCap(),
      ] },
    ],
    SubtitleProfiles: subs,
  };
}

// Prefer the Atmos track (DD+) over TrueHD/DTS on Apple devices: then Atmos reaches AirPods/home theatre.
function preferredAudio(item) {
  const streams = (item.MediaStreams || []).filter(s => s.Type === 'Audio');
  if (streams.length < 2) return null;
  const def = streams.find(s => s.IsDefault) || streams[0];
  const lossy = c => ['eac3', 'ac3', 'aac'].includes((c || '').toLowerCase());
  if (lossy(def.Codec)) return null;
  const atmos = streams.find(s => (s.Codec || '').toLowerCase() === 'eac3' && /atmos/i.test((s.Profile || '') + (s.DisplayTitle || '')) && (!def.Language || s.Language === def.Language));
  return atmos ? atmos.Index : null;
}

const chLabel = n => !n ? '' : n > 6 ? '7.1' : n === 6 ? '5.1' : n === 2 ? '2.0' : n === 1 ? 'mono' : n + 'ch';
function videoLabel(v) {
  if (!v) return '';
  const res = (v.Width || 0) >= 3200 || (v.Height || 0) >= 2000 ? '4K' : (v.Height || 0) >= 1000 || (v.Width || 0) >= 1900 ? '1080p' : (v.Height || 0) >= 700 ? '720p' : (v.Height ? v.Height + 'p' : '');
  const r = v.VideoRangeType || 'SDR';
  const range = r.startsWith('DOVI') ? `Dolby Vision ${v.DvProfile ? v.DvProfile + (v.DvBlSignalCompatibilityId ? '.' + v.DvBlSignalCompatibilityId : '') : ''}`.trim()
    : /HDR10Plus/.test(r) ? 'HDR10+' : /HDR10/.test(r) ? 'HDR10' : /HLG/.test(r) ? 'HLG' : 'SDR';
  return [res, (v.Codec || '').toUpperCase(), range].filter(Boolean).join(' ');
}
function audioLabel(a) {
  if (!a) return '';
  const c = (a.Codec || '').toLowerCase();
  const name = { truehd: 'TrueHD', eac3: 'DD+', ac3: 'Dolby Digital', aac: 'AAC', flac: 'FLAC', alac: 'ALAC', opus: 'Opus', mp3: 'MP3', dts: /MA/.test(a.Profile || '') ? 'DTS-HD MA' : /X/.test(a.Profile || '') ? 'DTS:X' : 'DTS' }[c] || c.toUpperCase();
  return [name, chLabel(a.Channels), /atmos/i.test((a.Profile || '') + (a.DisplayTitle || '')) ? 'Atmos' : ''].filter(Boolean).join(' ');
}

// Labels like "Dolby Vision", "Atmos", "TrueHD 7.1"
function mediaBadges(streams) {
  const v = (streams || []).find(s => s.Type === 'Video');
  const audio = (streams || []).filter(s => s.Type === 'Audio');
  const out = [];
  if (v) {
    if ((v.Width || 0) >= 3200 || (v.Height || 0) >= 2000) out.push('4K');
    const r = v.VideoRangeType || '';
    if (r.startsWith('DOVI')) out.push('Dolby Vision');
    if (/HDR10Plus/.test(r)) out.push('HDR10+');
    else if (/HDR10/.test(r)) out.push('HDR10');
    else if (/HLG/.test(r)) out.push('HLG');
  }
  if (audio.some(a => /atmos/i.test((a.Profile || '') + (a.DisplayTitle || '')))) out.push('Dolby Atmos');
  const best = audio.find(a => (a.Codec || '') === 'truehd') || audio.find(a => /DTS-HD MA|DTS:X/i.test(a.Profile || '')) || audio[0];
  if (best) {
    const ch = best.Channels ? ` ${best.Channels > 6 ? '7.1' : best.Channels === 6 ? '5.1' : best.Channels === 2 ? '2.0' : best.Channels + 'ch'}` : '';
    const name = { truehd: 'TrueHD', eac3: 'DD+', ac3: 'Dolby Digital', aac: 'AAC', flac: 'FLAC', dts: /MA/.test(best.Profile || '') ? 'DTS-HD MA' : 'DTS' }[(best.Codec || '').toLowerCase()] || (best.Codec || '').toUpperCase();
    out.push(name + ch);
  }
  return out;
}

async function playItem(itemId, { startTicks, peer = null } = {}) {
  if (!CAPS.apple) return safariOnly(itemId, startTicks, peer);
  if (P.opening) return;
  P.opening = true;
  try {
    const item = await jf(`/Items/${itemId}?${qs({ userId: uid() })}`, { peer });
    item._peer = peer;
    if (item.Type === 'Series') { P.opening = false; return openLibraryItem(itemId, false, peer); }
    if (startTicks === undefined) startTicks = item.UserData?.PlaybackPositionTicks || 0;
    // almost at the end – start over
    if (item.RunTimeTicks && startTicks > item.RunTimeTicks * 0.95) startTicks = 0;
    const wasHidden = $('#player').hidden;
    if (P.item) await stopPlayback(false);
    P.item = item;
    P.peer = peer;                       // a friend's library: everything goes through /peer/<id>/jf
    $('#pCast').hidden = !!peer;         // TV casting uses our own Jellyfin
    P.audioIndex = null;
    P.subIndex = null;
    P.airplayCompat = false;
    $('#player').hidden = false;
    document.body.style.overflow = 'hidden';
    if (wasHidden) pushOverlay('player', () => closePlayer());
    $('#pTitle').textContent = item.Type === 'Episode' ? item.SeriesName : item.Name;
    $('#pSub').textContent = item.Type === 'Episode' ? `S${item.ParentIndexNumber}:E${item.IndexNumber} – ${item.Name}` : (item.ProductionYear || '');
    $('#nextUp').hidden = true;
    P.nextEp = null;
    P.seg = null;
    P.autoSkipped = {};
    $('#skipSeg').hidden = true;
    findNextEpisode(item);
    loadSegments(item);
    await loadStream(startTicks / 1e7);
    $('#player').requestFullscreen?.().catch(() => {});
  } catch (e) {
    toast('Kunde inte spela: ' + e.message, true);
  } finally { P.opening = false; }
}

async function loadStream(startSec) {
  const item = P.item;
  // the AirPlay fallback re-encodes at the source's own bitrate – not more (Jellyfin aims at the ceiling when it encodes)
  const src = (item.MediaSources && item.MediaSources[0] && item.MediaSources[0].Bitrate) || 0;
  const maxBitrate = P.airplayCompat && src ? Math.min(P.bitrate, src) : P.bitrate;
  const body = {
    UserId: uid(),
    MaxStreamingBitrate: maxBitrate,
    AutoOpenLiveStream: true,
    EnableDirectPlay: !P.airplayCompat, EnableDirectStream: true, EnableTranscoding: true,
    AllowVideoStreamCopy: true, AllowAudioStreamCopy: true,
    DeviceProfile: deviceProfile(maxBitrate),
    // Jellyfin 12 only respects the chosen audio/subtitle track (even "none") when MediaSourceId is given
    MediaSourceId: (item.MediaSources && item.MediaSources[0] && item.MediaSources[0].Id) || item.Id,
  };
  if (P.audioIndex === null) P.audioIndex = preferredAudio(item);
  if (P.audioIndex !== null) body.AudioStreamIndex = P.audioIndex;
  if (P.subIndex !== null) body.SubtitleStreamIndex = P.subIndex;
  const info = await jf(`/Items/${item.Id}/PlaybackInfo?userId=${uid()}`, { method: 'POST', body, peer: P.peer });
  if (info.ErrorCode) throw new Error(info.ErrorCode);
  const ms = info.MediaSources[0];
  P.ms = ms;
  P.playSessionId = info.PlaySessionId;
  if (P.audioIndex === null) P.audioIndex = ms.DefaultAudioStreamIndex ?? null;
  if (P.subIndex === null) {
    P.subIndex = ms.DefaultSubtitleStreamIndex ?? -1;
    const pref = state.me.subtitlePref;
    if (pref && pref.lang && pref.mode !== 'None') {
      // The user's subtitle language (Jellyfin profile) wins. When it's missing, Jellyfin falls back to the file's
      // default track – often Chinese or similar on scene releases. Then show nothing, except forced subtitles
      // (they translate foreign-language parts and belong to the audio track's language).
      const subs = ms.MediaStreams.filter(s => s.Type === 'Subtitle');
      const cur = subs.find(s => s.Index === P.subIndex);
      const isText = s => !IMAGE_SUBS.includes((s.Codec || '').toLowerCase());
      const mine = subs.filter(s => s.Language === pref.lang);
      const pick = mine.find(s => isText(s) && !s.IsForced) || mine.find(s => !s.IsForced) || null;
      if (pref.mode === 'Always' && pick && (!cur || cur.Language !== pref.lang || cur.IsForced)) P.subIndex = pick.Index;
      else if (cur && cur.Language !== pref.lang && !cur.IsForced) P.subIndex = -1;
    }
    const d = ms.MediaStreams.find(s => s.Type === 'Subtitle' && s.Index === P.subIndex);
    if (d && IMAGE_SUBS.includes((d.Codec || '').toLowerCase()) && d.DeliveryMethod !== 'Encode') {
      // is there a text subtitle in the same language? prefer it (no transcoding)
      const text = ms.MediaStreams.find(s => s.Type === 'Subtitle' && s.Language === d.Language && !IMAGE_SUBS.includes((s.Codec || '').toLowerCase()));
      P.subIndex = text ? text.Index : d.Index;
      if (!text) toast(`${d.DisplayTitle || 'Undertexten'} finns bara som bild – bränns in i 1080p. Välj "Inga undertexter" för originalbild.`);
      return loadStream(startSec); // new request with the right subtitle profile
    }
  }

  let url;
  if (ms.SupportsDirectPlay && !ms.TranscodingUrl) {
    P.playMethod = 'DirectPlay';
    url = `${jfBase(P.peer)}/Videos/${item.Id}/stream?${qs({ static: true, MediaSourceId: ms.Id, PlaySessionId: P.playSessionId, Tag: ms.ETag, ApiKey: state.me.streamToken })}`;
  } else {
    P.playMethod = ms.SupportsDirectStream && /TranscodeReasons=(ContainerNotSupported)?(&|$)/.test(ms.TranscodingUrl || '') ? 'DirectStream' : 'Transcode';
    url = jfBase(P.peer) + ms.TranscodingUrl;
  }

  // choose subtitles
  const subStream = ms.MediaStreams.find(s => s.Type === 'Subtitle' && s.Index === P.subIndex);
  // a text subtitle delivered separately (ASS/SSA): ask Rularr to add it to the HLS stream too, for AirPlay
  if (ms.TranscodingUrl && subStream && subStream.DeliveryMethod === 'External' && !IMAGE_SUBS.includes((subStream.Codec || '').toLowerCase())) url += '&RularrExternalSub=' + subStream.Index;
  P.burnedSub = subStream && subStream.DeliveryMethod === 'Encode' ? subStream.Index : null;
  fillTrackMenus(ms);

  $$('track', video).forEach(t => t.remove());
  video.removeAttribute('src');
  const isHls = url.includes('.m3u8');
  // Safari's built-in HLS – required for Dolby Vision, Atmos and AirPlay
  diag(`loading ${P.item.Name} start=${Math.round(startSec || 0)} method=${P.playMethod} ${navigator.userAgent.match(/(iPhone|iPad|Macintosh)[^)]*\)/)?.[0] || ''} Version/${navigator.userAgent.match(/Version\/([\d.]+)/)?.[1] || '?'}`);
  // #t= makes Safari start fetching at the resume point instead of 0:00. Start a little earlier (15 s) and jump to
  // the exact point once loaded: Safari often asks for a segment or two *before* its start point, and if that's
  // earlier than where Jellyfin started its job, Jellyfin restarts the whole remux (slow on large files).
  const lead = startSec > 30 ? 15 : 0;
  video.src = url + (startSec > 1 ? `#t=${(startSec - lead).toFixed(2)}` : '');
  if (startSec > 1) video.addEventListener('loadedmetadata', () => { if (Math.abs(video.currentTime - startSec) > 3) video.currentTime = startSec; }, { once: true });
  P.hlsSubs = isHls && /SubtitleMethod=Hls/.test(url);
  // Safari adds the stream's HLS subtitle tracks a while after start (and may switch one on) – re-apply then
  video.addEventListener('loadedmetadata', () => applySubtitleTrack(), { once: true });
  [800, 2500, 6000].forEach(ms => setTimeout(() => { if (P.ms && !video.webkitCurrentPlaybackTargetIsWireless) applySubtitleTrack(); }, ms));
  applySubtitleTrack();
  video.play().catch(() => {});
  showPlayInfo();
  reportPlayback('');
  clearInterval(P.progressTimer);
  P.progressTimer = setInterval(() => reportPlayback('/Progress'), 10000);
}

function showPlayInfo() {
  const ms = P.ms;
  const vs = ms.MediaStreams.find(s => s.Type === 'Video');
  const as = ms.MediaStreams.find(s => s.Type === 'Audio' && s.Index === P.audioIndex) || ms.MediaStreams.find(s => s.Type === 'Audio');
  const tu = ms.TranscodingUrl || '';
  const reasons = decodeURIComponent((tu.match(/TranscodeReasons=([^&]+)/) || [])[1] || '');
  // first guess – replaced by what Jellyfin actually does (refreshPlayInfo) once the stream has started
  const videoCopied = !tu || (!/VideoCodecNotSupported|VideoLevelNotSupported|VideoProfileNotSupported|VideoBitDepthNotSupported|VideoBitrateNotSupported|ContainerBitrateExceedsLimit|VideoResolutionNotSupported/.test(reasons) && !/SubtitleMethod=Encode/.test(tu));
  const audioCopied = !tu || !/AudioCodecNotSupported|AudioChannelsNotSupported|AudioBitrateNotSupported|AudioProfileNotSupported|AudioSampleRateNotSupported/.test(reasons);
  const outAudio = (tu.match(/AudioCodec=([^&,]+)/) || [])[1] || '';
  const vName = videoLabel(vs);
  const aName = audioLabel(as);
  const audioOutName = { alac: 'Apple Lossless (förlustfritt)', eac3: 'Dolby Digital Plus', ac3: 'Dolby Digital', aac: 'AAC' }[outAudio] || outAudio;
  const parts = [
    { DirectPlay: 'Direktuppspelning', DirectStream: 'Ompackning', Transcode: 'Omkodning' }[P.playMethod],
    vName + (videoCopied ? ' (orörd)' : ' → omkodad'),
    aName + (audioCopied ? ' (orört)' : ` → ${audioOutName}`),
  ];
  $('#pInfo').textContent = parts.filter(Boolean).join(' · ');
  $('#pInfo').title = reasons;
  clearTimeout(P.infoTimer);
  P.infoTimer = setTimeout(refreshPlayInfo, 4000);
}

// What is Jellyfin actually doing with picture and sound? (copy or transcode)
async function refreshPlayInfo() {
  if (P.peer) return;   // the session list on a friend's server isn't shared – keep the first guess
  if (!P.item || !P.ms) return;
  try {
    const sessions = await jf(`/Sessions?${qs({ deviceId: state.me.deviceId })}`);
    const s = sessions.find(x => x.NowPlayingItem && x.NowPlayingItem.Id === P.item.Id);
    if (!s) return;
    const ti = s.TranscodingInfo;
    const vs = P.ms.MediaStreams.find(x => x.Type === 'Video');
    const as = P.ms.MediaStreams.find(x => x.Type === 'Audio' && x.Index === P.audioIndex) || P.ms.MediaStreams.find(x => x.Type === 'Audio');
    const aName = { alac: 'Apple Lossless (förlustfritt)', eac3: 'Dolby Digital Plus', ac3: 'Dolby Digital', aac: 'AAC', flac: 'FLAC' };
    let video = videoLabel(vs), audio = audioLabel(as), how = 'Direktuppspelning';
    if (ti) {
      how = ti.IsVideoDirect ? 'Ompackning' : 'Omkodning';
      const dvStripped = ti.IsVideoDirect && /DOVI/.test(vs?.VideoRangeType || '') && (ti.TranscodeReasons || []).includes('VideoRangeTypeNotSupported');
      video += ti.IsVideoDirect ? (dvStripped ? ' → HDR10 (DV-lagret borttaget, bilden orörd)' : ' (orörd)') : ` → ${(ti.VideoCodec || '').toUpperCase()} (Quick Sync)`;
      audio += ti.IsAudioDirect ? ' (orört)' : ` → ${aName[ti.AudioCodec] || ti.AudioCodec} ${chLabel(ti.AudioChannels)}`;
    } else { video += ' (orörd)'; audio += ' (orört)'; }
    const lvl = effLevel();
    const q = P.quality === 'auto' ? `Auto: ${LEVEL_NAME[lvl]}` : (lvl !== P.quality ? `${LEVEL_NAME[lvl]} (inbränd undertext)` : '');
    $('#pInfo').textContent = [q, how, video, audio].filter(Boolean).join(' · ');
  } catch {}
}

function fillTrackMenus(ms) {
  const audio = ms.MediaStreams.filter(s => s.Type === 'Audio');
  const subs = ms.MediaStreams.filter(s => s.Type === 'Subtitle');
  $('#pAudio').innerHTML = audio.map(a => `<option value="${esc(a.Index)}" ${a.Index === P.audioIndex ? 'selected' : ''}>${esc(a.DisplayTitle || a.Language || 'Ljud ' + a.Index)}</option>`).join('');
  $('#pAudio').hidden = audio.length < 2;
  // Swedish and English first
  const rank = s => (s.Language === 'swe' ? 0 : s.Language === 'eng' ? 1 : 2);
  const sorted = [...subs].sort((a, b) => rank(a) - rank(b));
  $('#pSubs').innerHTML = `<option value="-1">Inga undertexter</option>` + sorted.map(s => `<option value="${esc(s.Index)}" ${s.Index === P.subIndex ? 'selected' : ''}>${esc(s.DisplayTitle || s.Language || 'Undertext ' + s.Index)}${s.DeliveryMethod === 'Encode' ? ' (inbränd)' : ''}</option>`).join('');
  $('#pSubs').value = String(P.subIndex ?? -1);
  $('#pSubs').hidden = !subs.length;
}

function hlsSubtitleTracks() {
  return [...video.textTracks].filter(t => (t.kind === 'subtitles' || t.kind === 'captions') && !t._mhExternal);
}
// Subtitles in the player. Locally (iPhone/iPad/Mac) the chosen text subtitle is a <track> with the whole file as
// WebVTT – Safari shows those reliably, also in iPhone fullscreen, and switching needs no reload. The HLS subtitle
// renditions in the stream are kept off locally; they exist for AirPlay, where the Apple TV fetches the stream
// itself and the server marks the chosen one for it. Image subtitles (PGS) are burned into the picture instead.
function subtitleUrl(s) {
  const msId = (P.ms && P.ms.Id) || P.item.Id;
  return `${jfBase(P.peer)}/Videos/${P.item.Id}/${msId}/Subtitles/${s.Index}/0/Stream.vtt`;
}
function applySubtitleTrack() {
  const s = P.ms && P.ms.MediaStreams.find(x => x.Type === 'Subtitle' && x.Index === P.subIndex);
  const text = s && !IMAGE_SUBS.includes((s.Codec || '').toLowerCase()) && s.DeliveryMethod !== 'Encode';
  P.syncingTracks = true;
  P.subsAppliedAt = Date.now();
  // HLS tracks off locally (AirPlay uses them on the Apple TV)
  hlsSubtitleTracks().forEach(t => { if (t.mode !== 'disabled') t.mode = 'disabled'; });
  const cur = $('track[data-sub]', video);
  if (cur && (!text || cur.dataset.sub !== String(s.Index))) cur.remove();
  if (text && !$('track[data-sub]', video)) {
    const tr = document.createElement('track');
    tr.kind = 'subtitles';
    tr.label = s.DisplayTitle || s.Language || 'Undertext';
    tr.srclang = (s.Language || 'und').slice(0, 3);
    tr.src = subtitleUrl(s);
    tr.dataset.sub = String(s.Index);
    tr.default = true;
    tr.addEventListener('load', () => {
      if (tr.track) tr.track.mode = 'showing';
      diag(`subtitle loaded: ${tr.label} (${tr.track && tr.track.cues ? tr.track.cues.length : '?'} cues)`);
    });
    tr.addEventListener('error', () => diag(`subtitle failed to load: ${tr.label} ${tr.src}`));
    video.appendChild(tr);
    if (tr.track) { tr.track._mhExternal = true; tr.track.mode = 'showing'; }
    // embedded subtitles that haven't been prepared yet: Jellyfin reads the whole file first (can take minutes)
    setTimeout(() => { if (tr.isConnected && tr.readyState !== 2) toast('Undertexterna förbereds – de dyker upp om en stund'); }, 5000);
  } else if (text) {
    const t = $('track[data-sub]', video).track;
    if (t && t.mode !== 'showing') t.mode = 'showing';
  }
  setTimeout(() => { P.syncingTracks = false; }, 0);
}

$('#pSubs').addEventListener('change', async e => {
  const idx = Number(e.target.value);
  const s = P.ms.MediaStreams.find(x => x.Type === 'Subtitle' && x.Index === idx);
  P.subIndex = idx;
  // text subtitles: switch directly. Image subtitles (PGS etc.) must be burned in → new stream.
  const isImage = s && IMAGE_SUBS.includes((s.Codec || '').toLowerCase());
  // text subtitle or off → switch the <track> directly, otherwise a new stream
  // text subtitle or "off": swap the <track> directly – only burned-in (image) subtitles need a new stream
  if (P.burnedSub === null && !isImage) { reportPlayback('/Progress'); return applySubtitleTrack(); }
  if (isImage) toast('Bildundertexter bränns in – bilden kodas om');
  await reloadAt(video.currentTime);
});
$('#pAudio').addEventListener('change', e => { P.audioIndex = Number(e.target.value); reloadAt(video.currentTime); });
$('#pQuality').addEventListener('change', e => {
  P.quality = QUALITY[e.target.value] ? e.target.value : 'auto';
  P.autoLevel = 0; P.autoLocked = false;
  try { localStorage.setItem('mh_quality2', P.quality); } catch {}
  reloadAt(video.currentTime);
});
async function reloadAt(sec) {
  if (P.reloading) return; // aldrig flera omladdningar samtidigt
  P.reloading = true;
  try {
    await reportPlayback('/Stopped');
    await killEncoding();
    await loadStream(sec);
  } catch (e) { toast('Kunde inte byta: ' + e.message, true); } finally { P.reloading = false; }
}
video.textTracks.addEventListener('addtrack', () => { if (P.ms && !video.webkitCurrentPlaybackTargetIsWireless) setTimeout(applySubtitleTrack, 0); });
let subChangeTimer;
video.textTracks.addEventListener('change', () => {
  if (!P.ms || P.syncingTracks) return;
  clearTimeout(subChangeTimer);
  // The user may pick subtitles in Apple's own menu (e.g. in iPhone fullscreen) – follow that choice.
  // Wait until things settle; Safari and AirPlay toggle tracks themselves during start and switches.
  subChangeTimer = setTimeout(() => {
    if (P.syncingTracks || video.webkitCurrentPlaybackTargetIsWireless || Date.now() - (P.subsAppliedAt || 0) < 1500) return;
    const all = [...video.textTracks].filter(t => t.kind === 'subtitles' || t.kind === 'captions');
    const on = all.find(t => t.mode === 'showing');
    const ours = $('track[data-sub]', video);
    if (on && ours && on === ours.track) return;                       // our track – nothing changed
    let idx = -1;
    if (on) {
      const s = P.ms.MediaStreams.find(x => x.Type === 'Subtitle' && (x.DisplayTitle === on.label || (on.language && x.Language === on.language)));
      if (!s) return;
      idx = s.Index;
    }
    if (idx === P.subIndex && on) return;
    P.subIndex = idx;
    $('#pSubs').value = String(idx);
    diag(`subtitle chosen in Apple's menu: ${idx}`);
    applySubtitleTrack();
    reportPlayback('/Progress');
  }, 400);
});

function playbackBody() {
  return {
    ItemId: P.item.Id,
    MediaSourceId: P.ms?.Id,
    PlaySessionId: P.playSessionId,
    PositionTicks: Math.round((video.currentTime || 0) * 1e7),
    IsPaused: video.paused,
    IsMuted: video.muted,
    PlayMethod: P.playMethod,
    AudioStreamIndex: P.audioIndex,
    SubtitleStreamIndex: P.subIndex,
    CanSeek: true,
    VolumeLevel: Math.round(video.volume * 100),
  };
}
async function reportPlayback(kind) {
  if (!P.item || !P.ms) return;
  try { await jf('/Sessions/Playing' + kind, { method: 'POST', body: playbackBody(), peer: P.peer }); } catch {}
}
async function killEncoding() {
  if (P.playMethod === 'DirectPlay' || !P.playSessionId) return;
  try { await jf(`/Videos/ActiveEncodings?${qs({ deviceId: state.me.deviceId, playSessionId: P.playSessionId })}`, { method: 'DELETE', peer: P.peer }); } catch {}
}

async function stopPlayback(refresh = true) {
  clearInterval(P.progressTimer);
  clearInterval(P.nextTimer);
  video.pause();
  await reportPlayback('/Stopped');
  await killEncoding();
  video.removeAttribute('src');
  video.load();
  P.item = null; P.ms = null;
  if (refresh) { loadResume(); }
}
function closePlayer() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  $('#player').hidden = true;
  if ($('#modal').hidden) document.body.style.overflow = '';
  stopPlayback(true);
  // refresh an open series view (watched marks)
  const openSeason = $('#seasonTabs button.on');
  if (openSeason && !$('#modal').hidden) {
    const sid = P.lastSeriesId;
    if (sid) showSeason(sid, openSeason.dataset.id);
  }
}
$('#playerClose').addEventListener('click', closeTop);

video.addEventListener('pause', () => reportPlayback('/Progress'));
video.addEventListener('play', () => reportPlayback('/Progress'));
video.addEventListener('timeupdate', () => {
  const t = video.currentTime, sg = P.seg;
  // "Skip intro" / "Skip recap" while one is on (Jellyfin's media segments or chapter names – see /api/segments)
  const inSeg = k => sg && sg[k] && t >= sg[k].start && t < sg[k].end - 1;
  const k = inSeg('intro') ? 'intro' : inSeg('recap') ? 'recap' : null;
  // "Always skip intro" (user menu): jump over it once by itself – seeking back into it plays it
  if (k && sg.autoSkip && !(P.autoSkipped || {})[k]) {
    P.autoSkipped = { ...(P.autoSkipped || {}), [k]: true };
    video.currentTime = sg[k].end;
    return;
  }
  const b = $('#skipSeg');
  if (k && b.dataset.kind !== k) { b.dataset.kind = k; b.textContent = k === 'intro' ? 'Hoppa över intro' : 'Hoppa över sammanfattning'; }
  if (k) b.dataset.to = sg[k].end;
  b.hidden = !k;
  if (!P.nextEp || !video.duration) return;
  const left = video.duration - t;
  // "Next episode" from the end credits on (when known), else in the last 45 seconds
  const credits = sg && sg.credits && t >= sg.credits.start;
  if (!k) $('#nextUp').hidden = !((credits || left < 45) && left > 0);
  else $('#nextUp').hidden = true;
});
$('#skipSeg').addEventListener('click', () => { const to = Number($('#skipSeg').dataset.to); if (to > 0) { video.currentTime = to; $('#skipSeg').hidden = true; } });
video.addEventListener('ended', () => {
  if (!P.nextEp) return;
  let n = 8;
  $('#nextUp').hidden = false;
  const upd = () => { $('#nextUp').textContent = `Nästa avsnitt om ${n} s ▶`; };
  upd();
  clearInterval(P.nextTimer);
  P.nextTimer = setInterval(() => { n--; upd(); if (n <= 0) { clearInterval(P.nextTimer); playNext(); } }, 1000);
});
$('#nextUp').addEventListener('click', playNext);
function playNext() { clearInterval(P.nextTimer); if (P.nextEp) playItem(P.nextEp.Id, { startTicks: 0, peer: P.peer }); }

async function loadSegments(item) {
  if (item.Type !== 'Episode' && item.Type !== 'Movie') return;
  try {
    const sg = await api(`/api/segments/${item.Id}${item._peer ? `?peer=${encodeURIComponent(item._peer)}` : ''}`);
    if (P.item && P.item.Id === item.Id) P.seg = sg;
  } catch {}
}
async function findNextEpisode(item) {
  if (item.Type !== 'Episode') return;
  P.lastSeriesId = item.SeriesId;
  try {
    const d = await jf(`/Shows/${item.SeriesId}/Episodes?${qs({ userId: uid(), Fields: 'ParentId' })}`, { peer: item._peer });
    const eps = d.Items.filter(e => e.ParentIndexNumber > 0);
    const i = eps.findIndex(e => e.Id === item.Id);
    if (i >= 0 && eps[i + 1] && P.item && P.item.Id === item.Id) {
      P.nextEp = eps[i + 1];
      $('#nextUp').textContent = `Nästa: S${P.nextEp.ParentIndexNumber}:E${P.nextEp.IndexNumber} ▶`;
    }
  } catch {}
}

// hide the controls when the mouse is still
function wake() {
  const p = $('#player');
  p.classList.remove('idle');
  clearTimeout(P.idleTimer);
  P.idleTimer = setTimeout(() => { if (!video.paused) p.classList.add('idle'); }, 3000);
}
['mousemove', 'touchstart', 'keydown'].forEach(ev => $('#player').addEventListener(ev, wake, { passive: true }));
video.addEventListener('pause', wake);

document.addEventListener('keydown', e => {
  if ($('#player').hidden || e.target.matches('input, select, textarea')) return;
  if (e.key === ' ' || e.key === 'k') { e.preventDefault(); video.paused ? video.play() : video.pause(); }
  else if (e.key === 'ArrowRight') { video.currentTime += 10; }
  else if (e.key === 'ArrowLeft') { video.currentTime -= 10; }
  else if (e.key === 'f') { document.fullscreenElement ? document.exitFullscreen() : $('#player').requestFullscreen?.(); }
  else if (e.key === 'Escape' && !document.fullscreenElement) closeTop();
});
window.addEventListener('beforeunload', () => {
  if (!P.item) return;
  fetch('/jf/Sessions/Playing/Stopped', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(playbackBody()) });
});

// Playback is only supported in Safari (iPhone, iPad, Mac). Everything else works in every browser.
function safariOnly(itemId, startTicks, peer = null) {
  const html = `<div class="detail-body" style="padding-top:56px;text-align:center">
    <h2>Öppna i Safari för att spela</h2>
    <p class="muted" style="max-width:46ch;margin:10px auto 18px">Uppspelningen är byggd för Safari på iPhone, iPad och Mac – det är där Dolby Vision, Atmos och AirPlay fungerar.
    Du kan fortfarande bläddra, beställa och följa nedladdningar här, eller spela upp på tv:n.</p>
    ${peer ? '' : '<div class="actions" style="justify-content:center"><button class="btn btn-primary" id="soCast">📺 Spela på tv</button></div>'}
  </div>`;
  openModal(html);
  $('#soCast')?.addEventListener('click', async () => {
    let start = (startTicks || 0) / 1e7;
    if (startTicks === undefined) {
      try { const it = await jf(`/Items/${itemId}?${qs({ userId: uid() })}`); start = (it.UserData?.PlaybackPositionTicks || 0) / 1e7; } catch {}
    }
    closeTop();
    setTimeout(() => openCastPicker({ itemId, startSec: start }), 50);
  });
}

// ---- diagnostics: send the player's events to the server ----
const DIAG = { buf: [], t: null };
function diag(msg) {
  const b = video.buffered; const ranges = [];
  for (let i = 0; i < b.length; i++) ranges.push(`${b.start(i).toFixed(1)}-${b.end(i).toFixed(1)}`);
  DIAG.buf.push(`${new Date().toISOString().slice(11, 19)} ${msg} | t=${(video.currentTime || 0).toFixed(1)} rs=${video.readyState} ns=${video.networkState} paused=${video.paused} buf=[${ranges.join(',')}] tt=${[...video.textTracks].filter(t => t.mode === 'showing').map(t => t.label).join('/') || '-'} tracks=${video.textTracks.length} sub=${P.subIndex}${P.hlsSubs ? '/hls' : ''}${video.webkitCurrentPlaybackTargetIsWireless ? ' AIRPLAY' : ''}`);
  clearTimeout(DIAG.t);
  DIAG.t = setTimeout(flushDiag, 1500);
}
function flushDiag() {
  if (!DIAG.buf.length) return;
  const events = DIAG.buf.splice(0);
  fetch('/api/clientlog', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events }) }).catch(() => {});
}
['loadstart', 'loadedmetadata', 'loadeddata', 'canplay', 'playing', 'waiting', 'stalled', 'seeking', 'seeked', 'pause', 'ended', 'emptied', 'abort', 'suspend'].forEach(ev => video.addEventListener(ev, () => diag(ev)));
video.addEventListener('error', () => {
  diag(`ERROR code=${video.error && video.error.code} ${video.error && video.error.message}`);
  if (video.webkitCurrentPlaybackTargetIsWireless) airplayFallback('decode error on the receiver');
});
// ---- AirPlay fallback (see airplayProfile) ----
const AP = { since: 0, lastT: -1, stuck: 0, progressed: false };
function airplayFallback(why) {
  if (!P.item || !P.ms || P.airplayCompat || P.reloading) return;
  P.airplayCompat = true;
  diag(`AIRPLAY FALLBACK (${why}) → H.264/AAC, same bitrate`);
  toast('TV:n klarar inte originalformatet – byter till H.264/AAC i samma kvalitet');
  reloadAt(video.currentTime);
}
video.addEventListener('loadstart', () => { AP.lastT = -1; AP.stuck = 0; AP.progressed = false; });
setInterval(() => {
  if (!P.item || !P.ms || P.airplayCompat || P.reloading || !video.webkitCurrentPlaybackTargetIsWireless || video.paused) { AP.stuck = 0; return; }
  if (Math.abs(video.currentTime - AP.lastT) < 0.1) AP.stuck += 1;
  else { if (AP.lastT >= 0) AP.progressed = true; AP.stuck = 0; }
  AP.lastT = video.currentTime;
  // A big 4K file takes Jellyfin 10–15 s to get going, also for an Apple TV that plays the original fine – so at
  // the start the receiver gets 40 s; once its picture has run, 15 s without progress means it can't continue.
  if (AP.stuck >= (AP.progressed ? 5 : 13)) airplayFallback(`no progress for ${AP.stuck * 3} s`);
}, 3000);
let diagLastT = -1;
setInterval(() => { if (P.item && !video.paused) { if (Math.abs(video.currentTime - diagLastT) < 0.1) diag('STALLED'); diagLastT = video.currentTime; } }, 3000);
window.addEventListener('pagehide', flushDiag);

// ---- automatisk kvalitet ----
// Counts time spent stalled waiting for data (also on an Apple TV via AirPlay –
// the video element mirrors the receiver's state). Too much → one step down. 10 min without problems → one step up.
// Start and seeking never count: big files take 10–15 s to get going in Jellyfin,
// and that says nothing about the network. We start measuring once the picture has been running for a while.
const ABR = { stallStart: 0, stalls: [], graceUntil: 0, lastSwitch: 0, lastUp: 0, started: false };
function abrGrace(ms) { ABR.graceUntil = Math.max(ABR.graceUntil, Date.now() + ms); ABR.stallStart = 0; }
video.addEventListener('loadstart', () => { ABR.started = false; ABR.stalls = []; abrGrace(30000); });
video.addEventListener('seeking', () => abrGrace(15000));
video.addEventListener('playing', () => { if (!ABR.started) { ABR.started = true; abrGrace(10000); } });
['waiting', 'stalled'].forEach(ev => video.addEventListener(ev, () => {
  if (ABR.started && !video.paused && video.readyState < 3 && !ABR.stallStart) ABR.stallStart = Date.now();
}));
['playing', 'canplaythrough', 'pause', 'seeking'].forEach(ev => video.addEventListener(ev, () => {
  if (ABR.stallStart) { if (ev !== 'seeking') ABR.stalls.push({ at: Date.now(), ms: Date.now() - ABR.stallStart }); ABR.stallStart = 0; }
}));
setInterval(() => {
  if (!P.item || !P.ms || P.reloading || P.quality !== 'auto' || video.paused) return;
  if (video.webkitCurrentPlaybackTargetIsWireless && !P.airplayCompat) return;   // AirPlay: the format fallback first
  const now = Date.now();
  if (!ABR.started || now < ABR.graceUntil) return;
  ABR.stalls = ABR.stalls.filter(s => now - s.at < 60000);
  const current = ABR.stallStart && video.readyState < 3 ? now - ABR.stallStart : 0;
  const total = ABR.stalls.reduce((a, s) => a + s.ms, 0) + current;
  // only step down when it really stutters: one long stall, a lot of waiting in total, or many interruptions
  if ((current > 12000 || total > 20000 || ABR.stalls.length >= 4) && P.autoLevel < AUTO_LADDER.length - 1) {
    if (now - ABR.lastUp < 120000) P.autoLocked = true; // dropped right after stepping up → stay here
    P.autoLevel++;
    ABR.stalls = []; ABR.lastSwitch = now;
    diag(`AUTO DOWN → ${AUTO_LADDER[P.autoLevel]} (stalled ${Math.round(total / 1000)}s)`);
    toast(`Nätverket hänger inte med – sänker till ${LEVEL_NAME[AUTO_LADDER[P.autoLevel]]}`);
    reloadAt(video.currentTime);
  } else if (P.autoLevel > 0 && !P.autoLocked && !imageSubSelected() && now - ABR.lastSwitch > 600000 && !ABR.stalls.length && !current) {
    P.autoLevel--;
    ABR.lastSwitch = now; ABR.lastUp = now;
    diag(`AUTO UP → ${AUTO_LADDER[P.autoLevel]}`);
    toast(`Stabilt nätverk – höjer till ${LEVEL_NAME[AUTO_LADDER[P.autoLevel]]}`);
    reloadAt(video.currentTime);
  }
}, 2000);

// ================= HERO BANNER =================
// What you're in the middle of first, then the latest additions. Backdrop + logo + quick buttons.
const HERO = { items: [], i: 0, timer: null, touchX: null };
async function loadHero() {
  try {
    const fields = 'Overview,Genres,MediaStreams,ProductionYear,OfficialRating,CommunityRating,RunTimeTicks,ChildCount';
    const [resume, latest] = await Promise.all([
      jf(`/UserItems/Resume?${qs({ userId: uid(), Limit: 3, MediaTypes: 'Video', Fields: fields, EnableImageTypes: 'Primary,Backdrop,Logo,Thumb' })}`).catch(() => ({ Items: [] })),
      jf(`/Items?${qs({ userId: uid(), IncludeItemTypes: 'Movie,Series', Recursive: true, SortBy: 'DateCreated', SortOrder: 'Descending', Limit: 10, Fields: fields, EnableImageTypes: 'Primary,Backdrop,Logo' })}`),
    ]);
    const seen = new Set();
    const items = [];
    for (const r of resume.Items.slice(0, 1)) {
      // episodes are shown with the series' backdrop and logo
      const show = r.Type === 'Episode' ? await jf(`/Items/${r.SeriesId}?${qs({ userId: uid() })}`).catch(() => null) : r;
      if (show && (show.BackdropImageTags || []).length) { items.push({ show, play: r, resume: true }); seen.add(show.Id); }
    }
    for (const it of latest.Items) {
      if (items.length >= 6) break;
      if (seen.has(it.Id) || !(it.BackdropImageTags || []).length) continue;
      items.push({ show: it, play: it, resume: false });
    }
    HERO.items = items;
    $('#hero').hidden = !items.length;
    document.body.classList.toggle('has-hero', !!items.length);
    if (!items.length) return;
    $('#heroSlides').innerHTML = items.map((x, k) => `<div class="hero-slide${k === 0 ? ' on' : ''}" style="background-image:url('${jfImg(x.show.Id, 'Backdrop', 1920, x.show.BackdropImageTags[0])}')"></div>`).join('');
    $('#heroDots').innerHTML = items.length > 1 ? items.map((_, k) => `<button class="${k === 0 ? 'on' : ''}" data-k="${k}" aria-label="Visa ${k + 1}"><i></i></button>`).join('') : '';
    showHero(0);
  } catch (e) { console.warn('hero', e); }
}
function showHero(k) {
  const n = HERO.items.length;
  if (!n) return;
  HERO.i = (k + n) % n;
  const x = HERO.items[HERO.i];
  const s = x.show, p = x.play;
  $$('.hero-slide').forEach((el, j) => el.classList.toggle('on', j === HERO.i));
  $$('#heroDots button').forEach((el, j) => el.classList.toggle('on', j === HERO.i));
  const logo = s.ImageTags && s.ImageTags.Logo ? `<img class="hero-logo" src="${esc(jfImg(s.Id, 'Logo', 700, s.ImageTags.Logo))}" alt="${esc(s.Name)}">` : `<h1 class="hero-title">${esc(s.Name)}</h1>`;
  const ud = p.UserData || {};
  const pct = ud.PlaybackPositionTicks && p.RunTimeTicks ? ud.PlaybackPositionTicks / p.RunTimeTicks * 100 : 0;
  const facts = [
    s.ProductionYear, s.OfficialRating,
    s.Type === 'Series' ? (s.ChildCount ? `${s.ChildCount} säsong${s.ChildCount > 1 ? 'er' : ''}` : 'Serie') : (s.RunTimeTicks ? fmtRuntime(s.RunTimeTicks) : ''),
    s.CommunityRating ? '★ ' + s.CommunityRating.toFixed(1).replace('.', DEC) : '',
  ].filter(Boolean);
  const badges = s.Type === 'Movie' ? mediaBadges(s.MediaStreams).filter(b => /4K|Dolby|HDR|Atmos/.test(b)) : [];
  const label = x.resume ? (p.Type === 'Episode' ? `Fortsätt S${p.ParentIndexNumber}:E${p.IndexNumber}` : 'Fortsätt') : (s.Type === 'Series' ? 'Spela' : 'Spela');
  const kicker = x.resume ? 'Fortsätt titta' : 'Nytt i biblioteket';
  const c = $('#heroContent');
  c.classList.remove('in'); void c.offsetWidth;
  c.innerHTML = `<div class="hero-kicker">${kicker}</div>${logo}
    <div class="hero-facts">${facts.map(f => `<span>${esc(f)}</span>`).join('')}${badges.map(b => `<span class="hero-badge">${esc(b)}</span>`).join('')}</div>
    ${(s.Genres || []).length ? `<div class="hero-genres">${s.Genres.slice(0, 3).map(esc).join(' · ')}</div>` : ''}
    <p class="hero-overview">${esc(s.Overview || '')}</p>
    <div class="hero-actions">
      <button class="btn btn-primary hero-play" data-hero-play>▶ ${esc(label)}${pct > 1 ? `<span class="hero-prog"><i style="width:${pct.toFixed(0)}%"></i></span>` : ''}</button>
      <button class="btn hero-more" data-hero-more>ⓘ Mer info</button>
    </div>`;
  c.classList.add('in');
  clearTimeout(HERO.timer);
  if (n > 1) HERO.timer = setTimeout(() => { if (document.visibilityState === 'visible' && $('#player').hidden && !$('#hero').matches(':hover')) showHero(HERO.i + 1); else showHero(HERO.i); }, 9000);
}
$('#hero').addEventListener('click', e => {
  const x = HERO.items[HERO.i]; if (!x) return;
  if (e.target.closest('[data-hero-play]')) {
    if (x.play.Type === 'Series') $('#heroContent [data-hero-more]').click();
    else playItem(x.play.Id, x.resume ? undefined : { startTicks: x.play.UserData?.PlaybackPositionTicks || 0 });
  } else if (e.target.closest('[data-hero-more]')) openLibraryItem(x.show.Id);
  else if (e.target.closest('#heroDots [data-k]')) showHero(Number(e.target.closest('[data-k]').dataset.k));
});
$('#hero').addEventListener('touchstart', e => { HERO.touchX = e.touches[0].clientX; }, { passive: true });
$('#hero').addEventListener('touchend', e => {
  if (HERO.touchX == null) return;
  const dx = e.changedTouches[0].clientX - HERO.touchX; HERO.touchX = null;
  if (Math.abs(dx) > 50) showHero(HERO.i + (dx < 0 ? 1 : -1));
}, { passive: true });
// transparent top bar over the banner, solid once scrolled
const onScroll = () => document.body.classList.toggle('scrolled', window.scrollY > 40);
window.addEventListener('scroll', onScroll, { passive: true });
onScroll();
// rows slide in when they come into view
const reveal = new IntersectionObserver(es => es.forEach(en => { if (en.isIntersecting) { en.target.classList.add('shown'); reveal.unobserve(en.target); } }), { rootMargin: '0px 0px -40px 0px' });
$$('#home > section:not(#hero)').forEach(s => { s.classList.add('reveal'); reveal.observe(s); });

// ================= PWA =================
const isStandalone = () => window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (isIOS && !isStandalone()) {
  let dismissed = false;
  try { dismissed = !!localStorage.getItem('mh_install_tip'); } catch {}
  if (!dismissed) setTimeout(() => { if (state.me) $('#installTip').hidden = false; }, 4000);
}
$('#installTipClose').addEventListener('click', () => {
  $('#installTip').hidden = true;
  try { localStorage.setItem('mh_install_tip', '1'); } catch {}
});
$('#reloadBtn').addEventListener('click', () => location.reload());
$('#adminBtn').addEventListener('click', () => openAdmin());
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

// Lock screen / Control Center / AirPods buttons
function updateMediaSession() {
  if (!('mediaSession' in navigator) || !P.item) return;
  const it = P.item;
  const poster = posterFor(it.Type === 'Episode' && it.SeriesId ? { Id: it.SeriesId, ImageTags: { Primary: it.SeriesPrimaryImageTag || 'x' }, _peer: it._peer } : it);
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: it.Type === 'Episode' ? it.Name : it.Name,
      artist: it.Type === 'Episode' ? `${it.SeriesName} · S${it.ParentIndexNumber}:E${it.IndexNumber}` : String(it.ProductionYear || ''),
      album: 'Rularr',
      artwork: poster ? [{ src: new URL(poster, location.href).href, sizes: '300x450', type: 'image/jpeg' }] : [],
    });
    const set = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn); } catch {} };
    set('play', () => video.play());
    set('pause', () => video.pause());
    set('seekbackward', d => { video.currentTime = Math.max(0, video.currentTime - (d.seekOffset || 10)); });
    set('seekforward', d => { video.currentTime += d.seekOffset || 10; });
    set('seekto', d => { video.currentTime = d.seekTime; });
    set('nexttrack', P.nextEp ? () => playNext() : null);
  } catch {}
}
video.addEventListener('playing', updateMediaSession);

// ================= ACTIVITY: what others are watching =================
const A = { data: null, tab: 'others' };
try { A.tab = localStorage.getItem('mh_recent_tab') || 'others'; } catch {}
$$('#recentTabs button').forEach(b => b.classList.toggle('on', b.dataset.k === A.tab));
const userHue = name => { let h = 0; for (const c of String(name)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const ava = name => `<span class="ava" style="background:hsl(${userHue(name)} 70% 62%)">${esc(String(name).slice(0, 1).toUpperCase())}</span>`;
const whoName = e => e.userId === state.me.userId ? 'Du' : e.user;
const imgEl = (src, alt) => `<div class="noimg">${esc(alt)}</div>` + (src ? `<img loading="lazy" src="${esc(src)}" alt="" onerror="this.style.display='none'">` : '');

function itemTitles(it) {
  if (it.Type === 'Episode') return [it.SeriesName, `S${it.ParentIndexNumber ?? '?'}:E${it.IndexNumber ?? '?'} · ${it.Name}`];
  return [it.Name, it.ProductionYear || ''];
}
function renderNow() {
  const list = (A.data && A.data.nowPlaying) || [];
  $('#nowSec').hidden = !list.length;
  $('#nowList').innerHTML = list.map(n => {
    const [t, sub] = itemTitles(n.item);
    const pct = n.duration ? n.position / n.duration * 100 : 0;
    const how = n.method === 'Transcode' ? 'omkodar' : n.method === 'DirectStream' ? 'direktström' : n.method === 'DirectPlay' ? 'direktspelning' : '';
    return `<button class="now" data-open="${esc(n.item.SeriesId || n.item.Id)}">
      <div class="poster">${imgEl(thumbFor(n.item), t)}
        <div class="progress"><i style="width:${Math.min(100, pct).toFixed(1)}%"></i></div></div>
      <div style="min-width:0">
        <div class="who">${ava(n.user)}${esc(whoName(n))} <span class="muted" style="font-weight:500">${n.paused ? '❚❚ pausad' : '▶ tittar'}</span></div>
        <div class="now-title">${esc(t)}</div>
        <div class="now-sub">${esc(sub)}</div>
        <div class="now-meta"><span>${esc([n.device, n.client].filter(Boolean).join(' · '))}${how ? ' · ' + how : ''}</span><span>${fmtClock(n.position)} / ${fmtClock(n.duration)}</span></div>
      </div>
    </button>`;
  }).join('');
}
function renderRecent() {
  const all = (A.data && A.data.recent) || [];
  const list = A.tab === 'others' ? all.filter(e => e.userId !== state.me.userId) : all;
  $('#recentSec').hidden = !all.length;
  $('#recentRow').innerHTML = list.length ? list.map(e => {
    const [t, sub] = itemTitles(e.item);
    const pct = e.played ? 100 : e.percent;
    return `<button class="card" data-open="${esc(e.item.SeriesId || e.item.Id)}">
      <div class="poster">${imgEl(thumbFor(e.item), t)}
        <span class="who-chip">${ava(e.user)}${esc(whoName(e))} <small>${relTime(e.date)}</small></span>
        ${e.played ? '<span class="check-mark" title="Sedd klart">✓</span>' : ''}
        ${pct > 0 && pct < 100 ? `<div class="progress"><i style="width:${pct.toFixed(1)}%"></i></div>` : ''}
      </div>
      <div class="card-title">${esc(t)}</div>
      <div class="card-sub">${esc(sub)}</div>
    </button>`;
  }).join('') : '<div class="empty">Ingen annan har tittat på något på sistone.</div>';
}
$('#recentTabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  A.tab = b.dataset.k;
  try { localStorage.setItem('mh_recent_tab', A.tab); } catch {}
  $$('#recentTabs button').forEach(x => x.classList.toggle('on', x === b));
  renderRecent();
});
document.addEventListener('click', e => {
  const c = e.target.closest('[data-open]');
  if (c) openLibraryItem(c.dataset.open);
});
async function loadActivity() {
  try {
    A.data = await api('/api/activity');
    renderNow();
    renderRecent();
  } catch (e) { console.warn('aktivitet', e); }
}

// ================= CASTING (DLNA-tv + Apple TV) =================
const TV_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>';
const AIR_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M5 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-1"/><path d="m12 15 5 6H7z" fill="currentColor"/></svg>';
const C = { status: null, pending: null, timer: null, seeking: false, streamsFor: null, lastDevice: null };
try { C.lastDevice = localStorage.getItem('mh_cast_dev'); } catch {}

function openCastPicker(req) {
  C.pending = req; // { itemId, startSec, audioIndex, subIndex }
  $('#castSheet').hidden = false;
  pushOverlay('cast', () => { $('#castSheet').hidden = true; });
  loadCastDevices(false);
}
$('#castSheet').addEventListener('click', e => { if (e.target.closest('[data-close-cast]')) closeTop(); });
$('#castRefresh').addEventListener('click', () => loadCastDevices(true));

async function loadCastDevices(refresh) {
  $('#castList').innerHTML = '<div class="muted" style="padding:14px;display:flex;gap:10px;align-items:center"><div class="spinner" style="width:20px;height:20px;border-width:3px"></div>Letar efter tv-apparater…</div>';
  $('#castHint').textContent = '';
  try {
    const d = await api('/api/cast/devices' + (refresh ? '?refresh=1' : ''));
    const local = [];
    if (window.WebKitPlaybackTargetAvailabilityEvent) local.push(`<button class="cast-dev" data-airplay-local>${AIR_ICON}<span>AirPlay från den här enheten<small>Välj Apple TV i Safaris AirPlay-meny</small></span></button>`);
    const list = d.devices.map(x => `<button class="cast-dev ${x.id === C.lastDevice ? 'on' : ''}" data-dev="${esc(x.id)}">${x.kind === 'airplay' ? AIR_ICON : TV_ICON}<span>${esc(x.name)}<small>${x.kind === 'airplay' ? 'Apple TV via Home Assistant' : 'DLNA · ' + esc(x.model || 'tv')}</small></span></button>`);
    $('#castList').innerHTML = [...local, ...list].join('') || '<div class="empty">Hittade inga tv-apparater. Kontrollera att tv:n är påslagen och ansluten till nätverket.</div>';
    if (!d.homeAssistant) $('#castHint').textContent = 'Apple TV via Home Assistant är inte aktiverat (HA_TOKEN saknas i .env).';
  } catch (e) {
    $('#castList').innerHTML = `<div class="empty">Kunde inte söka: ${esc(e.message)}</div>`;
  }
}
$('#castList').addEventListener('click', async e => {
  if (e.target.closest('[data-airplay-local]')) {
    closeTop();
    if (!$('#player').hidden) video.webkitShowPlaybackTargetPicker();
    else if (C.pending) { await playItem(C.pending.itemId, { startTicks: (C.pending.startSec || 0) * 1e7 }); setTimeout(() => video.webkitShowPlaybackTargetPicker?.(), 600); }
    return;
  }
  const b = e.target.closest('[data-dev]'); if (!b || !C.pending) return;
  const req = { ...C.pending, deviceId: b.dataset.dev, bitrate: 120000000 };
  b.disabled = true;
  b.querySelector('small').textContent = 'Startar…';
  try {
    C.lastDevice = req.deviceId;
    try { localStorage.setItem('mh_cast_dev', req.deviceId); } catch {}
    const st = await api('/api/cast/play', { method: 'POST', body: req });
    closeTop(); // close the picker
    if (!$('#player').hidden) closeTop(); // close the local player
    C.status = st;
    renderCast();
    openRemote();
  } catch (err) {
    b.disabled = false;
    b.querySelector('small').textContent = 'Misslyckades';
    toast('Kunde inte casta: ' + err.message, true);
  }
});

// buttons that start casting
$('#pCast').addEventListener('click', () => {
  if (!P.item) return;
  video.pause();
  openCastPicker({ itemId: P.item.Id, startSec: video.currentTime || 0, audioIndex: P.audioIndex, subIndex: P.subIndex });
});

function openRemote() {
  if (!$('#remote').hidden) return;
  $('#remote').hidden = false;
  document.body.style.overflow = 'hidden';
  pushOverlay('remote', () => { $('#remote').hidden = true; if ($('#modal').hidden) document.body.style.overflow = ''; });
  loadRemoteTracks();
  pollCast();
}
$('#remoteClose').addEventListener('click', closeTop);
$('#castBarOpen').addEventListener('click', openRemote);

async function castCtl(action, value) {
  try {
    C.status = await api('/api/cast/control', { method: 'POST', body: { action, value } });
    renderCast();
  } catch (e) { toast(e.message, true); }
}
const togglePlay = () => castCtl(C.status && C.status.state === 'PLAYING' ? 'pause' : 'play');
$('#remotePlay').addEventListener('click', togglePlay);
$('#castBarPlay').addEventListener('click', togglePlay);
$$('[data-rc]').forEach(b => b.addEventListener('click', () => {
  if (!C.status) return;
  castCtl('seek', Math.max(0, C.status.position + (b.dataset.rc === 'fwd' ? 30 : -30)));
}));
$('#remoteSeek').addEventListener('input', e => { C.seeking = true; $('#remotePos').textContent = fmtClock(Number(e.target.value)); });
$('#remoteSeek').addEventListener('change', e => { C.seeking = false; castCtl('seek', Number(e.target.value)); });
let volTimer;
$('#remoteVol').addEventListener('input', e => { clearTimeout(volTimer); volTimer = setTimeout(() => castCtl('volume', Number(e.target.value)), 250); });
$('#remoteStop').addEventListener('click', async () => { await castCtl('stop'); closeTop(); loadResume(); });
$('#remoteHere').addEventListener('click', async () => {
  const st = C.status; if (!st) return;
  await castCtl('stop');
  closeTop();
  playItem(st.item.Id, { startTicks: st.position * 1e7 });
});
$('#remoteNext').addEventListener('click', async () => {
  const st = C.status; if (!st || st.item.Type !== 'Episode') return;
  const d = await jf(`/Shows/${st.item.SeriesId}/Episodes?${qs({ userId: uid() })}`);
  const eps = d.Items.filter(e => e.ParentIndexNumber > 0);
  const i = eps.findIndex(e => e.Id === st.item.Id);
  const next = eps[i + 1];
  if (!next) return toast('Det här är sista avsnittet');
  try {
    C.status = await api('/api/cast/play', { method: 'POST', body: { deviceId: st.device.id, itemId: next.Id, startSec: 0, subIndex: st.subIndex, bitrate: 120000000 } });
    C.streamsFor = null; loadRemoteTracks(); renderCast();
  } catch (e) { toast(e.message, true); }
});

async function loadRemoteTracks() {
  const st = C.status; if (!st || !st.active || C.streamsFor === st.item.Id) return;
  C.streamsFor = st.item.Id;
  try {
    const it = await jf(`/Items/${st.item.Id}?${qs({ userId: uid() })}`);
    const streams = (it.MediaSources && it.MediaSources[0] && it.MediaSources[0].MediaStreams) || [];
    const audio = streams.filter(s => s.Type === 'Audio');
    const subs = streams.filter(s => s.Type === 'Subtitle');
    $('#remoteAudio').innerHTML = audio.map(a => `<option value="${esc(a.Index)}">${esc(a.DisplayTitle)}</option>`).join('');
    $('#remoteAudio').hidden = audio.length < 2;
    const rank = s => (s.Language === 'swe' ? 0 : s.Language === 'eng' ? 1 : 2);
    $('#remoteSubs').innerHTML = '<option value="-1">Inga undertexter</option>' + [...subs].sort((a, b) => rank(a) - rank(b)).map(s => `<option value="${esc(s.Index)}">${esc(s.DisplayTitle)}</option>`).join('');
    $('#remoteSubs').hidden = !subs.length;
    if (st.audioIndex != null) $('#remoteAudio').value = String(st.audioIndex);
    $('#remoteSubs').value = String(st.subIndex ?? -1);
  } catch {}
}
$('#remoteAudio').addEventListener('change', e => castCtl('tracks', { audioIndex: Number(e.target.value) }));
$('#remoteSubs').addEventListener('change', e => castCtl('tracks', { subIndex: Number(e.target.value) }));

const STATE_TXT = { PLAYING: 'Spelar', PAUSED: 'Pausad', TRANSITIONING: 'Laddar…', STOPPED: 'Stoppad', UNKNOWN: 'Ingen kontakt' };
function renderCast() {
  const st = C.status;
  const active = !!(st && st.active);
  $('#castBar').hidden = !active || !$('#remote').hidden;
  if (!active) {
    if (!$('#remote').hidden) { closeTop(); toast('Uppspelningen på tv:n är slut'); }
    return;
  }
  const it = st.item;
  const title = it.Type === 'Episode' ? it.SeriesName : it.Name;
  const sub = it.Type === 'Episode' ? `S${it.ParentIndexNumber}:E${it.IndexNumber} – ${it.Name}` : (it.ProductionYear || '');
  const poster = posterFor(it.Type === 'Episode' ? { Id: it.SeriesId, ImageTags: { Primary: 'x' } } : it);
  const playing = st.state === 'PLAYING';
  const pct = st.duration ? st.position / st.duration * 100 : 0;
  // mini bar
  $('#castBarTitle').textContent = title;
  $('#castBarDev').textContent = `${STATE_TXT[st.state] || st.state} på ${st.device.name}`;
  if ($('#castBarImg').dataset.src !== poster) { $('#castBarImg').src = poster; $('#castBarImg').dataset.src = poster; }
  $('#castBarProg').style.width = pct.toFixed(1) + '%';
  $('#castBarPlay').textContent = playing ? '❚❚' : '▶';
  // remote control
  $('#remoteDev').textContent = st.device.name;
  $('#remoteTitle').textContent = title;
  $('#remoteSub').textContent = sub;
  if ($('#remotePoster').dataset.src !== poster) { $('#remotePoster').src = poster; $('#remotePoster').dataset.src = poster; }
  const bd = backdropFor(it);
  $('#remoteBg').style.backgroundImage = bd ? `url('${bd}')` : '';
  $('#remotePlay').textContent = playing ? '❚❚' : '▶';
  $('#remotePlay').disabled = st.state === 'TRANSITIONING';
  $('#remoteState').textContent = STATE_TXT[st.state] || st.state;
  if (!C.seeking) {
    $('#remoteSeek').max = Math.max(1, Math.round(st.duration));
    $('#remoteSeek').value = Math.round(st.position);
    $('#remotePos').textContent = fmtClock(st.position);
  }
  $('#remoteDur').textContent = fmtClock(st.duration);
  $('#remoteVolWrap').hidden = st.volume == null;
  if (st.volume != null && document.activeElement !== $('#remoteVol')) $('#remoteVol').value = st.volume;
  $('#remoteNext').hidden = it.Type !== 'Episode';
  $('#remoteInfo').textContent = [
    st.mode === 'direct' ? 'Originalfil – tv:n spelar filen direkt' : 'Omkodning' + (st.reasons ? ` (${st.reasons.replace(/,/g, ', ')})` : ''),
    st.burnSubs && st.subIndex >= 0 ? 'undertexter inbrända' : (st.mode === 'direct' && st.subIndex >= 0 ? 'välj undertext med tv:ns fjärrkontroll om den inte syns' : ''),
    st.error ? 'Fel: ' + st.error : '',
  ].filter(Boolean).join(' · ');
}

async function pollCast() {
  clearTimeout(C.timer);
  if (state.me && document.visibilityState === 'visible') {
    try { C.status = await api('/api/cast/status'); renderCast(); if (C.status.active) loadRemoteTracks(); } catch {}
  }
  const fast = !$('#remote').hidden || (C.status && C.status.active);
  C.timer = setTimeout(pollCast, fast ? 2000 : 15000);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.me) pollCast(); });

boot();
