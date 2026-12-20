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

// Deployed Cloudflare Worker URL
const SLUG_MAP_API = 'https://aniplay-slugmap.skr246357.workers.dev';
const LS_KEY = 'aniplay_slugmap_v1';
const LS_TTL = 24 * 60 * 60 * 1000; // 24h local cache
const UNAVAILABLE_TTL = 30 * 60 * 1000; // 30m local negative cache for unreleased streams
const inFlightRequests = new Map();

// ─── Primary API ──────────────────────────────────────────────────────────────

export function evictLocalCache(anilistId) {
  if (!anilistId) return;
  try {
    localStorage.removeItem(`${LS_KEY}_${anilistId}`);
  } catch {}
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
  if (hadMismatch && !clean.koto && !clean.neko && !clean.waves) {
    evictLocalCache(anilistId);
    return null;
  }
  return clean;
}

export async function getSlugMapping(anilistId, targetMeta = null) {
  if (!anilistId) return null;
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

  // 2. Fetch from edge server (with in-flight deduplication)
  const fetchPromise = (async () => {
  try {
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
export async function checkAnimeStreamAvailability(anime, { forceFresh = false } = {}) {
  const anilistId = anime?.id;
  if (!anilistId) return { available: true, checked: false, status: 'unknown' };

  const hardcoded = INDUSTRY_MAPPINGS[String(anilistId)];
  if (hardcoded && (hardcoded.neko || hardcoded.koto || hardcoded.waves || hardcoded.dekho || hardcoded.salt)) {
    return { available: true, checked: true, status: 'verified' };
  }

  if (!forceFresh) {
    const cached = getLocalCache(anilistId);
    if (cached) {
      if (cached.status === 'unavailable' || cached.streamAvailable === false) {
        return { available: false, checked: true, status: 'unavailable', cached: true };
      }
      if (cached.streamAvailable === true || cached.neko || cached.koto || cached.waves || cached.dekho || cached.salt) {
        return { available: true, checked: true, status: cached.status || 'verified', cached: true };
      }
    }
  }

  try {
    const qs = forceFresh ? '?live=1&fresh=1' : '?live=1';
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
        status: 'unavailable',
        streamAvailable: false,
      }, UNAVAILABLE_TTL);
      return { available: false, checked: true, status: 'unavailable' };
    }

    if (data && (data.streamAvailable === true || data.neko || data.koto || data.waves || data.dekho || data.salt)) {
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
      if (mapping.status === 'verified' || mapping.status === 'partial') {
        setLocalCache(parseInt(id, 10), mapping, LS_TTL);
      } else if (mapping.status === 'unavailable' || mapping.streamAvailable === false) {
        setLocalCache(parseInt(id, 10), mapping, UNAVAILABLE_TTL);
      }
    }
  } catch {}
}

/**
 * Notify server that an anime was successfully played with a specific slug.
 * This helps the server learn correct mappings from real user plays.
 *
 * @param {number} anilistId
 * @param {{neko?, koto?, kotoId?, waves?}} slugs
 */
export async function reportSuccessfulPlay(anilistId, slugs) {
  if (!anilistId || !slugs) return;
  // Save to local cache immediately, merging with existing entries so we don't drop other providers
  const existingLocal = getLocalCache(anilistId) || {};
  const merged = { ...existingLocal, ...slugs, status: 'verified' };
  setLocalCache(anilistId, merged);
  // Also report to Cloudflare Worker (fire and forget)
  try {
    fetch(`${SLUG_MAP_API}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ anilistId: parseInt(anilistId, 10), ...merged }),
    }).catch(() => {}); // intentionally ignore errors
  } catch {}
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
    const targetMeta = validationCtx?.targetMeta || null;
    const knownTitles = Array.from(new Set([
      animeTitle,
      targetMeta?.title,
      targetMeta?.romaji,
      ...(Array.isArray(targetMeta?.titles) ? targetMeta.titles : []),
      ...(Array.isArray(validationCtx?.allTitles) ? validationCtx.allTitles : []),
    ].filter(Boolean)));
    const isMovieTarget = Boolean(targetMeta?.format === 'MOVIE' || targetMeta?.isMovie);

    if (data.animeTitle && knownTitles.length > 0) {
      const score = Math.max(...knownTitles.map(qt =>
        calculateMatchScore({ title: data.animeTitle, slug: data.slug || '' }, qt, isMovieTarget, targetMeta)
      ));
      if (score < 0.72) {
        console.warn(`[slugMapClient] Rejecting Cloud Edge stream with mismatched animeTitle "${data.animeTitle}" (score: ${score.toFixed(2)})`);
        return null;
      }
    }

    // Check if local slug cache / authoritative INDUSTRY_MAPPINGS knows our koto slug is poisoned/unverified
    let kotoAllowed = true;
    const cachedMap = getLocalCache(anilistId);
    const hardcodedKoto = INDUSTRY_MAPPINGS[String(anilistId)]?.anikoto;
    const effectiveKotoSlug = data.slug || cachedMap?.koto || null;

    if (hardcodedKoto && cachedMap?.koto && cachedMap.koto !== hardcodedKoto) {
      kotoAllowed = false;
    } else if (effectiveKotoSlug && knownTitles.length > 0) {
      const cleanSlug = String(effectiveKotoSlug).replace(/-[a-z0-9]{4,6}$/i, '').replace(/-\d+$/, '').replace(/-/g, ' ');
      const sScore = Math.max(...knownTitles.map(qt =>
        calculateMatchScore({ title: cleanSlug, slug: effectiveKotoSlug }, qt, isMovieTarget, targetMeta)
      ));
      if (sScore < 0.72) {
        console.warn(`[slugMapClient] Rejecting poisoned Server 2 slug "${effectiveKotoSlug}" from Cloud Edge (score: ${sScore.toFixed(2)})`);
        kotoAllowed = false;
      }
    } else if (fromResolve && knownTitles.length > 0 && !hardcodedKoto) {
      // Worker /resolve omits slug/title; only trust its Server 2 if we didn't already detect a poisoned Worker slug
      const rawMap = getLocalCache(anilistId);
      if (rawMap && !rawMap.koto) {
        kotoAllowed = false;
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

  // 1. Ultra-fast Edge KV Cache lookup (10-25ms)
  try {
    const res = await fetchWithTimeout(
      `${SLUG_MAP_API}/stream/${anilistId}/${episode}`,
      signal ? { signal } : {},
      1500 // Fast 1.5s limit for edge cache
    );
    if (res.ok) {
      const data = await res.json();
      if (data && (data.cached || data.sources?.length > 0 || data.servers?.length > 0)) {
        const isStale = data.savedAt && (Math.floor(Date.now() / 1000) - Number(data.savedAt) > 1500);
        if (isStale) {
          console.warn(`[slugMapClient] Edge cache expired (>25m old) for ${anilistId} ep ${episode} — requiring fresh scrape`);
          return null;
        }

        const sanitized = sanitizeEdgePayload(data, false);
        if (sanitized) {
          const s0 = sanitized.servers?.[0];
          const s0IsAniHd = s0 ? isAniHdServerEntry(s0) : false;
          const hasWaves = (sanitized.servers || []).some(s => {
            const u = ((s?.videoUrl || '') + ' ' + (s?.embedUrl || '') + ' ' + (s?.referer || '')).toLowerCase();
            return u.includes('zokoanime') || u.includes('dramahot') || u.includes('drama1.cfd') || u.includes('megavid') || u.includes('savedly') || u.includes('echovideo') || u.includes('roburnt') || u.includes('dpopdrop') || u.includes('burntburst') || s?.family === 'waves';
          });
          if (!s0IsAniHd || hasWaves) {
            return sanitized;
          }
        }
      }
    }
  } catch {}

  // 2. Centralized Datacenter Edge Resolver (/resolve)
  // Cloudflare Worker executes the 6-step scrape via 10Gbps fiber and decrypts the stream
  try {
    const titleParam = animeTitle ? `?title=${encodeURIComponent(animeTitle)}` : '';
    const res = await fetchWithTimeout(
      `${SLUG_MAP_API}/resolve/${anilistId}/${episode}${titleParam}`,
      signal ? { signal } : {},
      4000 // Datacenter scraper finishes in ~1-1.5s
    );
    if (res.ok) {
      const data = await res.json();
      if (data && (data.sources?.length > 0 || data.servers?.length > 0) && !data.fallbackToClient) {
        const sanitized = sanitizeEdgePayload(data, true);
        if (sanitized) return sanitized;
      }
    }
  } catch {}

  return null;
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

  if (now - lastQoePostAt >= 25_000) {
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
      }).catch(() => {});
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
  } catch (_) {}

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
    }).catch(() => {});
  } catch {}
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
  } catch {}
}

// ─── Utility ──────────────────────────────────────────────────────────────────

function fetchWithTimeout(url, options = {}, ms = 3000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);

  if (options.signal) {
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
