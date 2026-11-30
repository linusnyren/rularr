// Ratings: IMDb (from IMDb's free ratings file, updated daily) and Rotten Tomatoes (via Seerr).
// IMDb's file has ~1.7 million titles – movies, series and episodes. It's kept in memory as sorted
// typed arrays (≈15 MB) and looked up with binary search, so every page can show ratings instantly.
// The file may be used for personal, non-commercial use: https://developer.imdb.com/non-commercial-datasets/
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const URL_RATINGS = 'https://datasets.imdbws.com/title.ratings.tsv.gz';
const DAY = 24 * 3600e3;

module.exports = function createRatings({ CFG, seerrFetch, log = console.log }) {
  const FILE = path.join(CFG.dataDir, 'imdb-ratings.tsv.gz');
  let db = null;            // { ids: Int32Array, rating: Uint8Array (×10), votes: Uint32Array }
  let loading = null;
  const rtCache = new Map();

  const enabled = () => CFG.imdbRatings !== false;

  async function download() {
    const r = await fetch(URL_RATINGS, { signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error(`IMDb ${r.status}`);
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
    fs.renameSync(tmp, FILE);
  }

  // unpacks and reads the file in streamed chunks, byte by byte – no string per line and never the whole
  // file in memory, so even a small server (e.g. a Raspberry Pi) copes
  async function parse() {
    let cap = 1 << 21, n = 0;   // ~1.8 million titles today; grows if needed
    let ids = new Int32Array(cap), rating = new Uint8Array(cap), votes = new Uint32Array(cap);
    let sorted = true, last = -1, header = true;
    let field = 0, id = 0, r = 0, v = 0, isTt = 0, pos = 0;   // state across chunk boundaries
    const stream = fs.createReadStream(FILE).pipe(zlib.createGunzip({ chunkSize: 1 << 16 }));
    for await (const chunk of stream) {
      for (let k = 0; k < chunk.length; k++) {
        const c = chunk[k];
        if (c === 10) {   // radslut
          if (!header && isTt === 2) {
            if (n === cap) {
              cap *= 2;
              const i2 = new Int32Array(cap); i2.set(ids); ids = i2;
              const r2 = new Uint8Array(cap); r2.set(rating); rating = r2;
              const v2 = new Uint32Array(cap); v2.set(votes); votes = v2;
            }
            ids[n] = id; rating[n] = r; votes[n] = v;
            if (id < last) sorted = false;
            last = id; n++;
          }
          header = false; field = 0; id = 0; r = 0; v = 0; isTt = 0; pos = 0;
          continue;
        }
        if (c === 9) { field++; continue; }
        if (field === 0) { if (pos < 2) { if (c === 116) isTt++; } else id = id * 10 + (c - 48); pos++; }
        else if (field === 1) { if (c !== 46) r = r * 10 + (c - 48); }    // "5.7" → 57, "10.0" → 100
        else if (field === 2 && c !== 13) v = v * 10 + (c - 48);
      }
    }
    if (sorted) return { ids: ids.slice(0, n), rating: rating.slice(0, n), votes: votes.slice(0, n), n };
    // The file is sorted as text (tt10000000 before tt1000001); binary search needs numeric order.
    // Sort key+row number in a Float64Array (built-in numeric sort, no JS array with millions of elements).
    const SHIFT = 2 ** 22;   // room for row numbers up to ~4 million
    const keys = new Float64Array(n);
    for (let k = 0; k < n; k++) keys[k] = ids[k] * SHIFT + k;
    keys.sort();
    const out = { ids: new Int32Array(n), rating: new Uint8Array(n), votes: new Uint32Array(n), n };
    for (let k = 0; k < n; k++) {
      const row = keys[k] % SHIFT;
      out.ids[k] = ids[row]; out.rating[k] = rating[row]; out.votes[k] = votes[row];
    }
    return out;
  }

  async function load() {
    if (!enabled()) return;
    if (loading) return loading;
    loading = (async () => {
      try {
        let age = Infinity;
        try { age = Date.now() - fs.statSync(FILE).mtimeMs; } catch {}
        if (age > DAY) { try { await download(); } catch (e) { if (age === Infinity) throw e; log('IMDb ratings: could not update (' + e.message + '), using the previous file'); } }
        const t0 = Date.now();
        db = await parse();
        log(`IMDb ratings: ${db.n.toLocaleString('en-US')} titles loaded (${Date.now() - t0} ms)`);
      } catch (e) { log('IMDb ratings: ' + e.message); }
      finally { loading = null; }
    })();
    return loading;
  }

  function imdb(tt) {
    const m = /^tt(\d+)$/.exec(String(tt || ''));
    if (!db || !m) return null;
    const id = Number(m[1]);
    let lo = 0, hi = db.n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, v = db.ids[mid];
      if (v === id) return { rating: db.rating[mid] / 10, votes: db.votes[mid], url: `https://www.imdb.com/title/${tt}/` };
      if (v < id) lo = mid + 1; else hi = mid - 1;
    }
    return null;
  }

  async function rottenTomatoes(type, tmdbId) {
    if (!CFG.seerr || !tmdbId) return null;
    const key = `${type}:${tmdbId}`;
    const c = rtCache.get(key);
    if (c && Date.now() - c.t < DAY) return c.v;
    let v = null;
    try {
      const d = type === 'tv' ? await seerrFetch(`/tv/${tmdbId}/ratings`) : (await seerrFetch(`/movie/${tmdbId}/ratingscombined`)).rt;
      if (d && (d.criticsScore != null || d.audienceScore != null)) {
        v = { critics: d.criticsScore ?? null, criticsRating: d.criticsRating || null, audience: d.audienceScore ?? null, audienceRating: d.audienceRating || null, url: d.url || null };
      }
    } catch { /* saknas hos Rotten Tomatoes */ }
    rtCache.set(key, { t: Date.now(), v });
    if (rtCache.size > 5000) rtCache.delete(rtCache.keys().next().value);
    return v;
  }

  // GET /api/ratings?imdb=tt…&tmdb=…&type=movie|tv   → ratings for one title
  // GET /api/ratings?ids=tt1,tt2,…                    → IMDb only, for many titles (e.g. episodes)
  async function handle(req, res, url, send) {
    const q = url.searchParams;
    if (q.get('ids')) {
      const out = {};
      for (const tt of q.get('ids').split(',').slice(0, 300)) { const r = imdb(tt.trim()); if (r) out[tt.trim()] = { rating: r.rating, votes: r.votes }; }
      return send(res, 200, out);
    }
    const type = q.get('type') === 'tv' ? 'tv' : 'movie';
    const [rt] = await Promise.all([rottenTomatoes(type, q.get('tmdb'))]);
    return send(res, 200, { imdb: imdb(q.get('imdb')), rt });
  }

  setTimeout(load, 5000);
  setInterval(load, DAY);
  return { handle, imdb, load };
};
