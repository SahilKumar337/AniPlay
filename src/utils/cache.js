import {
  hasSessionKey,
  hasSessionFetched,
  getSessionValue,
  setSessionValue,
  clearSessionKey,
  getSessionDetail,
  setSessionDetail,
  resetSessionMemory,
} from './sessionMemory.js';

let _cacheGeneration = 0;
function scheduleIdleCacheWrite(fn) {
  const gen = _cacheGeneration;
  const run = () => {
    if (gen !== _cacheGeneration) return;
    try { fn(); } catch (_) {}
  };
  if (typeof globalThis.requestIdleCallback === 'function') {
    globalThis.requestIdleCallback(run, { timeout: 180 });
  } else {
    setTimeout(run, 16);
  }
}

let _offlineCatalog = null;
function getOfflineCatalog() {
  if (!_offlineCatalog) {
    _offlineCatalog = require('../data/offlineCatalog.json');
  }
  return _offlineCatalog;
}

const MAX_MEMORY_ENTRIES = 120;
const MEMORY_CACHE = new Map();
const DETAIL_MISS_CACHE = new Set();
const DETAIL_AGE_CACHE = new Map();

function getMemoryCache(key) {
  if (!MEMORY_CACHE.has(key)) return undefined;
  const entry = MEMORY_CACHE.get(key);
  // Re-insert to keep MRU order
  MEMORY_CACHE.delete(key);
  MEMORY_CACHE.set(key, entry);
  return entry;
}

function setMemoryCache(key, value) {
  if (MEMORY_CACHE.has(key)) {
    MEMORY_CACHE.delete(key);
  } else if (MEMORY_CACHE.size >= MAX_MEMORY_ENTRIES) {
    // Evict least-recently used entry
    const oldestKey = MEMORY_CACHE.keys().next().value;
    if (oldestKey !== undefined) MEMORY_CACHE.delete(oldestKey);
  }
  MEMORY_CACHE.set(key, value);
}

// One-time purge of any poisoned kitsu cache entries from previous versions — deferred well past cold startup
if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
  const schedulePurge = () => {
    try {
      const PURGE_DONE_KEY = 'aniplay_kitsu_purged_v1';
      if (localStorage.getItem(PURGE_DONE_KEY)) return;
      const toRemove = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith('aniplay_cache_') || k.startsWith('aniplay_detail_') || k.startsWith('anilist_cache_'))) {
          const val = localStorage.getItem(k);
          if (val && val.includes('kitsu.app')) {
            toRemove.push(k);
          }
        }
      }
      toRemove.forEach(k => localStorage.removeItem(k));
      localStorage.setItem(PURGE_DONE_KEY, 'true');
    } catch (_) {}
  };
  setTimeout(schedulePurge, 15000);
}

const MAX_DETAIL_CACHE_ITEMS = 60;

/**
 * Synchronously retrieves cached data from process session RAM, L1 memory, localStorage,
 * or pre-bundled offline seed catalog.
 * Pass `{ allowOfflineFallback: false }` when checking whether real live/cached data already exists.
 */
export function getCachedData(key, { allowOfflineFallback = true } = {}) {
  // 0. Process-Lifetime Session RAM (0ms O(1) hit)
  if (hasSessionKey(key)) {
    return getSessionValue(key);
  }

  // 1. L1 Memory Cache
  const memEntry = getMemoryCache(key);
  if (memEntry?.data && (allowOfflineFallback || memEntry.timestamp > 0)) {
    return memEntry.data;
  }

  // 2. L2 LocalStorage Cache
  try {
    const lsRaw = localStorage.getItem(`aniplay_cache_${key}`);
    if (lsRaw) {
      const lsEntry = JSON.parse(lsRaw);
      if (lsEntry?.data) {
        setMemoryCache(key, lsEntry);
        return lsEntry.data;
      }
    }
  } catch (_) { /* localStorage unavailable or corrupted — silently continue */ }

  if (!allowOfflineFallback) {
    return null;
  }

  // 3. L3 Pre-bundled Offline Seed Catalog (used when offline with no persisted cache yet)
  const offline = getOfflineCatalog();
  if (offline && offline[key]) {
    const offlineData = offline[key];
    // CRITICAL: timestamp must be 0 so it never gets mistaken for user-fetched live cache
    setMemoryCache(key, { data: offlineData, timestamp: 0 });
    return offlineData;
  }

  return null;
}

export function hasRealCachedData(key) {
  const data = getCachedData(key, { allowOfflineFallback: false });
  return Boolean(data && (!Array.isArray(data) || data.length > 0));
}

/**
 * Force-invalidates a cache key from both memory and localStorage.
 * Useful when upstream data changes (e.g. user updates watchlist, notification dismissed).
 * @param {string} key  The cache key to invalidate
 */
export function invalidateCache(key) {
  MEMORY_CACHE.delete(key);
  clearSessionKey(key);
  try { localStorage.removeItem(`aniplay_cache_${key}`); } catch (_) {}
}

export function clearAllCachesAndSession() {
  _cacheGeneration++;
  MEMORY_CACHE.clear();
  DETAIL_MISS_CACHE.clear();
  DETAIL_AGE_CACHE.clear();
  NAMESPACE_BYTE_CACHE.clear();
  resetSessionMemory();
  try {
    if (typeof localStorage === 'undefined') return;
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (
        k.startsWith('aniplay_cache_') ||
        k.startsWith('aniplay_detail_') ||
        k === 'aniplay_detail_lru_keys' ||
        k === 'aniplay_cache_lru_index' ||
        k === 'aniplay_epmeta_lru_keys' ||
        k === 'aniplay_stream_lru_keys' ||
        k.startsWith('ep_meta_v3_') ||
        k.startsWith('stream_v32_cache_') ||
        k.startsWith('stream_v28_cache_') ||
        k.startsWith('stream_v27_cache_') ||
        k.startsWith('stream_v26_cache_') ||
        k.startsWith('res_srv_v30_') ||
        k.startsWith('ep_subs_v2_') ||
        k.startsWith('anime_ep_dub_map_') ||
        k.startsWith('koto_eplist_') ||
        k === 'aniplay_local_profile' ||
        k === 'aniplay_notifications_v1' ||
        k === 'aniplay_airing_reminders_v1'
      ) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => localStorage.removeItem(k));
  } catch (_) {}
}

/**
 * Returns Unix timestamp (ms) when `key` was last cached, or null.
 */
export function getCacheTimestamp(key) {
  if (!key) return null;
  const memEntry = getMemoryCache(key);
  if (memEntry?.timestamp) return memEntry.timestamp;
  try {
    const lsRaw = localStorage.getItem(`aniplay_cache_${key}`);
    if (lsRaw) {
      const lsEntry = JSON.parse(lsRaw);
      if (lsEntry?.timestamp) {
        setMemoryCache(key, lsEntry);
        return lsEntry.timestamp;
      }
    }
  } catch (_) {}
  return null;
}

export function formatRelativeAge(tsMs) {
  if (!tsMs || tsMs <= 0) return null;
  const diffMin = Math.max(0, Math.floor((Date.now() - tsMs) / 60000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export function getCacheAgeLabel(keyOrKeys) {
  const keys = Array.isArray(keyOrKeys) ? keyOrKeys : [keyOrKeys];
  let latestTs = 0;
  for (let i = 0; i < keys.length; i++) {
    const ts = getCacheTimestamp(keys[i]);
    if (ts && ts > latestTs) latestTs = ts;
  }
  return latestTs > 0 ? formatRelativeAge(latestTs) : null;
}

/**
 * Returns how many minutes ago the cache for `key` was last written.
 * Returns null if the key has never been cached.
 */
export function getCacheAge(key) {
  const ts = getCacheTimestamp(key);
  return ts ? Math.floor((Date.now() - ts) / 60000) : null;
}

/**
 * Stale-While-Revalidate (SWR) Cache Manager — Zero-Downtime Production Grade
 *
 * Pattern:
 *   1. getCachedData(key) provides INSTANT synchronous state for first render.
 *   2. withSWR(key, fetcher, maxAgeMinutes) runs in background, returns
 *      fresh data via Promise. If cache is still fresh, skips network call.
 *
 * Resilience Rules:
 *   - Network failure/AniList 503/403/timeout → returns stale data without throwing.
 *   - Cold-start failure (no cache yet) → serves pre-bundled offline seed catalog.
 *   - Stale data NEVER expires destructively during network outages.
 *
 * @param {string}   key             Unique cache key (e.g. 'trending')
 * @param {function} fetcher         Async function → fresh data
 * @param {number}   maxAgeMinutes   Max cache age in minutes (default 15)
 * @returns {Promise<any>}           Resolves with data (cached, fresh, or offline fallback)
 */
const NAMESPACE_LIMITS = {
  feed: { indexKey: 'aniplay_cache_lru_index', prefix: 'aniplay_cache_', maxItems: 30, maxBytes: 2 * 1024 * 1024 },
  detail: { indexKey: 'aniplay_detail_lru_keys', prefix: 'aniplay_detail_', maxItems: 60, maxBytes: Math.round(2.5 * 1024 * 1024) },
  epMeta: { indexKey: 'aniplay_epmeta_lru_keys', prefix: 'ep_meta_v3_', maxItems: 25, maxBytes: Math.round(1.2 * 1024 * 1024) },
  stream: { indexKey: 'aniplay_stream_lru_keys', prefix: 'stream_v32_cache_', maxItems: 40, maxBytes: 1024 * 1024 },
};
const NAMESPACE_BYTE_CACHE = new Map();

function touchNamespaceLru({ indexKey, prefix, maxItems, maxBytes }, shortKey, payloadStr) {
  try {
    if (typeof localStorage === 'undefined' || !shortKey) return;
    let keys = [];
    try {
      const parsed = JSON.parse(localStorage.getItem(indexKey) || '[]');
      if (Array.isArray(parsed)) keys = parsed;
    } catch (_) {}

    let sizeMap = NAMESPACE_BYTE_CACHE.get(indexKey);
    if (!sizeMap) {
      sizeMap = new Map();
      NAMESPACE_BYTE_CACHE.set(indexKey, sizeMap);
    }

    const idStr = String(shortKey);
    if (typeof payloadStr === 'string') {
      sizeMap.set(idStr, payloadStr.length);
    }
    keys = [idStr, ...keys.filter((k) => k !== idStr)];

    if (keys.length > maxItems) {
      const overflow = keys.slice(maxItems);
      keys = keys.slice(0, maxItems);
      for (const oldId of overflow) {
        sizeMap.delete(oldId);
        localStorage.removeItem(`${prefix}${oldId}`);
      }
    }

    if (maxBytes > 0) {
      let totalBytes = typeof payloadStr === 'string' ? payloadStr.length : (sizeMap.get(idStr) || 0);
      const kept = [idStr];
      for (let i = 1; i < keys.length; i++) {
        const k = keys[i];
        let size = sizeMap.get(k);
        if (size === undefined) {
          const raw = localStorage.getItem(`${prefix}${k}`);
          size = raw ? raw.length : 0;
          sizeMap.set(k, size);
        }
        if (totalBytes + size > maxBytes) {
          sizeMap.delete(k);
          localStorage.removeItem(`${prefix}${k}`);
        } else {
          totalBytes += size;
          kept.push(k);
        }
      }
      keys = kept;
    }

    localStorage.setItem(indexKey, JSON.stringify(keys));
  } catch (_) {}
}

function persistCacheEntry(key, newEntry) {
  setMemoryCache(key, newEntry);
  scheduleIdleCacheWrite(() => {
    try {
      const serialized = JSON.stringify(newEntry);
      localStorage.setItem(`aniplay_cache_${key}`, serialized);
      touchNamespaceLru(NAMESPACE_LIMITS.feed, key, serialized);
    } catch (e) {
      try {
        const keys = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('aniplay_cache_')) keys.push(k);
        }
        if (keys.length > 3) {
          keys.slice(0, Math.ceil(keys.length / 2)).forEach(k => localStorage.removeItem(k));
          const serialized = JSON.stringify(newEntry);
          localStorage.setItem(`aniplay_cache_${key}`, serialized);
          touchNamespaceLru(NAMESPACE_LIMITS.feed, key, serialized);
        }
      } catch (_) { /* Memory cache still works */ }
    }
  });
}

export function isCacheFresh(key, maxAgeMinutes = 15) {
  const maxAgeMs = maxAgeMinutes * 60 * 1000;
  const now = Date.now();
  const memEntry = getMemoryCache(key);
  if (memEntry) {
    return Boolean(memEntry.timestamp && now - memEntry.timestamp < maxAgeMs);
  }
  try {
    const lsRaw = localStorage.getItem(`aniplay_cache_${key}`);
    if (lsRaw) {
      const lsEntry = JSON.parse(lsRaw);
      if (lsEntry?.data) {
        setMemoryCache(key, lsEntry);
        return Boolean(lsEntry.timestamp && now - lsEntry.timestamp < maxAgeMs);
      }
    }
  } catch (_) {}
  return false;
}

export function setCachedData(key, data) {
  if (!key || !data || (Array.isArray(data) && data.length === 0)) return;
  setSessionValue(key, data, true);
  persistCacheEntry(key, { data, timestamp: Date.now() });
}

export async function withSWR(key, fetcher, maxAgeMinutes = 15) {
  // ── 0. Process-Lifetime Session RAM — fetch once per app launch ──
  if (hasSessionFetched(key) && hasSessionKey(key)) {
    return getSessionValue(key);
  }

  const maxAgeMs = maxAgeMinutes * 60 * 1000;
  const now = Date.now();

  // ── 1. Memory Cache — instant, zero disk-access ──
  const memEntry = getMemoryCache(key);
  if (memEntry && now - memEntry.timestamp < maxAgeMs) {
    setSessionValue(key, memEntry.data, true);
    return memEntry.data;
  }

  // ── 2. LocalStorage Cache — cold-start warm-up ──
  if (!memEntry) {
    try {
      const lsRaw = localStorage.getItem(`aniplay_cache_${key}`);
      if (lsRaw) {
        const lsEntry = JSON.parse(lsRaw);
        if (lsEntry?.data) {
          setMemoryCache(key, lsEntry);
          if (now - lsEntry.timestamp < maxAgeMs) {
            setSessionValue(key, lsEntry.data, true);
            return lsEntry.data;
          }
        }
      }
    } catch (e) {
      // Corrupted localStorage entry — purge it
      try { localStorage.removeItem(`aniplay_cache_${key}`); } catch (_) {}
    }
  }

  // ── 3. Network Fetch — revalidate with fresh data once for this app session ──
  try {
    const freshData = await fetcher();

    // Only cache non-empty results; preserve last-known-good on empty response
    if (freshData && (!Array.isArray(freshData) || freshData.length > 0)) {
      setSessionValue(key, freshData, true);
      persistCacheEntry(key, { data: freshData, timestamp: Date.now() });
      return freshData;
    }

    // If fetcher returned empty, fallback to stale
    const existingStale = memEntry || getMemoryCache(key);
    if (existingStale?.data) return existingStale.data;
    const offlineCat = getOfflineCatalog();
    if (offlineCat && offlineCat[key]) return offlineCat[key];
    return freshData;
  } catch (error) {
    // ── Resilient Failure Handling: Never throw if ANY data exists anywhere ──
    const staleEntry = memEntry || getMemoryCache(key);
    if (staleEntry?.data) {
      console.warn(`[SWR] Network failed for "${key}", serving local stale data:`, error.message);
      return staleEntry.data;
    }

    // Check localStorage one more time unconditionally (ignoring age)
    try {
      const lsRaw = localStorage.getItem(`aniplay_cache_${key}`);
      if (lsRaw) {
        const lsEntry = JSON.parse(lsRaw);
        if (lsEntry?.data) {
          setMemoryCache(key, lsEntry);
          console.warn(`[SWR] Network failed for "${key}", recovered from localStorage:`, error.message);
          return lsEntry.data;
        }
      }
    } catch (_) {}

    // Check pre-bundled offline seed catalog (cold install safety net)
    const offlineCat = getOfflineCatalog();
    if (offlineCat && offlineCat[key]) {
      console.warn(`[SWR] Network failed for "${key}", serving pre-bundled offline seed catalog:`, error.message);
      return offlineCat[key];
    }

    // No cached or offline data at all — propagate error as last resort
    throw error;
  }
}

/**
 * Persists an anime's full detail object in localStorage with LRU eviction.
 * Used by AnimePage and useAnimeDetail to ensure visited anime open with zero latency
 * and work completely offline without hitting AniList.
 */
export function saveDetailCache(id, anime) {
  if (!id || !anime) return;
  const idKey = String(id);
  DETAIL_MISS_CACHE.delete(idKey);
  const ts = Date.now();
  if (DETAIL_AGE_CACHE.size >= MAX_DETAIL_CACHE_ITEMS * 2) {
    DETAIL_AGE_CACHE.clear();
  }
  DETAIL_AGE_CACHE.set(idKey, ts);
  const merged = setSessionDetail(id, anime, false) || anime;
  const key = `aniplay_detail_${id}`;
  scheduleIdleCacheWrite(() => {
    try {
      const serialized = JSON.stringify({ data: merged, timestamp: ts });
      localStorage.setItem(key, serialized);
      touchNamespaceLru(NAMESPACE_LIMITS.detail, idKey, serialized);
    } catch (err) {
      // Quota reached: prune half the detail items
      try {
        const recentKeys = JSON.parse(localStorage.getItem('aniplay_detail_lru_keys') || '[]');
        const half = Math.ceil(recentKeys.length / 2);
        const toRemove = recentKeys.slice(half);
        for (const oldId of toRemove) {
          localStorage.removeItem(`aniplay_detail_${oldId}`);
        }
        localStorage.setItem('aniplay_detail_lru_keys', JSON.stringify(recentKeys.slice(0, half)));
        const serialized = JSON.stringify({ data: merged, timestamp: ts });
        localStorage.setItem(key, serialized);
      } catch (_) { /* Silently skip persistence if storage is strictly blocked */ }
    }
  });
}

export function getDetailCacheAgeLabel(id) {
  if (!id) return null;
  const idKey = String(id);
  const memTs = DETAIL_AGE_CACHE.get(idKey);
  if (memTs) return formatRelativeAge(memTs);
  if (DETAIL_MISS_CACHE.has(idKey)) return null;
  try {
    const raw = localStorage.getItem(`aniplay_detail_${id}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.timestamp) {
        DETAIL_AGE_CACHE.set(idKey, parsed.timestamp);
        return formatRelativeAge(parsed.timestamp);
      }
    }
  } catch (_) {}
  return null;
}

export function getDetailCacheTimestamp(id) {
  if (!id) return 0;
  const idKey = String(id);
  const memTs = DETAIL_AGE_CACHE.get(idKey);
  if (memTs) return memTs;
  if (DETAIL_MISS_CACHE.has(idKey)) return 0;
  try {
    const raw = localStorage.getItem(`aniplay_detail_${id}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.timestamp) {
        DETAIL_AGE_CACHE.set(idKey, parsed.timestamp);
        return parsed.timestamp;
      }
    }
  } catch (_) {}
  return 0;
}

export function savePersistedEpisodeMeta(cacheKey, rawObj) {
  if (!cacheKey || !rawObj || typeof localStorage === 'undefined') return;
  try {
    const serialized = JSON.stringify({ data: rawObj, timestamp: Date.now() });
    localStorage.setItem(`${NAMESPACE_LIMITS.epMeta.prefix}${cacheKey}`, serialized);
    scheduleIdleCacheWrite(() => {
      touchNamespaceLru(NAMESPACE_LIMITS.epMeta, String(cacheKey), serialized);
    });
  } catch (_) {}
}

export function getPersistedEpisodeMeta(cacheKey) {
  if (!cacheKey || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${NAMESPACE_LIMITS.epMeta.prefix}${cacheKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.data || (parsed && typeof parsed === 'object' ? parsed : null);
  } catch (_) {
    return null;
  }
}

export function pruneStreamCacheNamespace(touchedCacheKey, payloadStr = '') {
  if (!touchedCacheKey) return;
  scheduleIdleCacheWrite(() => {
    touchNamespaceLru(NAMESPACE_LIMITS.stream, String(touchedCacheKey), payloadStr);
  });
}

/**
 * Retrieves an anime's detail object from fastest RAM first, then localStorage or offline catalog.
 */
export function getDetailCache(id) {
  if (!id) return null;
  const idKey = String(id);
  const memDetail = getSessionDetail(id);
  if (memDetail) return memDetail;
  if (DETAIL_MISS_CACHE.has(idKey)) return null;

  const key = `aniplay_detail_${id}`;
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.data) {
        if (parsed.timestamp) DETAIL_AGE_CACHE.set(idKey, parsed.timestamp);
        return setSessionDetail(id, parsed.data, false);
      }
    }
  } catch (_) {}

  // Check offline catalog details (100% authentic AniList seed data)
  const offlineCat = getOfflineCatalog();
  if (offlineCat?.details && offlineCat.details[id]) {
    return setSessionDetail(id, offlineCat.details[id], false);
  }

  if (DETAIL_MISS_CACHE.size >= 240) DETAIL_MISS_CACHE.clear();
  DETAIL_MISS_CACHE.add(idKey);
  return null;
}
