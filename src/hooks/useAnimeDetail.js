import { useState, useEffect, useRef, useCallback } from 'react';
import { getAnimeDetail } from '../api/anilist.js';
import { getDetailCache, saveDetailCache, getDetailCacheAgeLabel } from '../utils/cache.js';
import { ensureStorageKeyHydrated } from '../utils/rnPolyfills.js';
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
  const cached = sessionMem || (id ? getDetailCache(id) : null);
  const stateAnime = (routeAnime && String(routeAnime.id) === String(id))
    ? routeAnime
    : null;
  const stateAnimeRef = useRef(stateAnime);
  stateAnimeRef.current = stateAnime;
  const alreadyCachedFull = isFullAnime(cached);

  const initialAnime = (() => {
    if (alreadyCachedFull) {
      return stateAnime ? { ...stateAnime, ...cached } : cached;
    }
    if (isFullAnime(stateAnime)) {
      return cached ? { ...cached, ...stateAnime } : stateAnime;
    }
    return cached ? { ...stateAnime, ...cached } : (stateAnime || null);
  })();

  const [anime, setAnime] = useState(initialAnime);
  const [loading, setLoading] = useState(!alreadyCachedFull);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [cacheAgeLabel, setCacheAgeLabel] = useState(() => (id ? getDetailCacheAgeLabel(id) : null));

  const runFetch = useCallback(async ({ force = false, showSkeleton = false } = {}) => {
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
      const data = await getAnimeDetail(id, force, ctrl.signal);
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
      let currentCache = getSessionDetail(id) || getDetailCache(id);
      if (!isFullAnime(currentCache)) {
        await Promise.all([
          ensureStorageKeyHydrated(`aniplay_detail_${id}`),
          ensureStorageKeyHydrated('aniplay_detail_lru_keys'),
        ]);
        if (cancelled) return;
        currentCache = getDetailCache(id);
      }

      const hasFullCached = isFullAnime(currentCache);
      const changedId = Boolean(prevIdRef.current && prevIdRef.current !== String(id));
      prevIdRef.current = String(id);
      const stub = stateAnimeRef.current;

      if (hasFullCached) {
        const hydrated = setSessionDetail(id, currentCache, true);
        if (!cancelled) {
          setAnime(stub ? { ...stub, ...hydrated } : hydrated);
          setCacheAgeLabel(getDetailCacheAgeLabel(id));
          setLoading(false);
          setError(null);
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
