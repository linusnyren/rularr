// Förbereder inbäddade undertexter i förväg.
// Första gången en inbäddad textundertext begärs läser Jellyfin igenom HELA videofilen för att plocka
// ut den – flera minuter för stora MKV-filer. Safari hinner ge upp innan dess, och undertexterna syns
// inte. En förfrågan per titel får Jellyfin att plocka ut och spara alla undertextspår, så att de sedan
// finns direkt. Körs i bakgrunden, en titel i taget, och pausar när någon tittar.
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
  const queue = [];           // prioriterade (titlar som någon öppnar just nu)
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
  // Background work only at night (default 01–07 local time, SUBPREP_HOURS=1-7). An extraction can't be cancelled
  // once Jellyfin has started it and reads the whole file – during the day it would compete with someone watching.
  const [H0, H1] = String(process.env.SUBPREP_HOURS || '1-7').split('-').map(Number);
  const nightTime = () => { const h = new Date().getHours(); return H0 <= H1 ? h >= H0 && h < H1 : h >= H0 || h < H1; };
  async function someoneWatching() {
    // ett påbörjat uttag går inte att avbryta (Jellyfin läser klart filen) – börja bara när det varit lugnt en stund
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
      const r = await fetch(`${CFG.jellyfin}/Videos/${t.id}/${t.msid}/Subtitles/${t.index}/0/Stream.vtt`, { headers: auth(), signal: AbortSignal.timeout(30 * 60e3) });
      await r.arrayBuffer();
      state[t.id] = { key: t.key, ok: r.ok, at: Date.now(), s: Math.round((Date.now() - t0) / 1000) };
      if (r.ok && Date.now() - t0 > 5000) log(`undertexter förberedda: ${t.name} (${Math.round((Date.now() - t0) / 1000)} s)`);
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
    pendingItems = withSubs.map(needs).filter(Boolean);   // nyast först – mest sannolikt att någon tittar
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
        // användarens titlar först; bakgrundsarbete bara när ingen tittar
        if (!queue.length && (!nightTime() || await someoneWatching())) { status.paused = true; status.night = !nightTime(); await new Promise(r => setTimeout(r, 60e3)); continue; }
        status.paused = false;
        const t = queue.shift() || pendingItems.shift();
        if (!t || (state[t.id]?.ok && state[t.id]?.key === t.key)) continue;
        await prepare(t);
        status.done = status.total - pendingItems.length; status.pending = pendingItems.length;
      }
    } catch (e) { log('undertextförberedelse: ' + e.message); }
    status.lastRun = Date.now(); status.running = false; busy = false;
  }

  // när någon öppnar eller spelar en titel: förbered den direkt (om det behövs)
  async function prioritize(itemId) {
    if (!CFG.jellyfinKey || !itemId || state[itemId]?.ok) return;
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
  setInterval(loop, 6 * 3600e3);
  return { status: () => ({ ...status }), prioritize, run: loop, streaming: () => { lastStream = Date.now(); } };
};
