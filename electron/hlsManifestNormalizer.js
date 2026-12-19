// Shared HLS Manifest Normalizer & Standby Segment Alignment Utilities
// Used by Electron local media proxy (`electron/main.js`) and Node unit/integration tests.

function parseHeightFromStreamInf(line) {
  const resMatch = line.match(/RESOLUTION=\s*(\d+)\s*x\s*(\d+)/i);
  if (resMatch) {
    const h = parseInt(resMatch[2], 10);
    if (Number.isFinite(h) && h > 0) return h;
  }
  const nameMatch = line.match(/NAME="\s*(\d{3,4})p\s*"/i);
  if (nameMatch) {
    const h = parseInt(nameMatch[1], 10);
    if (Number.isFinite(h) && h > 0) return h;
  }
  return 0;
}

function calibrateAnimeBandwidth(declaredBw, height) {
  const bw = Number(declaredBw);
  if (!Number.isFinite(bw) || bw <= 0 || !height || height <= 0) return declaredBw;
  // Many anime CDN hosts (nekotube, megavid, veloxcdn) inflate BANDWIDTH 2x-3x
  // above real VBR H.264/HEVC anime bitrates, causing ABR oscillation on cellular.
  if (height <= 360 && bw > 900_000) return Math.min(bw, 550_000);
  if (height > 360 && height <= 480 && bw > 1_400_000) return Math.min(bw, 750_000);
  if (height > 480 && height <= 720 && bw > 2_000_000) return Math.min(bw, 1_100_000);
  if (height > 720 && height <= 1080 && bw > 3_500_000) return Math.min(bw, 2_100_000);
  return bw;
}

function canonicalResLabel(height) {
  if (!height || height <= 0) return null;
  if (height <= 360) return '360p';
  if (height <= 480) return '480p';
  if (height <= 720) return '720p';
  if (height <= 1080) return '1080p';
  return `${height}p`;
}

function isMatchingAudioTrack(line, preferredAudio) {
  const wantDub = String(preferredAudio || '').toLowerCase() === 'en' || String(preferredAudio || '').toLowerCase() === 'dub';
  const langMatch = line.match(/LANGUAGE="([^"]+)"/i);
  const nameMatch = line.match(/NAME="([^"]+)"/i);
  const lang = (langMatch?.[1] || '').trim().toLowerCase();
  const name = (nameMatch?.[1] || '').trim().toLowerCase();

  if (wantDub) {
    return lang === 'en' || lang === 'eng' || lang.startsWith('en-') || name.includes('english') || name === 'dub';
  }
  return lang === 'ja' || lang === 'jp' || lang === 'jpn' || lang.startsWith('ja-') || name.includes('japanese');
}

function setPlaylistAttribute(line, attrName, value) {
  const re = new RegExp(`(${attrName}=)(?:"[^"]*"|[^,\\s]+)`, 'i');
  if (re.test(line)) {
    return line.replace(re, `$1${value}`);
  }
  return `${line},${attrName}=${value}`;
}

/**
 * Normalizes HLS manifests before feeding to ExoPlayer / Hls.js:
 * 1. Sets DEFAULT=YES,AUTOSELECT=YES on English audio when DUB, or Japanese when SUB (only if target exists).
 * 2. Calibrates dishonestly inflated BANDWIDTH / AVERAGE-BANDWIDTH tags based on RESOLUTION.
 * 3. Repairs mislabeled NAME="480p" on 640x360 variants cleanly from actual RESOLUTION height.
 * 4. Optionally rewrites URI="..." and segment URLs via rewriteUri(rawUrl, kind).
 */
function normalizeHlsManifest(text, options = {}) {
  const raw = String(text || '');
  if (!raw.includes('#EXTM3U')) return raw;

  const { preferredAudio = 'sub', rewriteUri = null } = options;
  const lines = raw.split(/\r?\n/);

  // Identify which AUDIO GROUP-IDs actually contain a track matching preferredAudio
  const matchedAudioGroups = new Set();
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith('#EXT-X-MEDIA:') || !/TYPE=AUDIO/i.test(t)) continue;
    if (isMatchingAudioTrack(t, preferredAudio)) {
      const grp = t.match(/GROUP-ID="([^"]+)"/i)?.[1] || '__default__';
      matchedAudioGroups.add(grp);
    }
  }

  let nextIsMediaPlaylistEntry = false;

  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;

      if (trimmed.startsWith('#')) {
        let updated = line;

        if (trimmed.startsWith('#EXT-X-MEDIA:') && /TYPE=AUDIO/i.test(trimmed)) {
          const grp = trimmed.match(/GROUP-ID="([^"]+)"/i)?.[1] || '__default__';
          if (matchedAudioGroups.has(grp)) {
            const matchTarget = isMatchingAudioTrack(trimmed, preferredAudio);
            updated = setPlaylistAttribute(updated, 'DEFAULT', matchTarget ? 'YES' : 'NO');
            updated = setPlaylistAttribute(updated, 'AUTOSELECT', matchTarget ? 'YES' : 'NO');
          }
        } else if (trimmed.startsWith('#EXT-X-STREAM-INF:')) {
          const h = parseHeightFromStreamInf(trimmed);
          const bwMatch = updated.match(/\bBANDWIDTH=(\d+)/i);
          if (bwMatch && h > 0) {
            const origBw = parseInt(bwMatch[1], 10);
            const calBw = calibrateAnimeBandwidth(origBw, h);
            if (calBw !== origBw) {
              updated = updated.replace(/\bBANDWIDTH=\d+/i, `BANDWIDTH=${calBw}`);
              const avgMatch = updated.match(/\bAVERAGE-BANDWIDTH=(\d+)/i);
              if (avgMatch) {
                const origAvg = parseInt(avgMatch[1], 10);
                if (origAvg > calBw) {
                  updated = updated.replace(/\bAVERAGE-BANDWIDTH=\d+/i, `AVERAGE-BANDWIDTH=${Math.round(calBw * 0.9)}`);
                }
              }
            }
          }
          const resLabel = canonicalResLabel(h);
          if (resLabel) {
            const nameMatch = updated.match(/\bNAME="(\d{3,4}p)"/i);
            if (nameMatch && nameMatch[1].toLowerCase() !== resLabel.toLowerCase()) {
              updated = updated.replace(/\bNAME="\d{3,4}p"/i, `NAME="${resLabel}"`);
            }
          }
        } else if (trimmed.startsWith('#EXTINF:')) {
          nextIsMediaPlaylistEntry = true;
        }

        if (typeof rewriteUri === 'function' && updated.includes('URI="')) {
          const uriKind = trimmed.startsWith('#EXT-X-KEY') ? 'key' : 'playlist';
          updated = updated.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${rewriteUri(uri, uriKind)}"`);
        }
        return updated;
      }

      if (typeof rewriteUri === 'function') {
        const kind = nextIsMediaPlaylistEntry ? 'segment' : 'playlist';
        nextIsMediaPlaylistEntry = false;
        return rewriteUri(trimmed, kind);
      }
      nextIsMediaPlaylistEntry = false;
      return line;
    })
    .join('\n');
}

function parseMediaSegmentsWithDurations(text, baseUrl) {
  const raw = String(text || '');
  if (!raw.includes('#EXTINF:')) return { urls: [], durations: [] };
  const urls = [];
  const durations = [];
  let pendingDur = 0;

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const m = line.match(/^#EXTINF:\s*([0-9.]+)/i);
      pendingDur = m ? parseFloat(m[1]) : 0;
      continue;
    }
    if (line.startsWith('#')) continue;
    try {
      const abs = baseUrl ? new URL(line, baseUrl).toString() : line;
      urls.push(abs);
      durations.push(Number.isFinite(pendingDur) ? pendingDur : 0);
    } catch (_) { }
    pendingDur = 0;
  }
  return { urls, durations };
}

function arePlaylistsSegmentAligned(parsedA, parsedB) {
  if (!parsedA || !parsedB) return false;
  const n = parsedA.urls?.length || 0;
  if (n < 4 || (parsedB.urls?.length || 0) !== n) return false;
  const checkIndices = Array.from(new Set([0, 1, Math.floor(n / 2), Math.max(0, n - 2)]));
  for (const i of checkIndices) {
    const dA = Number(parsedA.durations[i] || 0);
    const dB = Number(parsedB.durations[i] || 0);
    if (dA <= 0 || dB <= 0 || Math.abs(dA - dB) > 0.25) {
      return false;
    }
  }
  return true;
}

const VOLATILE_CACHE_PARAMS = new Set([
  'token', 'exp', 'expires', 'sig', 'signature', 'hdnea', 'hdnts',
  't', '_', 'hash', 'h', 'policy', 'key-pair-id',
  'x-amz-signature', 'x-amz-credential', 'x-amz-date', 'x-amz-expires', 'x-amz-security-token',
]);

/**
 * Strips rotating/expiring token query parameters from a media segment URL
 * so SimpleCache and Electron LRU hits survive paused-resume token refreshes.
 */
function canonicalizeSegmentUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const u = new URL(rawUrl);
    const kept = [];
    for (const [k, v] of u.searchParams.entries()) {
      if (!VOLATILE_CACHE_PARAMS.has(k.toLowerCase())) {
        kept.push([k, v]);
      }
    }
    kept.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : (a[0] < b[0] ? -1 : 1)));
    u.search = '';
    for (const [k, v] of kept) {
      u.searchParams.append(k, v);
    }
    u.hash = '';
    return u.toString();
  } catch (_) {
    return String(rawUrl).split('#')[0];
  }
}

module.exports = {
  normalizeHlsManifest,
  calibrateAnimeBandwidth,
  parseMediaSegmentsWithDurations,
  arePlaylistsSegmentAligned,
  canonicalizeSegmentUrl,
};
