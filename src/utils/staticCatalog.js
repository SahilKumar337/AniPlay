/**
 * Zero-Cost Sharded Static Catalog CDN Client (Single-Flight + Persistent SWR)
 * -----------------------------------------------------------------------------
 * - Single-flight deduplication: concurrent callers for the same shard share 1 HTTP request.
 * - Persistent SWR disk cache (`localStorage`): cold launches paint `home.json` and recently
 *   opened archive/airing-detail entries at 0ms while silently refreshing in background.
 * - Per-anime `v1/airing-detail/{id}.json` (~1.5 KB gzip) replaces downloading the full 622 KB
 *   `v1/airing.json` on airing anime opens.
 * - `prefetchStaticAnime(id)` warms the bucket during `onPressIn` (~150ms head start).
 */

const LS_BASE_OVERRIDE = 'aniplay_static_catalog_url';
const LS_HOME_KEY = 'aniplay_sc_home_v1';
const LS_ARCH_IDX_KEY = 'aniplay_sc_arch_idx_v1';
const LS_ARCH_PREFIX = 'aniplay_sc_arch_';
const LS_AIR_IDX_KEY = 'aniplay_sc_air_idx_v1';
const LS_AIR_PREFIX = 'aniplay_sc_air_';

const MAX_PERSISTED_ARCH_SHARDS = 24;
const MAX_PERSISTED_AIR_ENTRIES = 40;
const AIRING_TTL_MS = 10 * 60 * 1000;
const ARCHIVE_TTL_MS = 60 * 60 * 1000;
const ARCHIVE_STALE_MS = 7 * 24 * 60 * 60 * 1000;
const HOME_STALE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 4500;
const BUCKET_COUNT = 1000;

const _memCache = new Map();
const _inFlight = new Map();
const _negative404 = new Map();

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

function readDiskJson(key, maxAgeMs) {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.data) return null;
    if (maxAgeMs && Date.now() - Number(parsed.ts || 0) > maxAgeMs) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeDiskLru(prefix, idxKey, id, data, maxEntries) {
  try {
    if (typeof localStorage === 'undefined' || !data) return;
    const str = JSON.stringify({ data, ts: Date.now() });
    if (str.length > 350_000) return;
    localStorage.setItem(`${prefix}${id}`, str);
    let idx = [];
    try { idx = JSON.parse(localStorage.getItem(idxKey) || '[]'); } catch { idx = []; }
    if (!Array.isArray(idx)) idx = [];
    idx = idx.filter((x) => x !== String(id));
    idx.push(String(id));
    while (idx.length > maxEntries) {
      const drop = idx.shift();
      if (drop) localStorage.removeItem(`${prefix}${drop}`);
    }
    localStorage.setItem(idxKey, JSON.stringify(idx));
  } catch {}
}

function setMem(cacheKey, data, ts = Date.now()) {
  if (_memCache.size > 160) {
    const oldest = _memCache.keys().next().value;
    if (oldest !== undefined) _memCache.delete(oldest);
  }
  _memCache.set(cacheKey, { data, ts });
}

function persistForPath(relPath, data) {
  if (!data || typeof data !== 'object') return;
  if (relPath === 'v1/home.json') {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(LS_HOME_KEY, JSON.stringify({ data, ts: Date.now() }));
      }
    } catch {}
    return;
  }
  const archM = relPath.match(/^v1\/archive\/(\d{3})\.json$/);
  if (archM) {
    writeDiskLru(LS_ARCH_PREFIX, LS_ARCH_IDX_KEY, archM[1], data, MAX_PERSISTED_ARCH_SHARDS);
    return;
  }
  const airM = relPath.match(/^v1\/airing-detail\/(\d+)\.json$/);
  if (airM) {
    writeDiskLru(LS_AIR_PREFIX, LS_AIR_IDX_KEY, airM[1], data, MAX_PERSISTED_AIR_ENTRIES);
  }
}

function readPersistedForPath(relPath) {
  if (relPath === 'v1/home.json') return readDiskJson(LS_HOME_KEY, HOME_STALE_MS);
  const archM = relPath.match(/^v1\/archive\/(\d{3})\.json$/);
  if (archM) return readDiskJson(`${LS_ARCH_PREFIX}${archM[1]}`, ARCHIVE_STALE_MS);
  const airM = relPath.match(/^v1\/airing-detail\/(\d+)\.json$/);
  if (airM) return readDiskJson(`${LS_AIR_PREFIX}${airM[1]}`, HOME_STALE_MS);
  return null;
}

function withCallerAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const onAbort = () => resolve(null);
    signal.addEventListener?.('abort', onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener?.('abort', onAbort); resolve(v); },
      () => { signal.removeEventListener?.('abort', onAbort); resolve(null); }
    );
  });
}

async function fetchStaticJson(relPath, ttlMs = AIRING_TTL_MS, timeoutMs = DEFAULT_TIMEOUT_MS, signal = null) {
  const base = getStaticCatalogBaseUrl();
  if (!base) return null;

  const cacheKey = `${base}/${relPath}`;
  const now = Date.now();
  const negAt = _negative404.get(cacheKey);
  if (negAt && now - negAt < 5 * 60 * 1000) return null;

  const hit = _memCache.get(cacheKey);
  if (hit && now - hit.ts < ttlMs) {
    return hit.data;
  }

  // SWR: hydrate from disk if fresh; return immediately if within TTL
  if (!hit) {
    const disk = readPersistedForPath(relPath);
    if (disk?.data) {
      setMem(cacheKey, disk.data, disk.ts);
      if (now - disk.ts < ttlMs) return disk.data;
    }
  }

  // Single-flight deduplication: concurrent callers share 1 underlying network fetch
  let shared = _inFlight.get(cacheKey);
  if (!shared) {
    shared = (async () => {
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
      try {
        const res = await fetch(cacheKey, {
          headers: { Accept: 'application/json' },
          ...(ctrl ? { signal: ctrl.signal } : {}),
        });
        if (res?.status === 404) {
          _negative404.set(cacheKey, Date.now());
          return null;
        }
        if (!res?.ok) return null;
        const data = await res.json();
        if (!data || typeof data !== 'object') return null;
        setMem(cacheKey, data, Date.now());
        persistForPath(relPath, data);
        return data;
      } catch {
        return null;
      } finally {
        if (timer) clearTimeout(timer);
        _inFlight.delete(cacheKey);
      }
    })();
    _inFlight.set(cacheKey, shared);
  }

  return withCallerAbort(shared, signal);
}

async function fetchArchiveEntry(anilistId, signal = null) {
  const id = parseInt(anilistId, 10);
  if (!id || Number.isNaN(id)) return null;
  const bucket = await fetchStaticJson(`v1/archive/${getBucketName(id)}.json`, ARCHIVE_TTL_MS, DEFAULT_TIMEOUT_MS, signal);
  return bucket?.items?.[String(id)] || null;
}

async function fetchAiringDetailEntry(anilistId, signal = null) {
  const id = parseInt(anilistId, 10);
  if (!id || Number.isNaN(id)) return null;
  // Tiny per-anime file (~1.5 KB gzip) instead of downloading the full 622 KB airing.json!
  const entry = await fetchStaticJson(`v1/airing-detail/${id}.json`, AIRING_TTL_MS, DEFAULT_TIMEOUT_MS, signal);
  if (entry && typeof entry === 'object') return entry;
  return null;
}

export function getCachedStaticHomeSync() {
  const base = getStaticCatalogBaseUrl();
  if (!base) return null;
  const cacheKey = `${base}/v1/home.json`;
  const hit = _memCache.get(cacheKey);
  if (hit?.data) return hit.data;
  const disk = readDiskJson(LS_HOME_KEY, HOME_STALE_MS);
  if (disk?.data) {
    setMem(cacheKey, disk.data, disk.ts);
    return disk.data;
  }
  return null;
}

export function getStaticAnimeDetailSync(anilistId) {
  const id = parseInt(anilistId, 10);
  if (!id || Number.isNaN(id)) return null;
  const base = getStaticCatalogBaseUrl();
  if (!base) return null;

  const bKey = `${base}/v1/archive/${getBucketName(id)}.json`;
  let archData = _memCache.get(bKey)?.data || null;
  if (!archData) {
    const disk = readDiskJson(`${LS_ARCH_PREFIX}${getBucketName(id)}`, ARCHIVE_STALE_MS);
    if (disk?.data) {
      setMem(bKey, disk.data, disk.ts);
      archData = disk.data;
    }
  }
  const archDetail = archData?.items?.[String(id)]?.detail;
  if (archDetail && archDetail.characters !== undefined) return archDetail;

  const aKey = `${base}/v1/airing-detail/${id}.json`;
  let airData = _memCache.get(aKey)?.data || null;
  if (!airData) {
    const disk = readDiskJson(`${LS_AIR_PREFIX}${id}`, HOME_STALE_MS);
    if (disk?.data) {
      setMem(aKey, disk.data, disk.ts);
      airData = disk.data;
    }
  }
  const airDetail = airData?.detail;
  if (airDetail && airDetail.characters !== undefined) return airDetail;
  return null;
}

export function isAiringStatusHint(status) {
  const st = String(status || '').toUpperCase();
  return st === 'RELEASING' || st === 'NOT_YET_RELEASED' || st === 'HIATUS';
}

function isFinishedStatusHint(status) {
  const st = String(status || '').toUpperCase();
  return st === 'FINISHED' || st === 'CANCELLED';
}

function raceFirstMatch(p1, p2) {
  return new Promise((resolve) => {
    let settled = false;
    let remaining = 2;
    const onOne = (val) => {
      if (settled) return;
      if (val) {
        settled = true;
        resolve(val);
        return;
      }
      remaining -= 1;
      if (remaining <= 0) resolve(null);
    };
    Promise.resolve(p1).then(onOne, () => onOne(null));
    Promise.resolve(p2).then(onOne, () => onOne(null));
  });
}

function getCachedArchiveEntrySync(anilistId) {
  const id = parseInt(anilistId, 10);
  const base = getStaticCatalogBaseUrl();
  if (!id || Number.isNaN(id) || !base) return null;
  const bKey = `${base}/v1/archive/${getBucketName(id)}.json`;
  let archData = _memCache.get(bKey)?.data || null;
  if (!archData) {
    const disk = readDiskJson(`${LS_ARCH_PREFIX}${getBucketName(id)}`, ARCHIVE_STALE_MS);
    if (disk?.data) {
      setMem(bKey, disk.data, disk.ts);
      archData = disk.data;
    }
  }
  return archData?.items?.[String(id)] || null;
}

function getCachedAiringEntrySync(anilistId) {
  const id = parseInt(anilistId, 10);
  const base = getStaticCatalogBaseUrl();
  if (!id || Number.isNaN(id) || !base) return null;
  const aKey = `${base}/v1/airing-detail/${id}.json`;
  let airData = _memCache.get(aKey)?.data || null;
  if (!airData) {
    const disk = readDiskJson(`${LS_AIR_PREFIX}${id}`, HOME_STALE_MS);
    if (disk?.data) {
      setMem(aKey, disk.data, disk.ts);
      airData = disk.data;
    }
  }
  return airData || null;
}

async function fetchStaticField(anilistId, signal, statusHint, pickField) {
  const id = parseInt(anilistId, 10);
  if (!id || Number.isNaN(id)) return null;

  const fromAirSync = pickField(getCachedAiringEntrySync(id));
  if (fromAirSync) return fromAirSync;
  const fromArchSync = pickField(getCachedArchiveEntrySync(id));
  if (fromArchSync) return fromArchSync;

  const tryAiring = () => fetchAiringDetailEntry(id, signal).then((e) => pickField(e) || null).catch(() => null);
  const tryArchive = () => fetchArchiveEntry(id, signal).then((e) => pickField(e) || null).catch(() => null);

  if (isAiringStatusHint(statusHint)) {
    return (await tryAiring()) || (await tryArchive());
  }
  if (isFinishedStatusHint(statusHint)) {
    return (await tryArchive()) || (await tryAiring());
  }
  // Status unknown: race both in parallel instead of paying 2 sequential RTTs.
  return raceFirstMatch(tryAiring(), tryArchive());
}

export function prefetchStaticAnime(anilistId, statusHint = null) {
  const id = parseInt(anilistId, 10);
  if (!id || Number.isNaN(id)) return;
  if (getStaticAnimeDetailSync(id)) return;
  if (isAiringStatusHint(statusHint)) {
    fetchAiringDetailEntry(id)
      .then((entry) => {
        if (!(entry?.detail && entry.detail.characters !== undefined)) {
          fetchArchiveEntry(id).catch(() => {});
        }
      })
      .catch(() => {});
    return;
  }
  fetchArchiveEntry(id)
    .then((entry) => {
      if (entry && !(entry.detail && entry.detail.characters !== undefined)) {
        const st = entry.slugs?.animeStatus;
        if (isAiringStatusHint(st) || !st) {
          fetchAiringDetailEntry(id).catch(() => {});
        }
      }
    })
    .catch(() => {});
}

export function fetchStaticHome(signal = null) {
  return fetchStaticJson('v1/home.json', AIRING_TTL_MS, DEFAULT_TIMEOUT_MS, signal);
}

export function fetchStaticOverrides(signal = null) {
  return fetchStaticJson('v1/overrides.json', 5 * 60 * 1000, DEFAULT_TIMEOUT_MS, signal);
}

export async function fetchStaticSlugMapping(anilistId, signal = null, statusHint = null) {
  return fetchStaticField(anilistId, signal, statusHint, (entry) => entry?.slugs || null);
}

export async function fetchStaticAnimeDetail(anilistId, signal = null, statusHint = null) {
  return fetchStaticField(
    anilistId,
    signal,
    statusHint,
    (entry) => (entry?.detail && entry.detail.characters !== undefined ? entry.detail : null)
  );
}

export async function fetchStaticEpisodes(anilistId, signal = null, statusHint = null) {
  return fetchStaticField(
    anilistId,
    signal,
    statusHint,
    (entry) => (
      entry?.episodes?.confident && typeof entry.episodes.verifiedEpisodes === 'number'
        ? entry.episodes
        : null
    )
  );
}

export async function fetchStaticEpisodeMeta(anilistId, signal = null) {
  const id = parseInt(anilistId, 10);
  if (!id || Number.isNaN(id)) return null;
  const epBundle = await fetchStaticJson(`v1/airing/${id}.json`, AIRING_TTL_MS, 2500, signal);
  return Array.isArray(epBundle?.data) && epBundle.data.length > 0 ? epBundle.data : null;
}
