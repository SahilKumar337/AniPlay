/**
 * Fastest L1 Process-Lifetime Session Memory Store
 *
 * Holds already-fetched datasets in native Hermes RAM (JS Map / Set) strictly
 * for the lifetime of the current OS app process.
 * - Switching tabs or revisiting pages reads instantaneously from RAM with
 *   ZERO network calls, ZERO background revalidation, and ZERO JSON.parse().
 * - Resets naturally ONLY when the user completely closes/kills the app and
 *   reopens it (or calls resetSessionMemory / clearSessionKey on explicit refresh).
 */

const SESSION_DATA = new Map();
const SESSION_FETCHED = new Set();
const SESSION_INFLIGHT = new Map();

// Dedicated high-hit stores that must never evict active Home / Schedule keys
const SESSION_DETAIL_MAP = new Map();
const SESSION_DETAIL_FETCHED = new Set();

const SESSION_BROWSE_MAP = new Map();
const SESSION_BROWSE_INFLIGHT = new Map();
const MAX_BROWSE_ENTRIES = 60;
const MAX_SESSION_DETAIL_ENTRIES = 160;

// Tracks one-time image warming so tab mounts never repeat image prefetch bursts
const SESSION_WARMED_GROUPS = new Set();

function isRichAnimeObject(a) {
  return Boolean(
    a &&
    a.id &&
    (
      a.description !== undefined ||
      a.characters?.edges?.length ||
      a.recommendations?.nodes?.length ||
      a.relations?.edges?.length
    )
  );
}

export function hasSessionKey(key) {
  return Boolean(key) && SESSION_DATA.has(key);
}

export function hasSessionFetched(key) {
  return Boolean(key) && SESSION_FETCHED.has(key);
}

export function getSessionValue(key) {
  if (!key || !SESSION_DATA.has(key)) return undefined;
  return SESSION_DATA.get(key);
}

export function setSessionValue(key, value, markFetched = true) {
  if (!key) return value;
  SESSION_DATA.set(key, value);
  if (markFetched) {
    SESSION_FETCHED.add(key);
  }
  return value;
}

export function markSessionFetched(key) {
  if (key) SESSION_FETCHED.add(key);
}

export function clearSessionKey(key) {
  if (!key) return;
  SESSION_DATA.delete(key);
  SESSION_FETCHED.delete(key);
  SESSION_INFLIGHT.delete(key);
}

/**
 * Fetch once per app launch session and hold the parsed result in fastest RAM.
 * Subsequent calls during the same process return the RAM entry in 0ms.
 */
export async function fetchOncePerSession(key, fetcher, { force = false, cacheEmpty = false } = {}) {
  if (!key) return fetcher();

  if (!force && SESSION_FETCHED.has(key) && SESSION_DATA.has(key)) {
    return SESSION_DATA.get(key);
  }

  if (!force && SESSION_INFLIGHT.has(key)) {
    return SESSION_INFLIGHT.get(key);
  }

  const run = (async () => {
    try {
      const result = await fetcher();
      const hasContent =
        result !== undefined &&
        result !== null &&
        (!Array.isArray(result) || cacheEmpty || result.length > 0);
      if (hasContent) {
        SESSION_DATA.set(key, result);
        SESSION_FETCHED.add(key);
      }
      return result;
    } finally {
      SESSION_INFLIGHT.delete(key);
    }
  })();

  SESSION_INFLIGHT.set(key, run);
  return run;
}

export function getSessionDetail(id) {
  if (!id) return null;
  return SESSION_DETAIL_MAP.get(String(id)) || null;
}

export function hasSessionDetailFetched(id) {
  return Boolean(id) && SESSION_DETAIL_FETCHED.has(String(id));
}

export function markSessionDetailFetched(id) {
  if (id) SESSION_DETAIL_FETCHED.add(String(id));
}

export function setSessionDetail(id, anime, markFetched = false) {
  if (!id || !anime) return anime;
  const key = String(id);
  const prev = SESSION_DETAIL_MAP.get(key);
  let next = anime;

  // Preserve already-loaded full detail fields when card-level metadata saves later
  if (prev && isRichAnimeObject(prev) && !isRichAnimeObject(anime)) {
    next = {
      ...prev,
      ...anime,
      description: prev.description,
      characters: prev.characters,
      recommendations: prev.recommendations,
      relations: prev.relations,
      studios: prev.studios || anime.studios,
      stats: prev.stats || anime.stats,
      externalLinks: prev.externalLinks || anime.externalLinks,
    };
  } else if (prev) {
    next = { ...prev, ...anime };
  }

  if (!SESSION_DETAIL_MAP.has(key) && SESSION_DETAIL_MAP.size >= MAX_SESSION_DETAIL_ENTRIES) {
    const oldest = SESSION_DETAIL_MAP.keys().next().value;
    if (oldest !== undefined) {
      SESSION_DETAIL_MAP.delete(oldest);
      SESSION_DETAIL_FETCHED.delete(oldest);
    }
  } else if (SESSION_DETAIL_MAP.has(key)) {
    SESSION_DETAIL_MAP.delete(key);
  }

  SESSION_DETAIL_MAP.set(key, next);
  if (markFetched || isRichAnimeObject(next)) {
    if (markFetched) SESSION_DETAIL_FETCHED.add(key);
  }
  return next;
}

export function makeBrowseCacheKey({ mode = '', query = '', genres = [], format = null, status = null, sort = 'POPULARITY_DESC', adult = false }) {
  const normQuery = String(query || '').trim().toLowerCase();
  const normGenres = Array.isArray(genres) ? [...genres].sort().join(',') : '';
  return `v1|m:${mode || ''}|q:${normQuery}|g:${normGenres}|f:${format || ''}|st:${status || ''}|so:${sort || ''}|ad:${adult ? 1 : 0}`;
}

export function getSessionBrowse(cacheKey) {
  if (!cacheKey) return null;
  const entry = SESSION_BROWSE_MAP.get(cacheKey);
  if (!entry) return null;
  // Refresh LRU order in Map
  SESSION_BROWSE_MAP.delete(cacheKey);
  SESSION_BROWSE_MAP.set(cacheKey, entry);
  return entry;
}

export function setSessionBrowse(cacheKey, rows, hasNextPage, page = 1) {
  if (!cacheKey) return;
  if (!SESSION_BROWSE_MAP.has(cacheKey) && SESSION_BROWSE_MAP.size >= MAX_BROWSE_ENTRIES) {
    const oldest = SESSION_BROWSE_MAP.keys().next().value;
    if (oldest !== undefined) SESSION_BROWSE_MAP.delete(oldest);
  } else if (SESSION_BROWSE_MAP.has(cacheKey)) {
    SESSION_BROWSE_MAP.delete(cacheKey);
  }
  SESSION_BROWSE_MAP.set(cacheKey, {
    rows: Array.isArray(rows) ? rows : [],
    hasNextPage: Boolean(hasNextPage),
    page,
  });
}

export function getBrowseInflight(cacheKey) {
  return cacheKey ? SESSION_BROWSE_INFLIGHT.get(cacheKey) || null : null;
}

export function setBrowseInflight(cacheKey, promise) {
  if (!cacheKey) return promise;
  SESSION_BROWSE_INFLIGHT.set(cacheKey, promise);
  return promise;
}

export function clearBrowseInflight(cacheKey) {
  if (cacheKey) SESSION_BROWSE_INFLIGHT.delete(cacheKey);
}

export function claimSessionWarmup(groupKey) {
  if (!groupKey || SESSION_WARMED_GROUPS.has(groupKey)) return false;
  SESSION_WARMED_GROUPS.add(groupKey);
  return true;
}

export function resetSessionMemory() {
  SESSION_DATA.clear();
  SESSION_FETCHED.clear();
  SESSION_INFLIGHT.clear();
  SESSION_DETAIL_MAP.clear();
  SESSION_DETAIL_FETCHED.clear();
  SESSION_BROWSE_MAP.clear();
  SESSION_BROWSE_INFLIGHT.clear();
  SESSION_WARMED_GROUPS.clear();
}
