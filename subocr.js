// Turns image subtitles into text subtitles, automatically.
// Blu-ray remuxes carry their subtitles as pictures (PGS). The Apple TV, phones and the web player can only show
// those burned into the video – a full re-encode of a 4K film, losing Dolby Vision. So when the language a user has
// chosen for subtitles (Jellyfin profile) only exists as a picture subtitle in a file, Rularr reads it with OCR
// (Tesseract, through pgsrip) and saves <video>.<lang>.srt next to the file. Jellyfin then offers it as an ordinary
// text subtitle everywhere.
// Runs in a container of its own (built once from the Dockerfile below) with the same media folder as Jellyfin;
// one file at a time and only while nobody is watching – reading the subtitle track means reading the whole file.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const SOCK = '/var/run/docker.sock';
const IMAGE = 'rularr-subocr:1';
const DOCKERFILE = `FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-swe tesseract-ocr-eng \\
    tesseract-ocr-nor tesseract-ocr-dan tesseract-ocr-fin tesseract-ocr-deu tesseract-ocr-fra tesseract-ocr-spa \\
    tesseract-ocr-nld tesseract-ocr-ita tesseract-ocr-pol tesseract-ocr-por mkvtoolnix libgl1 libglib2.0-0 \\
    && rm -rf /var/lib/apt/lists/* && pip install --no-cache-dir pgsrip==0.1.11
ENTRYPOINT ["pgsrip"]
`;
const IMAGE_SUBS = new Set(['pgssub', 'hdmv_pgs_subtitle', 'pgs']);       // what pgsrip reads (DVD/DVB subtitles not)
// Jellyfin's ISO 639-2 → the IETF code pgsrip wants (and that ends up in the file name, e.g. .sv.srt)
const LANG = { swe: 'sv', eng: 'en', nor: 'no', nob: 'no', dan: 'da', fin: 'fi', deu: 'de', ger: 'de', fra: 'fr', fre: 'fr',
  spa: 'es', nld: 'nl', dut: 'nl', ita: 'it', pol: 'pl', por: 'pt' };
const norm = l => (l || '').toLowerCase();

module.exports = function createSubOcr({ CFG, quiet = async () => true, log = console.log }) {
  const FILE = path.join(CFG.dataDir, 'subocr.json');
  let state = {};
  try { state = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
  const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(state)); } catch {} };
  const status = { enabled: true, languages: [], pending: 0, done: 0, current: null, paused: false, lastRun: null, error: null };

  // ---- Docker Engine API over the socket ----
  function docker(method, p, body, { timeout = 120000, raw = false, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const data = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
      const req = http.request({ socketPath: SOCK, path: '/v1.43' + p, method, timeout,
        headers: { 'Content-Type': 'application/json', ...headers, ...(data ? { 'Content-Length': data.length } : {}) } }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 400) return reject(new Error(`Docker ${res.statusCode}: ${(text.match(/"message":"([^"]+)"/) || [])[1] || text.slice(0, 200)}`));
          if (raw) return resolve(text);
          try { resolve(text ? JSON.parse(text) : null); } catch { resolve(text); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('Docker did not answer')));
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  }

  /** a tar archive with one file – the build context for the OCR image */
  function tar(name, content) {
    const body = Buffer.from(content);
    const h = Buffer.alloc(512);
    const put = (s, off, len) => h.write(s, off, len, 'ascii');
    put(name, 0, 100); put('0000644\0', 100, 8); put('0000000\0', 108, 8); put('0000000\0', 116, 8);
    put(body.length.toString(8).padStart(11, '0') + '\0', 124, 12);
    put(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136, 12);
    put('        ', 148, 8); put('0', 156, 1); put('ustar\0', 257, 6); put('00', 263, 2);
    let sum = 0; for (const b of h) sum += b;
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
    return Buffer.concat([h, body, pad, Buffer.alloc(1024)]);
  }

  async function ensureImage() {
    try { await docker('GET', `/images/${encodeURIComponent(IMAGE)}/json`); return; } catch {}
    log('subtitle OCR: building the OCR image (once, a few minutes)');
    const out = await docker('POST', `/build?t=${encodeURIComponent(IMAGE)}&rm=1&forcerm=1`, tar('Dockerfile', DOCKERFILE),
      { timeout: 30 * 60e3, raw: true, headers: { 'Content-Type': 'application/x-tar' } });
    if (/"error"/.test(out)) throw new Error('image build failed: ' + ((out.match(/"error":"([^"]+)"/) || [])[1] || ''));
  }

  /** Jellyfin's container: its media folders (to mount the same paths) and the user it writes files as */
  async function jellyfinContainer() {
    const list = await docker('GET', '/containers/json');
    const c = list.find(x => (x.Labels || {})['com.docker.compose.service'] === 'jellyfin') || list.find(x => /(^|\/)jellyfin$/i.test(x.Names[0]));
    if (!c) throw new Error('Jellyfin container not found');
    const info = await docker('GET', `/containers/${c.Id}/json`);
    const env = Object.fromEntries((info.Config.Env || []).map(e => e.split('=')).map(([k, ...v]) => [k, v.join('=')]));
    const user = info.Config.User && /^\d+(:\d+)?$/.test(info.Config.User) ? info.Config.User
      : env.PUID ? `${env.PUID}:${env.PGID || env.PUID}` : '1000:1000';
    return { mounts: info.Mounts.filter(m => m.Type === 'bind' || m.Type === 'volume'), user };
  }

  // ---- Jellyfin ----
  const auth = () => ({ Authorization: `MediaBrowser Client="Rularr", Device="Rularr", DeviceId="rularr-subocr", Version="2", Token="${CFG.jellyfinKey}"` });
  const jf = async (p, { method = 'GET', timeout = 60000 } = {}) => {
    const r = await fetch(CFG.jellyfin + p, { method, headers: auth(), signal: AbortSignal.timeout(timeout) });
    if (!r.ok) throw new Error(`Jellyfin ${r.status}`);
    return method === 'GET' ? r.json() : null;
  };

  /** the subtitle languages Rularr's users have chosen in Jellyfin (plus SUBOCR_LANGUAGES=swe,eng if set) */
  async function languages() {
    const users = await jf('/Users');
    const set = new Set((process.env.SUBOCR_LANGUAGES || '').split(',').map(norm).filter(Boolean));
    for (const u of users) {
      const c = u.Configuration || {};
      if (!u.Policy?.IsDisabled && c.SubtitleMode !== 'None' && c.SubtitleLanguagePreference) set.add(norm(c.SubtitleLanguagePreference));
    }
    return [...set].filter(l => LANG[l]);
  }

  /** what a file needs: the languages that exist only as a picture subtitle */
  function needs(item, langs) {
    const ms = (item.MediaSources || [])[0] || {};
    const subs = (ms.MediaStreams || item.MediaStreams || []).filter(s => s.Type === 'Subtitle');
    const key = `${item.DateModified || ''}|${ms.Size || ''}`;
    const want = langs.filter(l => {
      const ofLang = subs.filter(s => norm(s.Language) === l || LANG[norm(s.Language)] === LANG[l]);
      return ofLang.some(s => !s.IsExternal && IMAGE_SUBS.has(norm(s.Codec))) && !ofLang.some(s => !IMAGE_SUBS.has(norm(s.Codec)) && !['dvdsub', 'dvbsub'].includes(norm(s.Codec)));
    }).filter(l => {
      const st = state[`${item.Id}:${l}`];
      // done for this exact file, or failed less than a day ago
      return !(st && st.key === key && (st.ok || Date.now() - st.at < 24 * 3600e3));
    });
    if (!want.length || !ms.Path && !item.Path) return null;
    return { id: item.Id, path: ms.Path || item.Path, langs: want, key,
             name: item.SeriesName ? `${item.SeriesName} S${item.ParentIndexNumber}E${item.IndexNumber}` : item.Name };
  }

  async function scan() {
    const langs = await languages();
    status.languages = langs;
    if (!langs.length) return [];
    const users = await jf('/Users');
    const admin = users.find(u => u.Policy?.IsAdministrator) || users[0];
    const d = await jf(`/Items?userId=${admin.Id}&IncludeItemTypes=Movie,Episode&Recursive=true&Fields=MediaSources,MediaStreams,Path,DateModified&SortBy=DateCreated&SortOrder=Descending&EnableTotalRecordCount=false`, { timeout: 180000 });
    return d.Items.map(i => needs(i, langs)).filter(Boolean);
  }

  async function ocr(t, jfc) {
    const mount = jfc.mounts.filter(m => t.path.startsWith(m.Destination.replace(/\/$/, '') + '/')).sort((a, b) => b.Destination.length - a.Destination.length)[0];
    if (!mount) throw new Error(`no Jellyfin folder for ${t.path}`);
    const bind = mount.Type === 'volume' ? `${mount.Name}:${mount.Destination}` : `${mount.Source}:${mount.Destination}`;
    const cmd = [...t.langs.flatMap(l => ['-l', LANG[l]]), '-t', 'ocr', '-t', 'tidy', t.path];
    const c = await docker('POST', '/containers/create?name=rularr-subocr', {
      Image: IMAGE, Cmd: cmd, User: jfc.user, Env: ['HOME=/tmp'], Labels: { 'rularr.job': 'subocr' },
      HostConfig: { Binds: [bind], NanoCpus: 2e9, Memory: 1.5e9 },
    });
    try {
      await docker('POST', `/containers/${c.Id}/start`);
      const res = await docker('POST', `/containers/${c.Id}/wait`, null, { timeout: 3 * 3600e3 });
      const out = await docker('GET', `/containers/${c.Id}/logs?stdout=1&stderr=1&tail=20`, null, { raw: true });
      const ripped = Number((out.match(/(\d+) PGS subtitles? ripped/) || [])[1] || 0);
      if (res.StatusCode !== 0 || !ripped) throw new Error((out.match(/Error[^\n]*/) || [`exit ${res.StatusCode}, nothing ripped`])[0].replace(/[^\x20-\x7e -￿]/g, '').slice(0, 300));
      return ripped;
    } finally {
      await docker('DELETE', `/containers/${c.Id}?force=1`).catch(() => {});
    }
  }

  let busy = false;
  async function loop() {
    if (busy || process.env.SUBOCR === 'off' || !CFG.jellyfinKey || !fs.existsSync(SOCK)) { status.enabled = fs.existsSync(SOCK) && process.env.SUBOCR !== 'off'; return; }
    busy = true; status.error = null;
    try {
      // a job left behind by a restart
      await docker('DELETE', '/containers/rularr-subocr?force=1').catch(() => {});
      let todo = await scan();
      status.pending = todo.length;
      if (todo.length) { await ensureImage(); var jfc = await jellyfinContainer(); }
      while (todo.length) {
        if (!(await quiet())) { status.paused = true; await new Promise(r => setTimeout(r, 60e3)); continue; }
        status.paused = false;
        const t = todo.shift();
        status.current = t.name;
        const t0 = Date.now();
        try {
          const n = await ocr(t, jfc);
          for (const l of t.langs) state[`${t.id}:${l}`] = { key: t.key, ok: true, at: Date.now() };
          log(`subtitles read with OCR: ${t.name} (${t.langs.join(', ')}, ${Math.round((Date.now() - t0) / 1000)} s)`);
          // Jellyfin picks up the new .srt next to the file
          await jf(`/Items/${t.id}/Refresh?MetadataRefreshMode=Default&ImageRefreshMode=None&ReplaceAllMetadata=false&ReplaceAllImages=false`, { method: 'POST' }).catch(() => {});
          status.done++;
          void n;
        } catch (e) {
          for (const l of t.langs) state[`${t.id}:${l}`] = { key: t.key, ok: false, at: Date.now(), error: e.message };
          log(`subtitle OCR failed: ${t.name}: ${e.message}`);
        }
        save();
        status.current = null; status.pending = todo.length;
      }
    } catch (e) { status.error = e.message; log('subtitle OCR: ' + e.message); }
    status.lastRun = Date.now(); busy = false;
  }

  setTimeout(loop, 3 * 60e3);
  setInterval(loop, 30 * 60e3);   // new downloads within half an hour
  return { status: () => ({ ...status }), run: loop };
};
