// Subtitles ready the moment a download is imported – not at the next scan.
// Rularr registers a webhook ("Rularr") in Sonarr and Radarr: on every import or upgrade they call
// POST /api/hooks/arr?token=…, Rularr tells Jellyfin about the new file right away (instead of waiting for its
// library scan), waits until Jellyfin has the item, then prepares its embedded subtitles (subprep.js) and starts the
// OCR check for picture-only subtitles (subocr.js). The 10-minute scans in those modules remain as the fallback.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

module.exports = function createArrHooks({ CFG, subprep, subocr, log = console.log }) {
  const FILE = path.join(CFG.dataDir, 'hooks.json');
  let st = {};
  try { st = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
  if (!st.token) { st.token = crypto.randomBytes(24).toString('hex'); try { fs.writeFileSync(FILE, JSON.stringify(st), { mode: 0o600 }); } catch {} }
  const status = { registered: {}, lastEvent: null, handled: 0, error: null };

  const arrs = () => [
    CFG.sonarr && CFG.sonarrKey && { name: 'sonarr', url: CFG.sonarr.replace(/\/+$/, ''), key: CFG.sonarrKey },
    CFG.radarr && CFG.radarrKey && { name: 'radarr', url: CFG.radarr.replace(/\/+$/, ''), key: CFG.radarrKey },
  ].filter(Boolean);
  const hookUrl = () => `${(process.env.RULARR_HOOK_URL || CFG.publicUrl).replace(/\/+$/, '')}/api/hooks/arr?token=${st.token}`;
  const arr = async (a, p, opts = {}) => {
    const r = await fetch(a.url + '/api/v3' + p, { ...opts, headers: { 'X-Api-Key': a.key, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30000) });
    const t = await r.text();
    if (!r.ok) throw new Error(`${a.name} ${r.status}: ${t.slice(0, 160)}`);
    return t ? JSON.parse(t) : null;
  };

  /** the "Rularr" webhook in Sonarr and Radarr: created once, its address kept current (Rularr's address can change) */
  async function register() {
    for (const a of arrs()) {
      try {
        const want = hookUrl();
        const list = await arr(a, '/notification');
        const mine = list.find(n => n.name === 'Rularr' && n.implementation === 'Webhook');
        const urlOf = n => (n.fields || []).find(f => f.name === 'url')?.value;
        if (mine && urlOf(mine) === want && mine.onDownload && mine.onUpgrade) { status.registered[a.name] = 'ok'; continue; }
        const base = mine || (await arr(a, '/notification/schema')).find(n => n.implementation === 'Webhook');
        const body = { ...base, name: 'Rularr', onDownload: true, onUpgrade: true, onImportComplete: true,
          fields: (base.fields || []).map(f => f.name === 'url' ? { ...f, value: want } : f.name === 'method' ? { ...f, value: 1 } : f) };
        if (mine) await arr(a, `/notification/${mine.id}?forceSave=true`, { method: 'PUT', body: JSON.stringify(body) });
        else { delete body.id; await arr(a, '/notification?forceSave=true', { method: 'POST', body: JSON.stringify(body) }); }
        status.registered[a.name] = mine ? 'updated' : 'created';
        log(`import webhook ${mine ? 'updated' : 'added'} in ${a.name}`);
      } catch (e) { status.registered[a.name] = 'error: ' + e.message; }
    }
  }

  const jf = async (p, opts = {}) => {
    const r = await fetch(CFG.jellyfin + p, { ...opts, headers: { Authorization: `MediaBrowser Token="${CFG.jellyfinKey}"`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`Jellyfin ${r.status}`);
    const t = await r.text();
    return t ? JSON.parse(t) : null;
  };
  // Sonarr/Radarr and Jellyfin may mount the library differently (/data/media/… here, /media/… there): the part
  // after "/media/" is the same, so compare that, and offer Jellyfin both spellings of the path
  const tail = p => { const i = (p || '').indexOf('/media/'); return i >= 0 ? p.slice(i + 7) : p || ''; };
  const jfPaths = p => [...new Set([p, '/media/' + tail(p), '/data/media/' + tail(p)])];

  /** the Jellyfin item for an imported file: by provider id and episode number, then checked against the path */
  async function findItem(ev, file) {
    const users = await jf('/Users');
    const uid = (users.find(u => u.Policy?.IsAdministrator) || users[0]).Id;
    const want = tail(file);
    const pathOf = it => ((it.MediaSources || [])[0] || {}).Path || it.Path || '';
    if (ev.movie) {
      const ids = [ev.movie.tmdbId && `Tmdb.${ev.movie.tmdbId}`, ev.movie.imdbId && `Imdb.${ev.movie.imdbId}`].filter(Boolean);
      for (const id of ids) {
        const r = await jf(`/Items?userId=${uid}&Recursive=true&IncludeItemTypes=Movie&AnyProviderIdEquals=${id}&Fields=MediaSources,Path`);
        const hit = r.Items.find(it => tail(pathOf(it)) === want);
        if (hit) return hit.Id;
      }
      return null;
    }
    const s = ev.series || {};
    const ids = [s.tvdbId && `Tvdb.${s.tvdbId}`, s.tmdbId && `Tmdb.${s.tmdbId}`, s.imdbId && `Imdb.${s.imdbId}`].filter(Boolean);
    for (const id of ids) {
      const r = await jf(`/Items?userId=${uid}&Recursive=true&IncludeItemTypes=Series&AnyProviderIdEquals=${id}`);
      for (const series of r.Items) {
        const eps = await jf(`/Shows/${series.Id}/Episodes?userId=${uid}&Fields=MediaSources,Path`);
        const hit = eps.Items.find(it => tail(pathOf(it)) === want);
        if (hit) return hit.Id;
      }
    }
    return null;
  }

  async function handle(ev) {
    status.lastEvent = { type: ev.eventType, at: Date.now(), title: ev.movie?.title || ev.series?.title || '' };
    if (ev.eventType === 'Test') return;
    if (!['Download', 'ImportComplete'].includes(ev.eventType)) return;
    // the imported files (Sonarr sends one per episode file, several for a season pack)
    const files = [];
    if (ev.movieFile) files.push(ev.movieFile.path || path.posix.join(ev.movie?.folderPath || '', ev.movieFile.relativePath || ''));
    for (const f of [ev.episodeFile, ...(ev.episodeFiles || [])].filter(Boolean)) files.push(f.path || path.posix.join(ev.series?.path || '', f.relativePath || ''));
    const unique = [...new Set(files.filter(Boolean))];
    if (!unique.length) return;
    // Jellyfin: look at these files now
    await jf('/Library/Media/Updated', { method: 'POST', body: JSON.stringify({ Updates: unique.flatMap(jfPaths).map(p => ({ Path: p, UpdateType: 'Created' })) }) }).catch(() => {});
    for (const file of unique) {
      let id = null;
      for (let i = 0; i < 30 && !id; i++) {           // up to 5 minutes for Jellyfin to add it
        await new Promise(r => setTimeout(r, 10000));
        id = await findItem(ev, file).catch(() => null);
      }
      if (!id) { log(`import: ${path.basename(file)} not in Jellyfin after 5 min – the regular scan picks it up`); continue; }
      status.handled++;
      log(`import: ${path.basename(file)} – preparing subtitles now`);
      await subprep.prioritize(id);
    }
    subocr.run();          // picture-only subtitles in the user's language → OCR (waits while someone watches)
  }

  setTimeout(register, 20e3);
  setInterval(register, 6 * 3600e3);       // the address can change; re-check now and then
  return {
    status: () => ({ ...status }),
    /** POST /api/hooks/arr?token=… from Sonarr/Radarr */
    async request(req, res, url, readBody, send) {
      const given = Buffer.from(String(url.searchParams.get('token') || '')), want = Buffer.from(st.token);
      if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return send(res, 403, { error: 'wrong token' });
      let ev = {};
      try { ev = JSON.parse((await readBody(req, 2e6)).toString() || '{}'); } catch { return send(res, 400, { error: 'bad json' }); }
      send(res, 200, { ok: true });          // answer at once; the work happens afterwards
      handle(ev).catch(e => { status.error = e.message; log('import hook: ' + e.message); });
    },
  };
};
