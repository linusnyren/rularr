// Codec check for the Apple TV app – run by codec-check.sh against a throwaway Jellyfin with generated test files.
// For each file, and for both device profiles (Apple TV 4K / Apple TV HD), it asks Jellyfin exactly like the app does,
// follows the answer to the real stream (master playlist → init + first segment) and checks with ffprobe that an
// Apple TV can play what arrives – and that nothing is converted that didn't need to be.
'use strict';
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
// Rularr's own master playlist rewrite (what the Apple TV really gets through Rularr)
const { rewriteMaster } = require(process.env.RULARR_HLS || '/rularr/hls.js');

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
  'v-hevc10-hdr10.mkv':   { '4k': 'copy', hd: 'encode', hdr: { '4k': true } },
  'v-hevc12.mkv':         { '4k': 'encode', hd: 'encode' },
  'v-av1.mkv':            { '4k': 'encode', hd: 'encode' },
  'v-vp9.webm':           { '4k': 'encode', hd: 'encode' },
  'v-mpeg2.ts':           { '4k': 'encode', hd: 'encode' },
  'v-mpeg4.avi':          { '4k': 'encode', hd: 'encode', audio: 'mp3' },
  'a-aac-51.mkv':         { '4k': 'copy', hd: 'copy', audio: 'aac', channels: 6 },
  'a-ac3-51.mkv':         { '4k': 'copy', hd: 'copy', audio: 'ac3', channels: 6 },
  'a-eac3-51.mkv':        { '4k': 'copy', hd: 'copy', audio: 'eac3', channels: 6 },
  'a-dts-51.mkv':         { '4k': 'copy', hd: 'copy', audio: 'alac', channels: 6 },
  'a-truehd-51.mkv':      { '4k': 'copy', hd: 'copy', audio: 'alac', channels: 6 },
  'a-flac-51.mkv':        { '4k': 'copy', hd: 'copy', audio: 'flac', channels: 6 },
  'a-pcm.mkv':            { '4k': 'copy', hd: 'copy', audio: 'alac' },
  'a-opus.mkv':           { '4k': 'copy', hd: 'copy', audio: 'alac' },
  'a-vorbis.mkv':         { '4k': 'copy', hd: 'copy', audio: 'alac' },
  'a-mp3.mkv':            { '4k': 'copy', hd: 'copy', audio: 'mp3' },
  's-srt.mkv':            { '4k': 'copy', hd: 'copy', sub: true },
  's-ass.mkv':            { '4k': 'copy', hd: 'copy', sub: true },
  's-movtext.mp4':        { '4k': 'copy', hd: 'copy', sub: true },
  's-external.mp4':       { '4k': 'copy', hd: 'copy', sub: true },
  'm-multiaudio.mkv':     { '4k': 'copy', hd: 'copy', tracks: { 1: 'eac3', 2: 'alac', 3: 'aac' } },
};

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
    if (i > 90) throw new Error('Jellyfin did not start');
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
  return { format: j.format.format_name, streams: j.streams };
}

async function fetchTo(url, file) {
  const r = await fetch(url, { headers: { Authorization: auth() }, signal: AbortSignal.timeout(180000) });
  if (!r.ok) throw new Error(`${url.split('?')[0].slice(-60)} → ${r.status}`);
  const b = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(file, b);
  return b;
}

async function check(item, user, variant, { audioIndex, subIndex, label }) {
  const name = item.Path.split('/').pop();
  const profile = JSON.parse(JSON.stringify(PROFILES[variant]));
  const body = { UserId: user, MaxStreamingBitrate: profile.MaxStreamingBitrate, MediaSourceId: item.Id, EnableDirectPlay: true,
                 EnableDirectStream: true, EnableTranscoding: true, AllowVideoStreamCopy: true, AllowAudioStreamCopy: true,
                 AutoOpenLiveStream: true, DeviceProfile: profile, SubtitleStreamIndex: subIndex ?? -1 };
  if (audioIndex != null) body.AudioStreamIndex = audioIndex;
  const info = await api(`/Items/${item.Id}/PlaybackInfo?userId=${user}`, { method: 'POST', body });
  const ms = info.MediaSources[0];
  const res = { name: label || name, variant, problems: [] };
  const src = ms.MediaStreams || [];
  const srcVideo = src.find(s => s.Type === 'Video');
  const tag = `${variant}-${(label || name).replace(/[^\w.-]/g, '_')}`;
  let streams, subOk = null;
  if (!ms.TranscodingUrl) {
    // direct play: the Apple TV gets the file itself
    res.mode = 'direct play';
    const f = `${OUT}/${tag}.bin`;
    await fetchTo(`${JF}/Videos/${item.Id}/stream?static=true&MediaSourceId=${ms.Id}&api_key=${token}`, f);
    const p = probe(f);
    if (!/mp4|mov/.test(p.format)) res.problems.push(`direct play of a ${p.format} file`);
    streams = p.streams;
    subOk = streams.some(s => s.codec_type === 'subtitle' && s.codec_name === 'mov_text');
  } else {
    const reasons = (new URL(ms.TranscodingUrl, JF).searchParams.get('TranscodeReasons') || '').split(',').filter(Boolean);
    // like the app: a text subtitle delivered separately (ASS/SSA) is added to the stream by Rularr
    const chosen = (ms.MediaStreams || []).find(s => s.Type === 'Subtitle' && s.Index === subIndex);
    const extSub = chosen && chosen.DeliveryMethod === 'External' && chosen.IsTextSubtitleStream;
    if (chosen && chosen.DeliveryMethod === 'Encode') res.problems.push(`subtitle ${chosen.Codec} burned in`);
    const master = abs(ms.TranscodingUrl + (extSub ? `&RularrExternalSub=${chosen.Index}` : ''), JF);
    const mu = new URL(master);
    const m = rewriteMaster(await (await fetch(master, { headers: { Authorization: auth() } })).text(),
                            { appleTv: true, query: mu.searchParams, itemId: (mu.pathname.match(/\/videos\/([^/]+)\//i) || [])[1] }).text;
    const variantUri = m.split('\n').find(l => l && !l.startsWith('#'));
    if (!variantUri) throw new Error('no variant in master playlist');
    const vUrl = abs(variantUri, master);
    const pl = await (await fetch(vUrl, { headers: { Authorization: auth() } })).text();
    const init = (pl.match(/#EXT-X-MAP:URI="([^"]+)"/) || [])[1];
    const seg = pl.split('\n').find(l => l && !l.startsWith('#'));
    const parts = [];
    if (init) parts.push(await fetchTo(abs(init, vUrl), `${OUT}/${tag}.init`));
    parts.push(await fetchTo(abs(seg, vUrl), `${OUT}/${tag}.seg`));
    const f = `${OUT}/${tag}.mp4`;
    fs.writeFileSync(f, Buffer.concat(parts));
    const p = probe(f);
    streams = p.streams;
    res.mode = reasons.some(r => /^Video|ContainerBitrate|Interlaced|RefFrames|AnamorphicVideo/.test(r)) ? 'transcode' : 'remux';
    res.reasons = reasons.join(',');
    if (!/mp4|mov/.test(p.format)) res.problems.push(`stream container ${p.format}`);
    if (!init) res.problems.push('not fMP4 HLS (no EXT-X-MAP)');
    // subtitles as a WebVTT rendition in the stream
    const subLine = m.split('\n').find(l => l.startsWith('#EXT-X-MEDIA:TYPE=SUBTITLES'));
    if (subLine) {
      const subPl = abs(subLine.match(/URI="([^"]+)"/)[1], master);
      const sp = await (await fetch(subPl, { headers: { Authorization: auth() } })).text();
      const vttUri = sp.split('\n').find(l => l && !l.startsWith('#'));
      const vtt = vttUri ? await (await fetch(abs(vttUri, subPl), { headers: { Authorization: auth() } })).text() : '';
      subOk = /WEBVTT/.test(vtt) && /codec check|subtitle/i.test(vtt);
      if (!subOk) res.subDetail = `playlist ${subPl.split('?')[0].slice(-60)}: ${sp.slice(0, 80).replace(/\n/g, ' ')}`;
    } else { subOk = false; res.subDetail = `no subtitle rendition (delivery ${chosen ? chosen.DeliveryMethod : 'none'}, text ${chosen && chosen.IsTextSubtitleStream})`; }
  }
  await api(`/Videos/ActiveEncodings?deviceId=${DEVICE}&playSessionId=${info.PlaySessionId}`, { method: 'DELETE' }).catch(() => {});

  const v = streams.find(s => s.codec_type === 'video');
  const a = streams.find(s => s.codec_type === 'audio');
  res.out = `${v ? v.codec_name : '-'}${v && /smpte2084|arib-std-b67/.test(v.color_transfer || '') ? ' HDR' : ''} / ${a ? `${a.codec_name} ${a.channels}ch` : '-'}`;
  if (!v || !OK_VIDEO[variant].includes(v.codec_name)) res.problems.push(`video ${v ? v.codec_name : 'missing'} not playable`);
  if (v && v.codec_name === 'h264' && /10/.test(v.pix_fmt || '')) res.problems.push('10-bit H.264 not playable');
  if (v && v.codec_name === 'hevc' && /12|422|444/.test(v.pix_fmt || '')) res.problems.push(`HEVC ${v.pix_fmt} not playable`);
  if (!a || !OK_AUDIO.includes(a.codec_name)) res.problems.push(`audio ${a ? a.codec_name : 'missing'} not playable`);

  const e = EXPECT[name] || {};
  const want = e[variant];
  const copied = res.mode !== 'transcode';
  if (want === 'copy' && !copied) res.problems.push(`video re-encoded needlessly (${res.reasons})`);
  if (want === 'copy' && v && srcVideo && v.codec_name !== srcVideo.Codec) res.problems.push(`video ${srcVideo.Codec} → ${v.codec_name}`);
  if (want === 'encode' && copied && v && srcVideo && v.codec_name === srcVideo.Codec && !OK_VIDEO[variant].includes(srcVideo.Codec)) res.problems.push('unplayable video passed through');
  const wantAudio = e.tracks && audioIndex != null ? e.tracks[audioIndex] : e.audio;
  if (wantAudio && a && a.codec_name !== wantAudio) res.problems.push(`audio ${a.codec_name}, expected ${wantAudio}`);
  if (e.channels && a && a.channels < e.channels) res.problems.push(`audio ${a.channels}ch, expected ${e.channels}ch`);
  if (e.hdr && e.hdr[variant] && !/HDR/.test(res.out)) res.problems.push('HDR lost');
  if (e.sub && !subOk) res.problems.push('subtitle missing from the stream' + (res.subDetail ? ` – ${res.subDetail}` : ''));
  return res;
}

(async () => {
  const { user, items } = await setup();
  const byName = Object.fromEntries(items.map(i => [i.Path.split('/').pop(), i]));
  const results = [];
  for (const variant of ['4k', 'hd']) {
    for (const name of Object.keys(EXPECT)) {
      const it = byName[name];
      if (!it) { results.push({ name, variant, problems: ['not found in the library'] }); continue; }
      const subs = (it.MediaStreams || []).filter(s => s.Type === 'Subtitle');
      const runs = EXPECT[name].tracks
        ? Object.keys(EXPECT[name].tracks).map(n => ({ audioIndex: Number(n), label: `${name} [audio ${n}]` }))
        : [{ subIndex: EXPECT[name].sub ? subs[0]?.Index : undefined }];
      for (const r of runs) {
        try { results.push(await check(it, user, variant, r)); }
        catch (err) { results.push({ name: r.label || name, variant, problems: [String(err.message || err)] }); }
      }
    }
  }
  const pad = (s, n) => String(s ?? '').padEnd(n);
  console.log('\n' + pad('file', 30) + pad('box', 5) + pad('how', 13) + pad('arrives as', 22) + 'result');
  for (const r of results) {
    console.log(pad(r.name, 30) + pad(r.variant, 5) + pad(r.mode, 13) + pad(r.out, 22) + (r.problems.length ? '✗ ' + r.problems.join('; ') : '✓'));
  }
  const bad = results.filter(r => r.problems.length);
  fs.writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 2));
  console.log(`\n${results.length - bad.length}/${results.length} OK`);
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
