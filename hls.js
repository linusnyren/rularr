// HLS master playlist rewriting – used by server.js for every master.m3u8 from Jellyfin, and by the Apple TV codec
// check (apple-tv/ci/codec-check.js) so the test runs exactly this code.
'use strict';

/**
 * @param {string} text      master.m3u8 from Jellyfin
 * @param {object} o
 * @param {boolean} o.appleTv   the request comes from an Apple TV (the app or AirPlay)
 * @param {URLSearchParams} o.query  the master playlist's query (SubtitleStreamIndex, MediaSourceId, SubtitleMethod …)
 * @param {string} o.itemId     the item id from the path (/videos/<id>/master.m3u8)
 * @returns {{ text: string, removed: number, addedSubtitle: boolean }}
 */
function rewriteMaster(text, { appleTv, query, itemId }) {
  const lines = text.split('\n');
  const out = [];
  let kept = 0;
  const hasSubs = lines.some(l => l.startsWith('#EXT-X-MEDIA:TYPE=SUBTITLES'));

  // A text subtitle Jellyfin can't convert inside the stream (ASS/SSA – delivered "External" so the video isn't
  // re-encoded just to burn it in): add it ourselves as an HLS rendition from Jellyfin's subtitle playlist, which
  // converts it to WebVTT. The Apple TV only shows subtitles that are part of the HLS stream. The player asks for this
  // with RularrExternalSub=<subtitle index> (it knows from PlaybackInfo that the chosen subtitle is text delivered
  // External – and Jellyfin leaves SubtitleStreamIndex out of the stream address then).
  const ext = query.get('RularrExternalSub');
  const subIndex = ext != null && /^\d+$/.test(ext) ? Number(ext) : -1;
  const burned = /encode/i.test(query.get('SubtitleMethod') || '');
  const msid = query.get('MediaSourceId') || itemId;
  const addSub = !hasSubs && subIndex >= 0 && !burned && !!msid;
  const forced = appleTv ? 'YES' : 'NO';
  const subLine = addSub
    ? `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="Subtitles",DEFAULT=${forced},AUTOSELECT=${forced},FORCED=${forced},` +
      `URI="${msid}/Subtitles/${subIndex}/subtitles.m3u8?SegmentLength=6"`
    : null;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-STREAM-INF')) {
      // with tone mapping on, Jellyfin adds SDR variants transcoded from 4K. Apple devices like to switch to them →
      // the copied stream is killed and everything stalls. They tone-map HDR themselves: keep only the original.
      if (kept++ === 0) {
        if (subLine) out.push(subLine);
        // a copied remux peaks far above its average; video Jellyfin encodes itself stays close to its target
        const encoded = /Video\w*NotSupported|VideoRange|VideoBitDepth|VideoLevel|VideoProfile/.test(query.get('TranscodeReasons') || '');
        out.push(peakBandwidth(subLine && !/SUBTITLES=/.test(l) ? l + ',SUBTITLES="subs"' : l, encoded ? 1.5 : 3), lines[i + 1]);
      }
      i++;
    } else if (l.startsWith('#EXT-X-MEDIA:TYPE=SUBTITLES')) {
      if (appleTv) {
        // the Apple TV only shows HLS subtitles; mark the chosen one (Jellyfin's DEFAULT=YES) FORCED so it shows even
        // when the Apple TV's own subtitle setting is off
        out.push(l.includes('DEFAULT=YES') ? l.replace('FORCED=NO', 'FORCED=YES').replace('AUTOSELECT=NO', 'AUTOSELECT=YES') : l);
      } else {
        // iPhone/iPad/Mac: the web player shows the chosen subtitle itself as a <track>; don't let Safari auto-enable
        // an HLS track too
        out.push(l.replace('DEFAULT=YES', 'DEFAULT=NO').replace('FORCED=YES', 'FORCED=NO').replace('AUTOSELECT=YES', 'AUTOSELECT=NO'));
      }
    } else out.push(l);
  }
  return { text: out.join('\n'), removed: Math.max(0, kept - 1), addedSubtitle: !!subLine };
}

/**
 * BANDWIDTH must be the stream's *peak* (HLS spec), but Jellyfin writes the file's average. A copied 4K remux
 * peaks far above that (The Fellowship of the Ring: 36 Mbit/s on average, 60+ in a battle scene) – AVPlayer then
 * reports "Segment exceeds specified bandwidth for variant" and stops, or drops the sound. Declare 3× the average
 * as the peak; AVERAGE-BANDWIDTH keeps the real average.
 */
function peakBandwidth(line, factor = 3) {
  const avg = Number((line.match(/AVERAGE-BANDWIDTH=(\d+)/) || [])[1] || (line.match(/[:,]BANDWIDTH=(\d+)/) || [])[1] || 0);
  if (!avg) return line;
  const peak = Math.min(avg * factor, 400e6);
  let out = line.replace(/([:,])BANDWIDTH=\d+/, `$1BANDWIDTH=${Math.round(peak)}`);
  if (!/AVERAGE-BANDWIDTH=/.test(out)) out = out.replace(/([:,]BANDWIDTH=\d+)/, `$1,AVERAGE-BANDWIDTH=${avg}`);
  return out;
}

/**
 * HLS WebVTT segments: Jellyfin tags them with MPEGTS:900000 (10 s, meant for its old TS format), but the fMP4 video
 * starts at 0 (-copyts -start_at_zero). Players follow the tag → the text would come 10 s late.
 */
function fixVttTimestamps(text) {
  return text.replace(/X-TIMESTAMP-MAP=MPEGTS:\d+,LOCAL:([0-9:.]+)/, 'X-TIMESTAMP-MAP=MPEGTS:0,LOCAL:$1');
}

module.exports = { rewriteMaster, fixVttTimestamps, peakBandwidth };
