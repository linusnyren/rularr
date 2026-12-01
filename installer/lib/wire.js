// Wires the services together after the first start, so the stack works right away:
// Jellyfin (initial setup, admin, libraries) · Radarr/Sonarr (folders, qBittorrent) ·
// Prowlarr (sync to Radarr/Sonarr, FlareSolverr) · Bazarr (Radarr/Sonarr, subtitle languages) ·
// Seerr (Jellyfin, bibliotek, Radarr, Sonarr).
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const JF_AUTH = 'MediaBrowser Client="Rularr Installer", Device="Rularr Installer", DeviceId="rularr-installer", Version="1.0"';

async function http(url, { method = 'GET', headers = {}, body, form, timeout = 20000 } = {}) {
  const h = { Accept: 'application/json', ...headers };
  let data = body;
  if (form) { h['Content-Type'] = 'application/x-www-form-urlencoded'; data = new URLSearchParams(form); }
  else if (body !== undefined && typeof body !== 'string') { h['Content-Type'] = 'application/json'; data = JSON.stringify(body); }
  const r = await fetch(url, { method, headers: h, body: data, signal: AbortSignal.timeout(timeout) });
  const text = await r.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch {}
  if (!r.ok) throw Object.assign(new Error(`${method} ${url.replace(/apikey=[^&]+/i, 'apikey=***')} → ${r.status} ${text.slice(0, 200)}`), { status: r.status, json });
  return { json, text, headers: r.headers };
}

async function waitFor(url, log, name, { timeout = 300000, ok = r => r.status < 500 } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(5000) }); if (await ok(r)) return true; } catch {}
    await sleep(3000);
  }
  log('warn', `${name} svarade inte inom ${Math.round(timeout / 1000)} s`);
  return false;
}

async function waitForFile(read, re, timeout = 180000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const m = read().match(re); if (m) return m[1]; } catch {}
    await sleep(2000);
  }
  return null;
}

// Public indexers with movies and series that the installer adds (if they respond).
const PUBLIC_INDEXERS = ['The Pirate Bay', 'YTS', 'EZTV', '1337x', 'LimeTorrents', 'TorrentDownload', 'Torrent Downloads', 'kickasstorrents.to', 'Uindex', 'TorrentProject2', 'Nyaa.si', 'Internet Archive'];
const CLOUDFLARE = new Set(['1337x']);   // needs FlareSolverr

module.exports = async function wire(a, ctx, log) {
  const { dir, qbHost, on, base } = ctx;
  const g = ctx.g || {};
  const readConfig = ctx.readConfig || ((id, rel) => fs.readFileSync(path.join(dir, 'config', id, rel), 'utf8')); // base(id) → http://<host>:<port>
  const user = a.username, pass = a.password, qbPass = a.qbitPassword || a.password;
  // language and country for metadata, libraries and subtitles – follows the user's language
  const sv = a.lang !== 'en';
  const region = String(a.region || (sv ? 'SE' : 'US')).toUpperCase();
  const metaLang = sv ? 'sv' : 'en';
  const result = { done: [], manual: [] };
  // each step gets three attempts – services that just started sometimes answer incompletely
  const step = async (title, fn) => {
    log('step', title);
    for (let attempt = 1; attempt <= 3; attempt++) {
      try { await fn(); result.done.push(title); log('ok', title); return; }
      catch (e) {
        if (attempt === 3) { result.manual.push(title); log('warn', `${title}: ${e.message.slice(0, 300)}`); }
        else { log('cmd', `${title}: försök ${attempt} misslyckades (${e.message.slice(0, 120)}) – försöker igen`); await sleep(10000); }
      }
    }
  };

  // ---------- Jellyfin ----------
  let jfToken = null, jfKey = null;
  await step('Jellyfin: grundinställning, administratör och bibliotek', async () => {
    const J = base('jellyfin');
    // while starting up Jellyfin answers with an HTML page – wait for real JSON
    await waitFor(J + '/System/Info/Public', log, 'Jellyfin', { ok: async r => r.ok && !!(await r.json().catch(() => ({}))).Id });
    await sleep(3000);
    const pub = (await http(J + '/System/Info/Public')).json;
    if (!pub.StartupWizardCompleted) {
      const H = { Authorization: JF_AUTH };
      await http(J + '/Startup/Configuration', { method: 'POST', headers: H, body: { UICulture: sv ? 'sv' : 'en-US', MetadataCountryCode: region, PreferredMetadataLanguage: metaLang } });
      await http(J + '/Startup/User', { headers: H });
      await http(J + '/Startup/User', { method: 'POST', headers: H, body: { Name: user, Password: pass } });
      await http(J + '/Startup/RemoteAccess', { method: 'POST', headers: H, body: { EnableRemoteAccess: true, EnableAutomaticPortMapping: false } });
      await http(J + '/Startup/Complete', { method: 'POST', headers: H });
      await sleep(2000);
    }
    const auth = (await http(J + '/Users/AuthenticateByName', { method: 'POST', headers: { Authorization: JF_AUTH }, body: { Username: user, Pw: pass } })).json;
    jfToken = auth.AccessToken;
    const H = { Authorization: `${JF_AUTH}, Token="${jfToken}"` };
    const existing = (await http(J + '/Library/VirtualFolders', { headers: H })).json.map(f => f.Name);
    for (const [name, type, p] of [[sv ? 'Filmer' : 'Movies', 'movies', '/data/media/movies'], [sv ? 'Serier' : 'Shows', 'tvshows', '/data/media/tv']]) {
      if (existing.includes(name)) continue;
      await http(`${J}/Library/VirtualFolders?${new URLSearchParams({ name, collectionType: type, paths: p, refreshLibrary: 'true' })}`, {
        method: 'POST', headers: H, body: { LibraryOptions: { PreferredMetadataLanguage: metaLang, MetadataCountryCode: region, EnableRealtimeMonitor: true, PathInfos: [{ Path: p }] } },
      });
    }
    // API key for Radarr/Sonarr so they can ask Jellyfin to refresh the library after an import
    const findKey = async () => ((await http(J + '/Auth/Keys', { headers: H })).json?.Items || []).find(k => k.AppName === 'Radarr och Sonarr');
    if (!(await findKey())) await http(`${J}/Auth/Keys?app=${encodeURIComponent('Radarr och Sonarr')}`, { method: 'POST', headers: H });
    jfKey = (await findKey())?.AccessToken || null;
  });

  // ---------- API-nycklar ----------
  const keys = {};
  for (const id of ['radarr', 'sonarr', 'prowlarr']) {
    if (!on(id)) continue;
    keys[id] = await waitForFile(() => readConfig(id, 'config.xml'), /<ApiKey>([^<]+)<\/ApiKey>/);
    if (!keys[id]) log('warn', `${id}: hittade ingen API-nyckel`);
  }
  if (on('bazarr')) keys.bazarr = await waitForFile(() => readConfig('bazarr', 'config/config.yaml'), /^\s*apikey:\s*['"]?([^'"\s]+)/m);

  // Deluge: sign in, connect the web UI to the daemon, the Label plugin (Radarr/Sonarr sort downloads by label),
  // downloads in /data/torrents (hardlinks to the library) and the fixed torrent port
  const useDeluge = !!g.useDeluge;
  if (useDeluge) {
    await step('Deluge: inloggning, etiketter och nedladdningsmapp', async () => {
      const J = base('deluge') + '/json';
      await waitFor(J, log, 'Deluge', { ok: r => r.status < 500 });
      let cookie = '';
      const rpc = async (method, params = []) => {
        const r = await fetch(J, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ method, params, id: 1 }) });
        const c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0];
        const j = await r.json(); if (j.error) throw new Error(`Deluge ${method}: ${j.error.message}`); return j.result;
      };
      if (!(await rpc('auth.login', [qbPass]))) throw new Error('Deluge nekade lösenordet');
      for (let i = 0; i < 30 && !(await rpc('web.connected')); i++) {
        const hosts = await rpc('web.get_hosts');
        if (hosts && hosts[0]) await rpc('web.connect', [hosts[0][0]]).catch(() => {});
        await new Promise(r => setTimeout(r, 1000));
      }
      await rpc('core.enable_plugin', ['Label']).catch(() => {});
      await rpc('core.set_config', [{ download_location: '/data/torrents', move_completed: false, random_port: false, listen_ports: [g.torrentPort, g.torrentPort] }]);
    });
  }

  // qBittorrent's web UI starts a while after the container (403 = up but needs sign-in)
  if (on('qbittorrent') && !useDeluge) await waitFor(`${base('qbittorrent')}/api/v2/app/version`, log, 'qBittorrent', { ok: r => r.status === 403 || r.ok });

  // ---------- Radarr / Sonarr ----------
  for (const [id, root, cat] of [['radarr', '/data/media/movies', 'movieCategory'], ['sonarr', '/data/media/tv', 'tvCategory']]) {
    if (!on(id) || !keys[id]) continue;
    await step(`${id === 'radarr' ? 'Radarr' : 'Sonarr'}: mediamapp, ${useDeluge ? 'Deluge' : 'qBittorrent'} och Jellyfin`, async () => {
      const B = base(id) + '/api/v3';
      const H = { 'X-Api-Key': keys[id] };
      await waitFor(B + '/system/status?apikey=' + keys[id], log, id, { ok: r => r.ok });
      const roots = (await http(B + '/rootfolder', { headers: H })).json;
      if (!roots.some(r => r.path === root)) await http(B + '/rootfolder', { method: 'POST', headers: H, body: { path: root } });
      if (useDeluge) {
        const clients = (await http(B + '/downloadclient', { headers: H })).json;
        if (!clients.some(c => c.implementation === 'Deluge')) {
          const schema = (await http(B + '/downloadclient/schema', { headers: H })).json.find(s => s.implementation === 'Deluge');
          const set = { host: g.delugeHost, port: 8112, password: qbPass, [cat]: id };
          schema.fields.forEach(f => { if (f.name in set) f.value = set[f.name]; });
          await http(B + '/downloadclient?forceSave=true', { method: 'POST', headers: H, body: { ...schema, name: 'Deluge', enable: true, priority: 1, removeCompletedDownloads: true, removeFailedDownloads: true } });
        }
      } else if (on('qbittorrent')) {
        const clients = (await http(B + '/downloadclient', { headers: H })).json;
        if (!clients.some(c => c.implementation === 'QBittorrent')) {
          const schema = (await http(B + '/downloadclient/schema', { headers: H })).json.find(s => s.implementation === 'QBittorrent');
          const set = { host: qbHost, port: 8080, username: user, password: qbPass, [cat]: id };
          schema.fields.forEach(f => { if (f.name in set) f.value = set[f.name]; });
          await http(B + '/downloadclient?forceSave=true', { method: 'POST', headers: H, body: { ...schema, name: 'qBittorrent', enable: true, priority: 1, removeCompletedDownloads: true, removeFailedDownloads: true } });
        }
      }
      // Jellyfin refreshes the library as soon as something is imported, upgraded or removed
      // (on Windows drives Jellyfin doesn't notice new files by itself)
      if (jfKey) {
        const notes = (await http(B + '/notification', { headers: H })).json;
        if (!notes.some(n => n.implementation === 'MediaBrowser')) {
          const schema = (await http(B + '/notification/schema', { headers: H })).json.find(s => s.implementation === 'MediaBrowser');
          const set = { host: 'jellyfin', port: 8096, useSsl: false, apiKey: jfKey, notify: false, updateLibrary: true };
          schema.fields.forEach(f => { if (f.name in set) f.value = set[f.name]; });
          const triggers = {};
          for (const k of Object.keys(schema)) {
            const m = k.match(/^supportsOn(.+)$/);
            if (m && schema[k] && /^(Download|Upgrade|Rename|MovieDelete|MovieFileDelete|MovieFileDeleteForUpgrade|SeriesDelete|EpisodeFileDelete|EpisodeFileDeleteForUpgrade|ImportComplete)$/.test(m[1])) triggers['on' + m[1]] = true;
          }
          await http(B + '/notification?forceSave=true', { method: 'POST', headers: H, body: { ...schema, name: 'Jellyfin', ...triggers } });
        }
      }
    });
  }

  // ---------- Prowlarr ----------
  if (on('prowlarr') && keys.prowlarr) {
    await step('Prowlarr: synka indexerare till Radarr och Sonarr', async () => {
      const B = base('prowlarr') + '/api/v1';
      const H = { 'X-Api-Key': keys.prowlarr };
      await waitFor(B + '/system/status?apikey=' + keys.prowlarr, log, 'Prowlarr', { ok: r => r.ok });
      const apps = (await http(B + '/applications', { headers: H })).json;
      const schema = (await http(B + '/applications/schema', { headers: H })).json;
      for (const [id, impl, port] of [['radarr', 'Radarr', 7878], ['sonarr', 'Sonarr', 8989]]) {
        if (!on(id) || !keys[id] || apps.some(x => x.implementation === impl)) continue;
        const s = JSON.parse(JSON.stringify(schema.find(x => x.implementation === impl)));
        const set = { prowlarrUrl: 'http://prowlarr:9696', baseUrl: `http://${id}:${port}`, apiKey: keys[id] };
        s.fields.forEach(f => { if (f.name in set) f.value = set[f.name]; });
        await http(B + '/applications?forceSave=true', { method: 'POST', headers: H, body: { ...s, name: impl, syncLevel: 'fullSync' } });
      }
      if (on('flaresolverr')) {
        const proxies = (await http(B + '/indexerProxy', { headers: H })).json;
        if (!proxies.some(p => p.implementation === 'FlareSolverr')) {
          const tags = (await http(B + '/tag', { headers: H })).json;
          const tag = tags.find(t => t.label === 'flaresolverr') || (await http(B + '/tag', { method: 'POST', headers: H, body: { label: 'flaresolverr' } })).json;
          const s = (await http(B + '/indexerProxy/schema', { headers: H })).json.find(x => x.implementation === 'FlareSolverr');
          s.fields.forEach(f => { if (f.name === 'host') f.value = 'http://flaresolverr:8191/'; });
          await http(B + '/indexerProxy?forceSave=true', { method: 'POST', headers: H, body: { ...s, name: 'FlareSolverr', tags: [tag.id] } });
        }
      }
    });
  }

  // ---------- Prowlarr: indexers ----------
  // Public indexers for movies and series – each is tested, only those that respond are added.
  // Private ones (e.g. TorrentLeech) with the user's details; if the login fails they're saved anyway
  // (disabled) so fixing the details in Prowlarr is enough.
  const idx = a.indexers || {};
  if (on('prowlarr') && keys.prowlarr && (idx.public || (idx.private || []).length)) {
    await step('Prowlarr: sökkällor', async () => {
      const B = base('prowlarr') + '/api/v1';
      const H = { 'X-Api-Key': keys.prowlarr };
      const schema = (await http(B + '/indexer/schema', { headers: H, timeout: 60000 })).json;
      const existing = new Set((await http(B + '/indexer', { headers: H })).json.map(i => i.name));
      const profile = ((await http(B + '/appprofile', { headers: H })).json[0] || {}).id || 1;
      const fsTag = on('flaresolverr') ? ((await http(B + '/tag', { headers: H })).json.find(t => t.label === 'flaresolverr') || {}).id : null;
      // priority (Prowlarr 1–50, lower wins): private indexers first, then the public ones
      const build = (def, values = {}, priority = 25) => {
        const s = JSON.parse(JSON.stringify(def));
        for (const f of s.fields) {
          if (f.name in values) f.value = values[f.name];
          else if (f.name === 'baseUrl' && f.value == null && f.selectOptions && f.selectOptions[0]) f.value = f.selectOptions[0].value;
        }
        return { ...s, name: def.name, enable: true, appProfileId: profile, priority, tags: fsTag != null && CLOUDFLARE.has(def.name) ? [fsTag] : [] };
      };
      const added = [], skipped = [];
      if (idx.public) {
        // tested in parallel – an indexer that doesn't respond shouldn't make the rest wait
        await Promise.all(PUBLIC_INDEXERS.map(async name => {
          const def = schema.find(s => s.name === name);
          if (!def || existing.has(name)) return;
          if (CLOUDFLARE.has(name) && fsTag == null) { skipped.push(name + ' (kräver FlareSolverr)'); return; }
          try { await http(B + '/indexer', { method: 'POST', headers: H, body: build(def), timeout: 60000 }); added.push(name); }
          catch { skipped.push(name); }
        }));
      }
      for (const [n, p] of (idx.private || []).entries()) {
        const def = schema.find(s => s.name.toLowerCase() === String(p.name).toLowerCase());
        if (!def) { result.manual.push(`Prowlarr: hittade ingen sökkälla som heter ${p.name}`); continue; }
        if (existing.has(def.name)) continue;
        try { await http(B + '/indexer', { method: 'POST', headers: H, body: build(def, p.fields, 5 + n), timeout: 90000 }); added.push(def.name); }
        catch (e) {
          const raw = (e.json && Array.isArray(e.json) && e.json[0] && e.json[0].errorMessage) || e.message.slice(0, 160);
          const msg = raw.split(/Error:\s*/).filter(Boolean).pop().trim() || raw;   // "… Error: Error: Invalid Username/password" → the important part
          try { await http(B + '/indexer?forceSave=true', { method: 'POST', headers: H, body: { ...build(def, p.fields, 5 + n), enable: false }, timeout: 30000 }); } catch {}
          result.manual.push(`${def.name}: ${msg} – rätta uppgifterna i Prowlarr (sökkällan är sparad men avstängd)`);
        }
      }
      if (added.length) log('cmd', 'Sökkällor tillagda: ' + added.join(', '));
      if (skipped.length) log('cmd', 'Svarade inte just nu (hoppades över): ' + skipped.join(', '));
      // sync to Radarr/Sonarr right away instead of waiting for Prowlarr's schedule
      try { await http(B + '/command', { method: 'POST', headers: H, body: { name: 'ApplicationIndexerSync' } }); } catch {}
    });
  }

  // ---------- Bazarr ----------
  if (on('bazarr') && keys.bazarr) {
    await step(sv ? 'Bazarr: koppla Radarr/Sonarr, svenska och engelska undertexter' : 'Bazarr: koppla Radarr/Sonarr, engelska undertexter', async () => {
      const B = base('bazarr') + '/api';
      const H = { 'X-API-KEY': keys.bazarr };
      await waitFor(B + '/system/status', log, 'Bazarr', { ok: r => r.status !== 502 && r.status !== 503 });
      const form = new URLSearchParams();
      const add = (k, v) => form.append(k, String(v));
      if (on('radarr') && keys.radarr) { add('settings-general-use_radarr', 'true'); add('settings-radarr-ip', 'radarr'); add('settings-radarr-port', 7878); add('settings-radarr-apikey', keys.radarr); add('settings-radarr-base_url', '/'); }
      if (on('sonarr') && keys.sonarr) { add('settings-general-use_sonarr', 'true'); add('settings-sonarr-ip', 'sonarr'); add('settings-sonarr-port', 8989); add('settings-sonarr-apikey', keys.sonarr); add('settings-sonarr-base_url', '/'); }
      // Swedish users: Swedish and English subtitles; others: English
      const subLangs = sv ? ['sv', 'en'] : ['en'];
      subLangs.forEach(l => add('languages-enabled', l));
      add('languages-profiles', JSON.stringify([{ profileId: 1, name: sv ? 'Svenska' : 'English', cutoff: null, originalFormat: false, mustContain: [], mustNotContain: [], tag: null,
        items: subLangs.map((language, i) => ({ id: i + 1, language, audio_exclude: 'False', audio_only_include: 'False', hi: 'False', forced: 'False' })) }]));
      for (const t of ['serie', 'movie']) { add(`settings-general-${t}_default_enabled`, 'true'); add(`settings-general-${t}_default_profile`, 1); }
      for (const p of ['opensubtitlescom', 'subtitlecat', 'yifysubtitles']) add('settings-general-enabled_providers', p);
      add('settings-general-ignore_pgs_subs', 'true');
      await http(B + '/system/settings', { method: 'POST', headers: H, form, timeout: 30000 });
    });
  }

  // ---------- Seerr ----------
  if (on('seerr') && jfToken) {
    await step('Seerr: koppla Jellyfin, bibliotek, Radarr och Sonarr', async () => {
      const S = base('seerr') + '/api/v1';
      await waitFor(S + '/status', log, 'Seerr', { ok: r => r.ok });
      const pub = (await http(S + '/settings/public')).json;
      let login;
      try {
        login = await http(S + '/auth/jellyfin', { method: 'POST', body: { username: user, password: pass, hostname: 'jellyfin', port: 8096, useSsl: false, urlBase: '', email: `${user}@rularr.local`, serverType: 2 } });
      } catch (e) {
        if (!/already configured/i.test(e.message)) throw e;
        login = await http(S + '/auth/jellyfin', { method: 'POST', body: { username: user, password: pass } }); // already connected – just sign in
      }
      const H = { Cookie: (login.headers.get('set-cookie') || '').split(';')[0] };
      const libs = (await http(S + '/settings/jellyfin/library/sync', { method: 'POST', headers: H })).json || [];
      for (const l of libs) if (!l.enabled) await http(`${S}/settings/jellyfin/library/${encodeURIComponent(l.id)}`, { method: 'PUT', headers: H, body: { enabled: true } });
      for (const [id, port, dirp] of [['radarr', 7878, '/data/media/movies'], ['sonarr', 8989, '/data/media/tv']]) {
        if (!on(id) || !keys[id]) continue;
        const existing = (await http(`${S}/settings/${id}`, { headers: H })).json || [];
        if (existing.length) continue;
        const profiles = (await http(`${base(id)}/api/v3/qualityprofile`, { headers: { 'X-Api-Key': keys[id] } })).json;
        const prof = profiles.find(p => /1080/.test(p.name)) || profiles[0];
        const body = { name: id === 'radarr' ? 'Radarr' : 'Sonarr', hostname: id, port, apiKey: keys[id], useSsl: false, baseUrl: '', activeProfileId: prof.id, activeProfileName: prof.name, activeDirectory: dirp, is4k: false, isDefault: true, externalUrl: '', syncEnabled: false, preventSearch: false, tagRequests: false, tags: [] };
        if (id === 'radarr') body.minimumAvailability = 'released';
        else Object.assign(body, { activeAnimeProfileId: prof.id, activeAnimeProfileName: prof.name, activeAnimeDirectory: dirp, seriesType: 'standard', animeSeriesType: 'anime', enableSeasonFolders: true, activeLanguageProfileId: 1 });
        await http(`${S}/settings/${id}`, { method: 'POST', headers: H, body });
      }
      if (!pub.initialized) await http(S + '/settings/initialize', { method: 'POST', headers: H });
    });
  }
  // ---------- friends' libraries (invite codes) ----------
  if ((a.friends || []).length && ctx.rularrUrl) {
    await step('Rularr: vänners bibliotek', async () => {
      const R = ctx.rularrUrl;
      await waitFor(R + '/api/health', log, 'Rularr', { ok: r => r.ok });
      const r = await fetch(R + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: user, password: pass }) });
      if (!r.ok) throw new Error(`inloggning i Rularr: ${r.status}`);
      const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
      for (const code of a.friends) {
        const j = await fetch(R + '/api/fed/admin/join', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ code }) });
        const body = await j.json().catch(() => ({}));
        if (j.ok) log('cmd', `Ansluten till ${body.name}: ${(body.remote && body.remote.libraries || []).map(l => l.Name).join(', ')}`);
        else result.manual.push(`Vänners bibliotek: ${body.error || j.status} – försök igen under ⚙︎ → Delning`);
      }
    });
  }

  return result;
};
module.exports.PUBLIC_INDEXERS = PUBLIC_INDEXERS;
