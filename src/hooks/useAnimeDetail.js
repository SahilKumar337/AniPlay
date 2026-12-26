import { useState, useEffect, useRef, useCallback } from 'react';
import { getAnimeDetail } from '../api/anilist.js';
import { getDetailCache, saveDetailCache, getDetailCacheAgeLabel, getDetailCacheTimestamp } from '../utils/cache.js';
import { ensureStorageKeyHydrated } from '../utils/rnPolyfills.js';
import { fetchStaticAnimeDetail, getStaticAnimeDetailSync } from '../utils/staticCatalog.js';
import {
  getSessionDetail,
  hasSessionDetailFetched,
  setSessionDetail,
} from '../utils/sessionMemory.js';

export function isFullAnime(item) {
  return Boolean(
    item &&
    item.characters !== undefined &&
    (item.status || typeof item.episodes === 'number')
  );
}

/**
 * Merges a freshly fetched list/schedule stub onto cached detail without losing
 * rich detail arrays (`characters`, `relations`, `recommendations`, `description`),
 * while ensuring live airing status, episode total, and countdown stay up to date.
 */
export function mergeStubAndHydrated(stub, hydrated) {
  if (!hydrated) return stub || null;
  if (!stub) return hydrated;
  const merged = { ...stub, ...hydrated };
  if (stub.status) merged.status = stub.status;
  if (typeof stub.episodes === 'number' && stub.episodes > 0) {
    merged.episodes = stub.episodes;
  }
  if (stub.nextAiringEpisode !== undefined) {
    if (stub.nextAiringEpisode?.episode) {
      merged.nextAiringEpisode = stub.nextAiringEpisode;
    } else if (stub.status === 'FINISHED' || stub.status === 'CANCELLED') {
      merged.nextAiringEpisode = null;
    }
  }
  if (typeof stub.averageScore === 'number' && stub.averageScore > 0) {
    merged.averageScore = stub.averageScore;
  }
  return merged;
}

function isDetailPastDueForNewEpisode(detail, stub) {
  if (!detail) return false;
  const nextEpAt = Number(detail?.nextAiringEpisode?.airingAt || 0);
  if (nextEpAt > 0 && nextEpAt * 1000 <= Date.now()) return true;
  if (stub) {
    if (stub.status && detail.status && stub.status !== detail.status) return true;
    if (typeof stub.episodes === 'number' && stub.episodes > 0 && stub.episodes > Number(detail.episodes || 0)) {
      return true;
    }
    if (stub.nextAiringEpisode?.episode && stub.nextAiringEpisode.episode !== detail.nextAiringEpisode?.episode) {
      return true;
    }
  }
  return false;
}

export function useAnimeDetail(id, routeAnime = null, { deferFetch = false } = {}) {
  const prevIdRef = useRef(null);
  const mountedRef = useRef(true);
  const abortRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const sessionMem = id ? getSessionDetail(id) : null;
  const cached = sessionMem || (id ? (getDetailCache(id) || getStaticAnimeDetailSync(id)) : null);
  const stateAnime = (routeAnime && String(routeAnime.id) === String(id))
    ? routeAnime
    : null;
  const stateAnimeRef = useRef(stateAnime);
  stateAnimeRef.current = stateAnime;
  const alreadyCachedFull = isFullAnime(cached);

  const initialAnime = (() => {
    if (alreadyCachedFull) {
      return mergeStubAndHydrated(stateAnime, cached);
    }
    if (isFullAnime(stateAnime)) {
      return cached ? { ...cached, ...stateAnime } : stateAnime;
    }
    return cached ? mergeStubAndHydrated(stateAnime, cached) : (stateAnime || null);
  })();

  const [anime, setAnime] = useState(initialAnime);
  const [loading, setLoading] = useState(!alreadyCachedFull);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [cacheAgeLabel, setCacheAgeLabel] = useState(() => (id ? getDetailCacheAgeLabel(id) : null));

  const runFetch = useCallback(async ({ force = false, showSkeleton = false, skipStatic = false } = {}) => {
    if (!id) return null;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    if (force) {
      setRefreshing(true);
    } else if (showSkeleton) {
      setLoading(true);
    }
    setError(null);
    try {
      let data = null;
      let servedFromStatic = false;
      const stub = stateAnimeRef.current;
      if (!force && !skipStatic) {
        data = await fetchStaticAnimeDetail(id, ctrl.signal, stub?.status || null).catch(() => null);
        if (data) servedFromStatic = true;
      }
      if (ctrl.signal.aborted) return null;
      // Paint static CDN detail immediately even if a new episode just aired past its timer,
      // then silently revalidate live AniList so newly released episode metadata arrives promptly.
      if (servedFromStatic && isDetailPastDueForNewEpisode(data, stub)) {
        if (mountedRef.current) {
          const seeded = setSessionDetail(id, mergeStubAndHydrated(stub, data), false);
          setAnime(seeded);
          setCacheAgeLabel(getDetailCacheAgeLabel(id) || 'Just now');
          setLoading(false);
        }
        const fresh = await getAnimeDetail(id, false, ctrl.signal).catch(() => null);
        if (ctrl.signal.aborted) return null;
        if (fresh) {
          data = fresh;
        } else {
          // Keep static copy visible; do not overwrite local cache timestamp with stale static data
          return data;
        }
      }
      if (!data) {
        data = await getAnimeDetail(id, force, ctrl.signal);
      }
      if (ctrl.signal.aborted) return null;
      if (mountedRef.current && data) {
        const merged = setSessionDetail(id, data, true);
        saveDetailCache(id, merged);
        setAnime(merged);
        setCacheAgeLabel(getDetailCacheAgeLabel(id) || 'Just now');
        setLoading(false);
        return merged;
      }
      return data || null;
    } catch (err) {
      if (ctrl.signal.aborted || err?.name === 'AbortError') {
        return null;
      }
      if (mountedRef.current) {
        const fallbackCache = getDetailCache(id);
        if (!fallbackCache && !stateAnimeRef.current) {
          setError(err.message || 'Failed to load anime details.');
        }
      }
      return null;
    } finally {
      if (abortRef.current === ctrl) {
        abortRef.current = null;
      }
      if (mountedRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [id]);

  useEffect(() => {
    if (!id) return undefined;
    let cancelled = false;

    const loadCacheOrForegroundFetch = async () => {
      const localCachedBefore = getSessionDetail(id) || getDetailCache(id);
      let currentCache = localCachedBefore || getStaticAnimeDetailSync(id);
      if (!isFullAnime(currentCache)) {
        await Promise.all([
          ensureStorageKeyHydrated(`aniplay_detail_${id}`),
          ensureStorageKeyHydrated('aniplay_detail_lru_keys'),
        ]);
        if (cancelled) return;
        currentCache = getSessionDetail(id) || getDetailCache(id) || getStaticAnimeDetailSync(id);
      }

      const hasFullCached = isFullAnime(currentCache);
      const fromStaticOnly = hasFullCached && !isFullAnime(getSessionDetail(id) || getDetailCache(id));
      const changedId = Boolean(prevIdRef.current && prevIdRef.current !== String(id));
      prevIdRef.current = String(id);
      const stub = stateAnimeRef.current;

      if (hasFullCached) {
        const pastDue = isDetailPastDueForNewEpisode(currentCache, stub);
        const hydrated = setSessionDetail(id, currentCache, !pastDue);
        const merged = mergeStubAndHydrated(stub, hydrated);
        if (fromStaticOnly && !pastDue) {
          saveDetailCache(id, merged);
        }
        if (!cancelled) {
          setAnime(merged);
          setCacheAgeLabel(getDetailCacheAgeLabel(id) || (fromStaticOnly ? 'Just now' : null));
          setLoading(false);
          setError(null);
        }
        // Silently revalidate stale caches or airing/upcoming shows once per app session
        if (!deferFetch && (!hasSessionDetailFetched(id) || pastDue)) {
          const cachedTs = getDetailCacheTimestamp(id);
          const ageMs = cachedTs > 0 ? Math.max(0, Date.now() - cachedTs) : (fromStaticOnly ? 0 : Infinity);
          const st = String(merged?.status || '').toUpperCase();
          const isOngoing = st === 'RELEASING' || st === 'NOT_YET_RELEASED' || st === 'HIATUS';
          const nextEpExpired = Boolean(
            merged?.nextAiringEpisode?.airingAt && merged.nextAiringEpisode.airingAt * 1000 <= Date.now()
          );
          const stubHasUpdatedStats = Boolean(
            stub && (
              (stub.status && stub.status !== hydrated?.status) ||
              (typeof stub.episodes === 'number' && stub.episodes > 0 && stub.episodes !== hydrated?.episodes) ||
              (stub.nextAiringEpisode?.episode && stub.nextAiringEpisode.episode !== hydrated?.nextAiringEpisode?.episode)
            )
          );
          const staleThresholdMs = (isOngoing || nextEpExpired) ? 30 * 60 * 1000 : 24 * 60 * 60 * 1000;
          if (ageMs > staleThresholdMs || nextEpExpired || stubHasUpdatedStats) {
            await runFetch({
              force: false,
              showSkeleton: false,
              skipStatic: nextEpExpired || stubHasUpdatedStats,
            });
          }
        }
        return;
      }

      if (changedId && !cancelled) {
        setAnime(currentCache || stub || null);
        setCacheAgeLabel(getDetailCacheAgeLabel(id));
        setLoading(true);
        setError(null);
      }

      if (deferFetch) return;
      await runFetch({ force: false, showSkeleton: !hasFullCached });
    };

    loadCacheOrForegroundFetch();

    return () => {
      cancelled = true;
      abortRef.current?.abort();
    };
  }, [id, deferFetch, runFetch]);

  const cancelPending = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const refresh = useCallback(() => runFetch({ force: true, showSkeleton: false }), [runFetch]);

  return { anime, loading, refreshing, error, cacheAgeLabel, setAnime, refresh, cancelPending };
}
