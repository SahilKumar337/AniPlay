/**
 * AniPlay Slug Map Client
 * =======================
 * Talks to the Cloudflare Worker to get verified AniList ID → provider slug mappings.
 *
 * Priority order:
 *  1. localStorage instant cache (0ms) — survives app restarts
 *  2. Cloudflare Worker edge API (<5ms) — globally cached at edge
 *  3. Auto-resolve (3-10s) — server searches all providers for new anime
 *
 * Usage:
 *  import { getSlugMapping, batchPrefetchMappings } from './slugMapClient.js';
 *
 *  const mapping = await getSlugMapping(animeId);
 *  // { neko: "jujutsu-kaisen-tv", koto: "jujutsu-kaisen-tv-8ssye", waves: "...", status: "verified" }
 */

import {
  extractSeasonNumber,
  calculateMatchScore,
  isMovieIndicator,
  isSpecialIndicator,
  INDUSTRY_MAPPINGS,
} from './slugMatcher.js';
import { fetchStaticEpisodes, fetchStaticOverrides, fetchStaticSlugMapping } from './staticCatalog.js';

// Deployed Cloudflare Worker URL
const SLUG_MAP_API = 'https://aniplay-slugmap.skr246357.workers.dev';
const LS_KEY = 'aniplay_slugmap_v1';
const LS_OVERRIDES_KEY = 'aniplay_remote_overrides_v1';
const LS_OVERRIDES_VER_KEY = 'aniplay_remote_overrides_ver';
const OVERRIDES_TTL_MS = 5 * 60 * 1000;
const LS_TTL = 24 * 60 * 60 * 1000; // 24h local cache
const UNAVAILABLE_TTL = 30 * 60 * 1000; // 30m local negative cache for unreleased streams
const inFlightRequests = new Map();
const inFlightCloudStreams = new Map();
const cloudStreamMemCache = new Map();
const CLOUD_STREAM_MEM_TTL_MS = 45_000;

let _remoteOverrides = null;
let _overridesFetchedAt = 0;
let _overridesPromise = null;

function readRemoteOverridesSync() {
  if (_remoteOverrides) return _remoteOverrides;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(LS_OVERRIDES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          _remoteOverrides = parsed;
          return parsed;
        }
      }
    }
  } catch { }
  return { version: 0, slugOverrides: {}, forceRefreshIds: [] };
}

function purgeCachesForAnimeId(id) {
  if (!id || typeof localStorage === 'undefined') return;
  const aid = String(id);
  try {
    localStorage.removeItem(`${LS_KEY}_${aid}`);
    localStorage.removeItem(`verified_ep_count_${aid}`);
    const pfx = `stream_v32_cache_${aid}-`;
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(pfx)) toRemove.push(k);
    }
    toRemove.forEach((k) => localStorage.removeItem(k));
  } catch { }
}

/**
 * Fetches versioned hot-fix overrides from Cloudflare Pages (free, 5-min TTL).
 * When version bumps on the server, every installed APK automatically evicts stale
 * local slug/episode/stream caches and applies the fix — zero APK rebuild needed!
 */
export function ensureRemoteOverridesLoaded(force = false) {
  if (!force && _overridesFetchedAt > 0 && Date.now() - _overridesFetchedAt < OVERRIDES_TTL_MS) {
    return Promise.resolve(readRemoteOverridesSync());
  }
  if (_overridesPromise) return _overridesPromise;
  _overridesPromise = (async () => {
    try {
      const data = await fetchStaticOverrides();
      if (data && typeof data === 'object' && typeof data.version === 'number') {
        const prevVer = (() => {
          try { return Number(localStorage.getItem(LS_OVERRIDES_VER_KEY) || 0); } catch { return 0; }
        })();
        _remoteOverrides = data;
        _overridesFetchedAt = Date.now();
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(LS_OVERRIDES_KEY, JSON.stringify(data));
          }
        } catch { }
        if (data.version > prevVer) {
          const ids = new Set([
            ...Object.keys(data.slugOverrides || {}),
            ...((Array.isArray(data.forceRefreshIds) ? data.forceRefreshIds : []).map(String)),
          ]);
          ids.forEach((aid) => purgeCachesForAnimeId(aid));
          try {
            if (typeof localStorage !== 'undefined') {
              localStorage.setItem(LS_OVERRIDES_VER_KEY, String(data.version));
            }
          } catch { }
        }
      }
    } catch { } finally {
      _overridesPromise = null;
    }
    return readRemoteOverridesSync();
  })();
  return _overridesPromise;
}

function getRemoteSlugOverride(anilistId) {
  const ov = readRemoteOverridesSync();
  const entry = ov?.slugOverrides?.[String(anilistId)];
  return entry && typeof entry === 'object' ? entry : null;
}

// ─── Primary API ──────────────────────────────────────────────────────────────

export function evictLocalCache(anilistId) {
  if (!anilistId) return;
  try {
    localStorage.removeItem(`${LS_KEY}_${anilistId}`);
  } catch { }
}

/**
 * Get verified slug mapping for an anime.
 * Returns immediately from cache if available, else fetches from server.
 * Validates against targetMeta.season to ensure no poisoned cross-season slugs are returned.
 *
 * @param {number} anilistId - AniList anime ID
 * @param {object} [targetMeta] - Optional metadata with season
 * @returns {Promise<{neko, koto, kotoId, waves, status}|null>}
 */
export function validateWorkerSlugs(anilistId, entry, targetMeta = null) {
  if (!entry) return null;
  const clean = { ...entry };
  const remoteOv = getRemoteSlugOverride(anilistId);
  if (remoteOv) {
    return {
      ...clean,
      ...remoteOv,
      anilistId: Number(anilistId),
      koto: remoteOv.koto ?? clean.koto ?? null,
      kotoId: remoteOv.kotoId ?? clean.kotoId ?? null,
      neko: remoteOv.neko ?? clean.neko ?? null,
      waves: remoteOv.waves ?? clean.waves ?? null,
      hi: remoteOv.hi ?? clean.hi ?? null,
      status: remoteOv.status || 'partial',
      streamAvailable: remoteOv.streamAvailable !== undefined ? remoteOv.streamAvailable : true,
    };
  }
  const targetSeason = targetMeta?.season || (targetMeta?.title ? extractSeasonNumber(targetMeta.title) : null);
  const knownTitles = Array.from(new Set([
    targetMeta?.title,
    targetMeta?.english,
    targetMeta?.romaji,
    ...(Array.isArray(targetMeta?.titles) ? targetMeta.titles : []),
  ].filter(Boolean)));
  const isMovieTarget = Boolean(targetMeta?.format === 'MOVIE' || targetMeta?.isMovie);
  const hardcoded = INDUSTRY_MAPPINGS[String(anilistId)];
  let hadMismatch = false;

  for (const key of ['koto', 'neko', 'waves']) {
    const val = clean[key];
    if (!val || typeof val !== 'string') continue;

    const hcKey = key === 'koto' ? 'anikoto' : key;
    if (hardcoded?.[hcKey] && hardcoded[hcKey] !== val) {
      console.warn(`[SlugMapClient] Preferring authoritative ${key} slug "${hardcoded[hcKey]}" over "${val}" for anime ${anilistId}`);
      clean[key] = hardcoded[hcKey];
      if (key === 'koto' && hardcoded.anikotoId) clean.kotoId = hardcoded.anikotoId;
      continue;
    }

    if (targetSeason) {
      const slugSeason = extractSeasonNumber(val);
      if (slugSeason !== targetSeason) {
        console.warn(`[SlugMapClient] Rejecting poisoned ${key} slug "${val}" (season ${slugSeason} != target ${targetSeason}) for anime ${anilistId}`);
        clean[key] = null;
        if (key === 'koto') clean.kotoId = null;
        hadMismatch = true;
        continue;
      }
    }

    if (knownTitles.length > 0) {
      const cleanSlugText = val.replace(/-[a-z0-9]{4,6}$/i, '').replace(/-\d+$/, '').replace(/-/g, ' ');
      const candObj = {
        title: cleanSlugText,
        slug: val,
        format: isMovieIndicator(val) ? 'MOVIE' : (isSpecialIndicator(val) ? 'SPECIAL' : null),
      };
      const maxScore = Math.max(...knownTitles.map(qt => calculateMatchScore(candObj, qt, isMovieTarget, targetMeta)));
      if (maxScore < 0.72) {
        console.warn(`[SlugMapClient] Rejecting poisoned ${key} slug "${val}" (score ${maxScore.toFixed(2)} < 0.72) for anime ${anilistId}`);
        clean[key] = null;
        if (key === 'koto') clean.kotoId = null;
        hadMismatch = true;
      }
    }
  }
  if (hadMismatch && !clean.koto && !clean.neko && !clean.waves && !clean.hi) {
    evictLocalCache(anilistId);
    return null;
  }
  return clean;
}

export async function getSlugMapping(anilistId, targetMeta = null) {
  if (!anilistId) return null;
  ensureRemoteOverridesLoaded().catch(() => { });
  const remoteOv = getRemoteSlugOverride(anilistId);
  if (remoteOv) {
    return {
      anilistId: Number(anilistId),
      malId: remoteOv.malId || null,
      neko: remoteOv.neko || null,
      koto: remoteOv.koto || null,
      kotoId: remoteOv.kotoId || null,
      waves: remoteOv.waves || null,
      hi: remoteOv.hi || null,
      status: remoteOv.status || 'partial',
      streamAvailable: remoteOv.streamAvailable !== undefined ? remoteOv.streamAvailable : true,
    };
  }
  const reqKey = `${anilistId}_${targetMeta?.season || 0}`;
  if (inFlightRequests.has(reqKey)) {
    return inFlightRequests.get(reqKey);
  }

  const validateSlugs = (entry) => validateWorkerSlugs(anilistId, entry, targetMeta);

  // 1. Check localStorage (instant)
  const cached = getLocalCache(anilistId);
  if (cached) {
    const validated = validateSlugs(cached);
    if (validated) return validated;
  }

  // 1b. Check optional static sharded archive CDN (0 Worker hits, 0 D1 reads when configured)
  const fetchPromise = (async () => {
    try {
      const staticMapping = await fetchStaticSlugMapping(anilistId).catch(() => null);
      if (staticMapping) {
        const validatedStatic = validateSlugs(staticMapping);
        if (validatedStatic && (validatedStatic.status === 'verified' || validatedStatic.status === 'partial')) {
          setLocalCache(anilistId, validatedStatic, LS_TTL);
          return validatedStatic;
        }
        if (staticMapping.status === 'unavailable' || staticMapping.streamAvailable === false) {
          const unavail = {
            anilistId,
            malId: staticMapping.malId || null,
            neko: null,
            koto: null,
            kotoId: null,
            waves: null,
            status: 'unavailable',
            streamAvailable: false,
          };
          setLocalCache(anilistId, unavail, UNAVAILABLE_TTL);
          return unavail;
        }
      }

      const res = await fetchWithTimeout(
        `${SLUG_MAP_API}/slug/${anilistId}`,
        {},
        4000 // 4s timeout — if server is slow, fall through to scraper fallback
      );

      if (!res.ok) return null;
      const data = await res.json();

      const validated = validateSlugs(data);

      // Cache locally if we have a real result (verified/partial 24h, unavailable 30m)
      if (validated && (validated.status === 'verified' || validated.status === 'partial')) {
        setLocalCache(anilistId, validated, LS_TTL);
      } else if (data && (data.status === 'unavailable' || data.streamAvailable === false)) {
        setLocalCache(anilistId, {
          anilistId,
          malId: data.malId || null,
          neko: null,
          koto: null,
          kotoId: null,
          waves: null,
          status: 'unavailable',
          streamAvailable: false,
        }, UNAVAILABLE_TTL);
      }

      return validated;
    } catch {
      return null;
    } finally {
      inFlightRequests.delete(reqKey);
    }
  })();
  inFlightRequests.set(reqKey, fetchPromise);
  return fetchPromise;
}

/**
 * Checks whether an anime currently has at least one verified streaming source
 * via the edge slug resolver. Fails open (`available: true, checked: false`)
 * on transient network errors so offline/poor connections never falsely block play.
 */
function isExplicitHentaiEntry(anime) {
  if (!anime) return false;
  if (String(anime.id) === '2697') return true;
  return Array.isArray(anime.genres) && anime.genres.some(g => typeof g === 'string' && /hentai/i.test(g));
}

export async function checkAnimeStreamAvailability(anime, { forceFresh = false } = {}) {
  const anilistId = anime?.id;
  if (!anilistId) return { available: true, checked: false, status: 'unknown' };
  if (isExplicitHentaiEntry(anime)) {
    return { available: true, checked: false, status: 'adult_direct' };
  }

  ensureRemoteOverridesLoaded().catch(() => { });
  const remoteOv = getRemoteSlugOverride(anilistId);
  if (remoteOv) {
    if (remoteOv.streamAvailable === false) {
      return { available: false, checked: true, status: 'unavailable', remoteOverride: true };
    }
    if (remoteOv.streamAvailable === true || remoteOv.koto || remoteOv.neko || remoteOv.waves || remoteOv.hi) {
      return { available: true, checked: true, status: remoteOv.status || 'partial', remoteOverride: true };
    }
  }

  const hardcoded = INDUSTRY_MAPPINGS[String(anilistId)];
  if (hardcoded && (hardcoded.neko || hardcoded.koto || hardcoded.waves || hardcoded.hi || hardcoded.dekho || hardcoded.salt)) {
    return { available: true, checked: true, status: 'verified' };
  }

  if (!forceFresh) {
    const cached = getLocalCache(anilistId);
    if (cached) {
      if (cached.status === 'unavailable' || cached.streamAvailable === false) {
        return { available: false, checked: true, status: 'unavailable', cached: true };
      }
      if (cached.streamAvailable === true || cached.neko || cached.koto || cached.waves || cached.hi || cached.dekho || cached.salt) {
        return { available: true, checked: true, status: cached.status || 'verified', cached: true };
      }
    }

    // Check sharded Pages CDN before Worker so recent theatrical movies / unreleased titles
    // resolve in ~150ms instead of failing open on a cold Worker timeout.
    try {
      const staticMapping = await fetchStaticSlugMapping(anilistId);
      if (staticMapping) {
        if (staticMapping.status === 'unavailable' || staticMapping.streamAvailable === false) {
          const tsSec = Number(staticMapping.verifiedAt || staticMapping.updatedAt || 0);
          const maxAgeMs = anime?.format === 'MOVIE' ? 72 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
          const isStaticFresh = staticMapping.animeStatus === 'NOT_YET_RELEASED'
            || (tsSec > 0 && Date.now() - tsSec * 1000 < maxAgeMs);
          if (isStaticFresh) {
            setLocalCache(anilistId, {
              anilistId,
              malId: staticMapping.malId || null,
              neko: null,
              koto: null,
              kotoId: null,
              waves: null,
              hi: null,
              status: 'unavailable',
              streamAvailable: false,
            }, UNAVAILABLE_TTL);
            return { available: false, checked: true, status: 'unavailable', staticCatalog: true };
          }
        } else if (staticMapping.streamAvailable === true || staticMapping.neko || staticMapping.koto || staticMapping.waves || staticMapping.hi) {
          const validatedStatic = validateWorkerSlugs(anilistId, staticMapping, {
            title: anime?.title?.english || anime?.title?.romaji,
            english: anime?.title?.english,
            romaji: anime?.title?.romaji,
            format: anime?.format,
            isMovie: anime?.format === 'MOVIE',
          });
          if (validatedStatic) {
            setLocalCache(anilistId, validatedStatic, LS_TTL);
            return { available: true, checked: true, status: validatedStatic.status || 'verified', staticCatalog: true };
          }
        }
      }
    } catch { }
  }

  try {
    const qs = '?live=1';
    const res = await fetchWithTimeout(`${SLUG_MAP_API}/slug/${anilistId}${qs}`, {}, forceFresh ? 9000 : 5500);
    if (!res.ok) return { available: true, checked: false, status: 'unknown' };
    const data = await res.json();

    if (data && (data.status === 'unavailable' || data.streamAvailable === false)) {
      setLocalCache(anilistId, {
        anilistId,
        malId: data.malId || null,
        neko: null,
        koto: null,
        kotoId: null,
        waves: null,
        hi: null,
        status: 'unavailable',
        streamAvailable: false,
      }, UNAVAILABLE_TTL);
      return { available: false, checked: true, status: 'unavailable' };
    }

    if (data && (data.streamAvailable === true || data.neko || data.koto || data.waves || data.hi || data.dekho || data.salt)) {
      const validated = validateWorkerSlugs(anilistId, data, {
        title: anime?.title?.english || anime?.title?.romaji,
        english: anime?.title?.english,
        romaji: anime?.title?.romaji,
        format: anime?.format,
        isMovie: anime?.format === 'MOVIE',
      });
      if (validated) setLocalCache(anilistId, validated, LS_TTL);
      return { available: true, checked: true, status: data.status || 'verified' };
    }
  } catch { }
  return { available: true, checked: false, status: 'unknown' };
}

/**
 * Batch-prefetch slug mappings for multiple anime at once.
 * Call this when loading an anime list page — fires one request for all IDs.
 *
 * @param {number[]} anilistIds - Array of AniList IDs
 */
export async function batchPrefetchMappings(anilistIds) {
  if (!anilistIds?.length) return;

  // Only fetch IDs not already in localStorage
  const missing = anilistIds.filter(id => !getLocalCache(id));
  if (!missing.length) return;

  try {
    const res = await fetchWithTimeout(
      `${SLUG_MAP_API}/batch?ids=${missing.join(',')}`,
      {},
      5000
    );
    if (!res.ok) return;
    const data = await res.json();

    // Cache all results
    for (const [id, mapping] of Object.entries(data.results || {})) {
      const numId = parseInt(id, 10);
      if (mapping.status === 'verified' || mapping.status === 'partial') {
        setLocalCache(numId, mapping, LS_TTL);
      } else if (mapping.status === 'unavailable' || mapping.streamAvailable === false) {
        setLocalCache(numId, mapping, UNAVAILABLE_TTL);
      }
      if (typeof mapping.verifiedEpisodes === 'number' && mapping.verifiedEpisodes >= 0 && typeof localStorage !== 'undefined') {
        try {
          const epKey = `verified_ep_count_${numId}`;
          let shouldWrite = true;
          const existingRaw = localStorage.getItem(epKey);
          if (existingRaw) {
            const existing = JSON.parse(existingRaw);
            const age = Date.now() - Number(existing?.checkedAt || 0);
            if (existing?.confident && age >= 0 && age < 180000) {
              shouldWrite = false;
            }
          }
          if (shouldWrite) {
            const nextEntry = {
              animeId: numId,
              count: mapping.verifiedEpisodes,
              airedHint: Number(mapping.airedHint || 0),
              confident: true,
              lagging: Boolean(mapping.verifiedLagging),
              ...(Array.isArray(mapping.episodes) ? { episodes: mapping.episodes } : {}),
              ...(Array.isArray(mapping.subEpisodes) ? { subEpisodes: mapping.subEpisodes } : {}),
              ...(Array.isArray(mapping.dubEpisodes) ? { dubEpisodes: mapping.dubEpisodes } : {}),
              ...(typeof mapping.subMaxEp === 'number' ? { subMaxEp: mapping.subMaxEp } : {}),
              ...(typeof mapping.dubMaxEp === 'number' ? { dubMaxEp: mapping.dubMaxEp } : {}),
              ttlMs: 12 * 60 * 1000,
              checkedAt: Date.now(),
            };
            localStorage.setItem(epKey, JSON.stringify(nextEntry));
            if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
              window.dispatchEvent(new CustomEvent('anime:verified_eps', { detail: nextEntry }));
            }
          }
        } catch { }
      }
    }
  } catch { }
}

/**
 * Notify server that an anime was successfully played with a specific slug.
 * This helps the server learn correct mappings from real user plays.
 *
 * @param {number} anilistId
 * @param {{neko?, koto?, kotoId?, waves?}} slugs
 */
const reportedSlugSignatures = new Map();
const REPORT_DEDUP_TTL_MS = 12 * 60 * 60 * 1000; // Avoid re-POSTing unchanged slugs on every episode

export async function reportSuccessfulPlay(anilistId, slugs) {
  if (!anilistId || !slugs) return;
  // Save to local cache immediately, merging with existing entries so we don't drop other providers
  const existingLocal = getLocalCache(anilistId) || {};
  const merged = { ...existingLocal, ...slugs, status: 'verified' };
  setLocalCache(anilistId, merged);

  const idNum = parseInt(anilistId, 10);
  const sig = `${merged.neko || ''}|${merged.koto || ''}|${merged.kotoId || ''}|${merged.waves || ''}|${merged.dekho || ''}|${merged.salt || ''}`;
  const now = Date.now();
  const prev = reportedSlugSignatures.get(idNum);
  if (prev && prev.sig === sig && now - prev.at < REPORT_DEDUP_TTL_MS) {
    return;
  }
  if (reportedSlugSignatures.size > 300) {
    const oldest = reportedSlugSignatures.keys().next().value;
    if (oldest !== undefined) reportedSlugSignatures.delete(oldest);
  }
  reportedSlugSignatures.set(idNum, { sig, at: now });

  // Also report to Cloudflare Worker (fire and forget)
  try {
    fetch(`${SLUG_MAP_API}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ anilistId: idNum, ...merged }),
    }).catch(() => { }); // intentionally ignore errors
  } catch { }
}

/**
 * ⚡ Cloudflare Edge Stream Cache & Centralized Resolver (15ms - 1.2s worldwide)
 * Retrieves pre-resolved streams from Edge KV or executes datacenter fiber resolution.
 * Completely eliminates cold scraper delays and client-side decryption.
 */
export async function getCloudStream(anilistId, episode, animeTitle = '', signal = null, validationCtx = null) {
  if (!anilistId || !episode) return null;

  const isAniHdServerEntry = (s) => {
    const u = ((s?.videoUrl || '') + ' ' + (s?.embedUrl || '') + ' ' + (s?.referer || '')).toLowerCase();
    const nm = (s?.name || '').toLowerCase();
    return s?.family === 'anihd' || nm.includes('anihd') || nm.includes('megaplay') || nm.includes('server 2')
      || u.includes('megaplay.buzz') || u.includes('nexabloom') || u.includes('nekotube')
      || u.includes('imgnex') || u.includes('veloxcdn') || u.includes('shiora')
      || u.includes('midnightvale') || u.includes('wanderingworlds') || u.includes('crystaldrift') || u.includes('mistyhorizon');
  };

  // Validate Cloud Edge responses against known titles/mappings to prevent poisoned KV slugs serving the wrong anime
  const sanitizeEdgePayload = (data, fromResolve = false) => {
    if (!data) return null;
    ensureRemoteOverridesLoaded().catch(() => { });
    const remoteOvObj = getRemoteSlugOverride(anilistId);
    const isAuthoritative = Boolean(data.authoritative || remoteOvObj);
    const targetMeta = validationCtx?.targetMeta || null;
    const knownTitles = Array.from(new Set([
      animeTitle,
      targetMeta?.title,
      targetMeta?.romaji,
      ...(Array.isArray(targetMeta?.titles) ? targetMeta.titles : []),
      ...(Array.isArray(validationCtx?.allTitles) ? validationCtx.allTitles : []),
    ].filter(Boolean)));
    const isMovieTarget = Boolean(targetMeta?.format === 'MOVIE' || targetMeta?.isMovie);

    if (!isAuthoritative && data.animeTitle && knownTitles.length > 0) {
      const score = Math.max(...knownTitles.map(qt =>
        calculateMatchScore({ title: data.animeTitle, slug: data.slug || '' }, qt, isMovieTarget, targetMeta)
      ));
      if (score < 0.72) {
        console.warn(`[slugMapClient] Rejecting Cloud Edge stream with mismatched animeTitle "${data.animeTitle}" (score: ${score.toFixed(2)})`);
        return null;
      }
    }

    // Check if local slug cache / remote override / authoritative INDUSTRY_MAPPINGS knows our koto slug is poisoned/stale
    let kotoAllowed = true;
    const cachedMap = getLocalCache(anilistId);
    const remoteKoto = remoteOvObj?.koto || null;
    const hardcodedKoto = remoteKoto || INDUSTRY_MAPPINGS[String(anilistId)]?.anikoto;
    const effectiveKotoSlug = data.slug || data.koto || cachedMap?.koto || null;

    if (remoteKoto && effectiveKotoSlug && effectiveKotoSlug !== remoteKoto) {
      kotoAllowed = false;
    } else if (!isAuthoritative && hardcodedKoto && effectiveKotoSlug && effectiveKotoSlug !== hardcodedKoto) {
      kotoAllowed = false;
    } else if (!isAuthoritative && effectiveKotoSlug && knownTitles.length > 0) {
      const cleanSlug = String(effectiveKotoSlug).replace(/-[a-z0-9]{4,6}$/i, '').replace(/-\d+$/, '').replace(/-/g, ' ');
      const sScore = Math.max(...knownTitles.map(qt =>
        calculateMatchScore({ title: cleanSlug, slug: effectiveKotoSlug }, qt, isMovieTarget, targetMeta)
      ));
      if (sScore < 0.72) {
        console.warn(`[slugMapClient] Rejecting poisoned Server 2 slug "${effectiveKotoSlug}" from Cloud Edge (score: ${sScore.toFixed(2)})`);
        kotoAllowed = false;
      }
    } else if (fromResolve && knownTitles.length > 0 && !hardcodedKoto && data.slug === undefined && data.koto === undefined) {
      // Legacy Worker payload without slug/koto: only block if local cache explicitly recorded a mismatched slug
      const rawMap = getLocalCache(anilistId);
      if (rawMap && rawMap.koto) {
        const cleanSlug = String(rawMap.koto).replace(/-[a-z0-9]{4,6}$/i, '').replace(/-\d+$/, '').replace(/-/g, ' ');
        const rScore = Math.max(...knownTitles.map(qt =>
          calculateMatchScore({ title: cleanSlug, slug: rawMap.koto }, qt, isMovieTarget, targetMeta)
        ));
        if (rScore < 0.72) kotoAllowed = false;
      }
    }

    updateWorkerCdnAdvisory(data);
    const filteredServers = (data.servers || []).filter(s => {
      if (!s) return false;
      const u = ((s.videoUrl || '') + ' ' + (s.embedUrl || '')).toLowerCase();
      if (u.includes('bibiemb') || u.includes('vivibebe')) return false;
      if (!kotoAllowed && isAniHdServerEntry(s)) return false;
      return true;
    });

    if (filteredServers.length === 0) return null;
    return { ...data, servers: filteredServers };
  };

  const memKey = `${anilistId}_${episode}`;
  const memHit = cloudStreamMemCache.get(memKey);
  if (memHit && Date.now() - memHit.ts < CLOUD_STREAM_MEM_TTL_MS && memHit.data) {
    return memHit.data;
  }
  if (!signal && inFlightCloudStreams.has(memKey)) {
    return inFlightCloudStreams.get(memKey);
  }

  // Single round-trip straight to /resolve/:id/:ep — Worker already checks /stream-v2/ Edge Cache
  // first in <15ms (returning cached:true on hits) and avoids wasting a 404 RTT on cold episodes.
  const lookupPromise = (async () => {
    try {
      const titleParam = animeTitle ? `?title=${encodeURIComponent(animeTitle)}` : '';
      const res = await fetchWithTimeout(
        `${SLUG_MAP_API}/resolve/${anilistId}/${episode}${titleParam}`,
        signal ? { signal } : {},
        7500 // Allow slower mobile RTTs to finish cleanly on Worker before falling back to phone scrapers
      );
      if (res.ok) {
        const data = await res.json();
        if (data && (data.sources?.length > 0 || data.servers?.length > 0) && !data.fallbackToClient) {
          const sanitized = sanitizeEdgePayload(data, true);
          if (sanitized) {
            if (cloudStreamMemCache.size >= 24) {
              const oldestKey = cloudStreamMemCache.keys().next().value;
              if (oldestKey) cloudStreamMemCache.delete(oldestKey);
            }
            cloudStreamMemCache.set(memKey, { data: sanitized, ts: Date.now() });
            return sanitized;
          }
        }
      }
    } catch { }
    return null;
  })();

  if (!signal) {
    inFlightCloudStreams.set(memKey, lookupPromise);
    lookupPromise.finally(() => {
      if (inFlightCloudStreams.get(memKey) === lookupPromise) {
        inFlightCloudStreams.delete(memKey);
      }
    });
  }
  return lookupPromise;
}

const reportedCloudSessions = new Set();
const LS_QOE_KEY = 'aniplay_cdn_qoe_v1';
const QOE_DECAY_MS = 45 * 60 * 1000;
let workerRecommendedOrder = [];
let lastQoePostAt = 0;

function readQoeStore() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LS_QOE_KEY) : null;
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    const now = Date.now();
    const fresh = {};
    for (const [k, v] of Object.entries(parsed || {})) {
      if (v && now - (v.updatedAt || 0) < QOE_DECAY_MS) {
        fresh[k] = v;
      }
    }
    return fresh;
  } catch {
    return {};
  }
}

function writeQoeStore(store) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LS_QOE_KEY, JSON.stringify(store));
    }
  } catch { }
}

function isEphemeralSignedMediaUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return /([?&](?:token|exp|expires|sig|signature|hdnea|hdnts|policy|key-pair-id)=|\/_v\d+\/|\/vid\/|\/uwu\/)/i.test(url);
}

export function updateWorkerCdnAdvisory(payload) {
  if (!payload || typeof payload !== 'object') return;
  if (Array.isArray(payload.recommendedOrder) && payload.recommendedOrder.length > 0) {
    workerRecommendedOrder = payload.recommendedOrder.map(x => String(x).toLowerCase());
  }
  if (payload.cdnScores && typeof payload.cdnScores === 'object') {
    const store = readQoeStore();
    const now = Date.now();
    for (const [host, scoreObj] of Object.entries(payload.cdnScores)) {
      if (!host || typeof scoreObj !== 'object') continue;
      const key = `host:${String(host).toLowerCase()}`;
      const existing = store[key] || { ok: 0, rebuffer: 0, fatal: 0, avgTtfbMs: 0, updatedAt: now };
      store[key] = {
        ...existing,
        workerPenalty: Number(scoreObj.penalty || 0),
        updatedAt: Math.max(existing.updatedAt || 0, now),
      };
    }
    writeQoeStore(store);
  }
}

/**
 * Records local ISP/network playback health + sends anonymous compact QoE telemetry
 * so future episodes on the same network dynamically prefer healthy CDNs.
 */
export function reportStreamQoE({ cdnHost = '', family = '', ttfbMs = 0, rebufferCount = 0, fatal = false, durationSec = 0 } = {}) {
  const hostLow = String(cdnHost || '').toLowerCase().trim();
  const famLow = String(family || '').toLowerCase().trim();
  if (!hostLow && !famLow) return;

  const store = readQoeStore();
  const now = Date.now();
  const keys = [];
  if (hostLow) keys.push(`host:${hostLow}`);
  if (famLow) keys.push(`fam:${famLow}`);

  for (const k of keys) {
    const prev = store[k] || { ok: 0, rebuffer: 0, fatal: 0, avgTtfbMs: 0, updatedAt: 0 };
    const nextOk = prev.ok + (fatal ? 0 : 1);
    const nextRebuf = prev.rebuffer + Math.max(0, Number(rebufferCount || 0));
    const nextFatal = prev.fatal + (fatal ? 1 : 0);
    const nextTtfb = ttfbMs > 0
      ? (prev.avgTtfbMs > 0 ? Math.round(prev.avgTtfbMs * 0.65 + ttfbMs * 0.35) : Math.round(ttfbMs))
      : prev.avgTtfbMs;
    store[k] = {
      ok: nextOk,
      rebuffer: nextRebuf,
      fatal: nextFatal,
      avgTtfbMs: nextTtfb,
      updatedAt: now,
    };
  }
  writeQoeStore(store);

  const minPostGapMs = fatal ? 15_000 : 120_000;
  if (now - lastQoePostAt >= minPostGapMs) {
    lastQoePostAt = now;
    try {
      fetch(`${SLUG_MAP_API}/qoe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cdnHost: hostLow || undefined,
          family: famLow || undefined,
          ttfbMs: Math.round(ttfbMs || 0),
          rebufferCount: Math.max(0, Number(rebufferCount || 0)),
          fatal: Boolean(fatal),
          durationSec: Math.round(durationSec || 0),
        }),
      }).catch(() => { });
    } catch { }
  }
}

/**
 * Returns numeric ranking penalty based on local ISP telemetry & optional Worker advisory.
 * Healthy/unseen servers return ~0; proven fast servers get slight boost (-0.15);
 * repeatedly stalling or fatal CDNs get positive penalty (+0.6 to +3.0).
 */
export function getCdnHealthPenalty(serverOrUrl) {
  const store = readQoeStore();
  let host = '';
  let family = '';
  if (typeof serverOrUrl === 'string') {
    try { host = new URL(serverOrUrl).hostname.toLowerCase(); } catch { host = serverOrUrl.toLowerCase(); }
  } else if (serverOrUrl && typeof serverOrUrl === 'object') {
    family = String(serverOrUrl.family || '').toLowerCase();
    try {
      if (serverOrUrl.videoUrl) host = new URL(serverOrUrl.videoUrl).hostname.toLowerCase();
    } catch { }
  }

  let penalty = 0;
  const hostEntry = host ? store[`host:${host}`] : null;
  const famEntry = family ? store[`fam:${family}`] : null;
  const entry = hostEntry || famEntry;
  if (entry) {
    if (entry.fatal > 0) penalty += Math.min(2.5, entry.fatal * 1.1);
    if (entry.rebuffer >= 2) penalty += Math.min(1.5, entry.rebuffer * 0.35);
    if (entry.avgTtfbMs > 2800) penalty += 0.4;
    else if (entry.ok >= 1 && entry.fatal === 0 && entry.rebuffer === 0 && entry.avgTtfbMs > 0 && entry.avgTtfbMs < 1400) {
      penalty -= 0.15;
    }
    if (typeof entry.workerPenalty === 'number') {
      penalty += entry.workerPenalty;
    }
  }

  if (workerRecommendedOrder.length > 0 && (family || host)) {
    const idx = workerRecommendedOrder.findIndex(k => k === family || k === host);
    if (idx === 0) penalty -= 0.25;
    else if (idx > 0) penalty += idx * 0.15;
  }

  return penalty;
}

/**
 * Reports newly resolved stream to Cloudflare Edge KV.
 * Fire-and-forget: ensures instant edge playback for the next 2 hours.
 */
export function reportCloudStream(anilistId, episode, streamData) {
  if (!anilistId || !episode || !streamData) return;
  const epNum = Number(episode);
  if (isNaN(epNum) || epNum <= 0) return;

  // Never re-report data that already originated from Cloudflare
  if (streamData.cached) return;

  // Deduplicate session reporting to save Cloudflare KV daily put quota
  const hasDubServers = Array.isArray(streamData.servers) && streamData.servers.some(s => s?.type === 'dub');
  const sessionKey = `${anilistId}:${episode}:${hasDubServers ? 'dub' : 'sub'}`;
  if (reportedCloudSessions.has(sessionKey)) return;
  reportedCloudSessions.add(sessionKey);

  // Filter out any servers whose videoUrl explicitly tags a different episode
  let safeServers = (streamData.servers || []).filter(s => {
    if (!s?.videoUrl) return true;
    const m = s.videoUrl.match(/(?:_episode_|[\/-]episode[\/-]|[\/-]ep[\.\/-]|(?:[?&]ep=))(\d+)(?:[_\.\/-]|$)/i);
    return !m || Number(m[1]) === epNum;
  });

  let safeSources = (streamData.sources || []).filter(s => {
    if (!s?.url) return true;
    const m = s.url.match(/(?:_episode_|[\/-]episode[\/-]|[\/-]ep[\.\/-]|(?:[?&]ep=))(\d+)(?:[_\.\/-]|$)/i);
    return !m || Number(m[1]) === epNum;
  });

  // Strictly enforce canonical names & strip ephemeral short-lived signed CDN tokens from KV
  safeServers = safeServers.map(s => {
    const u = ((s?.videoUrl || '') + ' ' + (s?.embedUrl || '') + ' ' + (s?.referer || '')).toLowerCase();
    const sNameLow = (s.name || '').toLowerCase();
    const isWaves = s.family === 'waves' || u.includes('zokoanime') || u.includes('dramahot') || u.includes('drama1.cfd') || u.includes('megavid') || u.includes('savedly') || u.includes('echovideo') || u.includes('roburnt') || u.includes('dpopdrop') || u.includes('burntburst') || u.includes('play.echovideo.ru') || sNameLow.includes('megavid') || sNameLow.includes('waves');
    const isAniHd = s.family === 'anihd' || u.includes('megaplay.buzz') || u.includes('nexabloom') || u.includes('nekotube') || u.includes('imgnex') || u.includes('veloxcdn') || u.includes('shiora') || u.includes('crystaldrift') || u.includes('mistyhorizon') || u.includes('midnightvale') || u.includes('vidtube.site') || sNameLow.includes('anihd') || sNameLow.includes('megaplay');
    let out = s;
    if (isWaves) {
      out = {
        ...s,
        name: s.type === 'dub' ? 'MegaVid (DUB)' : 'Server 1 (Fastest)',
        originalName: s.originalName || 'MegaVid',
        family: 'waves',
      };
    } else if (isAniHd) {
      out = {
        ...s,
        name: s.type === 'dub' ? 'AniHD (DUB)' : 'Server 2',
        originalName: s.originalName || 'AniHD',
        family: 'anihd',
      };
    }
    return {
      ...out,
      videoUrl: isEphemeralSignedMediaUrl(out.videoUrl) ? '' : (out.videoUrl || ''),
      embedUrl: out.embedUrl || '',
    };
  });

  safeSources = safeSources.filter(s => !s?.url || !isEphemeralSignedMediaUrl(s.url));

  // Guard: Drop any candidate streams matching URLs cached for other episodes of this anime
  try {
    const prefix32 = `stream_v32_cache_${anilistId}-`;
    const prefix31 = `stream_v31_cache_${anilistId}-`;
    const prefix30 = `stream_v30_cache_${anilistId}-`;
    const prefix29 = `stream_v29_cache_${anilistId}-`;
    const prefix28 = `stream_v28_cache_${anilistId}-`;
    const prefix27 = `stream_v27_cache_${anilistId}-`;
    const otherUrls = new Set();
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      let otherEp = 0;
      if (k.startsWith(prefix32)) {
        otherEp = Number(k.substring(prefix32.length));
      } else if (k.startsWith(prefix31)) {
        otherEp = Number(k.substring(prefix31.length));
      } else if (k.startsWith(prefix30)) {
        otherEp = Number(k.substring(prefix30.length));
      } else if (k.startsWith(prefix29)) {
        otherEp = Number(k.substring(prefix29.length));
      } else if (k.startsWith(prefix28)) {
        otherEp = Number(k.substring(prefix28.length));
      } else if (k.startsWith(prefix27)) {
        otherEp = Number(k.substring(prefix27.length));
      }
      if (otherEp > 0 && otherEp !== epNum) {
        const raw = localStorage.getItem(k);
        if (raw) {
          const parsed = JSON.parse(raw);
          (parsed?.data?.servers || []).forEach(srv => {
            if (srv.videoUrl) otherUrls.add(srv.videoUrl.trim().toLowerCase());
          });
        }
      }
    }
    if (otherUrls.size > 0) {
      safeServers = safeServers.filter(s => !s.videoUrl || !otherUrls.has(s.videoUrl.trim().toLowerCase()));
      safeSources = safeSources.filter(s => !s.url || !otherUrls.has(s.url.trim().toLowerCase()));
    }
  } catch (_) { }

  if (safeServers.length === 0 && safeSources.length === 0) {
    console.warn(`[reportCloudStream] Dropping report for ep ${epNum}: all candidate streams tag or match a different episode`);
    return;
  }

  const safeData = {
    ...streamData,
    servers: safeServers,
    sources: safeSources
  };

  try {
    fetch(`${SLUG_MAP_API}/stream/${anilistId}/${episode}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(safeData),
    }).catch(() => { });
  } catch { }
}


// ─── localStorage Cache ───────────────────────────────────────────────────────

function getLocalCache(anilistId) {
  try {
    const raw = localStorage.getItem(`${LS_KEY}_${anilistId}`);
    if (!raw) return null;
    const { data, exp } = JSON.parse(raw);
    if (Date.now() > exp) {
      localStorage.removeItem(`${LS_KEY}_${anilistId}`);
      return null;
    }
    return data;
  } catch { return null; }
}

function setLocalCache(anilistId, data, ttlMs = LS_TTL) {
  try {
    localStorage.setItem(`${LS_KEY}_${anilistId}`, JSON.stringify({
      data,
      exp: Date.now() + ttlMs
    }));
  } catch { }
}

// ─── Utility ──────────────────────────────────────────────────────────────────

function fetchWithTimeout(url, options = {}, ms = 3000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);

  if (options.signal && typeof options.signal.addEventListener === 'function') {
    if (options.signal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      options.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }

  const { signal: _ignored, ...restOptions } = options;
  return fetch(url, { ...restOptions, signal: controller.signal })
    .finally(() => clearTimeout(timer));
}

/**
 * Queries the Cloudflare Edge endpoint `/episodes/:anilistId` to verify how many
 * episodes actually exist on scraping servers (AniKoto / AniNeko / ZokoAnime / MegaVid),
 * preventing AniList's official Crunchyroll air schedule from showing un-uploaded episodes.
 */
export async function getVerifiedEpisodeCount(anime, { airedHint = 0, forceFresh = false } = {}) {
  const anilistId = anime?.id;
  if (!anilistId) return { verifiedEpisodes: null, confident: false };
  if (isExplicitHentaiEntry(anime)) {
    return { verifiedEpisodes: null, confident: false };
  }

  const hint = Math.max(0, Number(airedHint) || 0);
  const nextAiringAtMs = Number(anime?.nextAiringEpisode?.airingAt || 0) * 1000;
  const nextEpExpired = Number.isFinite(nextAiringAtMs) && nextAiringAtMs > 0 && nextAiringAtMs <= Date.now();
  const lsKey = `verified_ep_count_${anilistId}`;

  if (!forceFresh) {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(lsKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.confident && typeof parsed.count === 'number') {
            const age = Date.now() - Number(parsed.checkedAt || 0);
            const checkedBeforeNextAir = nextEpExpired && Number(parsed.checkedAt || 0) < nextAiringAtMs;
            const fallbackTtl = anime?.status === 'FINISHED' ? 24 * 60 * 60 * 1000 : 12 * 60 * 1000;
            const ttlMs = parsed.count === 0 ? 3 * 60 * 1000 : (parsed.lagging ? 4 * 60 * 1000 : (Number(parsed.ttlMs) || fallbackTtl));
            const hintMatches = hint === 0
              || parsed.count >= hint
              || Number(parsed.airedHint || 0) >= hint
              || (Number(parsed.airedHint || 0) === 0 && age <= 2 * 60 * 1000);
            if (!checkedBeforeNextAir && age >= 0 && age <= ttlMs && hintMatches) {
              return {
                verifiedEpisodes: parsed.count,
                airedHint: parsed.airedHint,
                confident: true,
                lagging: Boolean(hint > 0 && parsed.count < hint),
                episodes: Array.isArray(parsed.episodes) ? parsed.episodes : null,
                subEpisodes: Array.isArray(parsed.subEpisodes) ? parsed.subEpisodes : null,
                dubEpisodes: Array.isArray(parsed.dubEpisodes) ? parsed.dubEpisodes : null,
                subMaxEp: typeof parsed.subMaxEp === 'number' ? parsed.subMaxEp : null,
                dubMaxEp: typeof parsed.dubMaxEp === 'number' ? parsed.dubMaxEp : null,
                checkedAt: parsed.checkedAt,
                cached: true,
              };
            }
          }
        }
      }
    } catch { }
  }

  const inflightKey = `ep:${anilistId}:${hint}:${forceFresh ? '1' : '0'}`;
  if (inFlightRequests.has(inflightKey)) {
    return inFlightRequests.get(inflightKey);
  }

  const promise = (async () => {
    try {
      let data = null;
      let staleStaticFallback = null;
      if (!forceFresh) {
        const staticEps = await fetchStaticEpisodes(anilistId, null, anime?.status || null).catch(() => null);
        if (staticEps && staticEps.confident && typeof staticEps.verifiedEpisodes === 'number') {
          const syncedAtMs = staticEps.syncedAt ? Date.parse(staticEps.syncedAt) : 0;
          const staticMaxAgeMs = anime?.status === 'FINISHED'
            ? 7 * 24 * 60 * 60 * 1000
            : 24 * 60 * 60 * 1000;
          const isStaticFresh = syncedAtMs > 0 && (Date.now() - syncedAtMs) < staticMaxAgeMs;
          const syncedBeforeNextAir = nextEpExpired && (syncedAtMs === 0 || syncedAtMs < nextAiringAtMs);
          const isStaticLagging = Boolean(
            staticEps.lagging
            || staticEps.verifiedEpisodes === 0
            || syncedBeforeNextAir
            || (hint > 0 && staticEps.verifiedEpisodes < hint)
          );
          const normalizedStatic = {
            ...staticEps,
            episodes: Array.isArray(staticEps.data)
              ? staticEps.data.map((e) => Number(e?.number)).filter((n) => n > 0)
              : (Array.isArray(staticEps.episodes) ? staticEps.episodes : null),
            cached: true,
            staticCatalog: true,
          };
          if (isStaticFresh && !isStaticLagging) {
            data = normalizedStatic;
          } else if (isStaticFresh) {
            staleStaticFallback = normalizedStatic;
          }
        }
      }
      if (!data) {
        const statusQ = anime?.status ? `&status=${encodeURIComponent(anime.status)}` : '';
        const qs = `?airedHint=${hint}${statusQ}`;
        try {
          const res = await fetchWithTimeout(`${SLUG_MAP_API}/episodes/${anilistId}${qs}`, {}, forceFresh ? 10000 : 8500);
          if (res.ok) data = await res.json();
        } catch {
          data = null;
        }
        if (!data && staleStaticFallback) {
          return {
            verifiedEpisodes: staleStaticFallback.verifiedEpisodes,
            airedHint: hint || staleStaticFallback.airedHint || 0,
            confident: true,
            lagging: Boolean(hint > 0 && staleStaticFallback.verifiedEpisodes < hint),
            episodes: Array.isArray(staleStaticFallback.episodes) ? staleStaticFallback.episodes : null,
            subEpisodes: Array.isArray(staleStaticFallback.subEpisodes) ? staleStaticFallback.subEpisodes : null,
            dubEpisodes: Array.isArray(staleStaticFallback.dubEpisodes) ? staleStaticFallback.dubEpisodes : null,
            subMaxEp: typeof staleStaticFallback.subMaxEp === 'number' ? staleStaticFallback.subMaxEp : null,
            dubMaxEp: typeof staleStaticFallback.dubMaxEp === 'number' ? staleStaticFallback.dubMaxEp : null,
            checkedAt: Date.now(),
            cached: true,
          };
        }
        if (!data) return { verifiedEpisodes: null, confident: false };
      }
      if (!data || !data.confident || typeof data.verifiedEpisodes !== 'number') {
        return { verifiedEpisodes: null, confident: false };
      }

      const lagging = Boolean(hint > 0 && data.verifiedEpisodes < hint);
      const episodes = Array.isArray(data.episodes) ? data.episodes : null;
      const subEpisodes = Array.isArray(data.subEpisodes) ? data.subEpisodes : null;
      const dubEpisodes = Array.isArray(data.dubEpisodes) ? data.dubEpisodes : null;
      const subMaxEp = typeof data.subMaxEp === 'number' ? data.subMaxEp : null;
      const dubMaxEp = typeof data.dubMaxEp === 'number' ? data.dubMaxEp : null;
      const entry = {
        animeId: anilistId,
        count: data.verifiedEpisodes,
        airedHint: hint || data.airedHint || 0,
        confident: true,
        lagging,
        ...(episodes ? { episodes } : {}),
        ...(subEpisodes ? { subEpisodes } : {}),
        ...(dubEpisodes ? { dubEpisodes } : {}),
        ...(subMaxEp != null ? { subMaxEp } : {}),
        ...(dubMaxEp != null ? { dubMaxEp } : {}),
        ttlMs: data.verifiedEpisodes === 0 ? 3 * 60 * 1000 : (lagging ? 4 * 60 * 1000 : (anime?.status === 'FINISHED' ? 24 * 60 * 60 * 1000 : 12 * 60 * 1000)),
        checkedAt: Date.now(),
      };
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(lsKey, JSON.stringify(entry));
        }
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent('anime:verified_eps', { detail: entry }));
        }
      } catch { }

      return {
        verifiedEpisodes: data.verifiedEpisodes,
        airedHint: entry.airedHint,
        confident: true,
        lagging: entry.lagging,
        episodes,
        subEpisodes,
        dubEpisodes,
        subMaxEp,
        dubMaxEp,
        checkedAt: entry.checkedAt,
        cached: Boolean(data.cached),
      };
    } catch {
      return { verifiedEpisodes: null, confident: false };
    } finally {
      inFlightRequests.delete(inflightKey);
    }
  })();

  inFlightRequests.set(inflightKey, promise);
  return promise;
}

/**
 * Self-healing clamp when playback confirms episode N has zero servers across scrapers.
 * Immediately lowers cached verified episode count so DetailScreen & PlayerScreen stop listing unplayable episodes.
 */
export function clampVerifiedEpisodeCount(anilistId, maxPlayableEp, airedHint = 0) {
  if (!anilistId || !Number.isFinite(Number(maxPlayableEp))) return;
  const clamped = Math.max(0, Math.floor(Number(maxPlayableEp)));
  const lsKey = `verified_ep_count_${anilistId}`;
  try {
    let nextCount = clamped;
    let prev = null;
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(lsKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.count === 'number' && parsed.confident) {
          prev = parsed;
          nextCount = Math.min(parsed.count, clamped);
        }
      }
      const entry = {
        animeId: anilistId,
        count: nextCount,
        airedHint: Number(airedHint) || prev?.airedHint || nextCount,
        confident: true,
        lagging: true,
        ...(Array.isArray(prev?.episodes) ? { episodes: prev.episodes.filter(ep => ep <= nextCount) } : {}),
        ...(Array.isArray(prev?.subEpisodes) ? { subEpisodes: prev.subEpisodes.filter(ep => ep <= nextCount) } : {}),
        ...(Array.isArray(prev?.dubEpisodes) ? { dubEpisodes: prev.dubEpisodes.filter(ep => ep <= nextCount) } : {}),
        ...(typeof prev?.subMaxEp === 'number' ? { subMaxEp: Math.min(prev.subMaxEp, nextCount) } : {}),
        ...(typeof prev?.dubMaxEp === 'number' ? { dubMaxEp: Math.min(prev.dubMaxEp, nextCount) } : {}),
        checkedAt: Date.now(),
      };
      localStorage.setItem(lsKey, JSON.stringify(entry));
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('anime:verified_eps', { detail: entry }));
      }
    }
  } catch { }
}
