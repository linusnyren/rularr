// Codec check for the Apple TV app – run by codec-check.sh against a throwaway Jellyfin with generated test files.
// For each file, and for both device profiles (Apple TV 4K / Apple TV HD), it asks Jellyfin exactly like the app does,
// follows the answer to the real stream (master playlist → init + first segment) and checks with ffprobe that an
// Apple TV can play what arrives – and that nothing is converted that didn't need to be.
'use strict';
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
// Rularr's own master playlist rewrite (what the Apple TV really gets through Rularr)
const { rewriteMaster, fixVttTimestamps } = require(process.env.RULARR_HLS || '/rularr/hls.js');

const JF = process.env.JF || 'http://127.0.0.1:8096';
const PROFILES = JSON.parse(fs.readFileSync(process.env.PROFILE || '/res/DeviceProfile.json', 'utf8'));
const OUT = process.env.OUT || '/out';
const DEVICE = 'codec-check';
let token = '';

// What an Apple TV (AVPlayer) plays in an HLS fMP4 stream or an MP4 file
const OK_VIDEO = { '4k': ['h264', 'hevc'], hd: ['h264'] };
const OK_AUDIO = ['aac', 'ac3', 'eac3', 'alac', 'flac', 'mp3'];

// Expectations: copy = the video is sent untouched (direct play or remux), encode = it must be converted.
// audio: the codec that should arrive (null = anything Apple plays). sub: a text subtitle must be in the stream.
const EXPECT = {
  'v-h264.mp4':           { '4k': 'copy', hd: 'copy', audio: 'aac' },
  'v-h264-remux.mkv':     { '4k': 'copy', hd: 'copy', audio: 'aac' },
  'v-h264-10bit.mkv':     { '4k': 'encode', hd: 'encode' },
  'v-h264-interlaced.ts': { '4k': 'encode', hd: 'encode' },
  'v-hevc.mp4':           { '4k': 'copy', hd: 'encode' },
  'v-hevc10-hdr10.mkv':   { '4k': 'copy', hd: 'encode', hdr: { '4k': true }, range: 'HDR10' },
  'v-hevc10-hlg.mkv':     { '4k': 'copy', hd: 'encode', hdr: { '4k': true }, range: 'HLG' },
  'v-hevc12.mkv':         { '4k': 'encode', hd: 'encode' },
  'v-av1.mkv':            { '4k': 'encode', hd: 'encode' },
  'v-vp9.webm':           { '4k': 'encode', hd: 'encode' },
  'v-mpeg2.ts':           { '4k': 'encode', hd: 'encode' },
  'v-mpeg4.avi':          { '4k': 'encode', hd: 'encode' },
  'a-aac-51.mkv':         { '4k': 'copy', hd: 'copy', audio: 'aac', channels: 6 },
  'a-ac3-51.mkv':         { '4k': 'copy', hd: 'copy', audio: 'ac3', channels: 6 },
  'a-eac3-51.mkv':        { '4k': 'copy', hd: 'copy', audio: 'eac3', channels: 6 },
  'a-dts-51.mkv':         { '4k': 'copy', hd: 'copy', audio: 'alac', channels: 6 },
  'a-truehd-51.mkv':      { '4k': 'copy', hd: 'copy', audio: 'alac', channels: 6 },
  'a-flac-51.mkv':        { '4k': 'copy', hd: 'copy', audio: 'flac', channels: 6 },
  'a-pcm.mkv':            { '4k': 'copy', hd: 'copy', audio: 'alac' },
  'a-opus.mkv':           { '4k': 'copy', hd: 'copy', audio: 'alac' },
  'a-vorbis.mkv':         { '4k': 'copy', hd: 'copy', audio: 'alac' },
  'a-mp3.mkv':            { '4k': 'copy', hd: 'copy', audio: 'alac' },   // MP3 isn't allowed inside fMP4 HLS on Apple
  's-srt.mkv':            { '4k': 'copy', hd: 'copy', sub: true },
  's-ass.mkv':            { '4k': 'copy', hd: 'copy', sub: true },
  's-movtext.mp4':        { '4k': 'copy', hd: 'copy', sub: true },
  's-external.mp4':       { '4k': 'copy', hd: 'copy', sub: true },
  // every audio track picked in turn: source codec → what should arrive (indexes move with external subtitles)
  'm-multiaudio.mkv':     { '4k': 'copy', hd: 'copy', tracks: { eac3: 'eac3', truehd: 'alac', aac: 'aac' } },
};

const srcAudioCodec = ms => ((ms.MediaStreams || []).find(s => s.Type === 'Audio') || {}).Codec || '';
const auth = () => `MediaBrowser Client="Rularr codec check", Device="CI", DeviceId="${DEVICE}", Version="1"${token ? `, Token="${token}"` : ''}`;
async function api(path, opts = {}) {
  const r = await fetch(JF + path, { ...opts, headers: { Authorization: auth(), 'Content-Type': 'application/json', ...(opts.headers || {}) },
                                    body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body });
  if (!r.ok) throw new Error(`${opts.method || 'GET'} ${path.slice(0, 80)} → ${r.status} ${(await r.text()).slice(0, 200)}`);
  const t = await r.text();
  try { return JSON.parse(t); } catch { return t; }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const abs = (u, base) => new URL(u, base).toString();

async function setup() {
  for (let i = 0; ; i++) {
    try { const r = await fetch(JF + '/System/Info/Public'); if (r.ok) break; } catch {}
    if (i > 180) throw new Error('Jellyfin did not start');
    await sleep(2000);
  }
  // Jellyfin answers 503 for a while after start ("still starting")
  for (let i = 0; ; i++) {
    try { await api('/Startup/Configuration', { method: 'POST', body: { UICulture: 'en-US', MetadataCountryCode: 'US', PreferredMetadataLanguage: 'en' } }); break; }
    catch (e) { if (i > 90 || !/→ 503|fetch failed/.test(e.message)) throw e; await sleep(2000); }
  }
  await api('/Startup/User');
  await api('/Startup/User', { method: 'POST', body: { Name: 'check', Password: 'check' } });
  await api('/Startup/Complete', { method: 'POST' });
  const a = await api('/Users/AuthenticateByName', { method: 'POST', body: { Username: 'check', Pw: 'check' } });
  token = a.AccessToken;
  const user = a.User.Id;
  // home videos: no internet metadata lookups, every file is its own item
  await api('/Library/VirtualFolders?name=Test&collectionType=homevideos&refreshLibrary=true&paths=%2Fmedia', { method: 'POST', body: { LibraryOptions: {} } });
  const want = Object.keys(EXPECT).length;
  let ready = [];
  for (let i = 0; i < 90; i++) {
    // the scan started when the library is created can come up empty – ask again now and then
    if (i % 15 === 2) await api('/Library/Refresh', { method: 'POST' });
    const r = await api(`/Items?userId=${user}&Recursive=true&Fields=Path,MediaStreams`);
    ready = r.Items.filter(x => x.Path && x.MediaStreams && x.MediaStreams.length);
    if (ready.length >= want) break;
    await sleep(2000);
  }
  if (ready.length < want) console.log(`(only ${ready.length}/${want} files scanned: ${ready.map(x => x.Path.split('/').pop()).join(', ')})`);
  return { user, items: ready };
}

function probe(file) {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]).toString());
  return { format: j.format.format_name, duration: j.format.duration, streams: j.streams };
}

async function fetchTo(url, file) {
  const r = await fetch(url, { headers: { Authorization: auth() }, signal: AbortSignal.timeout(180000) });
  if (!r.ok) throw new Error(`${url.split('?')[0].slice(-60)} → ${r.status}`);
  const b = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(file, b);
  return b;
}

async function playbackInfo(item, user, variant, { audioIndex, subIndex, directPlay }) {
  const profile = JSON.parse(JSON.stringify(PROFILES[variant]));
  const body = { UserId: user, MaxStreamingBitrate: profile.MaxStreamingBitrate, MediaSourceId: item.Id, EnableDirectPlay: directPlay,
                 EnableDirectStream: true, EnableTranscoding: true, AllowVideoStreamCopy: true, AllowAudioStreamCopy: true,
                 AutoOpenLiveStream: true, DeviceProfile: profile, SubtitleStreamIndex: subIndex ?? -1 };
  if (audioIndex != null) body.AudioStreamIndex = audioIndex;
  return api(`/Items/${item.Id}/PlaybackInfo?userId=${user}`, { method: 'POST', body });
}

const get = async url => {
  const r = await fetch(url, { headers: { Authorization: auth() }, signal: AbortSignal.timeout(180000) });
  if (!r.ok) throw new Error(`${url.split('?')[0].slice(-60)} → ${r.status}`);
  return r;
};
const lineUris = text => text.split('\n').filter(l => l && !l.startsWith('#'));

async function check(item, user, variant, { audioIndex, subIndex, label }, exportDir) {
  const name = item.Path.split('/').pop();
  // exactly like the app (Player.swift): direct play if possible – but a chosen subtitle that isn't inside the file
  // (Embed) needs the HLS stream
  let info = await playbackInfo(item, user, variant, { audioIndex, subIndex, directPlay: true });
  let ms = info.MediaSources[0];
  const pick = m => (m.MediaStreams || []).find(s => s.Type === 'Subtitle' && s.Index === subIndex);
  if (!ms.TranscodingUrl && subIndex != null && pick(ms) && pick(ms).DeliveryMethod !== 'Embed') {
    info = await playbackInfo(item, user, variant, { audioIndex, subIndex, directPlay: false });
    ms = info.MediaSources[0];
  }
  const res = { name: label || name, variant, problems: [] };
  const srcVideo = (ms.MediaStreams || []).find(s => s.Type === 'Video');
  const tag = `${variant}-${(label || name).replace(/[^\w.-]/g, '_')}`;
  const chosen = pick(ms);
  const ex = exportDir ? `${exportDir}/${tag}` : null;
  if (ex) fs.mkdirSync(ex, { recursive: true });
  let streams, subOk = null, subCues = 0;
  if (!ms.TranscodingUrl) {
    // direct play: the Apple TV gets the file itself
    res.mode = 'direct play';
    const f = `${OUT}/${tag}.bin`;
    await fetchTo(`${JF}/Videos/${item.Id}/stream?static=true&MediaSourceId=${ms.Id}&api_key=${token}`, f);
    const p = probe(f);
    if (!/mp4|mov/.test(p.format)) res.problems.push(`direct play of a ${p.format} file`);
    streams = p.streams;
    subOk = streams.some(s => s.codec_type === 'subtitle' && s.codec_name === 'mov_text');
    if (ex) fs.copyFileSync(f, `${ex}/file.mp4`);
  } else {
    const reasons = (new URL(ms.TranscodingUrl, JF).searchParams.get('TranscodeReasons') || '').split(',').filter(Boolean);
    // like the app: a text subtitle delivered separately (ASS/SSA) is added to the stream by Rularr
    const extSub = chosen && chosen.DeliveryMethod === 'External' && chosen.IsTextSubtitleStream;
    if (chosen && chosen.DeliveryMethod === 'Encode') res.problems.push(`subtitle ${chosen.Codec} burned in`);
    const master = abs(ms.TranscodingUrl + (extSub ? `&RularrExternalSub=${chosen.Index}` : ''), JF);
    const mu = new URL(master);
    const m = rewriteMaster(await (await get(master)).text(),
                            { appleTv: true, query: mu.searchParams, itemId: (mu.pathname.match(/\/videos\/([^/]+)\//i) || [])[1] }).text;
    const variantUri = lineUris(m)[0];
    if (!variantUri) throw new Error('no variant in master playlist');
    const vUrl = abs(variantUri, master);
    const pl = await (await get(vUrl)).text();
    const init = (pl.match(/#EXT-X-MAP:URI="([^"]+)"/) || [])[1];
    // the whole stream, every segment (the clips are 6 s) – what the Apple TV would fetch
    const segs = lineUris(pl);
    const initBuf = init ? await fetchTo(abs(init, vUrl), `${OUT}/${tag}.init`) : Buffer.alloc(0);
    const segBufs = [];
    for (let k = 0; k < segs.length; k++) segBufs.push(await fetchTo(abs(segs[k], vUrl), `${OUT}/${tag}.seg${k}`));
    const f = `${OUT}/${tag}.mp4`;
    fs.writeFileSync(f, Buffer.concat([initBuf, ...segBufs]));
    const p = probe(f);
    streams = p.streams;
    res.mode = reasons.some(r => /^Video|ContainerBitrate|Interlaced|RefFrames|AnamorphicVideo/.test(r)) ? 'transcode' : 'remux';
    res.reasons = reasons.join(',');
    res.duration = Number(p.duration || 0);
    if (!/mp4|mov/.test(p.format)) res.problems.push(`stream container ${p.format}`);
    if (!init) res.problems.push('not fMP4 HLS (no EXT-X-MAP)');
    if (res.duration && res.duration < 5) res.problems.push(`stream only ${res.duration.toFixed(1)} s of 6`);
    // subtitles as a WebVTT rendition in the stream – every segment, with Rularr's timestamp fix
    const subLine = m.split('\n').find(l => l.startsWith('#EXT-X-MEDIA:TYPE=SUBTITLES') && /DEFAULT=YES/.test(l))
                 || m.split('\n').find(l => l.startsWith('#EXT-X-MEDIA:TYPE=SUBTITLES'));
    let exSubs = null;
    if (subLine) {
      const subPl = abs(subLine.match(/URI="([^"]+)"/)[1], master);
      const sp = await (await get(subPl)).text();
      const vtts = [];
      for (const u of lineUris(sp)) vtts.push(fixVttTimestamps(await (await get(abs(u, subPl))).text()));
      const all = vtts.join('\n');
      subCues = (all.match(/-->/g) || []).length;
      subOk = vtts.length > 0 && vtts.every(v => /^WEBVTT/.test(v.trim())) && /codec check|subtitle/i.test(all)
              && !/MPEGTS:(?!0,)\d+/.test(all);
      if (!subOk) res.subDetail = `playlist ${subPl.split('?')[0].slice(-60)}: ${sp.slice(0, 80).replace(/\n/g, ' ')}`;
      exSubs = { line: subLine, playlist: sp, vtts };
    } else { subOk = false; res.subDetail = `no subtitle rendition (delivery ${chosen ? chosen.DeliveryMethod : 'none'}, text ${chosen && chosen.IsTextSubtitleStream})`; }
    if (ex) {
      // the stream saved as static files, playlists pointing at them – served by mock-server.js for the app's test
      if (init) fs.writeFileSync(`${ex}/init.mp4`, initBuf);
      segBufs.forEach((b, k) => fs.writeFileSync(`${ex}/seg${k}.m4s`, b));
      let k = 0;
      const mainPl = pl.replace(/#EXT-X-MAP:URI="[^"]+"/, '#EXT-X-MAP:URI="init.mp4"').split('\n')
        .map(l => (l && !l.startsWith('#') ? `seg${k++}.m4s` : l)).join('\n');
      fs.writeFileSync(`${ex}/main.m3u8`, mainPl);
      let master2 = m.split('\n').map(l => (l === variantUri ? 'main.m3u8' : l)).filter(l => !l.startsWith('#EXT-X-MEDIA:TYPE=SUBTITLES')).join('\n');
      if (exSubs) {
        exSubs.vtts.forEach((v, j) => fs.writeFileSync(`${ex}/sub${j}.vtt`, v));
        let j = 0;
        fs.writeFileSync(`${ex}/subs.m3u8`, exSubs.playlist.split('\n').map(l => (l && !l.startsWith('#') ? `sub${j++}.vtt` : l)).join('\n'));
        master2 = master2.replace('#EXTM3U', '#EXTM3U\n' + exSubs.line.replace(/URI="[^"]+"/, 'URI="subs.m3u8"').replace(/GROUP-ID="[^"]+"/, 'GROUP-ID="subs"'))
          .replace(/SUBTITLES="[^"]+"/, 'SUBTITLES="subs"');
      }
      fs.writeFileSync(`${ex}/master.m3u8`, master2);
    }
  }
  await api(`/Videos/ActiveEncodings?deviceId=${DEVICE}&playSessionId=${info.PlaySessionId}`, { method: 'DELETE' }).catch(() => {});

  const v = streams.find(s => s.codec_type === 'video');
  const a = streams.find(s => s.codec_type === 'audio');
  res.out = `${v ? v.codec_name : '-'}${v && /smpte2084|arib-std-b67/.test(v.color_transfer || '') ? ' HDR' : ''} / ${a ? `${a.codec_name} ${a.channels}ch` : '-'}${subOk ? ' +sub' : ''}`;
  if (!v || !OK_VIDEO[variant].includes(v.codec_name)) res.problems.push(`video ${v ? v.codec_name : 'missing'} not playable`);
  if (v && v.codec_name === 'h264' && /10/.test(v.pix_fmt || '')) res.problems.push('10-bit H.264 not playable');
  if (v && v.codec_name === 'hevc' && /12|422|444/.test(v.pix_fmt || '')) res.problems.push(`HEVC ${v.pix_fmt} not playable`);
  if (!a || !OK_AUDIO.includes(a.codec_name)) res.problems.push(`audio ${a ? a.codec_name : 'missing'} not playable`);
  // Apple's HLS takes MP3 only in MPEG-TS/packed audio – not inside fMP4 segments (AVPlayer refuses the stream)
  if (a && a.codec_name === 'mp3' && res.mode !== 'direct play') res.problems.push('MP3 inside fMP4 HLS – Apple TV refuses it');

  const e = EXPECT[name] || {};
  const want = e[variant];
  const copied = res.mode !== 'transcode';
  if (want === 'copy' && !copied) res.problems.push(`video re-encoded needlessly (${res.reasons})`);
  if (want === 'copy' && v && srcVideo && v.codec_name !== srcVideo.Codec) res.problems.push(`video ${srcVideo.Codec} → ${v.codec_name}`);
  if (want === 'encode' && copied && v && srcVideo && v.codec_name === srcVideo.Codec && !OK_VIDEO[variant].includes(srcVideo.Codec)) res.problems.push('unplayable video passed through');
  const srcAudio = (ms.MediaStreams || []).find(s => s.Type === 'Audio' && s.Index === audioIndex);
  const wantAudio = e.tracks && srcAudio ? e.tracks[(srcAudio.Codec || '').toLowerCase()] : e.audio;
  if (wantAudio && a && a.codec_name !== wantAudio && !(wantAudio === 'alac' && ['aac', 'flac'].includes(a.codec_name) && /mp3/.test(srcAudioCodec(ms)))) res.problems.push(`audio ${a.codec_name}, expected ${wantAudio}`);
  if (e.channels && a && a.channels < e.channels) res.problems.push(`audio ${a.channels}ch, expected ${e.channels}ch`);
  if (e.hdr && e.hdr[variant] && !/HDR/.test(res.out)) res.problems.push('HDR lost');
  if (e.range && srcVideo && srcVideo.VideoRangeType !== e.range) res.problems.push(`Jellyfin sees ${srcVideo.VideoRangeType}, test file is ${e.range}`);
  if (subIndex != null && !subOk) res.problems.push('subtitle missing from the stream' + (res.subDetail ? ` – ${res.subDetail}` : ''));
  if (ex) {
    // what the mock server answers for this title (Items/<id> and PlaybackInfo), and what the app's test expects
    res.case = {
      id: `c-${tag}`.replace(/[^\w-]/g, '-'), variant, label: label || name, dir: tag, sub: subOk, subCues,
      out: res.out, mode: res.mode, direct: !ms.TranscodingUrl,
      mediaStreams: (ms.MediaStreams || []).map(s => ({ Index: s.Index, Type: s.Type, Codec: s.Codec, Language: s.Language,
        DisplayTitle: s.DisplayTitle, IsDefault: s.IsDefault, IsForced: s.IsForced, IsExternal: s.IsExternal, Channels: s.Channels,
        VideoRangeType: s.VideoRangeType, Width: s.Width, DeliveryMethod: s.DeliveryMethod })),
      audioIndex: audioIndex ?? null, subIndex: subIndex ?? null,
    };
  }
  return res;
}

(async () => {
  const { user, items } = await setup();
  const byName = Object.fromEntries(items.map(i => [i.Path.split('/').pop(), i]));
  const rounds = Math.max(1, Number(process.env.ROUNDS || 1));
  const results = [];
  for (let round = 1; round <= rounds; round++) {
    const exportDir = process.env.EXPORT && round === rounds ? process.env.EXPORT : null;    // save the last round
    for (const variant of ['4k', 'hd']) {
      for (const name of Object.keys(EXPECT)) {
        const it = byName[name];
        if (!it) { results.push({ round, name, variant, problems: ['not found in the library'] }); continue; }
        // like the app: the user's language (English), a text subtitle that isn't forced
        const subs = (it.MediaStreams || []).filter(s => s.Type === 'Subtitle');
        const sub = subs.find(s => /^en/.test(s.Language || '') && s.IsTextSubtitleStream !== false && !s.IsForced) || subs[0];
        const runs = EXPECT[name].tracks
          ? (it.MediaStreams || []).filter(s => s.Type === 'Audio')
              .map(s => ({ audioIndex: s.Index, subIndex: sub?.Index, label: `${name} [${(s.Codec || '').toLowerCase()}]` }))
          : [{ subIndex: sub?.Index }];
        for (const r of runs) {
          let out;
          try { out = await check(it, user, variant, r, exportDir); }
          catch (err) { out = { name: r.label || name, variant, problems: [String(err.message || err)] }; }
          out.round = round;
          results.push(out);
        }
      }
    }
    const pad = (s, n) => String(s ?? '').padEnd(n);
    console.log(`\n== round ${round}/${rounds}\n` + pad('file', 30) + pad('box', 5) + pad('how', 13) + pad('arrives as', 27) + 'result');
    for (const r of results.filter(x => x.round === round)) {
      console.log(pad(r.name, 30) + pad(r.variant, 5) + pad(r.mode, 13) + pad(r.out, 27) + (r.problems.length ? '✗ ' + r.problems.join('; ') : '✓'));
    }
  }
  const bad = results.filter(r => r.problems.length);
  fs.writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 2));
  if (process.env.EXPORT) {
    const cases = results.filter(r => r.round === rounds && r.case).map(r => r.case);
    // diagnostic: streams Jellyfin labels with the maximum BANDWIDTH (it couldn't work out the bitrate) get a twin with
    // the real bitrate from the segment sizes – shows whether AVPlayer minds the inflated number
    for (const c of [...cases]) {
      const dir = `${process.env.EXPORT}/${c.dir}`;
      let m; try { m = fs.readFileSync(`${dir}/master.m3u8`, 'utf8'); } catch { continue; }
      const bw = Number((m.match(/BANDWIDTH=(\d+)/) || [])[1] || 0);
      if (bw < 100e6) continue;
      const main = fs.readFileSync(`${dir}/main.m3u8`, 'utf8');
      const secs = [...main.matchAll(/#EXTINF:([\d.]+)/g)].reduce((s, x) => s + Number(x[1]), 0) || 1;
      const bytes = fs.readdirSync(dir).filter(f => /^seg\d+\.m4s$/.test(f)).reduce((s, f) => s + fs.statSync(`${dir}/${f}`).size, 0);
      const real = Math.ceil(bytes * 8 / secs * 1.2);
      const twin = `${c.dir}-realbw`;
      fs.mkdirSync(`${process.env.EXPORT}/${twin}`, { recursive: true });
      for (const f of fs.readdirSync(dir)) fs.copyFileSync(`${dir}/${f}`, `${process.env.EXPORT}/${twin}/${f}`);
      fs.writeFileSync(`${process.env.EXPORT}/${twin}/master.m3u8`, m.replace(/BANDWIDTH=\d+/g, `BANDWIDTH=${real}`).replace(/AVERAGE-BANDWIDTH=\d+/g, `AVERAGE-BANDWIDTH=${real}`));
      cases.push({ ...c, id: `${c.id}-realbw`, dir: twin, label: `${c.label} (real bandwidth)` });
      console.log(`${c.label}: BANDWIDTH ${bw} → twin with ${real}`);
    }
    fs.writeFileSync(`${process.env.EXPORT}/cases.json`, JSON.stringify(cases, null, 1));
    console.log(`\n${cases.length} streams saved for the app's playback test`);
  }
  console.log(`\n${results.length - bad.length}/${results.length} OK over ${rounds} round(s)`);
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
