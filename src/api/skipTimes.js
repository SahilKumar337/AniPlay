// Accurate Intro / Outro Skip-Time Resolution Engine
// Combines stream-native timestamps (MegaPlay / MegaVid) with duration-verified AniSkip v2 intervals.

import { CapacitorHttp } from '../utils/nativeHttp.js';

const SKIP_CACHE_PREFIX = 'aniskip_v2_';
const POSITIVE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_DURATION_DRIFT_SEC = 6;

const memorySkipCache = new Map();
const inFlightSkipQueries = new Map();
const inFlightMalLookups = new Map();

export function sanitizeSkipInterval(raw, kind = 'intro', duration = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const start = Number(raw.start ?? raw.startTime);
  let end = Number(raw.end ?? raw.endTime);

  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start < 0 || end <= start) return null;

  const dur = Number(duration) || 0;
  if (dur > 30) {
    if (start >= dur - 2) return null;
    end = Math.min(end, dur);
  }

  const len = end - start;
  if (len < 12 || len > 210) return null;

  if (kind === 'intro' && dur > 60) {
    if (start > Math.min(dur * 0.65, 1100)) return null;
  }
  if (kind === 'outro' && dur > 60) {
    if (start < Math.max(45, dur * 0.4)) return null;
  }

  return {
    start: Math.round(start * 100) / 100,
    end: Math.round(end * 100) / 100,
  };
}

export function extractIntervalsFromChapters(chapters, duration = 0) {
  if (!Array.isArray(chapters) || chapters.length === 0) {
    return { intro: null, outro: null };
  }
  let intro = null;
  let outro = null;
  for (const ch of chapters) {
    const t = String(ch?.title || ch?.type || '').toLowerCase();
    if (!intro && (t.includes('intro') || t === 'op' || t.includes('opening'))) {
      intro = sanitizeSkipInterval(ch, 'intro', duration);
    } else if (!outro && (t.includes('outro') || t === 'ed' || t.includes('ending') || t.includes('credits'))) {
      outro = sanitizeSkipInterval(ch, 'outro', duration);
    }
  }
  return { intro, outro };
}

async function fetchJsonSafe(url, options = {}) {
  const timeoutMs = options.timeout || 4500;
  if (typeof fetch === 'function') {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, {
        method: options.method || 'GET',
        headers: options.headers || { Accept: 'application/json' },
        body: options.body,
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      if (timer) clearTimeout(timer);
      if (res.status === 404) return { found: false, results: [] };
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (timer) clearTimeout(timer);
      if (err?.name === 'AbortError') throw new Error('Timeout');
    }
  }

  if (options.method === 'POST' && CapacitorHttp?.post) {
    const resp = await CapacitorHttp.post({
      url,
      headers: options.headers || { 'Content-Type': 'application/json' },
      data: options.body ? JSON.parse(options.body) : {},
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    });
    return typeof resp?.data === 'string' ? JSON.parse(resp.data) : resp?.data;
  }

  if (CapacitorHttp?.get) {
    const resp = await CapacitorHttp.get({
      url,
      headers: options.headers || { Accept: 'application/json' },
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    });
    if (resp?.status === 404) return { found: false, results: [] };
    return typeof resp?.data === 'string' ? JSON.parse(resp.data) : resp?.data;
  }

  return null;
}

export async function resolveMalId(anime) {
  const direct = Number(anime?.idMal);
  if (direct > 0) return direct;

  const animeId = Number(anime?.id);
  if (!animeId) return null;

  try {
    if (typeof localStorage !== 'undefined') {
      const cached = Number(localStorage.getItem(`mal_id_${animeId}`));
      if (cached > 0) return cached;
    }
  } catch (_) {}

  if (inFlightMalLookups.has(animeId)) {
    return inFlightMalLookups.get(animeId);
  }

  const req = (async () => {
    try {
      const json = await fetchJsonSafe('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          query: 'query ($id: Int) { Media(id: $id) { idMal } }',
          variables: { id: animeId },
        }),
        timeout: 4000,
      });
      const mal = Number(json?.data?.Media?.idMal);
      if (mal > 0) {
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(`mal_id_${animeId}`, String(mal));
          }
        } catch (_) {}
        return mal;
      }
    } catch (_) {}
    return null;
  })().finally(() => {
    inFlightMalLookups.delete(animeId);
  });

  inFlightMalLookups.set(animeId, req);
  return req;
}

function readSkipCache(cacheKey) {
  const mem = memorySkipCache.get(cacheKey);
  if (mem && Date.now() < mem.expiresAt) {
    return mem.value;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(SKIP_CACHE_PREFIX + cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Date.now() < (parsed.expiresAt || 0) && parsed.value) {
          memorySkipCache.set(cacheKey, parsed);
          return parsed.value;
        }
      }
    }
  } catch (_) {}
  return null;
}

function writeSkipCache(cacheKey, value) {
  const hasAny = Boolean(value?.intro || value?.outro);
  const entry = {
    value: {
      intro: value?.intro || null,
      outro: value?.outro || null,
      source: value?.source || 'aniskip',
    },
    expiresAt: Date.now() + (hasAny ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS),
  };
  memorySkipCache.set(cacheKey, entry);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SKIP_CACHE_PREFIX + cacheKey, JSON.stringify(entry));
    }
  } catch (_) {}
}

function normalizePair(intro, outro, duration) {
  let cleanIntro = sanitizeSkipInterval(intro, 'intro', duration);
  let cleanOutro = sanitizeSkipInterval(outro, 'outro', duration);
  if (cleanIntro && cleanOutro && cleanIntro.end > cleanOutro.start) {
    cleanOutro = null;
  }
  return { intro: cleanIntro, outro: cleanOutro };
}

/**
 * Resolves 100% duration-verified intro and outro intervals for the current episode.
 * Never returns unverified or wrong-length guesses.
 */
export async function fetchAccurateSkipTimes({
  anime,
  episode,
  duration = 0,
  streamIntro = null,
  streamOutro = null,
}) {
  const dur = Number(duration) || 0;
  const nativePair = normalizePair(streamIntro, streamOutro, dur);
  if (nativePair.intro && nativePair.outro) {
    return { ...nativePair, source: 'stream' };
  }

  const epNum = parseInt(episode, 10);
  if (!epNum || epNum <= 0 || dur < 60) {
    return { ...nativePair, source: (nativePair.intro || nativePair.outro) ? 'stream' : 'none' };
  }

  const idMal = await resolveMalId(anime);
  if (!idMal) {
    return { ...nativePair, source: (nativePair.intro || nativePair.outro) ? 'stream' : 'none' };
  }

  // Bucket duration to nearest 2 seconds so subtle player float variance hits cache identically
  const durBucket = Math.round(dur / 2) * 2;
  const cacheKey = `${idMal}_${epNum}_${durBucket}`;
  const cached = readSkipCache(cacheKey);
  if (cached) {
    const merged = normalizePair(
      nativePair.intro || cached.intro,
      nativePair.outro || cached.outro,
      dur
    );
    return {
      ...merged,
      source: (nativePair.intro || nativePair.outro) ? 'stream+aniskip' : cached.source,
    };
  }

  if (inFlightSkipQueries.has(cacheKey)) {
    const shared = await inFlightSkipQueries.get(cacheKey);
    const merged = normalizePair(
      nativePair.intro || shared.intro,
      nativePair.outro || shared.outro,
      dur
    );
    return { ...merged, source: shared.source };
  }

  const req = (async () => {
    try {
      const url =
        `https://api.aniskip.com/v2/skip-times/${idMal}/${epNum}` +
        `?types[]=op&types[]=ed&types[]=mixed-op&types[]=mixed-ed&episodeLength=${dur.toFixed(1)}`;
      const json = await fetchJsonSafe(url, { timeout: 4500 });
      const list = json?.found && Array.isArray(json.results) ? json.results : [];

      let exactOp = null;
      let mixedOp = null;
      let exactEd = null;
      let mixedEd = null;

      for (const item of list) {
        const apiLen = Number(item?.episodeLength || 0);
        if (apiLen > 0 && Math.abs(apiLen - dur) > MAX_DURATION_DRIFT_SEC) {
          continue;
        }
        const type = String(item?.skipType || '').toLowerCase();
        if (type === 'op' && !exactOp) {
          exactOp = sanitizeSkipInterval(item?.interval, 'intro', dur);
        } else if (type === 'mixed-op' && !mixedOp) {
          mixedOp = sanitizeSkipInterval(item?.interval, 'intro', dur);
        } else if (type === 'ed' && !exactEd) {
          exactEd = sanitizeSkipInterval(item?.interval, 'outro', dur);
        } else if (type === 'mixed-ed' && !mixedEd) {
          mixedEd = sanitizeSkipInterval(item?.interval, 'outro', dur);
        }
      }

      const apiPair = normalizePair(exactOp || mixedOp, exactEd || mixedEd, dur);
      const out = { ...apiPair, source: 'aniskip' };
      writeSkipCache(cacheKey, out);
      return out;
    } catch (_) {
      return { intro: null, outro: null, source: 'none' };
    }
  })().finally(() => {
    inFlightSkipQueries.delete(cacheKey);
  });

  inFlightSkipQueries.set(cacheKey, req);
  const apiResult = await req;
  const merged = normalizePair(
    nativePair.intro || apiResult.intro,
    nativePair.outro || apiResult.outro,
    dur
  );
  return {
    ...merged,
    source: (nativePair.intro || nativePair.outro) && (apiResult.intro || apiResult.outro)
      ? 'stream+aniskip'
      : (nativePair.intro || nativePair.outro)
        ? 'stream'
        : apiResult.source,
  };
}
