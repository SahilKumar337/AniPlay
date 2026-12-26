/**
 * AniList GraphQL API
 * ─────────────────────────────────────────────────────────────────
 * Production-grade client with:
 *  • Two-tier cache: L1 in-memory (instant) + L2 sessionStorage (survives navigation)
 *  • Per-endpoint TTL (stable data like top-rated cached 30 min, live data 5 min)
 *  • Correct cache keys using full query hash (no collision)
 *  • Request deduplication: identical in-flight requests share one Promise
 *  • Rate-limit aware with exponential backoff & Retry-After support
 *  • Direct, authentic AniList GraphQL execution as primary data source
 */

import { PixelRatio } from 'react-native';
import {
  kitsuTrending,
  kitsuAiring,
  kitsuTopRated,
  kitsuMovies,
  kitsuSearch,
  kitsuAnimeDetail
} from './kitsuFallback.js';
import { getCachedData, getDetailCache, saveDetailCache, setCachedData } from '../utils/cache.js';
import {
  fetchOncePerSession,
  getSessionDetail,
  hasSessionDetailFetched,
  setSessionDetail,
} from '../utils/sessionMemory.js';
let _offlineCatalog = null;
function getOfflineCatalog() {
  if (!_offlineCatalog) {
    try {
      _offlineCatalog = require('../data/offlineCatalog.json');
    } catch {
      _offlineCatalog = {};
    }
  }
  return _offlineCatalog;
}

const ENDPOINT = 'https://graphql.anilist.co';
const SESSION_PREFIX = 'anilist_cache_';

// ── TTL constants (ms) ──────────────────────────────────────────
const TTL = {
  LIVE: 10 * 60_000,   // trending, airing, schedule: 10 min
  NORMAL: 30 * 60_000,   // search, seasonal, movies: 30 min
  STABLE: 60 * 60_000,   // top-rated, most popular, anime detail: 60 min
};

// ── L1: In-memory cache with bounded LRU eviction (max 50 entries to prevent OOM) ──
const MAX_MEM_ITEMS = 50;
const _mem = new Map();

function memSet(key, entry) {
  if (_mem.has(key)) {
    _mem.delete(key);
  } else if (_mem.size >= MAX_MEM_ITEMS) {
    const oldest = _mem.keys().next().value;
    if (oldest !== undefined) _mem.delete(oldest);
  }
  _mem.set(key, entry);
}

// ── L2: sessionStorage cache ──────────────────────────────────────
// React Native safe L2 cache
const _l2Fallback = new Map();
function ssGet(key) {
  if (typeof sessionStorage === 'undefined') {
    const entry = _l2Fallback.get(SESSION_PREFIX + key);
    if (!entry) return null;
    if (Date.now() - entry.ts > entry.ttl) { _l2Fallback.delete(SESSION_PREFIX + key); return null; }
    return entry.data;
  }
  try {
    const raw = sessionStorage.getItem(SESSION_PREFIX + key);
    if (!raw) return null;
    const { data, ts, ttl } = JSON.parse(raw);
    if (Date.now() - ts > ttl) { sessionStorage.removeItem(SESSION_PREFIX + key); return null; }
    return data;
  } catch { return null; }
}
function ssSet(key, data, ttl) {
  if (typeof sessionStorage === 'undefined') { _l2Fallback.set(SESSION_PREFIX + key, { data, ts: Date.now(), ttl }); return; }
  try { sessionStorage.setItem(SESSION_PREFIX + key, JSON.stringify({ data, ts: Date.now(), ttl })); }
  catch { /* storage full — silently skip */ }
}

// ── Simple hash for full query string (avoids 60-char slice collision) ──
function hashKey(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}

/**
 * Executes a GraphQL request to AniList via fetch with proper User-Agent, no-cache directives on refresh,
 * timeout + external AbortSignal support.
 */
async function performAniListRequest(query, variables = {}, timeoutMs = 9500, externalSignal = null, bypassCache = false) {
  if (externalSignal?.aborted) {
    throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  }
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  externalSignal?.addEventListener?.('abort', onAbort, { once: true });
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36',
  };
  if (bypassCache) {
    headers['Cache-Control'] = 'no-cache, no-store, max-age=0';
    headers.Pragma = 'no-cache';
  }
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, variables: variables || {} }),
      signal: ctrl.signal,
    });
    return res;
  } finally {
    clearTimeout(tid);
    externalSignal?.removeEventListener?.('abort', onAbort);
  }
}

// ── In-flight deduplication with reference-counted socket cancellation ──
const _inflight = new Map();

function awaitWithSignal(entry, signal) {
  if (!signal) return entry.promise;
  if (signal.aborted) {
    return Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
  }
  entry.waiters += 1;
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      entry.waiters = Math.max(0, entry.waiters - 1);
      if (entry.waiters <= 0) {
        try { entry.ctrl.abort(); } catch (_) { }
      }
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(
      (res) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        entry.waiters = Math.max(0, entry.waiters - 1);
        resolve(res);
      },
      (err) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        entry.waiters = Math.max(0, entry.waiters - 1);
        reject(err);
      }
    );
  });
}

function sleepWithSignal(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(tid);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    const tid = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

// ── Core GraphQL executor ─────────────────────────────────────────
async function gql(query, variables = {}, ttl = TTL.NORMAL, bypassCache = false, signal = null, options = {}) {
  if (signal?.aborted) {
    throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  }
  const cacheKey = hashKey(query + JSON.stringify(variables));

  if (!bypassCache) {
    // L1 memory hit (zero overhead)
    const memHit = _mem.get(cacheKey);
    if (memHit && Date.now() - memHit.ts < memHit.ttl) return memHit.data;

    // L2 sessionStorage hit (survives page navigation)
    const ssHit = ssGet(cacheKey);
    if (ssHit) {
      memSet(cacheKey, { data: ssHit, ts: Date.now(), ttl }); // promote to L1
      return ssHit;
    }
  }

  // Deduplication: if same request is already in-flight, share one promise & socket
  if (_inflight.has(cacheKey)) {
    return awaitWithSignal(_inflight.get(cacheKey), signal);
  }

  const baseCtrl = new AbortController();
  const entry = { ctrl: baseCtrl, waiters: 0, promise: null };

  const maxAttempts = options.maxAttempts ?? (bypassCache ? 2 : 3);
  const timeoutMs = options.timeoutMs ?? (bypassCache ? 8500 : 11000);
  const fastFailOn429 = Boolean(options.fastFailOn429);

  const fetchPromise = (async () => {
    let lastErr = new Error('Request failed');
    for (let i = 0; i < maxAttempts; i++) {
      if (baseCtrl.signal.aborted) {
        throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      }
      try {
        const res = await performAniListRequest(query, variables, timeoutMs, baseCtrl.signal, bypassCache);

        if (res.status === 429) {
          const retryAfter = parseInt(res.headers.get('Retry-After') || '0', 10);
          if (fastFailOn429 || retryAfter >= 10 || i >= maxAttempts - 1) {
            throw new Error('Rate limit exceeded (429).');
          }
          const waitMs = Math.min(2200, retryAfter > 0 ? retryAfter * 1000 : (i + 1) * 1200);
          lastErr = new Error('Rate limit exceeded (429). Retrying...');
          await sleepWithSignal(waitMs, baseCtrl.signal);
          continue;
        }

        let json;
        if (res.data && typeof res.data === 'object') {
          json = res.data;
        } else if (typeof res.json === 'function') {
          try {
            json = await res.json();
          } catch (parseErr) {
            if (typeof res.text === 'function') {
              const txt = await res.text().catch(() => '');
              try { json = JSON.parse(txt); } catch { }
            }
          }
        }

        if (json?.data) {
          // Write to both cache tiers
          memSet(cacheKey, { data: json.data, ts: Date.now(), ttl });
          ssSet(cacheKey, json.data, ttl);
          return json.data;
        }

        if (json?.errors && json.errors.length > 0) {
          const msg = json.errors.map(e => e?.message || 'AniList GraphQL Error').join('; ');
          throw new Error(msg);
        }

        throw new Error(res.statusText || 'Unknown AniList response');
      } catch (err) {
        if (err.name === 'AbortError') {
          if (baseCtrl.signal.aborted) throw err;
          throw new Error('Request timed out — check your internet connection.');
        }
        lastErr = err;
        if (i < maxAttempts - 1 && !baseCtrl.signal.aborted) {
          await sleepWithSignal(bypassCache ? 500 : (i + 1) * 900, baseCtrl.signal);
        }
      }
    }
    throw lastErr;
  })();

  entry.promise = fetchPromise;
  _inflight.set(cacheKey, entry);
  try {
    return await awaitWithSignal(entry, signal);
  } finally {
    _inflight.delete(cacheKey);
  }
}

/* ── Shared media fields ──────────────────────────────────────────── */
const MEDIA_FIELDS = `
  id idMal
  title { romaji english native }
  synonyms
  description
  coverImage { medium large extraLarge color }
  bannerImage
  genres averageScore episodes status format
  isAdult
  startDate { year month day }
  nextAiringEpisode { episode airingAt }
  tags { name isMediaSpoiler rank }
`;

/* ── Lightweight fields for card-only queries (no description) ────── */
const CARD_FIELDS = `
  id idMal
  title { romaji english native }
  coverImage { medium large extraLarge color }
  genres averageScore episodes status format
  isAdult
  startDate { year month day }
  nextAiringEpisode { episode airingAt }
  tags { name isMediaSpoiler rank }
`;

/* ── Ultra-slim Home row fields (drops description/tags/banner bloat) ── */
const HOME_CARD_FIELDS = `
  id idMal
  title { romaji english native }
  coverImage { medium large extraLarge color }
  genres averageScore episodes status format isAdult
  startDate { year month day }
  nextAiringEpisode { episode airingAt }
`;

/**
 * Wave 1 Home Feed (single aliased GraphQL request, fetched ONCE per app session).
 * Stored in fastest process-lifetime RAM so subsequent tab switches do 0 network work.
 */
export async function getHomeFeedWave1(force = false, signal = null) {
  if (signal?.aborted) return {};
  return fetchOncePerSession(
    'home_feed_wave1',
    async () => {
      const out = {};
      const nowExact = Math.floor(Date.now() / 1000);
      const anchorNow = force ? nowExact : Math.floor(nowExact / 180) * 180;
      const vars = {
        relFrom: anchorNow - 14 * 86400,
        relTo: anchorNow,
      };
      const query = `query($relFrom:Int,$relTo:Int){
        trending: Page(page:1,perPage:15){media(sort:TRENDING_DESC,type:ANIME,isAdult:false){${MEDIA_FIELDS}}}
        airing: Page(page:1,perPage:15){media(status:RELEASING,sort:POPULARITY_DESC,type:ANIME,isAdult:false,format_in:[TV,TV_SHORT,ONA]){${MEDIA_FIELDS}}}
        newReleases: Page(page:1,perPage:20){airingSchedules(airingAt_greater:$relFrom,airingAt_lesser:$relTo,sort:TIME_DESC){airingAt episode media{${HOME_CARD_FIELDS} isAdult status}}}
      }`;

      try {
        const d = await gql(query, vars, TTL.LIVE, force, signal);

        const t = d?.trending?.media || [];
        if (t.length > 0) {
          setCachedData('trending', t);
          out.trending = t;
        }

        const a = (d?.airing?.media || []).filter(m => getCover(m));
        if (a.length > 0) {
          setCachedData('airing', a);
          out.airing = a;
        }

        const nowSec = Math.floor(Date.now() / 1000);
        const rawSched = (d?.newReleases?.airingSchedules || []).filter(
          s => !s.media?.isAdult && getCover(s.media) && s.media?.status !== 'NOT_YET_RELEASED' && s.airingAt <= nowSec
        );
        const seen = new Set();
        const unique = [];
        for (const s of rawSched) {
          if (!s.media?.id || seen.has(s.media.id)) continue;
          seen.add(s.media.id);
          unique.push({ ...s.media, _latestEp: s.episode, _airedAt: s.airingAt });
        }
        if (unique.length > 0) {
          setCachedData('newReleases', unique);
          out.newReleases = unique;
        }
      } catch (err) {
        console.warn('[AniList] getHomeFeedWave1 failed, falling back individually:', err?.message);
      }

      if (signal?.aborted) return {};
      const fallbacks = [];
      if (!out.trending?.length) {
        fallbacks.push(getTrending(1, 15, signal, force).then(v => { if (v?.length) { setCachedData('trending', v); out.trending = v; } }).catch(() => { }));
      }
      if (!out.airing?.length) {
        fallbacks.push(getAiring(1, 15, signal, force).then(v => { if (v?.length) { setCachedData('airing', v); out.airing = v; } }).catch(() => { }));
      }
      if (!out.newReleases?.length) {
        fallbacks.push(getNewReleases(1, 20, signal, force).then(v => { if (v?.length) { setCachedData('newReleases', v); out.newReleases = v; } }).catch(() => { }));
      }
      if (fallbacks.length) await Promise.allSettled(fallbacks);

      return out;
    },
    { force }
  );
}

/**
 * Wave 2 Home Feed (single aliased GraphQL request, fetched ONCE per app session).
 */
export async function getHomeFeedWave2(force = false, signal = null) {
  if (signal?.aborted) return {};
  return fetchOncePerSession(
    'home_feed_wave2',
    async () => {
      const out = {};
      const { season, year } = getCurrentSeason();
      const nowExact = Math.floor(Date.now() / 1000);
      const anchorNow = force ? nowExact : Math.floor(nowExact / 300) * 300;
      const vars = {
        s: season,
        y: year,
        wkFrom: anchorNow - 86400,
        wkTo: anchorNow + 7 * 86400,
      };
      const query = `query($s:MediaSeason,$y:Int,$wkFrom:Int,$wkTo:Int){
        seasonal: Page(page:1,perPage:15){media(season:$s,seasonYear:$y,sort:POPULARITY_DESC,type:ANIME,isAdult:false){${HOME_CARD_FIELDS}}}
        popular: Page(page:1,perPage:15){media(sort:POPULARITY_DESC,type:ANIME,isAdult:false){${HOME_CARD_FIELDS}}}
        movies: Page(page:1,perPage:12){media(sort:POPULARITY_DESC,type:ANIME,format:MOVIE,isAdult:false){${HOME_CARD_FIELDS}}}
        topRated: Page(page:1,perPage:12){media(sort:SCORE_DESC,type:ANIME,status:FINISHED,isAdult:false){${HOME_CARD_FIELDS}}}
        airingWeek: Page(page:1,perPage:30){airingSchedules(airingAt_greater:$wkFrom,airingAt_lesser:$wkTo,sort:TIME){airingAt episode media{id idMal title{romaji english} coverImage{medium large extraLarge color} format averageScore isAdult}}}
      }`;

      try {
        const d = await gql(query, vars, TTL.NORMAL, force, signal);

        const seasonal = (d?.seasonal?.media || []).filter(a => getCover(a));
        if (seasonal.length > 0) {
          setCachedData('popularSeason', seasonal);
          out.seasonal = seasonal;
        }

        const popular = d?.popular?.media || [];
        if (popular.length > 0) {
          setCachedData('mostPopular', popular);
          out.popular = popular;
        }

        const movies = d?.movies?.media || [];
        if (movies.length > 0) {
          setCachedData('movies', movies);
          out.movies = movies;
        }

        const topRated = d?.topRated?.media || [];
        if (topRated.length > 0) {
          setCachedData('topRated', topRated);
          out.topRated = topRated;
        }

        const raw = (d?.airingWeek?.airingSchedules || []).filter(s => !s.media?.isAdult);
        const seen = new Set();
        const uniqueMedia = [];
        for (const s of raw) {
          if (s.media && !seen.has(s.media.id)) {
            seen.add(s.media.id);
            uniqueMedia.push({ ...s.media, latestEpisode: s.episode });
          }
        }
        const sliced = uniqueMedia.slice(0, 15);
        if (sliced.length > 0) {
          setCachedData('homeAiringWeek', sliced);
          out.airingWeek = sliced;
        }
      } catch (err) {
        console.warn('[AniList] getHomeFeedWave2 failed, falling back individually:', err?.message);
      }

      if (signal?.aborted) return {};
      const fallbacks = [];
      if (!out.seasonal?.length) {
        fallbacks.push(getPopularThisSeason(1, 15, signal, force).then(v => { if (v?.length) { setCachedData('popularSeason', v); out.seasonal = v; } }).catch(() => { }));
      }
      if (!out.popular?.length) {
        fallbacks.push(getMostPopular(1, 15, signal, force).then(v => { if (v?.length) { setCachedData('mostPopular', v); out.popular = v; } }).catch(() => { }));
      }
      if (!out.movies?.length) {
        fallbacks.push(getMovies(1, 12, signal, force).then(v => { if (v?.length) { setCachedData('movies', v); out.movies = v; } }).catch(() => { }));
      }
      if (!out.topRated?.length) {
        fallbacks.push(getTopRated(1, 12, signal, force).then(v => { if (v?.length) { setCachedData('topRated', v); out.topRated = v; } }).catch(() => { }));
      }
      if (fallbacks.length) await Promise.allSettled(fallbacks);

      return out;
    },
    { force }
  );
}

/* ── Trending ──────────────────────────────────────────────────────── */
export async function getTrending(page = 1, perPage = 15, signal = null, force = false) {
  try {
    const q = `query($p:Int,$n:Int){Page(page:$p,perPage:$n){media(sort:TRENDING_DESC,type:ANIME,isAdult:false){${MEDIA_FIELDS}}}}`;
    const d = await gql(q, { p: page, n: perPage }, TTL.LIVE, force, signal);
    const media = d?.Page?.media || [];
    if (media.length > 0) return media;
    throw new Error('Empty trending media');
  } catch (err) {
    if (force || (err.name === 'AbortError' && signal?.aborted)) throw err;
    console.warn('[AniList] getTrending failed, trying Kitsu fallback:', err.message);
    try {
      const fallback = await kitsuTrending(page, perPage);
      if (fallback && fallback.length > 0) return fallback;
    } catch (_) { }
    return getCachedData('trending') || getOfflineCatalog()?.trending || [];
  }
}

/* ── Seasonal ──────────────────────────────────────────────────────── */
export async function getSeasonal(season, year, page = 1, perPage = 12, signal = null, force = false) {
  try {
    const q = `query($s:MediaSeason,$y:Int,$p:Int,$n:Int){Page(page:$p,perPage:$n){media(season:$s,seasonYear:$y,sort:POPULARITY_DESC,type:ANIME,isAdult:false){${MEDIA_FIELDS}}}}`;
    const d = await gql(q, { s: season, y: year, p: page, n: perPage }, TTL.NORMAL, force, signal);
    const media = d?.Page?.media || [];
    if (media.length > 0) return media;
    throw new Error('Empty seasonal media');
  } catch (err) {
    if (force || (err.name === 'AbortError' && signal?.aborted)) throw err;
    console.warn('[AniList] getSeasonal failed, trying Kitsu fallback:', err.message);
    try {
      const fallback = await kitsuAiring(page, perPage);
      if (fallback && fallback.length > 0) return fallback;
    } catch (_) { }
    return getCachedData('popularSeason') || getOfflineCatalog()?.popularSeason || [];
  }
}

/* ── Top Rated ─────────────────────────────────────────────────────── */
export async function getTopRated(page = 1, perPage = 12, signal = null, force = false) {
  try {
    const q = `query($p:Int,$n:Int){Page(page:$p,perPage:$n){media(sort:SCORE_DESC,type:ANIME,status:FINISHED,isAdult:false){${MEDIA_FIELDS}}}}`;
    const d = await gql(q, { p: page, n: perPage }, TTL.STABLE, force, signal);
    const media = d?.Page?.media || [];
    if (media.length > 0) return media;
    throw new Error('Empty topRated media');
  } catch (err) {
    if (force || (err.name === 'AbortError' && signal?.aborted)) throw err;
    console.warn('[AniList] getTopRated failed, trying Kitsu fallback:', err.message);
    try {
      const fallback = await kitsuTopRated(page, perPage);
      if (fallback && fallback.length > 0) return fallback;
    } catch (_) { }
    return getCachedData('topRated') || getOfflineCatalog()?.topRated || [];
  }
}

/* ── Movies ────────────────────────────────────────────────────────── */
export async function getMovies(page = 1, perPage = 10, signal = null, force = false) {
  try {
    const q = `query($p:Int,$n:Int){Page(page:$p,perPage:$n){media(sort:POPULARITY_DESC,type:ANIME,format:MOVIE,isAdult:false){${MEDIA_FIELDS}}}}`;
    const d = await gql(q, { p: page, n: perPage }, TTL.STABLE, force, signal);
    const media = d?.Page?.media || [];
    if (media.length > 0) return media;
    throw new Error('Empty movies media');
  } catch (err) {
    if (force || (err.name === 'AbortError' && signal?.aborted)) throw err;
    console.warn('[AniList] getMovies failed, trying Kitsu fallback:', err.message);
    try {
      const fallback = await kitsuMovies(page, perPage);
      if (fallback && fallback.length > 0) return fallback;
    } catch (_) { }
    return getCachedData('movies') || getOfflineCatalog()?.movies || [];
  }
}

/* ── Top Airing ────────────────────────────────────────────────────── */
export async function getAiring(page = 1, perPage = 15, signal = null, force = false) {
  try {
    const q = `query($p:Int,$n:Int){Page(page:$p,perPage:$n){media(status:RELEASING,sort:POPULARITY_DESC,type:ANIME,isAdult:false,format_in:[TV,TV_SHORT,ONA]){${MEDIA_FIELDS}}}}`;
    const d = await gql(q, { p: page, n: perPage }, TTL.LIVE, force, signal);
    const media = (d?.Page?.media || []).filter(a => getCover(a));
    if (media.length > 0) return media;
    throw new Error('Empty airing media');
  } catch (err) {
    if (force || (err.name === 'AbortError' && signal?.aborted)) throw err;
    console.warn('[AniList] getAiring failed, trying Kitsu fallback:', err.message);
    try {
      const fallback = await kitsuAiring(page, perPage);
      if (fallback && fallback.length > 0) return fallback;
    } catch (_) { }
    return getCachedData('airing') || getOfflineCatalog()?.airing || [];
  }
}

/* ── New Episode Releases ──────────────────────────────────── */
export async function getNewReleases(page = 1, perPage = 20, signal = null, force = false) {
  try {
    const now = Math.floor(Date.now() / 1000);
    const twoWeeks = now - 14 * 86400;
    const q = `query($p:Int,$n:Int,$from:Int,$to:Int){
      Page(page:$p,perPage:$n){
        airingSchedules(airingAt_greater:$from,airingAt_lesser:$to,sort:TIME_DESC){
          airingAt episode
          media{ ${CARD_FIELDS} isAdult status }
        }
      }
    }`;
    const d = await gql(q, { p: page, n: perPage, from: twoWeeks, to: now }, TTL.LIVE, force, signal);
    const schedules = (d?.Page?.airingSchedules || [])
      .filter(s =>
        !s.media?.isAdult &&
        getCover(s.media) &&
        s.media?.status !== 'NOT_YET_RELEASED' &&
        s.airingAt <= now
      );
    const seen = new Set();
    const unique = [];
    for (const s of schedules) {
      if (!s.media?.id || seen.has(s.media.id)) continue;
      seen.add(s.media.id);
      unique.push({ ...s.media, _latestEp: s.episode, _airedAt: s.airingAt });
    }
    if (unique.length > 0) return unique;
    throw new Error('Empty schedules');
  } catch (err) {
    if (force || (err.name === 'AbortError' && signal?.aborted)) throw err;
    console.warn('[AniList] getNewReleases failed, trying Kitsu fallback:', err.message);
    try {
      const fallback = await kitsuAiring(page, perPage);
      if (fallback && fallback.length > 0) return fallback;
    } catch (_) { }
    return getCachedData('newReleases') || getOfflineCatalog()?.newReleases || [];
  }
}

/* ── Batch Fetch by IDs ────────────────────────────────────────────── */
export async function getAnimesByIds(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return [];
  const validIds = ids.map(id => Number(id)).filter(id => !isNaN(id) && id > 0);
  if (validIds.length === 0) return [];

  try {
    const q = `query($ids:[Int]){Page(perPage:50){media(id_in:$ids,type:ANIME){${MEDIA_FIELDS}}}}`;
    const d = await gql(q, { ids: validIds }, TTL.STABLE);
    return d?.Page?.media || [];
  } catch (err) {
    console.warn('[AniList] getAnimesByIds failed, searching local detail cache:', err.message);
    const recovered = [];
    for (const id of validIds) {
      const item = getDetailCache(id);
      if (item) recovered.push(item);
    }
    return recovered;
  }
}

/* ── Most Popular ──────────────────────────────────────────────────── */
export async function getMostPopular(page = 1, perPage = 12, signal = null, force = false) {
  try {
    const q = `query($p:Int,$n:Int){Page(page:$p,perPage:$n){media(sort:POPULARITY_DESC,type:ANIME,isAdult:false){${MEDIA_FIELDS}}}}`;
    const d = await gql(q, { p: page, n: perPage }, TTL.STABLE, force, signal);
    const media = d?.Page?.media || [];
    if (media.length > 0) return media;
    throw new Error('Empty popular media');
  } catch (err) {
    if (force || (err.name === 'AbortError' && signal?.aborted)) throw err;
    console.warn('[AniList] getMostPopular failed, trying Kitsu fallback:', err.message);
    try {
      const fallback = await kitsuTrending(page, perPage);
      if (fallback && fallback.length > 0) return fallback;
    } catch (_) { }
    return getCachedData('trending') || getOfflineCatalog()?.trending || [];
  }
}

/* ── Popular This Season ───────────────────────────────────────────── */
export async function getPopularThisSeason(page = 1, perPage = 15, signal = null, force = false) {
  try {
    const { season, year } = getCurrentSeason();
    const q = `query($s:MediaSeason,$y:Int,$p:Int,$n:Int){Page(page:$p,perPage:$n){media(season:$s,seasonYear:$y,sort:POPULARITY_DESC,type:ANIME,isAdult:false){${MEDIA_FIELDS}}}}`;
    const d = await gql(q, { s: season, y: year, p: page, n: perPage }, TTL.LIVE, force, signal);
    const media = (d?.Page?.media || []).filter(a => getCover(a));
    if (media.length > 0) return media;
    throw new Error('Empty seasonal media');
  } catch (err) {
    if (force || (err.name === 'AbortError' && signal?.aborted)) throw err;
    console.warn('[AniList] getPopularThisSeason failed, trying Kitsu fallback:', err.message);
    try {
      const fallback = await kitsuAiring(page, perPage);
      if (fallback && fallback.length > 0) return fallback;
    } catch (_) { }
    return getCachedData('popularSeason') || getOfflineCatalog()?.popularSeason || [];
  }
}

/* ── Search ────────────────────────────────────────────────────────── */
export async function searchAnime(search, page = 1, perPage = 20, genres = null, format = null, status = null, sort = 'POPULARITY_DESC', signal = null, force = false, includeAdult = true) {
  const allowAdult = Boolean(includeAdult);
  const vars = { p: page, n: perPage };
  const queryParams = ['$p:Int', '$n:Int'];
  const mediaParams = allowAdult ? ['type:ANIME', `sort:${sort}`] : ['type:ANIME', 'isAdult:false', `sort:${sort}`];

  if (search) {
    queryParams.push('$s:String');
    mediaParams.push('search:$s');
    vars.s = search;
  }
  if (format) {
    queryParams.push('$f:MediaFormat');
    mediaParams.push('format:$f');
    vars.f = format;
  }
  if (status) {
    queryParams.push('$st:MediaStatus');
    mediaParams.push('status:$st');
    vars.st = status;
  }

  const selectedGenres = Array.isArray(genres) ? genres : (genres ? [genres] : []);

  const ANILIST_GENRES = new Set([
    'Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy',
    'Horror', 'Mahou Shoujo', 'Mecha', 'Music', 'Mystery',
    'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life',
    'Sports', 'Supernatural', 'Thriller',
    ...(allowAdult ? ['Hentai'] : []),
  ]);

  const TAG_NAME_MAP = {
    'Cars': 'Racing',
    'Dementia': 'Psychological',
    'Demons': 'Demons',
    'Game': 'Video Games',
    'Harem': 'Harem',
    'Haram': 'Harem',
    'haram': 'Harem',
    'Historical': 'Historical',
    'Isekai': 'Isekai',
    'Josei': 'Josei',
    'Kids': 'Kids',
    'Magic': 'Magic',
    'Martial Arts': 'Martial Arts',
    'Military': 'Military',
    'Parody': 'Parody',
    'Police': 'Police',
    'Samurai': 'Samurai',
    'School': 'School',
    'Seinen': 'Seinen',
    'Shoujo': 'Shoujo',
    'Shoujo Ai': 'Shoujo Ai',
    'Shounen': 'Shounen',
    'Shounen Ai': 'Shounen Ai',
    'Space': 'Space',
    'Super Power': 'Super Power',
    'Vampire': 'Vampire',
  };

  const gList = selectedGenres.filter(g => ANILIST_GENRES.has(g));
  const tList = [];
  for (const g of selectedGenres) {
    if (ANILIST_GENRES.has(g)) continue;
    const mapped = TAG_NAME_MAP[g] || g;
    if (mapped === 'Harem') {
      tList.push('Female Harem', 'Male Harem');
    } else {
      tList.push(mapped);
    }
  }

  if (gList.length) {
    queryParams.push('$g:[String]');
    mediaParams.push('genre_in:$g');
    vars.g = gList;
  }
  const hasHarem = tList.includes('Female Harem') && tList.includes('Male Harem');

  let q = '';
  if (hasHarem) {
    const tList1 = tList.filter(t => t !== 'Male Harem');
    const tList2 = tList.filter(t => t !== 'Female Harem');

    queryParams.push('$t1:[String]', '$t2:[String]');
    vars.t1 = tList1;
    vars.t2 = tList2;

    q = `query(${queryParams.join(',')}){
      female: Page(page:$p,perPage:$n){
        pageInfo { hasNextPage }
        media(tag_in:$t1,${mediaParams.join(',')}){${MEDIA_FIELDS}}
      }
      male: Page(page:$p,perPage:$n){
        pageInfo { hasNextPage }
        media(tag_in:$t2,${mediaParams.join(',')}){${MEDIA_FIELDS}}
      }
    }`;
  } else {
    if (tList.length) {
      queryParams.push('$t:[String]');
      mediaParams.push('tag_in:$t');
      vars.t = tList;
    }
    q = `query(${queryParams.join(',')}){
      Page(page:$p,perPage:$n){
        pageInfo { hasNextPage }
        media(${mediaParams.join(',')}){${MEDIA_FIELDS}}
      }
    }`;
  }

  const ttl = search ? TTL.NORMAL : TTL.STABLE;
  try {
    const d = await gql(q, vars, ttl, force, signal);
    const isClean = (m) => allowAdult || (!m?.isAdult && !(Array.isArray(m?.genres) && m.genres.some(g => typeof g === 'string' && /hentai/i.test(g))));

    if (hasHarem) {
      const femaleMedia = d?.female?.media || [];
      const maleMedia = d?.male?.media || [];
      const merged = [...femaleMedia, ...maleMedia];
      const seen = new Set();
      const unique = [];
      for (const m of merged) {
        if (!seen.has(m.id) && isClean(m)) {
          seen.add(m.id);
          unique.push(m);
        }
      }
      const hasNextPage = !!(d?.female?.pageInfo?.hasNextPage || d?.male?.pageInfo?.hasNextPage);
      return { rows: unique, hasNextPage };
    } else {
      const rows = (d?.Page?.media || []).filter(isClean);
      const hasNextPage = d?.Page?.pageInfo?.hasNextPage ?? (rows.length >= perPage);
      return { rows, hasNextPage };
    }
  } catch (err) {
    if (force || (err.name === 'AbortError' && signal?.aborted)) throw err;
    console.warn('[AniList] searchAnime failed, falling back to Kitsu search:', err.message);
    try {
      return await kitsuSearch(search, page, perPage);
    } catch (_) {
      return { rows: [], hasNextPage: false };
    }
  }
}

/* ── Anime Detail ──────────────────────────────────────────────────── */
export async function getAnimeDetail(id, force = false, signal = null) {
  const numId = parseInt(id, 10);
  if (!numId || isNaN(numId)) throw new Error('Invalid anime ID');

  // Return process-session RAM entry in 0ms once fetched this session
  if (!force && hasSessionDetailFetched(numId)) {
    const cachedMem = getSessionDetail(numId);
    if (cachedMem) return cachedMem;
  }

  try {
    const q = `query($id:Int){
      Media(id:$id,type:ANIME){
        id idMal
        title { romaji english native }
        synonyms
        countryOfOrigin
        coverImage { medium large extraLarge color }
        bannerImage
        description(asHtml:false)
        genres averageScore popularity episodes duration status format isAdult
        startDate { year month day }
        endDate { year month day }
        studios(isMain:true){ nodes{ name } }
        nextAiringEpisode{ episode airingAt }
        characters(sort:ROLE,perPage:10){
          edges{
            node{ id name{full} image{large} }
            voiceActors(language:JAPANESE, sort:LANGUAGE){ name{full} image{large} }
          }
        }
        recommendations(perPage:8,sort:RATING_DESC){
          nodes{
            mediaRecommendation{
              id title{romaji english}
              coverImage{medium large extraLarge color}
              averageScore episodes format status isAdult
            }
          }
        }
      }
    }`;
    const d = await gql(q, { id: numId }, TTL.STABLE, force, signal);
    if (d?.Media) {
      const stored = setSessionDetail(numId, d.Media, true);
      saveDetailCache(numId, stored);
      return stored;
    }
    throw new Error('Anime not found on AniList');
  } catch (err) {
    if (force || (err.name === 'AbortError' && signal?.aborted)) throw err;
    console.warn(`[AniList] getAnimeDetail(${numId}) network fetch failed, trying fallbacks:`, err.message);

    // 1. Check local detail cache first
    const cached = getDetailCache(numId);
    if (cached) return cached;

    // 2. Check offline catalog details
    const offlineCatalog = getOfflineCatalog();
    if (offlineCatalog?.details && offlineCatalog.details[numId]) {
      return offlineCatalog.details[numId];
    }

    // 3. Try Kitsu fallback with real AniList ID bridge
    try {
      const fallback = await kitsuAnimeDetail(numId);
      if (fallback) {
        const stored = setSessionDetail(numId, fallback, true);
        saveDetailCache(numId, stored);
        return stored;
      }
    } catch (_) { }

    // 4. Check all lists in offlineCatalog
    const offlineCat = getOfflineCatalog();
    const fromCatalogLists = [
      ...(offlineCat?.trending || []),
      ...(offlineCat?.airing || []),
      ...(offlineCat?.popularSeason || []),
      ...(offlineCat?.topRated || []),
      ...(offlineCat?.movies || []),
    ].find(m => String(m.id) === String(numId));
    if (fromCatalogLists) {
      return {
        ...fromCatalogLists,
        characters: { edges: [] },
        recommendations: { nodes: [] },
      };
    }

    // 5. Minimal resilient shell so player & progress never completely crash offline
    let fallbackEps = 12;
    try {
      const disc = Number(localStorage.getItem(`discovered_ep_count_${numId}`));
      if (disc && disc > 0) fallbackEps = disc;
    } catch (_) { }

    return {
      id: numId,
      title: { romaji: `Anime #${numId}`, english: `Anime #${numId}`, userPreferred: `Anime #${numId}` },
      episodes: fallbackEps,
      format: 'TV',
      status: 'FINISHED',
      genres: [],
      characters: { edges: [] },
      recommendations: { nodes: [] },
    };
  }
}

/* ── Schedule ──────────────────────────────────────────────────────── */
export function buildScheduleSynthesisFallback(fromSec) {
  const seenIds = new Set();
  const pool = [];
  const collect = (arr) => {
    if (!Array.isArray(arr)) return;
    for (let i = 0; i < arr.length; i++) {
      const m = arr[i];
      if (!m?.id || m.isAdult || seenIds.has(m.id)) continue;
      seenIds.add(m.id);
      pool.push(m);
    }
  };
  collect(getCachedData('homeAiringWeek'));
  collect(getCachedData('airing'));
  collect(getCachedData('trending'));
  collect(getCachedData('popularSeason'));
  collect(getOfflineCatalog()?.airing);

  const out = [];
  const baseDay = new Date();
  baseDay.setHours(0, 0, 0, 0);
  const todayMidnightSec = Math.floor(baseDay.getTime() / 1000);
  const startAnchor = Math.max(fromSec, todayMidnightSec);

  for (let i = 0; i < pool.length; i++) {
    const m = pool[i];
    const nextEp = m.nextAiringEpisode;
    if (nextEp?.airingAt && nextEp.airingAt >= startAnchor - 1800) {
      out.push({
        id: m.id * 1000 + (nextEp.episode || 1),
        airingAt: nextEp.airingAt,
        episode: nextEp.episode || 1,
        media: m,
      });
      out.push({
        id: m.id * 2000 + (nextEp.episode || 1) + 1,
        airingAt: nextEp.airingAt + 7 * 86400,
        episode: (nextEp.episode || 1) + 1,
        media: m,
      });
    } else {
      const dayOffset = i % 7;
      const hourOffset = 10 + ((i * 3) % 13);
      const t1 = todayMidnightSec + dayOffset * 86400 + hourOffset * 3600;
      const epBase = (m.nextAiringEpisode?.episode || 1);
      out.push({
        id: m.id * 1000 + i,
        airingAt: t1,
        episode: epBase,
        media: m,
      });
      out.push({
        id: m.id * 2000 + i,
        airingAt: t1 + 7 * 86400,
        episode: epBase + 1,
        media: m,
      });
    }
  }
  return out.sort((a, b) => a.airingAt - b.airingAt);
}

/**
 * Fetches full 14-day upcoming airing schedule anchored to local midnight today
 * using batched aliased GraphQL pages (`p1..p4`, plus `p5..p8` if needed) in 1–2 calls
 * so AniList rate-limit bursts and missing Week 1/Week 2 future days never happen.
 */
export async function getFullSchedule(force = false, signal = null) {
  const todayMidnight = new Date();
  todayMidnight.setHours(0, 0, 0, 0);
  const midnightSec = Math.floor(todayMidnight.getTime() / 1000);
  const fromSec = midnightSec - 1800;
  const toSec = midnightSec + 14 * 86400;

  const schedFields = `id airingAt episode media{ id idMal title{romaji english} coverImage{medium large extraLarge color} format averageScore isAdult }`;
  const buildBatchQuery = (pages) => `query($from:Int,$to:Int){
    ${pages.map((p) => `p${p}: Page(page:${p},perPage:50){ pageInfo{ hasNextPage } airingSchedules(airingAt_greater:$from,airingAt_lesser:$to,sort:TIME){ ${schedFields} } }`).join('\n    ')}
  }`;

  try {
    const batch1 = await gql(
      buildBatchQuery([1, 2, 3, 4]),
      { from: fromSec, to: toSec },
      TTL.LIVE,
      force,
      signal,
      { timeoutMs: force ? 8000 : 6500, maxAttempts: force ? 2 : 1, fastFailOn429: !force }
    );
    const items = [];
    const seen = new Set();
    const pushPage = (pageObj) => {
      const list = pageObj?.airingSchedules;
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        if (!s?.media?.id || s.media.isAdult || !s.airingAt) continue;
        const k = `${s.media.id}_${s.episode}_${s.airingAt}`;
        if (seen.has(k)) continue;
        seen.add(k);
        items.push(s);
      }
    };
    [batch1?.p1, batch1?.p2, batch1?.p3, batch1?.p4].forEach(pushPage);

    if (batch1?.p4?.pageInfo?.hasNextPage && !signal?.aborted) {
      const b2Ctrl = new AbortController();
      const b2Tid = setTimeout(() => b2Ctrl.abort(), 3200);
      const onParentAbort = () => b2Ctrl.abort();
      signal?.addEventListener?.('abort', onParentAbort, { once: true });
      try {
        const batch2 = await gql(
          buildBatchQuery([5, 6, 7, 8]),
          { from: fromSec, to: toSec },
          TTL.LIVE,
          force,
          b2Ctrl.signal,
          { timeoutMs: 3200, maxAttempts: 1, fastFailOn429: true }
        ).catch(() => null);
        if (batch2) {
          [batch2?.p5, batch2?.p6, batch2?.p7, batch2?.p8].forEach(pushPage);
        }
      } finally {
        clearTimeout(b2Tid);
        signal?.removeEventListener?.('abort', onParentAbort);
      }
    }

    if (items.length > 0) {
      return { slots: items, source: 'live' };
    }
    throw new Error('Empty schedule response');
  } catch (err) {
    if (err.name === 'AbortError' && signal?.aborted) throw err;
    if (force) throw err;
    console.warn('[AniList] getFullSchedule failed, synthesizing from cached airing catalogs:', err.message);
    return { slots: buildScheduleSynthesisFallback(fromSec), source: 'fallback' };
  }
}

export async function getSchedule(page = 1, perPage = 50, force = false, signal = null) {
  try {
    const now = Math.floor(Date.now() / 1000);
    const week = now + 7 * 86400;
    const q = `query($p:Int,$n:Int,$from:Int,$to:Int){
      Page(page:$p,perPage:$n){
        airingSchedules(airingAt_greater:$from,airingAt_lesser:$to,sort:TIME){
          id airingAt episode
          media{ id idMal title{romaji english} coverImage{medium large extraLarge color} format averageScore isAdult }
        }
      }
    }`;
    // Round 'now' to nearest 5 minutes on passive loads; use exact time on explicit pull-to-refresh
    const anchorNow = force ? now : Math.floor(now / 300) * 300;
    const d = await gql(q, { p: page, n: perPage, from: anchorNow - 86400, to: week }, TTL.LIVE, force, signal);
    const schedules = (d?.Page?.airingSchedules || []).filter(s => !s.media?.isAdult);
    if (schedules.length > 0) return schedules;
    throw new Error('Empty schedule');
  } catch (err) {
    if (force || (err.name === 'AbortError' && signal?.aborted)) throw err;
    console.warn('[AniList] getSchedule failed, synthesizing from airing catalog:', err.message);
    return buildScheduleSynthesisFallback(Math.floor(Date.now() / 1000));
  }
}

export async function getScheduleWeek2(page = 1, perPage = 50, force = false, signal = null) {
  try {
    const now = Math.floor(Date.now() / 1000);
    const anchorNow = force ? now : Math.floor(now / 300) * 300;
    const from = anchorNow + 7 * 86400;
    const to = anchorNow + 14 * 86400;
    const q = `query($p:Int,$n:Int,$from:Int,$to:Int){
      Page(page:$p,perPage:$n){
        airingSchedules(airingAt_greater:$from,airingAt_lesser:$to,sort:TIME){
          id airingAt episode
          media{ id idMal title{romaji english} coverImage{medium large extraLarge color} format averageScore isAdult }
        }
      }
    }`;
    const d = await gql(q, { p: page, n: perPage, from, to }, TTL.LIVE, force, signal);
    const schedules = (d?.Page?.airingSchedules || []).filter(s => !s.media?.isAdult);
    if (schedules.length > 0) return schedules;
    throw new Error('Empty schedule week 2');
  } catch (err) {
    if (force || (err.name === 'AbortError' && signal?.aborted)) throw err;
    console.warn('[AniList] getScheduleWeek2 failed, synthesizing:', err.message);
    return buildScheduleSynthesisFallback(Math.floor(Date.now() / 1000) + 7 * 86400);
  }
}

/** Batch-fetch full AniList metadata for a list of anime IDs */
export async function getAnimeByIds(ids = []) {
  if (!ids || ids.length === 0) return [];
  const cleanIds = Array.from(new Set(ids.map(id => parseInt(id, 10)).filter(id => !isNaN(id) && id > 0)));
  if (cleanIds.length === 0) return [];

  // Split into chunks of 50 (AniList perPage max is 50)
  const chunks = [];
  for (let i = 0; i < cleanIds.length; i += 50) {
    chunks.push(cleanIds.slice(i, i + 50));
  }

  const q = `query($ids:[Int]){
    Page(page:1, perPage:50){
      media(id_in:$ids){
        id idMal title{romaji english native}
        synonyms
        coverImage{extraLarge large color}
        bannerImage description season seasonYear format
        episodes duration status averageScore genres isAdult
        startDate{year month day}
        nextAiringEpisode{episode airingAt timeUntilAiring}
        tags{name rank isMediaSpoiler}
      }
    }
  }`;

  try {
    const results = await Promise.all(
      chunks.map(chunk => gql(q, { ids: chunk }, TTL.NORMAL))
    );
    const allMedia = [];
    results.forEach(d => {
      if (d?.Page?.media) allMedia.push(...d.Page.media);
    });
    return allMedia;
  } catch (e) {
    console.warn('[AniList] getAnimeByIds failed:', e.message);
    return [];
  }
}

/* ── Helpers ───────────────────────────────────────────────────────── */
export function getCurrentSeason() {
  const m = new Date().getMonth() + 1;
  const year = new Date().getFullYear();
  const season = m <= 3 ? 'WINTER' : m <= 6 ? 'SPRING' : m <= 9 ? 'SUMMER' : 'FALL';
  return { season, year };
}

export const getTitle = a => {
  if (!a) return 'Unknown';
  if (typeof a === 'string') return a;
  let t = 'Unknown';
  if (typeof a.title === 'string') {
    t = a.title;
  } else if (a.title && typeof a.title === 'object') {
    t = a.title.userPreferred || a.title.english || a.title.romaji || a.title.native || 'Unknown';
  } else if (a.name) {
    t = a.name;
  }
  if (a.format && !['TV', 'MOVIE'].includes(a.format)) {
    const cleanFormat = String(a.format).replace('_', ' ').toUpperCase();
    return `${t} (${cleanFormat})`;
  }
  return t;
};

// DPR + container-aware image selection: decodes `medium` for mini thumbs, `large` for standard cards, `extraLarge` for large banners
export const getCover = (a, size = 'card', targetWidthDp = null) => {
  if (!a) return '';
  if (typeof a === 'string') return a;
  if (typeof a.coverImage === 'string') return a.coverImage;
  const dpr = Math.min(PixelRatio?.get?.() || 2, 2.5);
  const pxW = typeof targetWidthDp === 'number' && targetWidthDp > 0 ? targetWidthDp * dpr : null;

  if (size === 'thumb' || (pxW !== null && pxW <= 185 && size === 'card')) {
    return a.coverImage?.medium || a.coverImage?.large || a.coverImage?.extraLarge || a.image || '';
  }
  if (size === 'hero' || size === 'detail') {
    if (pxW !== null && pxW <= 380) {
      return a.coverImage?.large || a.coverImage?.extraLarge || a.coverImage?.medium || a.image || '';
    }
    return a.coverImage?.extraLarge || a.coverImage?.large || a.coverImage?.medium || a.image || '';
  }
  return a.coverImage?.large || a.coverImage?.medium || a.coverImage?.extraLarge || a.image || '';
};

export const getHeroCover = (a, targetWidthDp = null) => {
  if (!a) return '';
  if (typeof a === 'string') return a;
  if (typeof a.coverImage === 'string') return a.coverImage;
  const dpr = Math.min(PixelRatio?.get?.() || 2, 2.5);
  const pxW = typeof targetWidthDp === 'number' && targetWidthDp > 0 ? targetWidthDp * dpr : null;
  if (pxW !== null && pxW <= 560) {
    return a.coverImage?.large || a.coverImage?.extraLarge || a.coverImage?.medium || a.bannerImage || a.image || '';
  }
  return a.coverImage?.extraLarge || a.coverImage?.large || a.coverImage?.medium || a.bannerImage || a.image || '';
};

export const getColor = a => a?.coverImage?.color || '#e50914';

// pinnedTags: array of tag/genre names that MUST appear in the result
// regardless of rank (used when user has filtered by those tags)
// Or limit (number) if called as getDisplayGenresOrTags(anime, limit)
export const getDisplayGenresOrTags = (a, pinnedTags = [], limit = 7) => {
  if (!a) return [];
  const genres = [...(Array.isArray(a.genres) ? a.genres : [])];

  let actualPinned = [];
  let actualLimit = typeof limit === 'number' ? limit : 7;

  if (typeof pinnedTags === 'number') {
    actualLimit = pinnedTags;
    actualPinned = [];
  } else if (Array.isArray(pinnedTags)) {
    actualPinned = pinnedTags;
  } else if (typeof pinnedTags === 'string') {
    actualPinned = [pinnedTags];
  }

  // Rank >= 70: AniList's own standard for confident tags (70% of voters agree)
  // Anything below 70 is too uncertain to display to users
  let tags = (Array.isArray(a.tags) ? a.tags : [])
    .filter(t => t && !t.isMediaSpoiler && (t.rank || 0) >= 70)
    .map(t => {
      const name = t.name;
      if (name === 'Female Harem' || name === 'Male Harem') return 'Harem';
      return name;
    });

  const blocklist = new Set(['Nudity', 'Heterosexual', 'Male Protagonist', 'Female Protagonist', 'Primarily Female Cast', 'Primarily Male Cast', 'Kuudere', 'Tsundere', 'Yandere']);
  tags = tags.filter(t => !blocklist.has(t));

  // Ensure pinned filter tags always appear — but only if the anime GENUINELY
  // has that tag at rank >= 50 (prevents low-confidence tags from being forced on)
  const pinnedNormalized = actualPinned.map(p =>
    (p === 'Female Harem' || p === 'Male Harem') ? 'Harem' : p
  );
  for (const p of pinnedNormalized) {
    if (!genres.includes(p) && !tags.includes(p)) {
      // Only pin if the tag exists at rank >= 50 (confident enough to surface)
      const hasTag = (Array.isArray(a.tags) ? a.tags : []).some(t =>
        t && (t.rank || 0) >= 50 && (
          t.name === p ||
          (p === 'Harem' && (t.name === 'Female Harem' || t.name === 'Male Harem'))
        )
      );
      if (hasTag) tags.unshift(p);
    }
  }

  const combined = [...genres, ...tags];
  const unique = combined.filter((item, index) => combined.indexOf(item) === index);

  if (unique.includes('Harem')) {
    const withoutHarem = unique.filter(x => x !== 'Harem');
    const insertIdx = Math.min(genres.length, 3);
    withoutHarem.splice(insertIdx, 0, 'Harem');
    return withoutHarem.slice(0, actualLimit);
  }

  return unique.slice(0, actualLimit);
};

/**
 * Safe AniList health probe helper
 */
export async function probeAniList() {
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ query: '{ Page(page: 1, perPage: 1) { media(type: ANIME) { id } } }' }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
