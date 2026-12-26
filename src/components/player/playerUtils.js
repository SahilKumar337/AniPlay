export const SWIPE_TRACK_H = 76;
export const SEEK_PAD_H = 6;
export const SUBTITLE_CACHE_MAX = 24;
export const subtitleCueCache = new Map();

export function createHudPctStore() {
  let pct = 0;
  const listeners = new Set();
  return {
    get: () => pct,
    set: (nextPct) => {
      if (nextPct === pct) return;
      pct = nextPct;
      listeners.forEach((fn) => fn(pct));
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

export function createPlayerClockStore() {
  const state = {
    currentTime: 0,
    bufferedTime: 0,
    duration: 0,
    seekPreviewTime: null,
  };
  const listeners = new Set();
  const notify = () => {
    listeners.forEach((fn) => {
      try { fn(state); } catch (_) {}
    });
  };
  return {
    get: () => state,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    update: (partial) => {
      let changed = false;
      for (const k in partial) {
        if (partial[k] !== undefined && state[k] !== partial[k]) {
          state[k] = partial[k];
          changed = true;
        }
      }
      if (changed) notify();
    },
    reset: () => {
      state.currentTime = 0;
      state.bufferedTime = 0;
      state.duration = 0;
      state.seekPreviewTime = null;
      notify();
    },
  };
}

export function formatTime(seconds) {
  if (!seconds || isNaN(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${mins < 10 ? '0' : ''}${mins}:${secs < 10 ? '0' : ''}${secs}`;
  }
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export function parseTimestamp(str) {
  const parts = str.trim().replace(',', '.').split(':');
  if (parts.length === 3) {
    return parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseFloat(parts[2]);
  }
  if (parts.length === 2) {
    return parseInt(parts[0], 10) * 60 + parseFloat(parts[1]);
  }
  return 0;
}

export function findDefaultEnglishSubtitleIndex(list) {
  if (!Array.isArray(list) || list.length === 0) return -1;
  let bestIdx = -1;
  let bestScore = 0;

  for (let i = 0; i < list.length; i += 1) {
    const sub = list[i];
    if (!sub) continue;
    const tag = `${sub.label || ''} ${sub.lang || ''} ${sub.language || ''} ${sub.name || ''} ${sub.srclang || ''}`
      .toLowerCase()
      .trim();
    const isSignsOrForced = /\b(sign|signs|songs|forced|karaoke)\b/i.test(tag);
    const isEnglish = /\b(english|eng|en-us|en-gb|en)\b/i.test(tag);
    const isFileEnglish = /\/(eng|english)([\W_.]|$)/i.test(String(sub.file || ''));

    let score = 0;
    if (tag === 'english' || tag === 'eng' || tag === 'en') {
      score = 100;
    } else if (isEnglish && !isSignsOrForced) {
      score = /\b(sdh|cc)\b/i.test(tag) ? 85 : 95;
    } else if (isEnglish) {
      score = 40;
    } else if (isFileEnglish) {
      score = 60;
    }

    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  return bestIdx >= 0 ? bestIdx : 0;
}

function decodeSubtitleText(str) {
  return str
    .replace(/\\N/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\{[^}]+\}/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .trim();
}

function stripAssTags(text) {
  return decodeSubtitleText(
    String(text || '')
      .replace(/\{\\[^}]*\}/g, '')
  );
}

function parseAssSubtitles(rawText) {
  const cues = [];
  const lines = rawText.replace(/^\uFEFF/, '').split(/\r?\n/);
  let formatFields = null;
  let inEvents = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('[')) {
      inEvents = /^\[Events\]$/i.test(line);
      continue;
    }
    if (!inEvents) continue;
    if (/^Format:/i.test(line)) {
      formatFields = line.slice(7).split(',').map((s) => s.trim().toLowerCase());
      continue;
    }
    if (/^Dialogue:/i.test(line)) {
      const rest = line.slice(9).trim();
      const fields = formatFields || ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
      const textIdx = fields.indexOf('text');
      const startIdx = fields.indexOf('start');
      const endIdx = fields.indexOf('end');
      if (startIdx < 0 || endIdx < 0 || textIdx < 0) continue;
      const parts = [];
      let cursor = 0;
      for (let i = 0; i < textIdx; i++) {
        const comma = rest.indexOf(',', cursor);
        if (comma < 0) break;
        parts.push(rest.slice(cursor, comma).trim());
        cursor = comma + 1;
      }
      parts.push(rest.slice(cursor));
      const start = parseTimestamp(parts[startIdx] || '');
      const end = parseTimestamp(parts[endIdx] || '');
      const text = stripAssTags(parts[textIdx] || '');
      if (text && !Number.isNaN(start) && !Number.isNaN(end) && end > start) {
        cues.push({ start, end, text });
      }
    }
  }
  return cues.sort((a, b) => a.start - b.start);
}

export function parseSubtitles(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];
  const clean = rawText.replace(/^\uFEFF/, '');
  if (/^\[Script Info\]/i.test(clean.trimStart()) || (/\[Events\]/i.test(clean) && /Dialogue:/i.test(clean))) {
    const assCues = parseAssSubtitles(clean);
    if (assCues.length > 0) return assCues;
  }
  const cues = [];
  const blocks = clean.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.trim().split('\n');
    const arrowIdx = lines.findIndex((l) => l.includes('-->'));
    if (arrowIdx === -1) continue;
    const [startRaw, endRaw] = lines[arrowIdx].split('-->');
    if (!startRaw || !endRaw) continue;
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp(endRaw.trim().split(/\s+/)[0]);
    const text = decodeSubtitleText(lines.slice(arrowIdx + 1).join('\n'));
    if (text && !Number.isNaN(start) && !Number.isNaN(end)) {
      cues.push({ start, end, text });
    }
  }
  return cues;
}

export function resolveSubtitleFontSize(raw) {
  if (raw === 'small') return 14;
  if (raw === 'large') return 21;
  if (raw === 'xlarge') return 25;
  if (typeof raw === 'number' && !Number.isNaN(raw)) return raw;
  return 17;
}

// Track VideoPlayer SharedObjects whose lifecycle ended (or failed natively with "already released")
// so delayed gestures, timers, or bridge events never crash Android JSI during unmount/recreation.
const releasedPlayers = new WeakSet();

const RELEASED_SHARED_OBJECT_RE =
  /shared object.*already released|cannot be cast to type class expo\.modules\.video\.player\.VideoPlayer/i;

function isTrackablePlayer(player) {
  return player != null && (typeof player === 'object' || typeof player === 'function');
}

export function isReleasedSharedObjectError(err) {
  if (!err) return false;
  const msg = typeof err === 'string' ? err : err.message || String(err);
  return RELEASED_SHARED_OBJECT_RE.test(msg);
}

export function markPlayerReleased(player) {
  if (isTrackablePlayer(player)) {
    releasedPlayers.add(player);
  }
}

export function isPlayerReleased(player) {
  return !isTrackablePlayer(player) || releasedPlayers.has(player);
}

export function isVideoPlayerAlive(player, guardRef = null) {
  if (isPlayerReleased(player)) return false;
  if (guardRef && !guardRef.current) return false;
  return true;
}

export function readPlayerProp(player, key, fallback = undefined, guardRef = null) {
  if (!isVideoPlayerAlive(player, guardRef)) return fallback;
  try {
    return player[key];
  } catch (err) {
    if (isReleasedSharedObjectError(err)) markPlayerReleased(player);
    return fallback;
  }
}

export function writePlayerProp(player, key, value, guardRef = null) {
  if (!isVideoPlayerAlive(player, guardRef)) return false;
  try {
    player[key] = value;
    return true;
  } catch (err) {
    if (isReleasedSharedObjectError(err)) markPlayerReleased(player);
    return false;
  }
}

export function invokePlayerMethod(player, method, args = [], guardRef = null) {
  if (!isVideoPlayerAlive(player, guardRef)) {
    return { ok: false, value: undefined };
  }
  try {
    if (typeof player[method] !== 'function') {
      return { ok: false, value: undefined };
    }
    return { ok: true, value: player[method](...args) };
  } catch (err) {
    if (isReleasedSharedObjectError(err)) markPlayerReleased(player);
    return { ok: false, value: undefined };
  }
}

export function seekPlayerSafe(player, targetSec, guardRef = null) {
  if (!Number.isFinite(targetSec) || targetSec < 0) return false;
  return writePlayerProp(player, 'currentTime', targetSec, guardRef);
}

export function addPlayerListenerSafe(player, eventName, listener, guardRef = null) {
  if (!isVideoPlayerAlive(player, guardRef)) {
    return { remove() {} };
  }
  try {
    if (typeof player.addListener !== 'function') {
      return { remove() {} };
    }
    const sub = player.addListener(eventName, (...args) => {
      if (!isVideoPlayerAlive(player, guardRef)) return;
      listener(...args);
    });
    return sub && typeof sub.remove === 'function' ? sub : { remove() {} };
  } catch (err) {
    if (isReleasedSharedObjectError(err)) markPlayerReleased(player);
    return { remove() {} };
  }
}
