// Series download in watching order: the next episode first, so you can start watching while the rest arrives.
// Every minute, for the TV downloads in qBittorrent (Sonarr's category):
//  - a season pack (one torrent, many episode files): the earliest episode that isn't done gets "maximum" priority,
//    the one after it "high", the rest normal – qBittorrent then fetches those files first. Files someone set to
//    "do not download" are left alone.
//  - single-episode torrents of the same series: the earliest one is moved to the top of the download queue.
// Only priorities change; nothing is added, removed or paused.
'use strict';

const EP = /S(\d{1,2})[ ._-]?E(\d{1,3})/i;
const VIDEO = /\.(mkv|mp4|m4v|avi|ts|m2ts|mov|webm)$/i;
const DOWNLOADING = new Set(['downloading', 'stalledDL', 'queuedDL', 'metaDL', 'forcedDL', 'checkingDL', 'forcedMetaDL']);
const MAX = 7, HIGH = 6, NORMAL = 1;

function episodeOf(name) {
  const m = EP.exec(name || '');
  return m ? { s: Number(m[1]), e: Number(m[2]) } : null;
}
const order = (a, b) => a.ep.s - b.ep.s || a.ep.e - b.ep.e;
/** "The.Show.S01E02.1080p…" → "the show" – to group single episodes of one series */
const seriesKey = name => (name || '').split(EP)[0].replace(/[._-]+/g, ' ').trim().toLowerCase();

/**
 * What to change, from the torrents and their files – pure, so it can be tested without qBittorrent.
 * @param {object[]} torrents  qBittorrent torrents/info rows (in the TV category, still downloading)
 * @param {Map<string, object[]>} filesByHash  torrents/files per hash
 * @returns {{ filePrio: {hash, ids: number[], priority}[], top: string[] }}
 */
function plan(torrents, filesByHash) {
  const filePrio = [], top = [];
  const singles = [];
  for (const t of torrents) {
    const files = (filesByHash.get(t.hash) || []).map((f, i) => ({ ...f, id: f.index ?? i, ep: episodeOf(f.name) }))
      .filter(f => f.ep && VIDEO.test(f.name));
    if (files.length >= 2) {
      // season pack: the next unfinished, wanted episode files in order
      const todo = files.filter(f => f.priority > 0 && f.progress < 1).sort(order);
      const want = new Map(todo.map((f, i) => [f.id, i === 0 ? MAX : i === 1 ? HIGH : NORMAL]));
      const groups = new Map();
      for (const f of todo) {
        const p = want.get(f.id);
        // only move what differs; a file someone raised by hand beyond the first two keeps … normal again (we own MAX/HIGH)
        if (f.priority !== p && (p !== NORMAL || f.priority === MAX || f.priority === HIGH)) {
          if (!groups.has(p)) groups.set(p, []);
          groups.get(p).push(f.id);
        }
      }
      for (const [priority, ids] of groups) filePrio.push({ hash: t.hash, ids, priority });
    } else {
      const ep = episodeOf(t.name) || (files[0] && files[0].ep);
      if (ep) singles.push({ ...t, ep, key: seriesKey(t.name) });
    }
  }
  // single episodes: per series, the earliest first in the queue (queue position 1 = next; 0 = no queueing)
  const bySeries = new Map();
  for (const t of singles) { if (!bySeries.has(t.key)) bySeries.set(t.key, []); bySeries.get(t.key).push(t); }
  for (const list of bySeries.values()) {
    if (list.length < 2) continue;
    list.sort(order);
    const first = list[0], others = list.slice(1).filter(t => t.priority > 0);
    if (first.priority > 0 && others.some(t => t.priority < first.priority)) top.push(first.hash);
  }
  return { filePrio, top };
}

module.exports = function createEpisodePrio({ qbFetch, enabled = () => true, categories = /sonarr|^tv/i, log = console.log }) {
  const status = { lastRun: null, changed: 0, error: null };
  let busy = false;
  async function run() {
    if (busy || !enabled() || process.env.EPISODE_PRIORITY === 'off') return;
    busy = true;
    try {
      const all = await qbFetch('/torrents/info');
      const tv = (Array.isArray(all) ? all : []).filter(t => categories.test(t.category || '') && DOWNLOADING.has(t.state) && t.progress < 1);
      if (!tv.length) { status.lastRun = Date.now(); status.error = null; return; }
      const files = new Map();
      for (const t of tv) files.set(t.hash, await qbFetch('/torrents/files?hash=' + t.hash));
      const p = plan(tv, files);
      for (const f of p.filePrio) {
        await qbFetch('/torrents/filePrio', { hash: f.hash, id: f.ids.join('|'), priority: String(f.priority) });
        const t = tv.find(x => x.hash === f.hash);
        if (f.priority !== NORMAL) log(`series order: ${t ? t.name.slice(0, 60) : f.hash} – files ${f.ids.join(',')} → ${f.priority === MAX ? 'maximum' : 'high'}`);
      }
      if (p.top.length) {
        await qbFetch('/torrents/topPrio', { hashes: p.top.join('|') });
        for (const h of p.top) { const t = tv.find(x => x.hash === h); log(`series order: ${t ? t.name.slice(0, 60) : h} first in the queue`); }
      }
      status.changed += p.filePrio.length + p.top.length;
      status.lastRun = Date.now(); status.error = null;
    } catch (e) { status.error = e.message; }
    finally { busy = false; }
  }
  setTimeout(run, 45e3);
  setInterval(run, 60e3);
  return { status: () => ({ ...status }), run };
};
module.exports.plan = plan;
