// Casting: DLNA TVs (discovered via SSDP) and Apple TV via Home Assistant.
// The server controls the receiver and reports the watch position to Jellyfin,
// so it keeps working when the phone that started playback is locked.
'use strict';
const dgram = require('node:dgram');

module.exports = function createCast({ CFG, jfAuthHeader }) {
  const xmlEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  const xmlUnesc = s => String(s ?? '').replace(/&(lt|gt|quot|apos|amp);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[e]));
  const tag = (xml, name) => { const m = xml.match(new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${name}>`)); return m ? xmlUnesc(m[1].trim()) : ''; };
  const hms = sec => { sec = Math.max(0, Math.floor(sec)); return `${Math.floor(sec / 3600)}:${String(Math.floor(sec % 3600 / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`; };
  const parseHms = t => { if (!t || /NOT_IMPLEMENTED/.test(t)) return 0; const p = t.split(':').map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : 0; };
  const err = (status, msg) => Object.assign(new Error(msg), { status });

  // ---------------- DLNA ----------------
  const dlnaDevices = new Map(); // id -> device
  let lastScan = 0, scanning = null;

  function ssdpSearch(ms = 2500) {
    return new Promise(resolve => {
      const locs = new Set();
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      const done = () => { try { sock.close(); } catch {} resolve([...locs]); };
      sock.on('message', buf => {
        const m = buf.toString().match(/^location:\s*(\S+)/im);
        if (m) locs.add(m[1]);
      });
      sock.on('error', done);
      sock.bind(0, () => {
        try {
          sock.setMulticastTTL(2);
          if (CFG.castIface) sock.setMulticastInterface(CFG.castIface);
        } catch {}
        const msg = Buffer.from('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n');
        sock.send(msg, 1900, '239.255.255.250');
        setTimeout(() => sock.send(msg, 1900, '239.255.255.250'), 400);
      });
      setTimeout(done, ms);
    });
  }

  async function describe(location) {
    const r = await fetch(location, { signal: AbortSignal.timeout(3000) });
    const xml = await r.text();
    const base = tag(xml, 'URLBase') || location;
    const services = {};
    for (const m of xml.matchAll(/<service>([\s\S]*?)<\/service>/g)) {
      const type = tag(m[1], 'serviceType');
      const ctrl = tag(m[1], 'controlURL');
      if (/AVTransport/.test(type)) services.avt = { type, url: new URL(ctrl, base).href };
      if (/RenderingControl/.test(type)) services.rc = { type, url: new URL(ctrl, base).href };
      if (/ConnectionManager/.test(type)) services.cm = { type, url: new URL(ctrl, base).href };
    }
    if (!services.avt) return null;
    const dev = {
      id: 'dlna:' + (tag(xml, 'UDN').replace(/^uuid:/, '') || location),
      kind: 'dlna',
      name: tag(xml, 'friendlyName') || 'TV',
      model: [tag(xml, 'manufacturer'), tag(xml, 'modelName')].filter(Boolean).join(' '),
      services,
      mimes: [],
    };
    if (services.cm) {
      try {
        const res = await soap(services.cm, 'GetProtocolInfo', {});
        dev.mimes = [...new Set(tag(res, 'Sink').split(',').map(p => p.split(':')[2]).filter(Boolean))];
      } catch {}
    }
    return dev;
  }

  async function scanDlna(force) {
    if (!force && Date.now() - lastScan < 60e3 && dlnaDevices.size) return;
    if (scanning) return scanning;
    scanning = (async () => {
      const locs = await ssdpSearch();
      const found = await Promise.all(locs.map(l => describe(l).catch(() => null)));
      const seen = new Set();
      for (const d of found.filter(Boolean)) { dlnaDevices.set(d.id, d); seen.add(d.id); }
      // drop devices that haven't answered for 10 min
      for (const [id, d] of dlnaDevices) { if (seen.has(id)) d.seen = Date.now(); else if (Date.now() - (d.seen || 0) > 600e3) dlnaDevices.delete(id); }
      lastScan = Date.now();
    })().finally(() => { scanning = null; });
    return scanning;
  }

  async function soap(svc, action, args) {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${svc.type}">${Object.entries(args).map(([k, v]) => `<${k}>${xmlEsc(v)}</${k}>`).join('')}</u:${action}></s:Body></s:Envelope>`;
    const r = await fetch(svc.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${svc.type}#${action}"` },
      body,
      signal: AbortSignal.timeout(8000),
    });
    const text = await r.text();
    if (!r.ok) throw err(502, `Tv:n svarade fel på ${action} (${tag(text, 'errorCode') || r.status} ${tag(text, 'errorDescription')})`.trim());
    return text;
  }

  // ---------------- Home Assistant (Apple TV) ----------------
  const haOn = () => !!(CFG.haUrl && CFG.haToken);
  async function ha(path, body) {
    const r = await fetch(CFG.haUrl + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + CFG.haToken, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const t = await r.text();
    if (!r.ok) throw err(502, `Home Assistant ${r.status}: ${t.slice(0, 200)}`);
    try { return JSON.parse(t); } catch { return t; }
  }
  let haCache = { t: 0, list: [] };
  async function haDevices() {
    if (!haOn()) return [];
    if (Date.now() - haCache.t < 60e3) return haCache.list;
    const tpl = `[{% for e in integration_entities('apple_tv') if e.startswith('media_player.') and 'Apple TV' in (device_attr(e, 'model') or '') %}{"id": {{ e | tojson }}, "name": {{ (state_attr(e, 'friendly_name') or e) | tojson }}, "model": {{ device_attr(e, 'model') | tojson }}}{{ ',' if not loop.last }}{% endfor %}]`;
    const out = await ha('/template', { template: tpl });
    const list = (typeof out === 'string' ? JSON.parse(out) : out).map(d => ({ id: 'ha:' + d.id, entity: d.id, kind: 'airplay', name: d.name, model: d.model }));
    haCache = { t: Date.now(), list };
    return list;
  }

  // ---------------- Jellyfin ----------------
  async function jf(s, path, { method = 'GET', body } = {}) {
    const r = await fetch(CFG.jellyfin + path, {
      method,
      headers: { Authorization: jfAuthHeader(s), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) throw err(502, `Jellyfin ${r.status} på ${path.split('?')[0]}`);
    const t = await r.text();
    return t ? JSON.parse(t) : null;
  }

  function profileFor(dev, { burnSubs, bitrate }) {
    const fmts = ['srt', 'subrip', 'ass', 'ssa', 'vtt', 'pgssub', 'dvdsub', 'dvbsub', 'sub'];
    // No burn-in: embed (original file) or deliver separately (ignored) – otherwise
    // Jellyfin 12 burns in the user's default subtitle even when "none" was chosen.
    const subs = burnSubs ? [] : [...fmts.map(f => ({ Format: f, Method: 'Embed' })), ...fmts.map(f => ({ Format: f, Method: 'External' }))];
    if (dev.kind === 'airplay') {
      return {
        MaxStreamingBitrate: bitrate, MaxStaticBitrate: bitrate,
        DirectPlayProfiles: [{ Container: 'mp4,m4v,mov', Type: 'Video', VideoCodec: 'h264,hevc', AudioCodec: 'aac,ac3,eac3,mp3,alac,flac' }],
        // TrueHD/DTS → Apple Lossless 7.1; DD+ Atmos and Dolby Vision 5/8 are copied untouched
        TranscodingProfiles: [{ Container: 'mp4', Type: 'Video', VideoCodec: 'hevc,h264', AudioCodec: 'alac,eac3,ac3,aac', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: '8', MinSegments: '2', BreakOnNonKeyFrames: true }],
        CodecProfiles: [{ Type: 'Video', Codec: 'hevc', Conditions: [{ Condition: 'EqualsAny', Property: 'VideoRangeType', Value: 'SDR|HDR10|HDR10Plus|HLG|DOVI|DOVIWithHDR10|DOVIWithHLG|DOVIWithSDR|DOVIWithHDR10Plus', IsRequired: false }] }],
        ContainerProfiles: [],
        // text subtitles as HLS renditions (the Apple TV shows them itself); only image subtitles are burned in
        SubtitleProfiles: burnSubs ? [{ Format: 'vtt', Method: 'Hls' }] : [{ Format: 'vtt', Method: 'Hls' }, ...['pgssub', 'dvdsub', 'dvbsub'].map(f => ({ Format: f, Method: 'External' }))],
      };
    }
    const m = dev.mimes.join(' ');
    const containers = [];
    if (!m || /matroska|mkv/.test(m)) containers.push('mkv');
    if (!m || /mp4/.test(m)) containers.push('mp4', 'm4v');
    if (!m || /mp2t|mpeg-tts|mpeg|mts/.test(m)) containers.push('ts', 'mpegts', 'm2ts');
    if (/avi/.test(m)) containers.push('avi');
    return {
      MaxStreamingBitrate: bitrate, MaxStaticBitrate: bitrate,
      DirectPlayProfiles: [{ Container: containers.join(','), Type: 'Video', VideoCodec: 'h264,hevc,mpeg2video,mpeg4,vp9,av1', AudioCodec: 'aac,ac3,eac3,mp3,mp2,pcm' }],
      TranscodingProfiles: [{ Container: 'ts', Type: 'Video', VideoCodec: 'h264,hevc', AudioCodec: 'ac3,aac', Protocol: 'http', Context: 'Streaming', MaxAudioChannels: '6', BreakOnNonKeyFrames: false }],
      CodecProfiles: [], ContainerProfiles: [],
      SubtitleProfiles: subs,
    };
  }

  // ---------------- sessioner ----------------
  const casts = new Map(); // userId -> cast

  async function buildStream(s, c, startSec) {
    const item = c.item;
    const ms0 = (item.MediaSources || [])[0];
    const ask = burnSubs => {
      const body = playbackBody(s, c, startSec, burnSubs);
      return jf(s, `/Items/${item.Id}/PlaybackInfo?userId=${s.userId}`, { method: 'POST', body });
    };
    let info = await ask(false);
    if (info.ErrorCode) throw err(400, 'Jellyfin: ' + info.ErrorCode);
    // nothing chosen → use the user's default subtitle from Jellyfin
    if (c.subIndex == null) c.subIndex = info.MediaSources[0].DefaultSubtitleStreamIndex ?? -1;
    const subStream = c.subIndex >= 0 && ms0 && ms0.MediaStreams.find(x => x.Type === 'Subtitle' && x.Index === c.subIndex);
    // Burn in when: AirPlay, external subtitle file (Bazarr), or when the stream is transcoded anyway (TS can't carry subtitles).
    // Original file + embedded subtitle → the TV shows it itself.
    const isImage = !!subStream && ['pgssub', 'dvdsub', 'dvbsub', 'vobsub'].includes((subStream.Codec || '').toLowerCase());
    const burnSubs = !!subStream && (c.dev.kind === 'airplay' ? isImage : (subStream.IsExternal || !!info.MediaSources[0].TranscodingUrl));
    if (burnSubs) info = await ask(true);
    if (info.ErrorCode) throw err(400, 'Jellyfin: ' + info.ErrorCode);
    return streamFrom(s, c, info, startSec, burnSubs);
  }

  function playbackBody(s, c, startSec, burnSubs) {
    const body = {
      UserId: s.userId, MaxStreamingBitrate: c.bitrate,
      // AirPlay/HLS has an absolute timeline (we seek after start); progressive DLNA transcoding starts at the right point
      StartTimeTicks: c.dev.kind === 'dlna' ? Math.round(startSec * 1e7) : 0,
      AutoOpenLiveStream: true, EnableDirectPlay: true, EnableDirectStream: true, EnableTranscoding: true,
      AllowVideoStreamCopy: true, AllowAudioStreamCopy: true,
      DeviceProfile: profileFor(c.dev, { burnSubs, bitrate: c.bitrate }),
      // Jellyfin 12 only respects the chosen audio/subtitle when MediaSourceId is given
      MediaSourceId: (c.item.MediaSources && c.item.MediaSources[0] && c.item.MediaSources[0].Id) || c.item.Id,
    };
    if (c.audioIndex != null) body.AudioStreamIndex = c.audioIndex;
    if (c.subIndex != null) body.SubtitleStreamIndex = c.subIndex;
    return body;
  }

  function streamFrom(s, c, info, startSec, burnSubs) {
    const item = c.item;
    const ms = info.MediaSources[0];
    const pub = CFG.publicUrl;
    let url, mode, mime, features;
    if (ms.SupportsDirectPlay && !ms.TranscodingUrl) {
      mode = 'direct';
      const cont = (ms.Container || 'mkv').split(',')[0];
      const ext = cont === 'mpegts' ? 'ts' : cont;
      url = `${pub}/jf/Videos/${item.Id}/stream.${ext}?static=true&MediaSourceId=${ms.Id}&PlaySessionId=${info.PlaySessionId}&ApiKey=${s.token}&mhdlna=seek`;
      mime = { mkv: 'video/x-matroska', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', ts: 'video/mp2t', avi: 'video/avi' }[ext] || 'video/x-matroska';
      features = 'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000';
    } else {
      mode = 'transcode';
      url = pub + '/jf' + ms.TranscodingUrl + (ms.TranscodingUrl.includes('?') ? '&' : '?') + 'mhdlna=stream';
      mime = c.dev.kind === 'airplay' ? 'application/vnd.apple.mpegurl' : 'video/mp2t';
      features = 'DLNA.ORG_OP=00;DLNA.ORG_CI=1;DLNA.ORG_FLAGS=01100000000000000000000000000000';
    }
    const reasons = (ms.TranscodingUrl || '').match(/TranscodeReasons=([^&]+)/);
    return {
      url, mode, mime, features, msId: ms.Id, playSessionId: info.PlaySessionId,
      // HLS and direct files have absolute time; progressive transcoding starts at 0 at StartTimeTicks
      offset: mode === 'transcode' && c.dev.kind === 'dlna' ? startSec : 0,
      reasons: reasons ? decodeURIComponent(reasons[1]) : '',
      burnSubs,
    };
  }

  async function sendToDevice(c, st) {
    const title = c.item.Type === 'Episode' ? `${c.item.SeriesName} – S${c.item.ParentIndexNumber}E${c.item.IndexNumber} ${c.item.Name}` : c.item.Name;
    if (c.dev.kind === 'airplay') {
      await ha('/services/media_player/play_media', { entity_id: c.dev.entity, media_content_id: st.url, media_content_type: 'video' });
      if (c.startSec > 5) {
        const at = c.startSec;
        setTimeout(() => ha('/services/media_player/media_seek', { entity_id: c.dev.entity, seek_position: at }).catch(() => {}), 5000);
      }
      return;
    }
    const avt = c.dev.services.avt;
    const didl = `<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:dlna="urn:schemas-dlna-org:metadata-1-0/"><item id="rularr" parentID="0" restricted="1"><dc:title>${xmlEsc(title)}</dc:title><upnp:class>object.item.videoItem.movie</upnp:class><res protocolInfo="http-get:*:${st.mime}:${st.features}"${c.item.RunTimeTicks ? ` duration="${hms(c.item.RunTimeTicks / 1e7)}.000"` : ''}>${xmlEsc(st.url)}</res></item></DIDL-Lite>`;
    await soap(avt, 'Stop', { InstanceID: 0 }).catch(() => {});
    await soap(avt, 'SetAVTransportURI', { InstanceID: 0, CurrentURI: st.url, CurrentURIMetaData: didl });
    await soap(avt, 'Play', { InstanceID: 0, Speed: 1 });
    if (st.mode === 'direct' && c.startSec > 5) {
      // wait until the TV is actually playing before seeking
      for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 1000));
        const ti = await soap(avt, 'GetTransportInfo', { InstanceID: 0 }).catch(() => '');
        if (tag(ti, 'CurrentTransportState') === 'PLAYING') break;
      }
      await soap(avt, 'Seek', { InstanceID: 0, Unit: 'REL_TIME', Target: hms(c.startSec) }).catch(() => {});
    }
  }

  async function killEncoding(s, st) {
    if (!st || st.mode !== 'transcode') return;
    await fetch(`${CFG.jellyfin}/Videos/ActiveEncodings?deviceId=${encodeURIComponent(s.deviceId)}&playSessionId=${st.playSessionId}`, { method: 'DELETE', headers: { Authorization: jfAuthHeader(s) } }).catch(() => {});
  }

  function reportBody(c, pos, paused) {
    return {
      ItemId: c.item.Id, MediaSourceId: c.stream.msId, PlaySessionId: c.stream.playSessionId,
      PositionTicks: Math.round(pos * 1e7), IsPaused: !!paused, CanSeek: true,
      PlayMethod: c.stream.mode === 'direct' ? 'DirectPlay' : 'Transcode',
      AudioStreamIndex: c.audioIndex, SubtitleStreamIndex: c.subIndex,
    };
  }

  async function rawStatus(c) {
    if (c.dev.kind === 'airplay') {
      const st = await ha('/states/' + c.dev.entity);
      const a = st.attributes || {};
      let pos = a.media_position || 0;
      if (st.state === 'playing' && a.media_position_updated_at) pos += (Date.now() - new Date(a.media_position_updated_at)) / 1000;
      const state = { playing: 'PLAYING', paused: 'PAUSED', idle: 'STOPPED', standby: 'STOPPED', off: 'STOPPED' }[st.state] || 'TRANSITIONING';
      return { state, pos, duration: a.media_duration || 0, volume: a.volume_level != null ? Math.round(a.volume_level * 100) : null };
    }
    const avt = c.dev.services.avt;
    const [ti, pi] = await Promise.all([soap(avt, 'GetTransportInfo', { InstanceID: 0 }), soap(avt, 'GetPositionInfo', { InstanceID: 0 })]);
    let volume = null;
    if (c.dev.services.rc) {
      try { volume = Number(tag(await soap(c.dev.services.rc, 'GetVolume', { InstanceID: 0, Channel: 'Master' }), 'CurrentVolume')); } catch {}
    }
    const raw = tag(ti, 'CurrentTransportState');
    const state = { PLAYING: 'PLAYING', PAUSED_PLAYBACK: 'PAUSED', STOPPED: 'STOPPED', NO_MEDIA_PRESENT: 'STOPPED', TRANSITIONING: 'TRANSITIONING' }[raw] || raw;
    return { state, pos: parseHms(tag(pi, 'RelTime')), duration: parseHms(tag(pi, 'TrackDuration')), volume, uri: tag(pi, 'TrackURI') };
  }

  async function status(s) {
    const c = casts.get(s.userId);
    if (!c) return { active: false };
    let r;
    try { r = await rawStatus(c); } catch (e) { r = { state: 'UNKNOWN', pos: c.lastPos - c.stream.offset, error: e.message }; }
    const pos = c.stream.offset + (r.pos || 0);
    if (r.state === 'PLAYING' || r.state === 'PAUSED') { c.lastPos = pos; c.everPlayed = true; }
    return {
      active: true, device: { id: c.dev.id, name: c.dev.name, kind: c.dev.kind },
      item: { Id: c.item.Id, Name: c.item.Name, Type: c.item.Type, SeriesName: c.item.SeriesName, SeriesId: c.item.SeriesId, ParentIndexNumber: c.item.ParentIndexNumber, IndexNumber: c.item.IndexNumber, ProductionYear: c.item.ProductionYear, ImageTags: c.item.ImageTags, BackdropImageTags: c.item.BackdropImageTags, ParentBackdropItemId: c.item.ParentBackdropItemId, ParentBackdropImageTags: c.item.ParentBackdropImageTags, RunTimeTicks: c.item.RunTimeTicks },
      state: c.busy ? 'TRANSITIONING' : r.state,
      position: c.busy ? c.lastPos : pos,
      duration: c.item.RunTimeTicks ? c.item.RunTimeTicks / 1e7 : (r.duration || 0) + c.stream.offset,
      volume: r.volume, mode: c.stream.mode, reasons: c.stream.reasons, burnSubs: c.stream.burnSubs,
      audioIndex: c.audioIndex, subIndex: c.subIndex, error: r.error || c.error || null,
    };
  }

  // monitoring: report to Jellyfin every 10 seconds, stop when the TV has stopped
  function startWatch(s, c) {
    clearInterval(c.timer);
    let stoppedTicks = 0;
    c.timer = setInterval(async () => {
      if (c.busy) return;
      const st = await status(s).catch(() => null);
      if (!st || !st.active || casts.get(s.userId) !== c) return clearInterval(c.timer);
      if (st.state === 'PLAYING' || st.state === 'PAUSED') {
        stoppedTicks = 0;
        jf(s, '/Sessions/Playing/Progress', { method: 'POST', body: reportBody(c, st.position, st.state === 'PAUSED') }).catch(() => {});
      } else if (st.state === 'STOPPED' && c.everPlayed) {
        if (++stoppedTicks >= 2) end(s, c, false);
      }
    }, 10000);
  }

  async function end(s, c, stopDevice) {
    clearInterval(c.timer);
    if (casts.get(s.userId) === c) casts.delete(s.userId);
    if (stopDevice) {
      try {
        if (c.dev.kind === 'airplay') await ha('/services/media_player/media_stop', { entity_id: c.dev.entity });
        else await soap(c.dev.services.avt, 'Stop', { InstanceID: 0 });
      } catch {}
    }
    await jf(s, '/Sessions/Playing/Stopped', { method: 'POST', body: reportBody(c, c.lastPos, false) }).catch(() => {});
    await killEncoding(s, c.stream);
  }

  async function play(s, { deviceId, itemId, startSec = 0, audioIndex, subIndex, bitrate, dryRun }) {
    let dev = deviceId.startsWith('ha:') ? (await haDevices()).find(d => d.id === deviceId) : dlnaDevices.get(deviceId);
    if (!dev && deviceId.startsWith('dlna:')) { await scanDlna(true); dev = dlnaDevices.get(deviceId); }
    if (!dev) throw err(404, 'Hittar inte mottagaren – är den påslagen?');
    const item = await jf(s, `/Items/${itemId}?userId=${s.userId}`);
    if (dryRun) {
      // only shows what would be sent – nothing is played
      const c = { dev, item, startSec: Number(startSec) || 0, audioIndex: audioIndex ?? null, subIndex: subIndex ?? null, bitrate: Math.min(Number(bitrate) || 120e6, 120e6) };
      const st = await buildStream(s, c, c.startSec);
      return { dryRun: true, device: dev.name, mode: st.mode, reasons: st.reasons, burnSubs: st.burnSubs, subIndex: c.subIndex, mime: st.mime, offset: st.offset, url: st.url.replace(/(ApiKey|api_key)=[^&]+/gi, '$1=***') };
    }
    const old = casts.get(s.userId);
    if (old) await end(s, old, old.dev.id !== dev.id);
    const c = {
      dev, item, startSec: Number(startSec) || 0, lastPos: Number(startSec) || 0,
      audioIndex: audioIndex ?? null, subIndex: subIndex ?? null,
      bitrate: Math.min(Number(bitrate) || 120e6, 120e6), busy: true, everPlayed: false,
    };
    casts.set(s.userId, c);
    try {
      c.stream = await buildStream(s, c, c.startSec);
      await sendToDevice(c, c.stream);
      await jf(s, '/Sessions/Playing', { method: 'POST', body: reportBody(c, c.startSec, false) }).catch(() => {});
    } catch (e) {
      casts.delete(s.userId);
      if (c.stream) await killEncoding(s, c.stream);
      throw e;
    } finally { c.busy = false; }
    startWatch(s, c);
    return status(s);
  }

  async function control(s, { action, value }) {
    const c = casts.get(s.userId);
    if (!c) throw err(404, 'Ingen pågående casting');
    const air = c.dev.kind === 'airplay';
    const avt = c.dev.services && c.dev.services.avt;
    switch (action) {
      case 'play':
        if (air) await ha('/services/media_player/media_play', { entity_id: c.dev.entity });
        else await soap(avt, 'Play', { InstanceID: 0, Speed: 1 });
        break;
      case 'pause':
        if (air) await ha('/services/media_player/media_pause', { entity_id: c.dev.entity });
        else await soap(avt, 'Pause', { InstanceID: 0 });
        break;
      case 'stop':
        await end(s, c, true);
        return { active: false };
      case 'volume': {
        const v = Math.max(0, Math.min(100, Math.round(Number(value))));
        if (air) await ha('/services/media_player/volume_set', { entity_id: c.dev.entity, volume_level: v / 100 });
        else if (c.dev.services.rc) await soap(c.dev.services.rc, 'SetVolume', { InstanceID: 0, Channel: 'Master', DesiredVolume: v });
        break;
      }
      case 'seek': {
        const target = Math.max(0, Number(value) || 0);
        if (c.stream.mode === 'direct' || air) {
          if (air) await ha('/services/media_player/media_seek', { entity_id: c.dev.entity, seek_position: target - c.stream.offset });
          else await soap(avt, 'Seek', { InstanceID: 0, Unit: 'REL_TIME', Target: hms(target) });
          c.lastPos = target;
        } else {
          // progressive transcoding can't seek – restart the stream from the new position
          await restart(s, c, target);
        }
        break;
      }
      case 'tracks': {
        if (value && 'audioIndex' in value) c.audioIndex = value.audioIndex;
        if (value && 'subIndex' in value) c.subIndex = value.subIndex;
        await restart(s, c, c.lastPos);
        break;
      }
      default: throw err(400, 'Okänd åtgärd');
    }
    return status(s);
  }

  async function restart(s, c, at) {
    c.busy = true;
    const old = c.stream;
    try {
      c.startSec = at; c.lastPos = at;
      c.stream = await buildStream(s, c, at);
      await sendToDevice(c, c.stream);
      await killEncoding(s, old);
    } catch (e) { c.error = e.message; throw e; } finally { c.busy = false; }
  }

  async function devices(force) {
    const [dl, ha] = await Promise.all([
      scanDlna(force).then(() => [...dlnaDevices.values()]).catch(() => []),
      haDevices().catch(() => []),
    ]);
    return {
      // only receivers that can show video (Sonos and other speakers are filtered out)
      devices: [...ha, ...dl.filter(d => !d.mimes.length || d.mimes.some(m => m.startsWith('video/')))].map(d => ({ id: d.id, name: d.name, kind: d.kind, model: d.model })),
      homeAssistant: haOn(),
    };
  }

  // warm up the list at start
  // no automatic discovery at start – the TV is only contacted when someone opens "Play on"

  return { devices, play, control, status };
};
