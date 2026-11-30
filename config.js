// Rularr – inställningar.
// Ordning (högst först): /data/config.json (ändras i webbgränssnittet) → miljövariabler →
// automatiskt upptäckt (om arr-tjänsternas konfigmappar är monterade i /arr-config) → standardvärden.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Tjänster Rularr kan prata med. `fields` beskriver vad som går att ställa in.
const SERVICES = {
  jellyfin: { name: 'Jellyfin', required: true, fields: { url: 'JELLYFIN_URL', apiKey: 'JELLYFIN_API_KEY' }, defaults: { url: 'http://jellyfin:8096' } },
  seerr: { name: 'Seerr', fields: { url: 'SEERR_URL', apiKey: 'SEERR_API_KEY' }, defaults: { url: 'http://seerr:5055' } },
  qbittorrent: { name: 'qBittorrent', fields: { url: 'QBIT_URL', username: 'QBIT_USER', password: 'QBIT_PASS' }, defaults: { url: 'http://qbittorrent:8080' } },
  radarr: { name: 'Radarr', fields: { url: 'RADARR_URL', apiKey: 'RADARR_API_KEY' }, defaults: { url: 'http://radarr:7878' } },
  sonarr: { name: 'Sonarr', fields: { url: 'SONARR_URL', apiKey: 'SONARR_API_KEY' }, defaults: { url: 'http://sonarr:8989' } },
  prowlarr: { name: 'Prowlarr', fields: { url: 'PROWLARR_URL', apiKey: 'PROWLARR_API_KEY' }, defaults: { url: 'http://prowlarr:9696' } },
  bazarr: { name: 'Bazarr', fields: { url: 'BAZARR_URL', apiKey: 'BAZARR_API_KEY' }, defaults: { url: 'http://bazarr:6767' } },
  homeassistant: { name: 'Home Assistant', fields: { url: 'HA_URL', token: 'HA_TOKEN' }, defaults: { url: '' } },
};
const SECRET = new Set(['apiKey', 'password', 'token']);
// allmänna inställningar för Rularr själv
const GENERAL = {
  lanUrl: { env: 'PUBLIC_URL', def: '', label: 'Rularrs adress i hemnätet (för casting till tv)' },
  publicHost: { env: 'PUBLIC_HOST', def: '', label: 'Publikt domännamn (för https och omdirigering)' },
  streamLog: { env: 'STREAM_LOG', def: true, type: 'bool', label: 'Felsökningslogg för uppspelning' },
  defaultQuality: { env: 'DEFAULT_QUALITY', def: 'auto', label: 'Standardkvalitet (auto, orig, 1080-20, 1080-12, 720-6)' },
  imdbRatings: { env: 'IMDB_RATINGS', def: true, type: 'bool', label: 'Visa IMDb-betyg (hämtar IMDb:s fria betygsfil, ca 7 MB per dygn)' },
  loginShowcase: { env: 'LOGIN_SHOWCASE', def: 'lan', label: 'Visa biblioteket på inloggningssidan (lan = bara hemnätet, alltid, av)' },
};

module.exports = function createConfig({ dataDir, arrConfigDir = process.env.ARR_CONFIG_DIR || '/arr-config' }) {
  const FILE = path.join(dataDir, 'config.json');
  let stored = {};
  try { stored = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* första start */ }

  // ---- automatisk upptäckt från monterade konfigmappar (valfritt) ----
  function discover() {
    const out = {};
    const read = f => { try { return fs.readFileSync(path.join(arrConfigDir, f), 'utf8'); } catch { return null; } };
    for (const [svc, file] of [['radarr', 'radarr/config.xml'], ['sonarr', 'sonarr/config.xml'], ['prowlarr', 'prowlarr/config.xml']]) {
      const x = read(file);
      const key = x && (x.match(/<ApiKey>([^<]+)<\/ApiKey>/) || [])[1];
      if (key) out[svc] = { apiKey: key };
    }
    const bz = read('bazarr/config/config.yaml');
    const bk = bz && (bz.match(/^\s*apikey:\s*['"]?([^'"\s]+)/m) || [])[1];
    if (bk) out.bazarr = { apiKey: bk };
    for (const f of ['seerr/settings.json', 'jellyseerr/settings.json', 'overseerr/settings.json']) {
      const s = read(f);
      if (!s) continue;
      try {
        const j = JSON.parse(s);
        if (j.main && j.main.apiKey) out.seerr = { apiKey: j.main.apiKey };
        if (j.jellyfin && j.jellyfin.apiKey) out.jellyfin = { apiKey: j.jellyfin.apiKey };
      } catch {}
      break;
    }
    return out;
  }
  let discovered = discover();

  function envVal(name) { const v = process.env[name]; return v === undefined || v === '' ? undefined : v; }

  function effective() {
    const svc = {};
    for (const [id, def] of Object.entries(SERVICES)) {
      svc[id] = {};
      for (const [field, envName] of Object.entries(def.fields)) {
        const v = stored.services?.[id]?.[field] ?? envVal(envName) ?? discovered[id]?.[field] ?? def.defaults[field] ?? '';
        svc[id][field] = typeof v === 'string' ? (field === 'url' ? v.replace(/\/+$/, '') : v) : v;
      }
      // påslagen om den uttryckligen slagits på, annars när det finns nyckel/inloggning
      svc[id].enabled = stored.services?.[id]?.enabled ?? (id === 'jellyfin' || !!(svc[id].apiKey || svc[id].password || svc[id].token));
    }
    const general = {};
    for (const [k, g] of Object.entries(GENERAL)) {
      let v = stored.general?.[k] ?? envVal(g.env) ?? g.def;
      if (g.type === 'bool' && typeof v === 'string') v = !/^(0|false|no|nej)$/i.test(v);
      general[k] = v;
    }
    return { services: svc, general, setupDone: !!(stored.setupDone || envVal('JELLYFIN_URL')) };
  }

  function source(id, field) {
    if (stored.services?.[id]?.[field] !== undefined && stored.services[id][field] !== '') return 'rularr';
    if (envVal(SERVICES[id].fields[field])) return 'miljövariabel';
    if (discovered[id]?.[field]) return 'automatiskt';
    return SERVICES[id].defaults[field] ? 'standard' : '';
  }

  // vy för administrationen – hemligheter visas aldrig, bara om de är satta och varifrån
  function adminView() {
    const e = effective();
    const services = {};
    for (const [id, def] of Object.entries(SERVICES)) {
      services[id] = { name: def.name, required: !!def.required, enabled: e.services[id].enabled, fields: {} };
      for (const field of Object.keys(def.fields)) {
        const val = e.services[id][field];
        services[id].fields[field] = SECRET.has(field)
          ? { secret: true, set: !!val, source: source(id, field) }
          : { value: val, source: source(id, field) };
      }
    }
    const general = {};
    for (const [k, g] of Object.entries(GENERAL)) general[k] = { value: e.general[k], label: g.label, type: g.type || 'text' };
    return { services, general, arrConfigMounted: fs.existsSync(arrConfigDir) };
  }

  function save(patch) {
    const next = JSON.parse(JSON.stringify(stored));
    if (patch.services) {
      next.services = next.services || {};
      for (const [id, fields] of Object.entries(patch.services)) {
        if (!SERVICES[id]) continue;
        next.services[id] = next.services[id] || {};
        for (const [f, v] of Object.entries(fields)) {
          if (f === 'enabled') { next.services[id].enabled = !!v; continue; }
          if (!(f in SERVICES[id].fields)) continue;
          if (SECRET.has(f) && (v === undefined || v === null || v === '••••••')) continue; // oförändrad hemlighet
          if (v === '') delete next.services[id][f]; else next.services[id][f] = String(v).trim();
        }
      }
    }
    if (patch.general) {
      next.general = next.general || {};
      for (const [k, v] of Object.entries(patch.general)) if (GENERAL[k]) next.general[k] = v;
    }
    if (patch.setupDone) next.setupDone = true;
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
    stored = next;
    discovered = discover();
    return effective();
  }

  return { SERVICES, effective, adminView, save, rediscover: () => { discovered = discover(); } };
};
