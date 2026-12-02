// Prepares embedded subtitles ahead of time.
// The first time an embedded text subtitle is requested, Jellyfin reads the WHOLE video file to
// extract it – several minutes for large MKV files. One request per title makes Jellyfin extract and
// store every subtitle track, so they're available instantly afterwards. New or replaced files are picked up within
// 10 minutes and prepared right away (one at a time, only while nobody is watching), and a title someone opens is
// prepared immediately. SUBPREP_HOURS=1-7 limits the background work to those hours if wanted.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const TEXT = new Set(['subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt', 'vtt', 'text']);

module.exports = function createSubprep({ CFG, log = console.log }) {
  const FILE = path.join(CFG.dataDir, 'subprep.json');
  let state = {};
  try { state = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
  const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(state)); } catch {} };
  const status = { total: 0, done: 0, pending: 0, current: null, paused: false, lastRun: null, running: false };
  const queue = [];           // prioritised (titles someone is opening right now)
  let pendingItems = [];

  const auth = () => ({ Authorization: `MediaBrowser Client="Rularr", Device="Rularr", DeviceId="rularr-subprep", Version="2", Token="${CFG.jellyfinKey}"` });
  const jf = async (p, timeout = 30000) => {
    const r = await fetch(CFG.jellyfin + p, { headers: auth(), signal: AbortSignal.timeout(timeout) });
    if (!r.ok) throw new Error(`Jellyfin ${r.status}`);
    return r.json();
  };

  function needs(item) {
    const subs = (item.MediaStreams || []).filter(s => s.Type === 'Subtitle' && !s.IsExternal && TEXT.has((s.Codec || '').toLowerCase()));
    if (!subs.length) return null;
    const key = `${item.DateModified || ''}|${(item.MediaSources || [])[0]?.Size || ''}`;
    if (state[item.Id]?.key === key && state[item.Id]?.ok) return null;
    return { id: item.Id, msid: (item.MediaSources || [])[0]?.Id || item.Id, index: subs[0].Index, key, name: item.SeriesName ? `${item.SeriesName} – ${item.Name}` : item.Name };
  }

  let lastStream = 0;   // last video request through Rularr
  // Background work any time nobody is watching (an extraction can't be cancelled once Jellyfin has started it and it
  // reads the whole file, so it mustn't compete with a film that's playing). SUBPREP_HOURS=1-7 restricts it to hours.
  const hours = process.env.SUBPREP_HOURS ? String(process.env.SUBPREP_HOURS).split('-').map(Number) : null;
  const nightTime = () => {
    if (!hours) return true;
    const [H0, H1] = hours, h = new Date().getHours();
    return H0 <= H1 ? h >= H0 && h < H1 : h >= H0 || h < H1;
  };
  async function someoneWatching() {
    // an extraction that has started can't be cancelled (Jellyfin reads the whole file) – only start when it's been quiet for a while
    if (Date.now() - lastStream < 30 * 60e3) return true;
    try {
      const sessions = await jf('/Sessions?activeWithinSeconds=120');
      return sessions.some(s => s.NowPlayingItem && !s.PlayState?.IsPaused);
    } catch { return false; }
  }

  async function prepare(t) {
    status.current = t.name;
    const t0 = Date.now();
    try {
      // plain http, no time limit: fetch gives up after 5 min, which can cancel Jellyfin's extraction of a big file
      const r = await new Promise((resolve, reject) => {
        const req = require('node:http').get(`${CFG.jellyfin}/Videos/${t.id}/${t.msid}/Subtitles/${t.index}/0/Stream.vtt`, { headers: auth() }, res => {
          res.resume(); res.on('end', () => resolve({ ok: res.statusCode < 400 })); res.on('error', reject);
        });
        req.on('error', reject);
      });
      state[t.id] = { key: t.key, ok: r.ok, at: Date.now(), s: Math.round((Date.now() - t0) / 1000) };
      if (r.ok && Date.now() - t0 > 5000) log(`subtitles prepared: ${t.name} (${Math.round((Date.now() - t0) / 1000)} s)`);
    } catch (e) {
      state[t.id] = { key: t.key, ok: false, at: Date.now(), error: e.message };
    }
    save();
    status.current = null;
  }

  async function scan() {
    if (!CFG.jellyfinKey) return;
    const users = await jf('/Users');
    const admin = users.find(u => u.Policy?.IsAdministrator) || users[0];
    const d = await jf(`/Items?userId=${admin.Id}&IncludeItemTypes=Movie,Episode&Recursive=true&Fields=MediaStreams,MediaSources,DateModified&SortBy=DateCreated&SortOrder=Descending&EnableTotalRecordCount=false`, 120000);
    const withSubs = d.Items.filter(i => (i.MediaStreams || []).some(s => s.Type === 'Subtitle' && !s.IsExternal && TEXT.has((s.Codec || '').toLowerCase())));
    pendingItems = withSubs.map(needs).filter(Boolean);   // newest first – most likely to be watched
    status.total = withSubs.length;
    status.done = withSubs.length - pendingItems.length;
    status.pending = pendingItems.length;
  }

  let busy = false;
  async function loop() {
    if (busy) return;
    busy = true; status.running = true;
    try {
      await scan();
      while (queue.length || pendingItems.length) {
        // the user's titles first; background work only when nobody is watching
        if (!queue.length && (!nightTime() || await someoneWatching())) { status.paused = true; status.night = !nightTime(); await new Promise(r => setTimeout(r, 60e3)); continue; }
        status.paused = false;
        const t = queue.shift() || pendingItems.shift();
        if (!t || (state[t.id]?.ok && state[t.id]?.key === t.key)) continue;
        await prepare(t);
        status.done = status.total - pendingItems.length; status.pending = pendingItems.length;
      }
    } catch (e) { log('subtitle preparation: ' + e.message); }
    status.lastRun = Date.now(); status.running = false; busy = false;
  }

  // when someone opens or plays a title: prepare it right away (if needed)
  async function prioritize(itemId) {
    // not just "done before": a re-downloaded file keeps its Jellyfin id, and needs() compares date + size
    if (!CFG.jellyfinKey || !itemId) return;
    try {
      const users = await jf('/Users');
      const item = await jf(`/Items/${itemId}?userId=${users[0].Id}&Fields=MediaStreams,MediaSources,DateModified`);
      const t = needs(item);
      if (!t) return;
      if (busy) { if (!queue.some(x => x.id === t.id)) queue.push(t); }
      else prepare(t);
    } catch {}
  }

  setTimeout(loop, 90e3);
  setInterval(loop, 10 * 60e3);   // new downloads are found within 10 minutes (loop() returns at once if busy)
  // other background work (subocr.js) follows the same rule: only while nobody is watching
  const quiet = async () => nightTime() && !(await someoneWatching());
  return { status: () => ({ ...status }), prioritize, run: loop, quiet, streaming: () => { lastStream = Date.now(); } };
};
