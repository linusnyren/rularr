'use strict';
// More in the detail views: ratings (IMDb, Rotten Tomatoes, TMDb), cast with photos, director/writers/creator,
// studio/network, similar titles and person pages with biography and filmography.
// Uses the helpers in app.js (api, jf, qs, esc, uid, jfImg, tmdbImg, libCard, seerrCard, openModal …).

const fmtVotes = n => n >= 1e6 ? (n / 1e6).toFixed(1).replace('.', DEC) + ' mn' : n >= 1e3 ? Math.round(n / 1e3) + ' tn' : String(n);
const fmtScore = x => Number(x).toFixed(1).replace('.', DEC);
const initials = n => String(n || '?').split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join('').toUpperCase();

// ---------------- betyg ----------------
function ratingsHtml(r, tmdbScore) {
  const out = [];
  if (r && r.imdb) {
    out.push(`<a class="rate rate-imdb" href="${esc(r.imdb.url)}" target="_blank" rel="noopener" title="${r.imdb.votes.toLocaleString(LOCALE)} röster på IMDb">
      <b class="rate-logo">IMDb</b><span class="rate-val">${fmtScore(r.imdb.rating)}</span><small>${fmtVotes(r.imdb.votes)}</small></a>`);
  }
  if (r && r.rt && r.rt.critics != null) {
    const cls = r.rt.criticsRating === 'Certified Fresh' ? 'certified' : r.rt.critics >= 60 ? 'fresh' : 'rotten';
    out.push(`<a class="rate rate-rt" href="${esc(r.rt.url || '#')}" target="_blank" rel="noopener" title="Kritikerna på Rotten Tomatoes${r.rt.criticsRating ? ' – ' + esc(r.rt.criticsRating) : ''}">
      <i class="rt-ico ${cls}" aria-hidden="true"></i><span class="rate-val">${r.rt.critics} %</span><small>kritiker</small></a>`);
  }
  if (r && r.rt && r.rt.audience != null) {
    out.push(`<a class="rate rate-rt" href="${esc(r.rt.url || '#')}" target="_blank" rel="noopener" title="Publiken på Rotten Tomatoes">
      <i class="rt-ico ${r.rt.audience >= 60 ? 'popcorn' : 'spilled'}" aria-hidden="true"></i><span class="rate-val">${r.rt.audience} %</span><small>publik</small></a>`);
  }
  if (tmdbScore) out.push(`<span class="rate rate-tmdb" title="Betyg på TMDb"><b class="rate-logo">TMDb</b><span class="rate-val">${fmtScore(tmdbScore)}</span></span>`);
  return out.join('');
}
async function fillRatings(el, { imdb, tmdb, type, tmdbScore }) {
  if (!el) return;
  el.innerHTML = ratingsHtml(null, tmdbScore);
  if (!imdb && !tmdb) return;
  try {
    const r = await api(`/api/ratings?${qs({ imdb: imdb || '', tmdb: tmdb || '', type })}`);
    if (el.isConnected) el.innerHTML = ratingsHtml(r, tmdbScore);
  } catch { /* ratings are a bonus */ }
}
// IMDb ratings for the episodes of a season
async function fillEpisodeRatings(box) {
  const els = [...box.querySelectorAll('[data-imdb]')];
  if (!els.length) return;
  try {
    const r = await api(`/api/ratings?ids=${els.map(e => e.dataset.imdb).join(',')}`);
    for (const e of els) {
      const x = r[e.dataset.imdb];
      const slot = e.querySelector('.ep-imdb');
      if (x && slot) { slot.innerHTML = `<b>IMDb</b> ${fmtScore(x.rating)}`; slot.title = `${x.votes.toLocaleString(LOCALE)} röster`; slot.hidden = false; }
    }
  } catch {}
}

// ---------------- personer ----------------
function personCard({ name, role, img, jfId, tmdb }) {
  return `<button class="person" data-person-jf="${esc(jfId || '')}" data-person-tmdb="${esc(tmdb || '')}" data-person-name="${esc(name)}">
    <span class="person-img"><span class="person-ini">${esc(initials(name))}</span>${img ? `<img loading="lazy" src="${esc(img)}" alt="" onerror="this.remove()">` : ''}</span>
    <span class="person-name">${esc(name)}</span>${role ? `<span class="person-role">${esc(role)}</span>` : ''}</button>`;
}
const castSection = (title, people) => people.length ? `<section class="dsec"><h2>${esc(title)}</h2><div class="row people-row">${people.map(personCard).join('')}</div></section>` : '';
function crewHtml(rows) {
  const r = rows.filter(([, v]) => v && v.length);
  if (!r.length) return '';
  return `<dl class="crew">${r.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v.map(x => typeof x === 'string' ? esc(x)
    : `<button class="link" data-person-jf="${esc(x.jfId || '')}" data-person-tmdb="${esc(x.tmdb || '')}" data-person-name="${esc(x.name)}">${esc(x.name)}</button>`).join(', ')}</dd></div>`).join('')}</dl>`;
}
const uniqBy = (arr, key) => { const seen = new Set(); return arr.filter(x => { const k = key(x); if (seen.has(k)) return false; seen.add(k); return true; }); };

document.addEventListener('click', e => {
  const p = e.target.closest('[data-person-name]');
  if (!p) return;
  e.preventDefault();
  openPerson({ jfId: p.dataset.personJf, tmdb: p.dataset.personTmdb, name: p.dataset.personName });
});

// ---------------- extra content: library title ----------------
async function libraryExtras(item) {
  const box = $('#dExtra');
  if (!box) return;
  const people = item.People || [];
  const byType = t => people.filter(p => p.Type === t);
  // people on a friend's server have ids from that server – person pages then look them up by name here
  const peer = item._peer || null;
  const asLink = p => ({ name: p.Name, jfId: peer ? '' : p.Id });
  const cast = byType('Actor').slice(0, 40).map(p => ({ name: p.Name, role: p.Role, jfId: peer ? '' : p.Id, img: p.PrimaryImageTag ? jfImg(p.Id, 'Primary', 240, p.PrimaryImageTag, peer) : '' }));
  box.innerHTML = crewHtml([
    [item.Type === 'Series' ? 'Skapad av' : 'Regi', uniqBy(byType('Director').concat(item.Type === 'Series' ? byType('Creator') : []), p => p.Name).slice(0, 4).map(asLink)],
    ['Manus', uniqBy(byType('Writer'), p => p.Name).slice(0, 4).map(asLink)],
    [item.Type === 'Series' ? 'Kanal' : 'Studio', (item.Studios || []).slice(0, 3).map(s => s.Name)],
    ['Originaltitel', item.OriginalTitle && item.OriginalTitle !== item.Name ? [item.OriginalTitle] : []],
  ]) + castSection('Skådespelare', cast) + '<div id="dSimilar"></div>';
  try {
    const sim = await jf(`/Items/${item.Id}/Similar?${qs({ userId: uid(), Limit: 16, Fields: 'PrimaryImageAspectRatio' })}`, { peer });
    tagPeer(sim.Items, peer);
    const el = $('#dSimilar');
    if (el && sim.Items && sim.Items.length) el.innerHTML = `<section class="dsec"><h2>${peer ? 'Liknande' : 'Liknande i biblioteket'}</h2><div class="row">${sim.Items.map(i => libCard(i)).join('')}</div></section>`;
  } catch {}
}

// ---------------- extra content: Seerr title ----------------
async function seerrExtras(d, type) {
  const box = $('#dExtra');
  if (!box) return;
  const crew = (d.credits && d.credits.crew) || [];
  const job = (...jobs) => uniqBy(crew.filter(c => jobs.includes(c.job)), c => c.id).slice(0, 4).map(c => ({ name: c.name, tmdb: c.id }));
  const cast = ((d.credits && d.credits.cast) || []).slice(0, 40).map(c => ({ name: c.name, role: c.character, tmdb: c.id, img: c.profilePath ? tmdbImg(c.profilePath, 'w185') : '' }));
  box.innerHTML = crewHtml([
    [type === 'tv' ? 'Skapad av' : 'Regi', type === 'tv' ? (d.createdBy || []).map(c => ({ name: c.name, tmdb: c.id })) : job('Director')],
    ['Manus', type === 'tv' ? [] : job('Screenplay', 'Writer', 'Novel')],
    [type === 'tv' ? 'Kanal' : 'Studio', type === 'tv' ? (d.networks || []).slice(0, 3).map(n => n.name) : (d.productionCompanies || []).slice(0, 3).map(c => c.name)],
    ['Originaltitel', (d.originalTitle || d.originalName) && (d.originalTitle || d.originalName) !== (d.title || d.name) ? [d.originalTitle || d.originalName] : []],
  ]) + castSection('Skådespelare', cast) + '<div id="dSimilar"></div>';
  try {
    const rec = await api(`/api/seerr/${type}/${d.id}/recommendations`);
    const el = $('#dSimilar');
    const items = (rec.results || []).filter(r => r.posterPath).map(r => ({ ...r, mediaType: r.mediaType || type }));
    if (el && items.length) el.innerHTML = `<section class="dsec"><h2>Rekommenderat</h2><div class="row">${items.slice(0, 20).map(seerrCard).join('')}</div></section>`;
  } catch {}
}

// ---------------- personsida ----------------
async function openPerson({ jfId, tmdb, name }, replay) {
  if (!replay) navModal(() => openPerson({ jfId, tmdb, name }, true));
  openModal('<div class="hero"><div class="hero-inner"><div class="spinner"></div></div></div>');
  let jp = null;
  try {
    if (jfId) jp = await jf(`/Items/${jfId}?${qs({ userId: uid() })}`);
    else if (name) {
      // Jellyfin's person search doesn't always find full names or names with accents ("Timothée Chalamet"),
      // so also try the last and first name. Match on the TMDb id first, otherwise on the name.
      const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
      const words = name.split(/\s+/).filter(w => w.length > 2);
      const terms = [...new Set([name, words[words.length - 1], words[0]].filter(Boolean))];
      for (const term of terms) {
        const r = await jf(`/Persons?${qs({ searchTerm: term, Limit: 20, userId: uid(), Fields: 'ProviderIds' })}`);
        const items = r.Items || [];
        jp = items.find(p => tmdb && p.ProviderIds && String(p.ProviderIds.Tmdb) === String(tmdb)) || items.find(p => norm(p.Name) === norm(name)) || null;
        if (jp) break;
      }
    }
  } catch { /* the person isn't in the library */ }
  if (!tmdb && jp && jp.ProviderIds && jp.ProviderIds.Tmdb) tmdb = jp.ProviderIds.Tmdb;
  const seerrOn = !!(state.me.features && state.me.features.seerr);
  const [p, credits, lib] = await Promise.all([
    tmdb && seerrOn ? api(`/api/seerr/person/${tmdb}`).catch(() => null) : null,
    tmdb && seerrOn ? api(`/api/seerr/person/${tmdb}/combined_credits`).catch(() => null) : null,
    jp ? jf(`/Items?${qs({ userId: uid(), PersonIds: jp.Id, Recursive: true, IncludeItemTypes: 'Movie,Series', SortBy: 'ProductionYear,SortName', SortOrder: 'Descending', Fields: 'ProviderIds,PrimaryImageAspectRatio' })}`).catch(() => null) : null,
  ]);
  if ($('#modal').hidden) return;
  const title = (p && p.name) || (jp && jp.Name) || name;
  const img = jp && jp.ImageTags && jp.ImageTags.Primary ? jfImg(jp.Id, 'Primary', 400, jp.ImageTags.Primary) : p && p.profilePath ? tmdbImg(p.profilePath, 'h632') : '';
  const born = p && p.birthday ? new Date(p.birthday) : jp && jp.PremiereDate ? new Date(jp.PremiereDate) : null;
  const died = p && p.deathday ? new Date(p.deathday) : jp && jp.EndDate ? new Date(jp.EndDate) : null;
  const age = born ? Math.floor(((died || new Date()) - born) / (365.2425 * 864e5)) : null;
  const dept = { Acting: 'Skådespelare', Directing: 'Regissör', Writing: 'Manusförfattare', Production: 'Producent', Sound: 'Musik', Camera: 'Foto', Editing: 'Klippning', Creator: 'Skapare' }[p && p.knownForDepartment] || '';
  const facts = [
    dept,
    born ? `Född ${born.toLocaleDateString(LOCALE, { year: 'numeric', month: 'long', day: 'numeric' })}${!died && age != null ? ` (${age} år)` : ''}` : '',
    died ? `Död ${died.toLocaleDateString(LOCALE, { year: 'numeric', month: 'long', day: 'numeric' })}${age != null ? ` (${age} år)` : ''}` : '',
    (p && p.placeOfBirth) || (jp && jp.ProductionLocations && jp.ProductionLocations[0]) || '',
  ].filter(Boolean);
  const bio = (p && p.biography) || (jp && jp.Overview) || '';

  // in the library – mark those in the filmography too
  const libItems = (lib && lib.Items) || [];
  const inLib = new Map(libItems.filter(i => i.ProviderIds && i.ProviderIds.Tmdb).map(i => [`${i.Type === 'Series' ? 'tv' : 'movie'}:${i.ProviderIds.Tmdb}`, i]));
  const roles = uniqBy(((credits && credits.cast) || [])
    .filter(c => !(c.genreIds || []).some(g => g === 10767 || g === 10763))            // talk shows and news
    .filter(c => !/^(self|himself|herself|themselves|narrator \(voice\))$/i.test(c.character || '')), c => `${c.mediaType}:${c.id}`)
    .map(c => inLib.has(`${c.mediaType}:${c.id}`) ? { ...c, mediaInfo: { status: 5 } } : c);
  const known = [...roles].filter(c => c.posterPath).sort((a, b) => (b.voteCount || 0) - (a.voteCount || 0)).slice(0, 16);
  const dated = [...roles].sort((a, b) => (b.releaseDate || b.firstAirDate || '0').localeCompare(a.releaseDate || a.firstAirDate || '0'));

  $('#modalBody').innerHTML = `
    <div class="person-hero">
      <div class="person-photo">${img ? `<img src="${esc(img)}" alt="">` : `<span>${esc(initials(title))}</span>`}</div>
      <div class="person-head">
        <div class="hero-kicker">Person</div>
        <h1>${esc(title)}</h1>
        <div class="facts">${facts.map(f => `<span>${esc(f)}</span>`).join('')}</div>
        ${bio ? `<div class="bio clamp" id="pBio">${esc(bio).split(/\n+/).map(x => `<p>${x}</p>`).join('')}</div>
          <button class="link bio-more" id="pBioMore">Läs mer</button>${p && p.biographyLang === 'en' ? '<span class="muted small"> · på engelska</span>' : ''}` : ''}
      </div>
    </div>
    <div class="detail-body">
      ${libItems.length ? `<section class="dsec"><h2>I ditt bibliotek <span class="muted">${libItems.length}</span></h2><div class="row">${libItems.map(i => libCard(i)).join('')}</div></section>` : ''}
      ${known.length ? `<section class="dsec"><h2>Känd för</h2><div class="row">${known.map(seerrCard).join('')}</div></section>` : ''}
      ${dated.length ? `<section class="dsec"><h2>Alla roller <span class="muted">${dated.length}</span></h2>
        <ol class="filmography">${dated.map((c, i) => `<li ${i >= 15 ? 'hidden' : ''}><span class="fy">${esc((c.releaseDate || c.firstAirDate || '').slice(0, 4) || '–')}</span>
          <button class="link" data-tmdb="${esc(c.id)}" data-mt="${esc(c.mediaType)}">${esc(c.title || c.name)}</button>
          ${c.character ? `<span class="muted"> som ${esc(c.character)}</span>` : ''}${c.mediaType === 'tv' ? '<span class="pill">serie</span>' : ''}${c.mediaInfo ? '<span class="pill ok">finns</span>' : ''}</li>`).join('')}</ol>
        ${dated.length > 15 ? `<button class="btn" id="pAll">Visa alla ${dated.length}</button>` : ''}</section>` : ''}
      ${!libItems.length && !roles.length ? `<p class="muted">${seerrOn ? 'Hittade inget mer om den här personen.' : 'Mer information kräver Seerr.'}</p>` : ''}
    </div>`;
  const bioEl = $('#pBio'), more = $('#pBioMore');
  if (bioEl && more) {
    if (bioEl.scrollHeight <= bioEl.clientHeight + 4) more.hidden = true;
    more.addEventListener('click', () => { bioEl.classList.toggle('clamp'); more.textContent = bioEl.classList.contains('clamp') ? 'Läs mer' : 'Visa mindre'; });
  }
  $('#pAll')?.addEventListener('click', e => { $$('.filmography li[hidden]').forEach(li => { li.hidden = false; }); e.target.remove(); });
}
