/**
 * Optional Zero-Cost Sharded Static Catalog CDN Client (AniFam-style single-request reads)
 * ---------------------------------------------------------------------------------------
 * Reads v1/airing.json (for currently releasing shows) and v1/archive/{id % 1000}.json
 * (~20 anime per bucket, ~40 KB gzip) when EXPO_PUBLIC_STATIC_CATALOG_URL (or localStorage
 * `aniplay_static_catalog_url`) is configured. When unset, returns null in 0ms with zero
 * network overhead.
 */

const LS_BASE_OVERRIDE = 'aniplay_static_catalog_url';
const AIRING_TTL_MS = 10 * 60 * 1000;
const ARCHIVE_TTL_MS = 30 * 60 * 1000;
const BUCKET_COUNT = 1000;
const _memCache = new Map();

export function getStaticCatalogBaseUrl() {
  try {
    if (typeof localStorage !== 'undefined') {
      const override = String(localStorage.getItem(LS_BASE_OVERRIDE) || '').trim();
      if (override.startsWith('https://')) return override.replace(/\/+$/, '');
    }
  } catch {}
  const envUrl = String(process.env.EXPO_PUBLIC_STATIC_CATALOG_URL || '').trim();
  if (envUrl.startsWith('https://')) return envUrl.replace(/\/+$/, '');
  return null;
}

function getBucketName(anilistId) {
  return String(Math.abs(Number(anilistId)) % BUCKET_COUNT).padStart(3, '0');
}

async function fetchStaticJson(relPath, ttlMs = AIRING_TTL_MS, timeoutMs = 2500, signal = null) {
  const base = getStaticCatalogBaseUrl();
  if (!base) return null;

  const cacheKey = `${base}/${relPath}`;
  const hit = _memCache.get(cacheKey);
  if (hit && Date.now() - hit.ts < ttlMs) {
    return hit.data;
  }

  if (signal?.aborted) return null;
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  const onAbort = () => ctrl?.abort();
  signal?.addEventListener?.('abort', onAbort, { once: true });
  try {
    const res = await fetch(`${base}/${relPath}`, {
      headers: { Accept: 'application/json' },
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    if (!res?.ok) return null;
    const data = await res.json();
    if (!data || typeof data !== 'object') return null;
    if (_memCache.size > 160) {
      const oldest = _memCache.keys().next().value;
      if (oldest !== undefined) _memCache.delete(oldest);
    }
    _memCache.set(cacheKey, { data, ts: Date.now() });
    return data;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}

async function fetchArchiveEntry(anilistId, signal = null) {
  const id = parseInt(anilistId, 10);
  if (!id || Number.isNaN(id)) return null;
  // ~1 KB gzipped shard (~20 anime cached in memory per request)
  const bucket = await fetchStaticJson(`v1/archive/${getBucketName(id)}.json`, ARCHIVE_TTL_MS, 2500, signal);
  return bucket?.items?.[String(id)] || null;
}

async function fetchAiringEntry(anilistId, signal = null) {
  const id = parseInt(anilistId, 10);
  if (!id || Number.isNaN(id)) return null;
  const airing = await fetchStaticJson('v1/airing.json', AIRING_TTL_MS, 2500, signal);
  return airing?.items?.[String(id)] || null;
}

export function fetchStaticHome(signal = null) {
  return fetchStaticJson('v1/home.json', AIRING_TTL_MS, 2500, signal);
}

export function fetchStaticOverrides(signal = null) {
  return fetchStaticJson('v1/overrides.json', 5 * 60 * 1000, 2500, signal);
}

export async function fetchStaticSlugMapping(anilistId, signal = null) {
  // Archive-first: ~1 KB shard lookup, never downloads airing.json for slug mapping
  const archived = await fetchArchiveEntry(anilistId, signal);
  if (archived?.slugs) return archived.slugs;
  return null;
}

export async function fetchStaticAnimeDetail(anilistId, signal = null) {
  // Archive-first: returns only full AniList detail objects (never thin D1 slug stubs)
  const archived = await fetchArchiveEntry(anilistId, signal);
  if (archived?.detail && archived.detail.characters !== undefined) {
    return archived.detail;
  }
  const airing = await fetchAiringEntry(anilistId, signal);
  if (airing?.detail && airing.detail.characters !== undefined) {
    return airing.detail;
  }
  return null;
}

export async function fetchStaticEpisodes(anilistId, signal = null) {
  const archived = await fetchArchiveEntry(anilistId, signal);
  if (archived?.episodes?.confident && typeof archived.episodes.verifiedEpisodes === 'number') {
    return archived.episodes;
  }
  const airing = await fetchAiringEntry(anilistId, signal);
  if (airing?.episodes?.confident && typeof airing.episodes.verifiedEpisodes === 'number') {
    return airing.episodes;
  }
  return null;
}
