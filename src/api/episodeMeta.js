/**
 * Episode Metadata API
 * Fetches per-episode titles, screencap thumbnails, and synopses
 * using AniZip (aggregating AniDB, TVDB, MAL, AniList) with AniList fallback.
 */
import { getPersistedEpisodeMeta, savePersistedEpisodeMeta } from '../utils/cache.js';
import { fetchStaticEpisodeMeta } from '../utils/staticCatalog.js';

const CACHE_PREFIX = 'ep_meta_v3_';
const memCache = new Map(); // anilistId -> Map<number|string, EpisodeMeta>
const pendingFetches = new Map(); // deduplicate concurrent requests

function hydrateEpMetaMapFromObject(parsed) {
  const map = new Map();
  if (!parsed || typeof parsed !== 'object') return map;
  for (const [k, v] of Object.entries(parsed)) {
    if (/^\d+$/.test(k)) {
      map.set(Number(k), v);
    }
    map.set(String(k), v);
  }
  return map;
}

export function getCachedEpisodeMetadata(anilistId, malId = null) {
  if (!anilistId && !malId) return null;
  const cacheKey = String(anilistId || `mal_${malId}`);
  if (memCache.has(cacheKey)) return memCache.get(cacheKey);
  const persisted = getPersistedEpisodeMeta(cacheKey);
  if (persisted) {
    const map = hydrateEpMetaMapFromObject(persisted);
    if (map.size > 0) {
      memCache.set(cacheKey, map);
      return map;
    }
  }
  return null;
}

export function hasSessionEpisodeMeta(anilistId, malId = null) {
  if (!anilistId && !malId) return false;
  const cacheKey = String(anilistId || `mal_${malId}`);
  return memCache.has(cacheKey);
}

function cleanTitle(str) {
  if (!str || typeof str !== 'string') return null;
  // Replace backtick quotes with standard apostrophes (AniDB artifact)
  const cleaned = str.replace(/`/g, "'").trim();
  return cleaned || null;
}

/**
 * Fetch streaming episodes directly from AniList as a fallback
 * @param {number|string} anilistId
 */
async function fetchAniListStreamingFallback(anilistId, externalSignal = null) {
  if (!anilistId) return null;
  const numId = parseInt(anilistId, 10);
  if (isNaN(numId) || numId <= 0) return null;
  if (externalSignal?.aborted) return null;

  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), 6000);
  const onExtAbort = () => ctrl.abort();
  externalSignal?.addEventListener?.('abort', onExtAbort, { once: true });

  try {
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify({
        query: `query ($id: Int) {
          Media(id: $id) {
            streamingEpisodes {
              title
              thumbnail
            }
          }
        }`,
        variables: { id: numId }
      })
    });
    clearTimeout(tid);

    if (!res.ok) return null;
    const json = await res.json();
    return json?.data?.Media?.streamingEpisodes || null;
  } catch (_) {
    clearTimeout(tid);
    return null;
  } finally {
    externalSignal?.removeEventListener?.('abort', onExtAbort);
  }
}

/**
 * Fetch episode metadata for a given anime (supports AbortSignal cancellation on blur/unmount)
 */
export async function fetchEpisodeMetadata(anilistId, malId = null, force = false, signal = null) {
  if (!anilistId && !malId) return new Map();
  if (signal?.aborted) return memCache.get(String(anilistId || `mal_${malId}`)) || new Map();

  const cacheKey = String(anilistId || `mal_${malId}`);

  // 1. In-memory cache hit
  if (!force && memCache.has(cacheKey)) {
    return memCache.get(cacheKey);
  }

  // 2. Clean up legacy/corrupted cache entries from previous versions
  try {
    sessionStorage.removeItem(`ep_meta_${cacheKey}`);
    sessionStorage.removeItem(`ep_meta_v2_${cacheKey}`);
  } catch (_) {}

  // 3. Persistent bounded LRU disk/JSI cache + sessionStorage cache hit (v3)
  if (!force) {
    const persisted = getPersistedEpisodeMeta(cacheKey);
    if (persisted) {
      const map = hydrateEpMetaMapFromObject(persisted);
      if (map.size > 0) {
        memCache.set(cacheKey, map);
        return map;
      }
    }
    try {
      const raw = sessionStorage.getItem(`${CACHE_PREFIX}${cacheKey}`);
      if (raw) {
        const map = hydrateEpMetaMapFromObject(JSON.parse(raw));
        if (map.size > 0) {
          memCache.set(cacheKey, map);
          return map;
        }
      }
    } catch (_) {}
  }

  // 4. Deduplicate concurrent requests (skip stale share on forced refresh)
  if (!force && pendingFetches.has(cacheKey)) {
    const existing = pendingFetches.get(cacheKey);
    if (!signal) return existing;
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      signal.addEventListener('abort', onAbort, { once: true });
      existing.then(
        (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
        (e) => { signal.removeEventListener('abort', onAbort); reject(e); }
      );
    });
  }

  const reqCtrl = new AbortController();
  const onCallerAbort = () => reqCtrl.abort();
  signal?.addEventListener?.('abort', onCallerAbort, { once: true });

  const promise = (async () => {
    const metaMap = new Map();
    const rawObjToCache = {};

    try {
      // Tier 0: Pre-built static CDN episode titles/thumbnails (instant, avoids external api.ani.zip)
      if (!force && anilistId) {
        const staticEps = await fetchStaticEpisodeMeta(anilistId, reqCtrl.signal).catch(() => null);
        if (Array.isArray(staticEps) && staticEps.length > 0) {
          for (const ep of staticEps) {
            const epNum = Number(ep?.number);
            if (!epNum || epNum <= 0) continue;
            const entry = {
              title: cleanTitle(ep.title) || `Episode ${epNum}`,
              thumbnail: ep.thumbnail || null,
              overview: null,
              airdate: ep.airedAt || null,
              runtime: null,
            };
            metaMap.set(epNum, entry);
            metaMap.set(String(epNum), entry);
            rawObjToCache[String(epNum)] = entry;
          }
          if (metaMap.size > 0) {
            memCache.set(cacheKey, metaMap);
            savePersistedEpisodeMeta(cacheKey, rawObjToCache);
            return metaMap;
          }
        }
      }

      // Tier 1: AniZip by anilist_id
      let episodesData = null;
      if (anilistId && !reqCtrl.signal.aborted) {
        try {
          const res = await fetch(`https://api.ani.zip/mappings?anilist_id=${encodeURIComponent(anilistId)}`, {
            headers: { 'Accept': 'application/json' },
            signal: reqCtrl.signal,
          });
          if (res.ok) {
            const data = await res.json();
            if (data?.episodes && Object.keys(data.episodes).length > 0) {
              episodesData = data.episodes;
            }
          }
        } catch (_) {
          // ignore network/abort error, fall through to fallback if not aborted
        }
      }

      // Tier 2: AniZip by mal_id fallback
      if (!episodesData && malId && !reqCtrl.signal.aborted) {
        try {
          const res = await fetch(`https://api.ani.zip/mappings?mal_id=${encodeURIComponent(malId)}`, {
            headers: { 'Accept': 'application/json' },
            signal: reqCtrl.signal,
          });
          if (res.ok) {
            const data = await res.json();
            if (data?.episodes && Object.keys(data.episodes).length > 0) {
              episodesData = data.episodes;
            }
          }
        } catch (_) {
          // ignore
        }
      }

      // Tier 3: Parse AniZip episodes
      if (episodesData) {
        // Pass 1: Parse main regular broadcast episodes (pure numeric keys like "1", "2", "3"...)
        // Main TV broadcast episodes in AniZip are keyed 1..N. We prioritize them first.
        for (const [key, ep] of Object.entries(episodesData)) {
          if (!/^\d+$/.test(key)) continue; // skip specials/extras in pass 1

          const num = parseInt(key, 10);
          if (isNaN(num) || num <= 0) continue;

          // Priority: English -> Romaji (x-jat) -> Japanese (ja) -> bare string
          const titleCandidate = ep.title?.en || ep.title?.['x-jat'] || ep.title?.ja || (typeof ep.title === 'string' ? ep.title : null);
          const title = cleanTitle(titleCandidate);
          const thumbnail = ep.image || null;
          const synopsis = ep.overview || ep.summary || null;
          const airDate = ep.airDate || ep.airdate || null;
          const runtime = ep.runtime || ep.length || null;

          const entry = {
            title,
            thumbnail,
            synopsis,
            airDate,
            runtime,
          };

          metaMap.set(num, entry);
          metaMap.set(String(num), entry);
          rawObjToCache[num] = entry;
        }

        // Pass 2: Specials / extras (keys like "S1", "S2", "OP1", etc.)
        // Stored ONLY under their literal string key, NEVER allowed to overwrite
        // an existing numeric main episode (e.g. S1 must never overwrite episode 1).
        for (const [key, ep] of Object.entries(episodesData)) {
          if (/^\d+$/.test(key)) continue; // already processed in Pass 1

          const titleCandidate = ep.title?.en || ep.title?.['x-jat'] || ep.title?.ja || (typeof ep.title === 'string' ? ep.title : null);
          const title = cleanTitle(titleCandidate);
          const thumbnail = ep.image || null;
          const synopsis = ep.overview || ep.summary || null;
          const airDate = ep.airDate || ep.airdate || null;
          const runtime = ep.runtime || ep.length || null;

          const entry = {
            title,
            thumbnail,
            synopsis,
            airDate,
            runtime,
            isSpecial: true,
          };

          metaMap.set(key, entry);
          metaMap.set(key.toLowerCase(), entry);
          rawObjToCache[key] = entry;
        }
      }

      // Tier 4: AniList streamingEpisodes fallback
      // If AniZip returned no episodes or was missing episodes, fill in from AniList
      if (anilistId && !reqCtrl.signal.aborted) {
        try {
          const streamingEps = await fetchAniListStreamingFallback(anilistId, reqCtrl.signal);
          if (Array.isArray(streamingEps) && streamingEps.length > 0) {
            streamingEps.forEach((item, idx) => {
              if (!item?.title) return;
              const m = item.title.match(/^(?:Episode|Ep\.?)\s*(\d+)\s*[-:]?\s*(.*)$/i);
              let epNum = idx + 1;
              let parsedTitle = item.title;
              if (m) {
                epNum = parseInt(m[1], 10);
                parsedTitle = m[2]?.trim() || item.title;
              }
              const finalTitle = cleanTitle(parsedTitle) || `Episode ${epNum}`;

              if (!metaMap.has(epNum)) {
                const entry = {
                  title: finalTitle,
                  thumbnail: item.thumbnail || null,
                  synopsis: null,
                  airDate: null,
                  runtime: null,
                };
                metaMap.set(epNum, entry);
                metaMap.set(String(epNum), entry);
                rawObjToCache[epNum] = entry;
              } else {
                // If existing entry has no thumbnail, supplement it from Crunchyroll/AniList
                const existing = metaMap.get(epNum);
                if (existing && !existing.thumbnail && item.thumbnail) {
                  existing.thumbnail = item.thumbnail;
                }
              }
            });
          }
        } catch (_) {
          // ignore fallback errors
        }
      }

      if (reqCtrl.signal.aborted) {
        return memCache.get(cacheKey) || new Map();
      }

      // Store in memory cache + bounded LRU persistent disk cache (only if populated)
      if (metaMap.size > 0) {
        memCache.set(cacheKey, metaMap);
      }
      try {
        if (Object.keys(rawObjToCache).length > 0) {
          sessionStorage.setItem(`${CACHE_PREFIX}${cacheKey}`, JSON.stringify(rawObjToCache));
          savePersistedEpisodeMeta(cacheKey, rawObjToCache);
        }
      } catch (_) {}

      return metaMap;
    } catch (err) {
      if (!reqCtrl.signal.aborted) {
        console.warn('[EpisodeMeta] Failed to fetch episode metadata:', err);
      }
      return memCache.get(cacheKey) || metaMap;
    } finally {
      signal?.removeEventListener?.('abort', onCallerAbort);
      pendingFetches.delete(cacheKey);
    }
  })();

  pendingFetches.set(cacheKey, promise);
  return promise;
}
