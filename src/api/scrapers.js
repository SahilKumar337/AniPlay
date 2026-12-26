import { Capacitor, CapacitorHttp, registerPlugin } from '../utils/nativeHttp.js';
import { scrapeEmbedNative, solveCloudflareNative, getCookiesForUrlNative, fetchViaWebViewNative, extractEmbedIdsNative, unpackUniversalJS } from './embedScraper.js';
import { resolveMegaPlayStream } from '../utils/megaplayDecrypt.js';
import { resolveVidPlayStream, isVidPlayEmbed } from '../utils/vidplayDecrypt.js';
import {
  norm,
  cleanAnimeTitle,
  extractSeasonNumber,
  extractPartNumber,
  isMovieIndicator,
  isSpecialIndicator,
  diceSimilarity,
  tokenSimilarity,
  calculateMatchScore,
  generateCanonicalSlugs,
  generateSearchQueries,
  INDUSTRY_MAPPINGS,
  getVerifiedSlug,
  saveVerifiedSlug,
  getResolvedMappedSlug,
  fetchMalSyncCandidateSlugs,
  resolveAmbiguityWithAI,
  findExactNekoSlug,
  clearVerifiedSlug,
  VERIFIED_SLUGS_KEY
} from '../utils/slugMatcher.js';
import { getSlugMapping, reportSuccessfulPlay, evictLocalCache } from '../utils/slugMapClient.js';
import { recordAnimeEpisodeListDubs } from '../utils/animeStreamUtils.js';


const isCapacitorApp = typeof window !== 'undefined' && (
  Capacitor.isNativePlatform() ||
  (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) ||
  (!window.location?.port && window.location?.hostname === 'localhost')
);

const nativeCookieJar = new Map();

export async function syncNativeCookies(url) {
  try {
    const origin = new URL(url).origin;
    const cookies = await getCookiesForUrlNative(url);
    if (cookies) {
      nativeCookieJar.set(origin, cookies);
      console.log(`[CookieSync] Synced cookies for ${origin}:`, cookies.slice(0, 50));
    }
  } catch (e) {
    console.warn(`[CookieSync] Failed to sync cookies for ${url}:`, e.message);
  }
}

export let ANINEKO = 'https://anineko.es';
export let AW = 'https://aniwaves.tv';
export let ANIMETSU = ''; // DEAD: animetsu.net domain is parked/gone
export let ANIKOTO = 'https://anikoto.cz';


export function setDynamicDomains(newDomains) {
  if (!newDomains) return;
  if (newDomains.neko) {
    // anineko.to is retired/broken (database connection refused); always enforce working anineko.es
    ANINEKO = newDomains.neko.includes('anineko.to') ? 'https://anineko.es' : newDomains.neko;
  }
  if (newDomains.waves) AW = newDomains.waves;
  if (newDomains.animetsu) ANIMETSU = newDomains.animetsu;
  if (newDomains.anikoto) ANIKOTO = newDomains.anikoto;
  console.log('[Scrapers] Dynamic domains updated:', { ANINEKO, AW, ANIMETSU, ANIKOTO });
}

// ─── ID-Based Cross-Reference Mapping System ───
// Built from industry standard verified catalog + dynamic runtime store + persistent auto-learning
const STATIC_MAPPINGS = INDUSTRY_MAPPINGS;

let dynamicMappings = {};

export function setDynamicMappings(mappings) {
  if (mappings) {
    dynamicMappings = mappings;
    console.log('[Scrapers] Dynamic ID mappings loaded:', Object.keys(mappings).length);
  }
}

export { getVerifiedSlug, saveVerifiedSlug };

export function getMappedSlug(animeId, provider) {
  if (!animeId) return null;
  return getResolvedMappedSlug(animeId, provider, dynamicMappings);
}

export function getMappedId(animeId, provider) {
  if (!animeId) return null;
  const idStr = String(animeId);
  return dynamicMappings[idStr]?.[provider + 'Id'] || INDUSTRY_MAPPINGS[idStr]?.[provider + 'Id'] || null;
}


const UA = isCapacitorApp
  ? 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36'
  : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

const STREAM_PROXY = '';
const PROXY = '';

function formatProxyUrl(targetUrl, referer) {
  const isNative = typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.();
  if (isNative && (STREAM_PROXY.includes('localhost') || STREAM_PROXY.includes('127.0.0.1'))) {
    return targetUrl;
  }
  if (STREAM_PROXY) {
    const hasQuery = STREAM_PROXY.includes('?');
    if (hasQuery) {
      return `${STREAM_PROXY}&url=${encodeURIComponent(targetUrl)}&referer=${encodeURIComponent(referer)}`;
    }
    const endsWithSlash = STREAM_PROXY.endsWith('/');
    if (endsWithSlash) {
      return `${STREAM_PROXY}?url=${encodeURIComponent(targetUrl)}&referer=${encodeURIComponent(referer)}`;
    }
    if (STREAM_PROXY.endsWith('hls') || STREAM_PROXY.endsWith('segment')) {
      return `${STREAM_PROXY}?url=${encodeURIComponent(targetUrl)}&referer=${encodeURIComponent(referer)}`;
    }
    return `${STREAM_PROXY}/?url=${encodeURIComponent(targetUrl)}&referer=${encodeURIComponent(referer)}`;
  }
  if (!isNative) {
    const baseProxy = (typeof window !== 'undefined' && window.location) ? window.location.origin : '';
    return `${baseProxy}/api/stream/hls?url=${encodeURIComponent(targetUrl)}&referer=${encodeURIComponent(referer)}`;
  }
  return targetUrl;
}

function formatIframeProxyUrl(targetUrl, referer) {
  if (!PROXY) return targetUrl;
  const isNative = typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.();
  if (isNative && (PROXY.includes('localhost') || PROXY.includes('127.0.0.1'))) {
    return targetUrl;
  }
  return `${PROXY}/api/iframe-proxy?url=${encodeURIComponent(targetUrl)}&referer=${encodeURIComponent(referer)}`;
}

export function formatSubtitleProxyUrl(targetUrl, referer) {
  if (!targetUrl || typeof targetUrl !== 'string') return '';
  if (targetUrl.startsWith('data:') || targetUrl.startsWith('blob:') || targetUrl.startsWith('file:') || targetUrl.includes('_capacitor_file_')) {
    return targetUrl;
  }

  // Always unwrap if already proxy-wrapped
  if (targetUrl.includes('url=')) {
    try {
      const match = targetUrl.match(/[?&]url=([^&]+)/);
      if (match && match[1]) {
        targetUrl = decodeURIComponent(match[1]);
      }
    } catch (_) { }
  }

  const isNative = typeof window !== 'undefined' && (window.Capacitor?.isNativePlatform?.() || window.Capacitor?.getPlatform?.() === 'android');
  if (isNative) {
    return targetUrl;
  }

  const encUrl = encodeURIComponent(targetUrl);
  const encRef = encodeURIComponent(referer || '');

  if (STREAM_PROXY && !STREAM_PROXY.includes('localhost') && !STREAM_PROXY.includes('127.0.0.1')) {
    try {
      const urlObj = new URL(STREAM_PROXY);
      return `${urlObj.origin}/api/stream/subtitle?url=${encUrl}&referer=${encRef}`;
    } catch { }
  }

  return targetUrl;
}



const wavesSearchCache = new Map();
const nekoSearchCache = new Map();
const animetsuSearchCache = new Map();
const animetsuEpsCache = new Map(); // Cache episode list per anime ID to skip re-fetch

// Ã¢â€â‚¬Ã¢â€â‚¬ localStorage-backed persistent cache helpers Ã¢â€â‚¬Ã¢â€â‚¬
// Persist search results across app restarts (6-hour TTL)
const LS_CACHE_TTL = 6 * 60 * 60 * 1000; // 6 hours

function lsGet(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const { data, expires } = JSON.parse(raw);
    if (Date.now() > expires) { localStorage.removeItem(key); return null; }
    return data;
  } catch { return null; }
}

function lsSet(key, data) {
  try {
    localStorage.setItem(key, JSON.stringify({ data, expires: Date.now() + LS_CACHE_TTL }));
  } catch {
    // Quota exceeded — evict expired anisearch_ entries, then retry
    try {
      const now = Date.now();
      const searchKeys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('anisearch_')) searchKeys.push(k);
      }
      // Remove expired entries first
      let freed = 0;
      for (const k of searchKeys) {
        try {
          const raw = localStorage.getItem(k);
          if (raw) {
            const { expires } = JSON.parse(raw);
            if (!expires || now > expires) { localStorage.removeItem(k); freed++; }
          }
        } catch { localStorage.removeItem(k); freed++; }
      }
      // If nothing expired, evict oldest half
      if (freed === 0 && searchKeys.length > 4) {
        searchKeys.slice(0, Math.ceil(searchKeys.length / 2)).forEach(k => localStorage.removeItem(k));
      }
      localStorage.setItem(key, JSON.stringify({ data, expires: now + LS_CACHE_TTL }));
    } catch { /* Storage strictly blocked — memory cache still works */ }
  }
}

// Purge legacy v1 anisearch cache
if (typeof localStorage !== 'undefined') {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith('anisearch_') && !k.startsWith('anisearch_v2_')) {
        localStorage.removeItem(k);
      }
    }
  } catch { }
}

function lsSearchKey(scraper, title, animeId = null, targetMeta = null) {
  const normT = String(title || '').toLowerCase().replace(/\s+/g, '_').slice(0, 50);
  if (animeId) {
    const fmt = targetMeta?.format ? `_${String(targetMeta.format).toLowerCase().replace(/[^a-z0-9]/g, '')}` : '';
    return `anisearch_v3_${scraper}_${animeId}${fmt}_${normT}`;
  }
  return `anisearch_v2_${scraper}_${normT}`;
}

// ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ Helper Matching Functions ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬



function extractSeason(t) {
  const s = t.toLowerCase();
  let m;
  if ((m = s.match(/\bseason\s*(\d+)\b/))) return parseInt(m[1]);
  if ((m = s.match(/\b(\d+)(?:st|nd|rd|th)\s+season\b/))) return parseInt(m[1]);
  if ((m = s.match(/\bpart\s*(\d+)\b/))) return parseInt(m[1]);
  if ((m = s.match(/\bs(\d+)\b/))) return parseInt(m[1]);

  if (/\biv\b/.test(s)) return 4;
  if (/\biii\b/.test(s)) return 3;
  if (/\bii\b/.test(s)) return 2;

  // Match any trailing space followed by a number at the end of the clean title
  // e.g. "Oshi no Ko 2", "Oshi no Ko 2 (Dub)", "Oshi no Ko 2nd"
  const cleanTitle = s.replace(/\b(dub|sub|uncensored|uncut|tv|movie|ova|ona|special|recap|film|series|audio|multi)\b/g, '').trim();
  if ((m = cleanTitle.match(/\b(\d+)(?:nd|rd|th|st)?$/))) {
    return parseInt(m[1]);
  }

  return 1;
}

// Ã¢â€â‚¬Ã¢â€â‚¬ Cross-language trigram helpers (for English Ã¢â€ â€ Japanese-romaji bridging) Ã¢â€â‚¬Ã¢â€â‚¬

function getTrigrams(str) {
  const s = str.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (s.length < 3) return s.split('');
  const grams = [];
  for (let i = 0; i < s.length - 2; i++) grams.push(s.slice(i, i + 3));
  return grams;
}

function trigramSimilarity(a, b) {
  const t1 = getTrigrams(a);
  const t2 = getTrigrams(b);
  if (!t1.length || !t2.length) return 0;
  const s1 = new Set(t1);
  let overlap = 0;
  for (const g of t2) { if (s1.has(g)) overlap++; }
  return (2 * overlap) / (t1.length + t2.length);
}

/**
 * Cross-language title score: handles English Ã¢â€ â€ Japanese-romanized mismatch.
 * When word-level matching fails because the site uses a different naming system
 * (e.g. "Komi Can't Communicate" vs "Komi-san wa, Comyushou desu."),
 * use first-word-prefix + season matching as the signal.
 *
 * Full-title trigram similarity CANNOT be used here because cross-language pairs
 * share almost no character trigrams ("communicate" vs "comyushou" = ~0% overlap).
 * Instead, anime titles in different languages almost always share the same character
 * name at the start (e.g. "Komi" in both "Komi Can't Communicate" and "Komi-san wa...").
 *
 * Requirements to activate the fallback:
 *  1. Same season number must match.
 *  2. First significant word must share at least its first 3 characters (character name anchor).
 *  3. Neither title may have a "movie/film" marker if the other doesn't.
 *
 * Returns 0.55 — above the 0.35 cross-lang acceptance floor but safely below the
 * 0.75 same-language threshold, so it never beats a proper word-intersection match.
 */
function crossLangScore(resultTitle, queryTitle) {
  const rn = norm(resultTitle);
  const qn = norm(queryTitle);

  // Season must match before we even attempt cross-lang scoring
  if (extractSeason(rn) !== extractSeason(qn)) return 0;

  // Movie/TV consistency Ã¢â‚¬â€ don't cross-match movies with series
  const resultIsMovie = /\b(movie|film)\b/i.test(rn);
  const queryIsMovie = /\b(movie|film)\b/i.test(qn);
  if (resultIsMovie !== queryIsMovie) return 0;

  // The first meaningful word must be shared Ã¢â‚¬â€ anchors the character/show name
  // e.g. both "Komi Can't Communicate" and "Komi-san wa, Comyushou desu." start with "komi"
  const firstWord = s => s.replace(/^\s*(the|a|an)\s+/i, '').split(/\s+/)[0] || '';
  const rFirst = firstWord(rn);
  const qFirst = firstWord(qn);
  if (rFirst.length < 2 || qFirst.length < 2) return 0;

  // First words must share at least their first 3 characters (same character name prefix)
  const prefixLen = Math.min(rFirst.length, qFirst.length, 4);
  if (rFirst.slice(0, prefixLen) !== qFirst.slice(0, prefixLen)) return 0;

  // Also verify the first words themselves are reasonably similar (both romaji/english
  // for the same character name are usually identical or very close: "komi" = "komi")
  // Use trigrams on just the first words as a secondary quality gate
  const firstWordSim = trigramSimilarity(rFirst, qFirst);
  // Threshold raised to 0.70 (was 0.50) to prevent false positives where unrelated anime
  // share a common 3-char prefix (e.g. "Another" vs "Attack on Titan" both starting with "a").
  if (firstWordSim < 0.70) return 0;

  // Additional guard: first words must be >= 4 chars long. Short first words like "a",
  // "on", "the" pass the prefix check trivially but carry no semantic signal.
  if (rFirst.length < 4 || qFirst.length < 4) return 0;

  // All checks passed - this is a plausible cross-language match.
  // Return a fixed 0.55 confidence: above the 0.35 acceptance floor but safely below
  // the 0.88 same-language threshold so it never beats a proper word-intersection match.
  return 0.55;
}

function titleScore(resultTitle, queryTitle, isMovie = false) {
  if (/[\u3000-\u9fff\uff00-\uffef]/.test(queryTitle)) return 0.7;

  const rn = norm(resultTitle);
  const qn = norm(queryTitle);

  const rSeason = extractSeason(rn);
  const qSeason = extractSeason(qn);
  if (rSeason !== qSeason) return 0;

  // Gate spin-offs, summaries, recaps, previews, side-stories (Strict two-way gate)
  const recapKeywords = /\b(recap|summary|preview|side\s*story|special|specials|ova|ona)\b/i;
  const resultHasRecap = recapKeywords.test(resultTitle) || recapKeywords.test(rn);
  const queryHasRecap = recapKeywords.test(queryTitle) || recapKeywords.test(qn);
  if (resultHasRecap !== queryHasRecap) return 0;

  // Gate mini-episodes, shorts, chibi, spinoffs, and break time specials (Strict two-way gate)
  const miniKeywords = /\b(mini|short|shorts|chibi|break\s*time|breaktime|petit|petite|spin\s*off|spinoff)\b/i;
  const resultHasMini = miniKeywords.test(resultTitle) || miniKeywords.test(rn);
  const queryHasMini = miniKeywords.test(queryTitle) || miniKeywords.test(qn);
  if (resultHasMini !== queryHasMini) return 0;

  // Check if result or query title mentions "movie" or "film"
  const resultHasMovie = /\b(movie|film)\b/i.test(resultTitle) || /\b(movie|film)\b/i.test(rn);

  // If query is a TV show (isMovie = false) but result title mentions Movie -> Reject
  if (!isMovie && resultHasMovie && !/\b(movie|film)\b/i.test(queryTitle)) {
    return 0;
  }

  // If query is a Movie (isMovie = true) but result mentions TV, episodes, or season -> Reject
  if (isMovie && /\b(tv|series|season|episodes|ep)\b/i.test(resultTitle) && !resultHasMovie) {
    return 0;
  }

  const GENERIC_WORDS = new Set([
    'the', 'and', 'of', 'in', 'a', 'an', 'to', 'is', 'it', 'on', 'for',
    'no', 'wa', 'ga', 'wo', 'ni', 'de', 'mo', 'to', 'ya', 'ka',
    'girl', 'boy', 'guy', 'man', 'woman', 'people', 'person',
    'anime', 'manga', 'tv', 'sub', 'dub', 'ova', 'ona', 'movie', 'film',
  ]);

  const strip = t =>
    t
      .replace(/[''ÃŠÂ¼Ã‚Â´`']/g, '')     // remove all forms of apostrophes first: journey's Ã¢â€ â€™ journeys
      .replace(/\b(season|part|s)\s*\d+\b/gi, '')
      .replace(/\b\d+(st|nd|rd|th)\s+season\b/gi, '')
      .replace(/\b(season|part|arc|s)\s*\d+\b/gi, '')
      .replace(/\b(sub|dub|uncensored|uncut|tv|movie|ova|ona|special|specials|multi|audio|recap|summary|preview|side\s*story|mini|short|shorts|chibi|break\s*time|breaktime|petit|petite|spin\s*off|spinoff|arc)\b/gi, '')
      .trim();

  const qWords = strip(qn).split(/\s+/).filter(w => w.length > 1);
  const rWords = strip(rn).split(/\s+/).filter(w => w.length > 1);

  if (!qWords.length || !rWords.length) return 0;

  const intersection = qWords.filter(w =>
    rWords.includes(w) || rWords.some(rw => trigramSimilarity(w, rw) >= 0.7)
  );

  // Ã¢â€â‚¬Ã¢â€â‚¬ Cross-language fallback Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  // When word-intersection is zero, the two titles may be the same anime but in
  // different naming systems (English vs Japanese-romanized). Use trigram similarity
  // as a soft bridge. This is capped at 0.75 so it never beats a true word-match.
  if (intersection.length === 0) {
    return crossLangScore(resultTitle, queryTitle);
  }
  // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

  const score = (2 * intersection.length) / (qWords.length + rWords.length);

  // Hard-block FORWARD: if result has ANY significant extra word not in the query title,
  // it's a different show (spin-off, sequel subtitle, etc.) Ã¢â‚¬â€ return 0.
  // Standalone numbers (years like 2011, counts) are excluded.
  const extraWords = rWords.filter(w => !qWords.includes(w));
  const nonMetaExtra = extraWords.filter(w => {
    if (GENERIC_WORDS.has(w)) return false;
    if (/^(season|part|episode|ep|tv|movie|ova|ona|special|specials|dub|sub|uncensored|uncut|multi|audio)$/i.test(w)) return false;
    if (/^\d+$/.test(w)) return false;

    // Fuzzy matching for spelling variants / typos (e.g. comyushou vs komyushou)
    const isFuzzyMatch = qWords.some(qw => trigramSimilarity(w, qw) >= 0.7);
    if (isFuzzyMatch) return false;

    return true;
  });
  if (nonMetaExtra.length > 0) return 0;

  // Hard-block REVERSE: if the query has significant unique words (5+ chars, non-generic)
  // that are completely absent from the result, it's a different (shorter-named) show.
  // e.g. query="...Nanoha EXCEEDS Gun BlazeVengeance" vs result="...Nanoha" Ã¢â‚¬â€ block it.
  const uniqueQueryWords = qWords.filter(w =>
    w.length >= 5
    && !GENERIC_WORDS.has(w)
    && !/^(season|part|episode|ep|tv|movie|ova|ona|special|specials|dub|sub|uncensored|uncut|multi|audio)$/i.test(w)
    && !/^\d+$/.test(w)
  );
  if (uniqueQueryWords.length > 0) {
    const missingFromResult = uniqueQueryWords.filter(w => !rWords.includes(w));
    // If ANY unique discriminating word from the query is absent from the result Ã¢â€ â€™ hard block
    if (missingFromResult.length > 0) {
      // Fuzzy matching for missing words as well
      const missingNonFuzzy = missingFromResult.filter(qw =>
        !rWords.some(rw => trigramSimilarity(qw, rw) >= 0.7)
      );
      if (missingNonFuzzy.length > 0) return 0;
    }
  }

  return score;
}

function getLongestWord(title) {
  const cleaned = title.replace(/\b(?:season|part|s|ep|episode|recap|ova|ona|movie)\b/gi, '');
  const words = cleaned.split(/[^a-zA-Z0-9]/).filter(w => w.length > 2);
  if (!words.length) return title;
  return words.reduce((a, b) => a.length > b.length ? a : b);
}

// ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ Helper matching and validation ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬

function isCloudflareChallenge(text) {
  if (!text || typeof text !== 'string') return false;
  // If page is a full valid HTML document with article/player/content, it is not a block page
  if (text.includes('data-player') || text.includes('serversel') || text.includes('bx-lst aa-tbs') || text.includes('jwplayer')) {
    return false;
  }
  const lower = text.toLowerCase();
  const isCfBlock = (
    lower.includes('<title>just a moment...</title>') ||
    lower.includes('cf-browser-verification') ||
    lower.includes('cf-challenge') ||
    (lower.includes('ray id:') && lower.includes('attention required!')) ||
    (lower.includes('cloudflare') && (lower.includes('cf-turnstile') || lower.includes('cf-cookie-error') || lower.includes('checking your browser')))
  );
  const isDdosGuard = lower.includes('ddos-guard') && (
    lower.includes('ddos-guard.net') ||
    lower.includes('checking your browser')
  );
  return isCfBlock || isDdosGuard;
}

function isDatabaseOutage(text) {
  if (!text || typeof text !== 'string') return false;
  const lower = text.toLowerCase();
  return (
    lower.includes('sqlstate') ||
    lower.includes('connection refused') ||
    lower.includes('phalcon\\db') ||
    lower.includes('pdo->__construct') ||
    lower.includes('database error') ||
    lower.includes('mysql connection failed')
  );
}

// ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ Generic Fetch Helper with Headers ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬

const clientFetchInFlight = new Map();
const clientFetchCache = new Map();
const CLIENT_FETCH_CACHE_TTL = 30 * 1000; // 30s cache for scraper responses
const MAX_CLIENT_FETCH_CACHE = 120;

async function doClientFetch(url, opts = {}) {
  if (isCapacitorApp) {
    const useWebView = opts.useWebView;
    if (useWebView) {
      console.log(`[clientFetch] Executing fetch via WebView for: ${url}`);
      try {
        const origin = new URL(url).origin;
        const html = await fetchViaWebViewNative(url, opts.referer, origin);
        if (html && !isCloudflareChallenge(html)) {
          return html;
        }
        console.warn(`[clientFetch] WebView fetch failed or hit Cloudflare for: ${url}`);
      } catch (e) {
        console.error(`[clientFetch] WebView fetch error for ${url}:`, e.message);
      }
    }

    try {
      const urlObj = new URL(url);
      const origin = urlObj.origin;
      const cachedCookies = nativeCookieJar.get(origin);

      const reqHeaders = {
        'User-Agent': UA,
        ...(opts.referer ? { 'Referer': opts.referer } : {}),
        ...(opts.headers || {}),
      };

      if (cachedCookies) {
        reqHeaders['Cookie'] = cachedCookies;
        console.log(`[CookieInject] Injected cookies for ${origin}:`, cachedCookies.slice(0, 45));
      }

      let currentUrl = url;
      let response = null;
      for (let redirectCount = 0; redirectCount < 4; redirectCount++) {
        response = await CapacitorHttp.request({
          url: currentUrl,
          method: opts.method || 'GET',
          headers: reqHeaders,
          ...(opts.body !== undefined ? { data: opts.body } : {}),
          connectTimeout: opts.timeout || 15000,
          readTimeout: opts.timeout || 15000
        });
        if (response.status === 301 || response.status === 302 || response.status === 307 || response.status === 308) {
          const loc = response.headers?.Location || response.headers?.location;
          if (loc) {
            try {
              currentUrl = new URL(loc, currentUrl).toString();
              continue;
            } catch (_) { }
          }
        }
        break;
      }

      const text = typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
      if (response.status >= 300) {
        throw new Error(`HTTP ${response.status}`);
      }

      if (isCloudflareChallenge(text)) {
        throw new Error('Cloudflare challenge detected');
      }
      if (isDatabaseOutage(text)) {
        throw new Error('Upstream provider database outage (SQLSTATE / Connection refused)');
      }
      return text;
    } catch (e) {
      console.error(`[CapacitorHttp] Direct Request failed for ${url}:`, e.message);
      throw e;
    }
  }

  // If running in browser/web environment (non-native), proxy through the backend proxy to bypass CORS!
  if (typeof window !== 'undefined' && !isCapacitorApp) {
    try {
      const baseProxy = PROXY ? PROXY.replace(/\/+$/, '') : '';
      const proxyUrl = `${baseProxy}/api/scrape?url=${encodeURIComponent(url)}&referer=${encodeURIComponent(opts.referer || new URL(url).origin)}`;
      console.log(`[WebProxy] Scraping via backend proxy: ${url}`);
      const res = await fetch(proxyUrl, {
        signal: AbortSignal.timeout(opts.timeout || 60000),
        headers: opts.headers
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} from proxy`);

      const pText = await res.text();
      if (isCloudflareChallenge(pText)) throw new Error('Cloudflare block from proxy');
      if (isDatabaseOutage(pText)) throw new Error('Upstream provider database outage (SQLSTATE / Connection refused)');
      return pText;
    } catch (e) {
      console.warn(`[WebProxy] Fetch failed for ${url} via proxy:`, e.message);
    }
  }

  // Fallback direct request
  const headers = {
    'User-Agent': UA,
    ...(opts.referer ? { 'Referer': opts.referer } : {}),
    ...opts.headers
  };
  const res = await fetch(url, {
    method: opts.method || 'GET',
    ...(opts.body ? { body: opts.body } : {}),
    signal: AbortSignal.timeout(opts.timeout || 60000),
    headers
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const fText = await res.text();
  if (isCloudflareChallenge(fText)) throw new Error('Cloudflare challenge detected');
  if (isDatabaseOutage(fText)) throw new Error('Upstream provider database outage (SQLSTATE / Connection refused)');
  return fText;
}

export async function clientFetch(url, opts = {}) {
  const isGet = !opts.method || opts.method.toUpperCase() === 'GET';
  const shouldCache = isGet && !opts.noCache;
  const cacheKey = `${url}__${opts.referer || ''}__${opts.useWebView ? 'wv' : 'direct'}`;

  if (shouldCache) {
    const cached = clientFetchCache.get(cacheKey);
    if (cached && (Date.now() - cached.ts) < CLIENT_FETCH_CACHE_TTL) {
      return cached.data;
    }
    if (clientFetchInFlight.has(cacheKey)) {
      return await clientFetchInFlight.get(cacheKey);
    }
  }

  const fetchPromise = doClientFetch(url, opts).then(data => {
    if (shouldCache && data) {
      if (clientFetchCache.size >= MAX_CLIENT_FETCH_CACHE) {
        const oldest = clientFetchCache.keys().next().value;
        clientFetchCache.delete(oldest);
      }
      clientFetchCache.set(cacheKey, { data, ts: Date.now() });
    }
    return data;
  }).finally(() => {
    clientFetchInFlight.delete(cacheKey);
  });

  if (shouldCache) {
    clientFetchInFlight.set(cacheKey, fetchPromise);
  }

  return await fetchPromise;
}

async function awSearch(title, isMovie = false, targetMeta = null) {
  // 1. Primary queries: exact title and clean title (MUST NOT strip season or part numbers!)
  const fullTitle = title.trim();
  const cleanTitle = cleanAnimeTitle(title);

  // Auxiliary shortened strategies ONLY as secondary fallback if full title yields no hits
  const engWords = cleanTitle.split(/[^a-zA-Z0-9]/).filter(w =>
    w.length > 3 && !/^(the|and|with|from|that|this|into|over|under|behind|you)$/i.test(w)
  );
  const longestWord = engWords.length ? engWords.reduce((a, b) => a.length >= b.length ? a : b) : null;
  const firstTwo = cleanTitle.split(' ').slice(0, 2).join(' ');
  const firstThree = cleanTitle.split(' ').slice(0, 3).join(' ');

  // Helper: fetch and parse one search keyword
  async function tryKeyword(keyword) {
    if (!keyword || keyword.length < 2) return [];
    try {
      const rawText = await clientFetch(`${AW}/ajax/anime/search?keyword=${encodeURIComponent(keyword)}`, {
        headers: { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, */*' },
        referer: AW,
        timeout: 5000,
      });
      const parsed = JSON.parse(rawText);
      if (parsed.status === 404 || !parsed.result?.html) return [];
      const html = parsed.result.html;
      const itemRe = /href="\/watch\/([\w%-]+-(\d+))"[\s\S]*?class="name d-title"(?:\s+data-jp="([^"]*)")?[^>]*>([^<]+)<\/div>/g;
      let m;
      const localResults = [];
      while ((m = itemRe.exec(html)) !== null) {
        const slug = m[1];
        const animeId = m[2];
        const animeJp = m[3] ? m[3].trim() : '';
        const animeTitle = (m[4] || m[3] || '').trim();
        localResults.push({ slug, animeId, animeTitle, animeJp });
      }
      if (localResults.length === 0) {
        const slugRe = /href="\/watch\/([\w-]+-(\d+))"/g;
        while ((m = slugRe.exec(html)) !== null) {
          localResults.push({ slug: m[1], animeId: m[2], animeTitle: m[1].replace(/-\d+$/, '').replace(/-/g, ' '), animeJp: '' });
        }
      }
      return localResults;
    } catch (_) {
      return [];
    }
  }

  // Scoring function: evaluate candidates against target title
  function scoreCandidates(cands) {
    let best = null, maxScore = 0;
    for (const r of cands) {
      if (norm(r.animeTitle) === norm(title) || (r.animeJp && norm(r.animeJp) === norm(title))) {
        const exactScore = calculateMatchScore({ title: r.animeTitle, jp: r.animeJp, slug: r.slug }, title, isMovie, targetMeta);
        if (exactScore > 0) return { best: r, score: 1.0 };
      }

      let score = calculateMatchScore({ title: r.animeTitle, jp: r.animeJp, slug: r.slug }, title, isMovie, targetMeta);
      if (r.animeJp) {
        score = Math.max(score, calculateMatchScore({ title: r.animeJp, slug: r.slug }, title, isMovie, targetMeta));
      }
      const slugText = r.slug.replace(/-\d+$/, '').replace(/-/g, ' ');
      score = Math.max(score, calculateMatchScore({ title: slugText, slug: r.slug }, title, isMovie, targetMeta));
      if (score > maxScore) { maxScore = score; best = r; }
    }
    return { best, score: maxScore };
  }

  // PASS 1: Try exact full title & clean title first!
  const primaryKeywords = [fullTitle, cleanTitle].filter((s, i, a) => s && a.indexOf(s) === i);
  const pass1Results = await Promise.all(primaryKeywords.map(kw => tryKeyword(kw)));
  const combinedPass1 = pass1Results.flat();

  if (combinedPass1.length > 0) {
    const { best: pBest, score: pScore } = scoreCandidates(combinedPass1);
    if (pBest && pScore >= 0.85) {
      return pBest;
    }
  }

  // PASS 2: If full title had no confident match, try secondary expansion keywords
  const secondaryKeywords = [firstThree, firstTwo, longestWord].filter(Boolean).filter((s, i, a) => a.indexOf(s) === i && !primaryKeywords.includes(s));
  const pass2Results = await Promise.all(secondaryKeywords.map(kw => tryKeyword(kw)));
  const allResults = [...combinedPass1, ...pass2Results.flat()];

  if (allResults.length === 0) throw new Error(`Anime "${title}" not found on AniWaves`);

  let { best, score: maxScore } = scoreCandidates(allResults);

  // AI Ambiguity Resolution (Gemini Nano on-device + Micro-Vector AI fallback)
  if (allResults.length > 1 && maxScore < 0.85) {
    try {
      const candidates = allResults.map(r => ({ slug: r.slug, title: r.animeTitle, jp: r.animeJp }));
      const aiMatch = await resolveAmbiguityWithAI({ title, isMovie }, candidates);
      if (aiMatch && aiMatch.slug && aiMatch.confidence >= 0.80) {
        const found = allResults.find(r => r.slug === aiMatch.slug);
        if (found) {
          const directScore = calculateMatchScore({ title: found.animeTitle, jp: found.animeJp, slug: found.slug }, title, isMovie, targetMeta);
          if (directScore >= 0.70) {
            best = found;
            maxScore = Math.max(maxScore, directScore, aiMatch.confidence);
            console.log(`[AniWaves] AI Ambiguity Resolution HIT (${aiMatch.source}):`, best.slug);
          }
        }
      }
    } catch (aiErr) {
      console.warn('[AniWaves] AI disambiguation error:', aiErr.message);
    }
  }

  // Strict confidence threshold — must match the full anime name with high confidence
  // Raised from 0.80 → 0.85 to prevent accepting wrong-anime near-misses.
  if (!best || maxScore < 0.85) {
    throw new Error(`No confident match on AniWaves for "${title}" (best score: ${maxScore.toFixed(2)})`);
  }
  return best;
}

// Persistent cache for Waves server lists: animeId/episode -> { servers, expires }
// TTL = 4 minutes — matches EchoVideo signed CDN token validity (expires in 2-5 min)
const WAVES_CACHE_TTL_MS = 4 * 60 * 1000;

function getWavesServersCache(animeId, episode) {
  try {
    const key = `waves_servers_v21_${animeId}_${episode}`;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const { data, expires } = JSON.parse(raw);
    if (Date.now() > expires) { localStorage.removeItem(key); return null; }
    console.log(`[AniWaves] Cache HIT for servers ep${episode} — instant play`);
    return data;
  } catch { return null; }
}

function setWavesServersCache(animeId, episode, data) {
  try {
    const key = `waves_servers_v21_${animeId}_${episode}`;
    localStorage.setItem(key, JSON.stringify({ data, expires: Date.now() + WAVES_CACHE_TTL_MS }));
  } catch { }
}

function getWavesEmbedCache(linkId) {
  try {
    const key = `waves_embed_${linkId}`;
    const raw = localStorage.getItem(key) || sessionStorage.getItem(key);
    if (!raw) return null;
    const { url, expires } = JSON.parse(raw);
    if (Date.now() > expires) {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
      return null;
    }
    return url;
  } catch { return null; }
}

function setWavesEmbedCache(linkId, url) {
  try {
    const key = `waves_embed_${linkId}`;
    localStorage.setItem(key, JSON.stringify({ url, expires: Date.now() + WAVES_CACHE_TTL_MS }));
  } catch { }
}

// Fetch episode list for an anime and map episode number → internal episode ID
// AniWaves (aniwatch-based) uses internal episode IDs in its server API, not episode numbers.
// Per-episode IDs are persisted in localStorage with a 24h TTL — survives app restarts.
const WAVES_EPID_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
async function awGetEpisodeId(animeId, episodeNumber, slug) {
  const cacheKey = `waves_epid_${animeId}_${episodeNumber}`;
  try {
    const raw = localStorage.getItem(cacheKey);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed.id && Date.now() < parsed.expires) return parsed.id;
        localStorage.removeItem(cacheKey);
      } catch {
        // Legacy plain-string value (pre-migration) — still valid
        return raw;
      }
    }
  } catch { }

  const referer = slug ? `${AW}/watch/${slug}` : AW;
  const text = await clientFetch(`${AW}/ajax/anime/episode-list?id=${animeId}`, {
    headers: { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, */*', 'Referer': referer },
    timeout: 4000,
  });
  // AniWaves episode list returns empty body for some IDs (CDN quirk).
  // In this case, we fall back to episode number directly (awGetServers uses eps= param anyway).
  if (!text || text.trim().length === 0) throw new Error('Empty episode list response');
  const parsed = JSON.parse(text);
  if (!parsed.status || !parsed.result) throw new Error('No episode list');

  const html = parsed.result;
  let foundId = null;

  // 1. Direct O(1) Boyer-Moore needle search for requested episode
  const epNeedle = `data-number="${episodeNumber}"`;
  const idx = html.indexOf(epNeedle);
  if (idx !== -1) {
    const start = Math.max(0, idx - 150);
    const snippet = html.slice(start, idx + 250);
    const idMatch = snippet.match(/data-id="([^"]+)"/);
    if (idMatch) foundId = idMatch[1];
  }

  // 2. Fallback: targeted regex scan with immediate break upon match
  if (!foundId) {
    const epRe = /data-id="([^"]+)"[^>]*data-number="(\d+)"|data-number="(\d+)"[^>]*data-id="([^"]+)"/g;
    let m;
    while ((m = epRe.exec(html)) !== null) {
      const id = m[1] || m[4];
      const num = parseInt(m[2] || m[3], 10);
      if (num === episodeNumber && id) {
        foundId = id;
        break;
      }
    }
  }

  if (!foundId) throw new Error(`Episode ${episodeNumber} ID not found in list`);
  try {
    localStorage.setItem(cacheKey, JSON.stringify({ id: foundId, expires: Date.now() + WAVES_EPID_CACHE_TTL_MS }));
  } catch { }
  return foundId;
}

async function awGetServers(animeId, episode, slug) {
  const referer = slug ? `${AW}/watch/${slug}` : AW;

  // AniWaves natively takes the episode number in the eps parameter
  const epsParam = episode;

  // Try both endpoint patterns — aniwaves.tv has changed endpoints multiple times
  const urlVariants = [
    `${AW}/ajax/server/list?servers=${animeId}&eps=${epsParam}`,
    `${AW}/ajax/episode/servers?episodeId=${epsParam}&animeId=${animeId}`,
    `${AW}/ajax/episode/list/${animeId}?ep=${epsParam}`,
  ];

  let parsed = null;
  let lastErr = null;

  for (const url of urlVariants) {
    try {
      const text = await clientFetch(url, {
        headers: { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, */*', 'Referer': referer },
        timeout: 6000,
      });
      if (!text || text.trim()[0] === '<') continue;
      const p = JSON.parse(text);
      // Accept 200 or truthy status with a result
      if ((p.status === 200 || p.status === true || p.ok) && p.result) {
        parsed = p;
        break;
      }
      // Some endpoints return result without status
      if (!p.status && p.result) {
        parsed = p;
        break;
      }
    } catch (e) {
      lastErr = e;
    }
  }

  if (!parsed?.result) {
    throw new Error(`No servers for ep ${episode}${lastErr ? ': ' + lastErr.message : ''}`);
  }

  const html = parsed.result;
  const servers = [];

  // Robust parsing: split by the start of each type block to avoid fragile regex div nesting issues
  const sections = html.split(/<div\s+class="type"/i);
  for (const section of sections) {
    const typeMatch = section.match(/data-type="(sub|dub)"/i);
    if (!typeMatch) continue;
    const type = typeMatch[1].toLowerCase();

    const liRe = /<li[^>]+data-link-id="([^"]+)"[^>]*>([\s\S]+?)<\/li>/g;
    let liMatch;
    while ((liMatch = liRe.exec(section)) !== null) {
      const name = liMatch[2].replace(/<[^>]+>/g, '').trim();
      servers.push({ type, linkId: liMatch[1], serverName: name });
    }
  }

  // Also try alternative HTML structure where servers are in data-id attributes
  if (servers.length === 0) {
    const altRe = /data-id="([^"]+)"[^>]*data-type="(sub|dub)"[^>]*>([^<]+)</gi;
    let altMatch;
    while ((altMatch = altRe.exec(html)) !== null) {
      servers.push({ type: altMatch[2].toLowerCase(), linkId: altMatch[1], serverName: altMatch[3].trim() });
    }
  }

  return servers;
}

async function awGetEmbedUrl(linkId, watchPageSlug) {
  // Check embed cache first — same linkId always resolves to same URL within session
  const cached = getWavesEmbedCache(linkId);
  if (cached) {
    console.log(`[AniWaves] Embed cache HIT for linkId ${linkId}`);
    return cached;
  }

  const url = `${AW}/ajax/sources?id=${encodeURIComponent(linkId)}&asi=0&autoPlay=0`;
  const text = await clientFetch(url, {
    headers: { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, */*', 'Referer': `${AW}/watch/${watchPageSlug}` },
    timeout: 4000,
  });
  const parsed = JSON.parse(text);
  if (parsed.status !== 200 || !parsed.result?.url) throw new Error(`No embed URL`);
  setWavesEmbedCache(linkId, parsed.result.url);
  return parsed.result.url;
}

/**
 * Direct HLS extractor for AniWaves EchoVideo embeds (play.echovideo.ru / embed-1/...)
 * EchoVideo provides a /getSources API that returns the raw .m3u8 CDN stream URL.
 *
 * Root cause of Waves server failure: EchoVideo changed their API endpoint path and
 * now requires the token from the embed page. We try multiple endpoint variants and
 * fall back to parsing the embed page HTML for inline sources.
 */
export async function extractWavesDirectStream(embedUrl) {
  if (!embedUrl) return null;
  try {
    const urlObj = new URL(embedUrl);
    const pathParts = urlObj.pathname.split('/').filter(Boolean);

    // Extract ID from various embed URL patterns:
    // /embed-1/<id>, /embed/<id>, /e/<id>, /<id>
    const embedMatch = embedUrl.match(/\/(?:embed-?\d*|e)\/([a-zA-Z0-9_-]+)/);
    const id = embedMatch?.[1] || pathParts[pathParts.length - 1];

    if (!id) return null;

    // Build base path for getSources (remove last path segment = the ID)
    const basePath = urlObj.pathname.replace(/\/[^\/]+$/, '');

    // Try multiple known API endpoint patterns used by EchoVideo/vhscdn/roburnt
    const apiVariants = [
      `${urlObj.origin}${basePath}/getSources?id=${encodeURIComponent(id)}`,
      `${urlObj.origin}/getSources?id=${encodeURIComponent(id)}`,
      `${urlObj.origin}${basePath}/source?id=${encodeURIComponent(id)}`,
      `${urlObj.origin}/source?id=${encodeURIComponent(id)}`,
      `${urlObj.origin}/api/sources/${encodeURIComponent(id)}`,
    ];

    // Also try with query params from embed URL (some instances pass token in URL)
    const urlToken = urlObj.searchParams.get('token') || urlObj.searchParams.get('t') || urlObj.searchParams.get('key');
    if (urlToken) {
      apiVariants.unshift(
        `${urlObj.origin}${basePath}/getSources?id=${encodeURIComponent(id)}&token=${encodeURIComponent(urlToken)}`
      );
    }

    const parseSourcesResponse = (data) => {
      let streamUrl = null;
      let isHlsStream = false;
      const extractedQualities = [];

      if (typeof data?.sources === 'string') {
        streamUrl = data.sources;
        isHlsStream = streamUrl.includes('.m3u8');
      } else if (Array.isArray(data?.sources) && data.sources.length > 0) {
        for (const src of data.sources) {
          const u = typeof src === 'string' ? src : (src?.file || src?.src || src?.url || src?.hls);
          const label = src?.label || src?.quality || '';
          if (u) {
            extractedQualities.push({ id: extractedQualities.length, label: String(label || `Q${extractedQualities.length + 1}`), name: String(label), url: u });
          }
        }
        // Pick highest quality: prefer 1080p > 720p > 480p > first
        const pref = ['1080p', '1080', '720p', '720', '480p', '480'];
        const best = extractedQualities.find(q => pref.some(p => String(q.label).includes(p))) || extractedQualities[0];
        const first = data.sources[0];
        streamUrl = best?.url || (typeof first === 'string' ? first : (first?.file || first?.src || first?.url));
        isHlsStream = streamUrl ? streamUrl.includes('.m3u8') : false;
      } else if (data?.sources && typeof data.sources === 'object') {
        const qualityKeys = ['1080p', '1080', 'HD', 'HQ', '720p', '720', '480p', '480', 'SD', '360p'];
        for (const k of Object.keys(data.sources)) {
          const val = data.sources[k];
          const qUrl = Array.isArray(val) ? val[0] : (typeof val === 'string' ? val : (val?.file || val?.url));
          if (qUrl) extractedQualities.push({ id: extractedQualities.length, label: k.toUpperCase(), name: k.toUpperCase(), url: qUrl });
        }
        const bestKey = qualityKeys.find(k => data.sources[k]) || Object.keys(data.sources)[0];
        const bestVal = data.sources[bestKey];
        if (bestVal) streamUrl = Array.isArray(bestVal) ? bestVal[0] : (typeof bestVal === 'string' ? bestVal : (bestVal?.file || bestVal?.url));
        isHlsStream = streamUrl ? streamUrl.includes('.m3u8') : false;
      }
      // Also check top-level 'link', 'url', 'hls', 'file', 'stream'
      if (!streamUrl) {
        for (const k of ['link', 'url', 'hls', 'file', 'stream', 'src', 'videoUrl', 'video_url', 'm3u8']) {
          if (data?.[k] && typeof data[k] === 'string') { streamUrl = data[k]; break; }
        }
        if (streamUrl) isHlsStream = streamUrl.includes('.m3u8');
      }

      const extractedSubs = (Array.isArray(data?.tracks) ? data.tracks : (Array.isArray(data?.subtitles) ? data.subtitles : []))
        .filter((t) => {
          const fileLow = String(t.file || t.src || t.url || '').toLowerCase();
          const lblLow = String(t.label || '').toLowerCase();
          if (fileLow.includes('thumbnails') || lblLow.includes('thumbnail') || lblLow.includes('sprite') || String(t.kind || '').toLowerCase() === 'thumbnails') {
            return false;
          }
          return t.kind === 'captions' || t.kind === 'subtitles' || Boolean(t.label);
        })
        .map((t, idx) => ({
          id: idx,
          label: t.label || 'English',
          file: t.file || t.src || t.url || '',
          default: idx === 0
        }));

      return { streamUrl, isHlsStream, extractedQualities, extractedSubs };
    };

    // Try each API variant — exact basePath first (<400ms direct response)
    for (const apiUrl of apiVariants) {
      try {
        console.log(`[AniWaves] Trying getSources API: ${apiUrl}`);
        const resText = await clientFetch(apiUrl, {
          headers: {
            'Referer': embedUrl,
            'X-Requested-With': 'XMLHttpRequest',
            'Accept': 'application/json, */*'
          },
          timeout: 3500
        });

        if (!resText || resText.trim()[0] === '<') continue; // Got HTML error page, skip

        const data = typeof resText === 'string' ? JSON.parse(resText) : resText;
        const { streamUrl, isHlsStream, extractedQualities, extractedSubs } = parseSourcesResponse(data);

        if (streamUrl) {
          console.log(`[AniWaves] ✅ getSources hit at ${apiUrl.slice(0, 70)}: ${streamUrl.slice(0, 60)}... (isHLS: ${isHlsStream})`);
          return { videoUrl: streamUrl, isHLS: isHlsStream, referer: 'https://play.vhscdn.to/', qualities: extractedQualities, subtitles: extractedSubs };
        }
      } catch (_) {
        // Try next variant
      }
    }

    // FALLBACK: Fetch the embed page and extract m3u8/sources from inline JavaScript
    console.log(`[AniWaves] getSources API failed, parsing embed page HTML for ${embedUrl.slice(0, 60)}...`);
    try {
      const embedHtml = await clientFetch(embedUrl, {
        headers: { 'Referer': `${AW}/`, 'Accept': 'text/html,*/*' },
        timeout: 5000
      });
      if (embedHtml) {
        // Look for m3u8 URLs embedded in page source
        const m3u8Match = embedHtml.match(/["'`](https?:\/\/[^"'`\s]+\.m3u8[^"'`\s]*)/);
        if (m3u8Match) {
          const streamUrl = m3u8Match[1];
          console.log(`[AniWaves] ✅ Found m3u8 in embed HTML: ${streamUrl.slice(0, 60)}...`);
          return { videoUrl: streamUrl, isHLS: true, qualities: [], subtitles: [] };
        }

        // Look for getSources token in page source (some embeds put token in page JS)
        const tokenMatch = embedHtml.match(/(?:token|key|t)\s*[:=]\s*["'`]([a-zA-Z0-9_\-]{20,})/);
        if (tokenMatch) {
          const pageToken = tokenMatch[1];
          const tokenApiUrl = `${urlObj.origin}${basePath}/getSources?id=${encodeURIComponent(id)}&token=${encodeURIComponent(pageToken)}`;
          try {
            const tokenRes = await clientFetch(tokenApiUrl, {
              headers: { 'Referer': embedUrl, 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, */*' },
              timeout: 3500
            });
            if (tokenRes && tokenRes.trim()[0] !== '<') {
              const data = JSON.parse(tokenRes);
              const { streamUrl, isHlsStream, extractedQualities, extractedSubs } = parseSourcesResponse(data);
              if (streamUrl) {
                console.log(`[AniWaves] ✅ getSources+token hit: ${streamUrl.slice(0, 60)}...`);
                return { videoUrl: streamUrl, isHLS: isHlsStream, qualities: extractedQualities, subtitles: extractedSubs };
              }
            }
          } catch (_) { }
        }

        // Last resort: unpack obfuscated JS from the page
        const unpacked = unpackUniversalJS(embedHtml);
        if (unpacked && (unpacked.includes('.m3u8') || unpacked.includes('http'))) {
          const urlMatch = unpacked.match(/["'`](https?:\/\/[^"'`\s]+\.m3u8[^"'`\s]*)/);
          if (urlMatch) {
            console.log(`[AniWaves] ✅ Found m3u8 in unpacked JS: ${urlMatch[1].slice(0, 60)}...`);
            return { videoUrl: urlMatch[1], isHLS: true, qualities: [], subtitles: [] };
          }
        }
      }
    } catch (htmlErr) {
      console.warn(`[AniWaves] Embed page parse failed:`, htmlErr.message);
    }
  } catch (err) {
    console.warn(`[AniWaves] extractWavesDirectStream failed for ${embedUrl?.slice(0, 60)}:`, err.message);
  }
  return null;
}

// ─── MegaVid Scraper (Server 1 Primary) ───
const megavidCache = new Map();
const MEGAVID_CACHE_TTL_MS = 15 * 60 * 1000; // 15 mins

export function deobfuscateZokoBlob(b64) {
  try {
    let binaryStr = '';
    if (typeof atob === 'function') {
      binaryStr = atob(b64);
    } else if (typeof Buffer !== 'undefined') {
      binaryStr = Buffer.from(b64, 'base64').toString('binary');
    }
    const key = 'otaku-embed-v1';
    let out = '';
    for (let i = 0; i < binaryStr.length; i++) {
      out += String.fromCharCode(binaryStr.charCodeAt(i) ^ key.charCodeAt(i % key.length));
    }
    return out;
  } catch (e) {
    return '';
  }
}

export async function scrapeMegaVid(title, episode, isMovie = false, animeId = null, allTitles = null, language = 'english', idMal = null, isFallback = false, targetMeta = null, targetShowMapping = null) {
  if (typeof title === 'object' && title !== null) {
    const obj = title;
    title = obj.title?.english || obj.title?.romaji || obj.title?.native || obj.name || '';
    if (!animeId) animeId = obj.id;
    if (!idMal) idMal = obj.idMal;
  }

  const epNum = Number(episode) || 1;

  // Retrieve cached MAL ID if available
  if (!idMal && animeId) {
    try {
      if (typeof localStorage !== 'undefined') {
        const stored = localStorage.getItem(`mal_id_${animeId}`);
        if (stored) idMal = parseInt(stored, 10);
      }
    } catch (_) {}
  }

  // Fast AniList GraphQL ID resolution if MAL ID was not provided
  if (!idMal && animeId) {
    try {
      const q = 'query ($id: Int) { Media(id: $id) { idMal } }';
      const alResp = await clientFetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ query: q, variables: { id: Number(animeId) } }),
        timeout: 4000
      });
      const alJson = typeof alResp === 'string' ? JSON.parse(alResp) : alResp;
      if (alJson?.data?.Media?.idMal) {
        idMal = alJson.data.Media.idMal;
        try { localStorage.setItem(`mal_id_${animeId}`, String(idMal)); } catch (_) {}
      }
    } catch (e) {
      console.warn('[MegaVid] AniList idMal lookup error:', e.message);
    }
  }

  if (!idMal) {
    throw new Error(`[MegaVid] No MAL ID found for anime "${title}"`);
  }

  const cacheKey = `mv_${idMal}_${epNum}`;
  const cached = megavidCache.get(cacheKey);
  if (cached && (Date.now() - cached.ts < MEGAVID_CACHE_TTL_MS)) {
    console.log(`[MegaVid] Cache HIT for MAL ID ${idMal} ep ${epNum}`);
    return cached.data;
  }

  console.log(`[MegaVid] Fetching streams for MAL ID ${idMal} ep ${epNum}...`);

  const fetchZokoOnly = async (type) => {
    // ⚡ Fast Primary: Vidstreaming / ZokoAnime clean direct HLS stream (Zero AniKoto watermark)
    try {
      const zokoUrl = `https://zokoanime.video/stream/mal/${idMal}/${epNum}/${type}`;
      const zokoResp = await clientFetch(zokoUrl, {
        headers: {
          'Accept': 'text/html,application/xhtml+xml,application/xml',
          'User-Agent': UA
        },
        referer: 'https://hianime.fm/',
        timeout: 4500
      });
      const pMatch = typeof zokoResp === 'string' && zokoResp.match(/window\.__P\s*=\s*"([^"]*)"/);
      if (pMatch) {
        const jsonStr = deobfuscateZokoBlob(pMatch[1]);
        if (jsonStr) {
          const zokoData = JSON.parse(jsonStr);
          if (zokoData?.src) {
            const rawSubs = Array.isArray(zokoData.subtitles) ? zokoData.subtitles : [];
            const subs = rawSubs.map((t, idx) => ({
              id: idx,
              label: t.label || t.lang || 'English',
              file: t.src,
              referer: 'https://zokoanime.video/',
              default: Boolean(t.default)
            }));
            const edgeBase = (Array.isArray(zokoData.edges?.hosts) ? zokoData.edges.hosts : [])
              .map(h => (typeof h === 'string' ? h : h?.base))
              .find(b => b && b.startsWith('http') && !zokoData.src.startsWith(b));
            let fastSrc = zokoData.src;
            const zMirrors = [];
            if (edgeBase) {
              try {
                const uObj = new URL(zokoData.src);
                fastSrc = `${edgeBase.replace(/\/+$/, '')}${uObj.pathname}${uObj.search}`;
                zMirrors.push({
                  name: 'Zoko-Origin',
                  originalName: 'ZokoAnime',
                  embedUrl: zokoUrl,
                  videoUrl: zokoData.src,
                  referer: 'https://zokoanime.video/',
                  type,
                  family: 'waves',
                  isHLS: true,
                });
              } catch (_) { }
            }
            console.log(`[ZokoAnime] Successfully resolved clean ${type} stream for MAL ${idMal} ep ${epNum}`);
            return {
              name: 'S2',
              displayName: 'S2',
              originalName: 'ZokoAnime',
              videoUrl: fastSrc,
              embedUrl: zokoUrl,
              type,
              referer: 'https://zokoanime.video/',
              isHLS: true,
              qualities: [],
              subtitles: subs,
              chapters: [],
              introInterval: null,
              outroInterval: null,
              family: 'waves',
              rank: 2,
              provider: 'ZokoAnime',
              _fromScraper: 'ZokoAnime',
              mirrors: [
                ...zMirrors,
                {
                  name: 'MegaVid',
                  originalName: 'MegaVid',
                  embedUrl: `https://megavid.buzz/mal/${idMal}/${epNum}/${type}`,
                  videoUrl: `https://megavid.buzz/mal/${idMal}/${epNum}/${type}`,
                  referer: 'https://megavid.buzz/',
                  type,
                  family: 'waves',
                  isHLS: false,
                },
              ],
            };
          }
        }
      }
    } catch (zErr) {
      console.warn(`[Vidstreaming] Direct Zoko resolution failed for ${type} ep ${epNum}:`, zErr.message);
    }
    return null;
  };

  const fetchMegaVidOnly = async (type) => {
    // Prefer provider=1 (megavid.buzz/vid/... HLS, real English Dub) ahead of provider=2 (cp.megavid.buzz / MP4) on DUB
    const providerOrder = type === 'dub' ? [1, 2] : [2, 1];
    for (const mvProvider of providerOrder) {
      try {
        const url = `https://megavid.buzz/mal/${idMal}/${epNum}/${type}/source?provider=${mvProvider}`;
        const resp = await clientFetch(url, {
          headers: {
            'Accept': 'application/json',
            'User-Agent': UA
          },
          referer: `https://megavid.buzz/mal/${idMal}/${epNum}/${type}`,
          timeout: mvProvider === 2 ? 4500 : 5500
        });

        const data = typeof resp === 'string' ? JSON.parse(resp) : resp;
        if (!data || data.status !== 'ok' || !data.source) {
          continue;
        }

        const rawTracks = Array.isArray(data.tracks) ? data.tracks : [];
        const subs = rawTracks
          .filter((t) => {
            const fileLow = String(t.file || '').toLowerCase();
            const lblLow = String(t.label || '').toLowerCase();
            const kindLow = String(t.kind || '').toLowerCase();
            if (kindLow === 'thumbnails' || fileLow.includes('thumbnails') || lblLow.includes('thumbnail') || lblLow.includes('sprite')) {
              return false;
            }
            return t.kind === 'captions' || t.kind === 'subtitles' || (t.file && t.file.includes('.vtt'));
          })
          .map((t, idx) => {
            const lbl = (t.label || 'English').trim();
            const isCleanEng = lbl.toLowerCase() === 'english';
            const isForced = /forced/i.test(lbl);
            return {
              id: idx,
              label: lbl,
              file: t.file,
              referer: 'https://megavid.buzz/',
              default: isCleanEng ? true : (isForced ? false : !!t.default)
            };
          });

        let introInterval = null;
        let outroInterval = null;
        for (const ch of (data.chapters || [])) {
          if (ch.title?.toLowerCase().includes('intro')) {
            introInterval = { start: ch.start, end: ch.end };
          } else if (ch.title?.toLowerCase().includes('outro')) {
            outroInterval = { start: ch.start, end: ch.end };
          }
        }

        const isMp4 = /\.(mp4|mkv|webm)(\?|$)/i.test(data.source) || data.type === 'mp4';
        const sName = isMp4 ? 'S3' : 'S2';
        return {
          name: sName,
          displayName: sName,
          originalName: isMp4 ? 'AniHoshi MP4' : 'MegaVid',
          videoUrl: data.source,
          embedUrl: `https://megavid.buzz/mal/${idMal}/${epNum}/${type}`,
          type,
          referer: 'https://megavid.buzz/',
          isHLS: !isMp4,
          qualities: [],
          subtitles: subs,
          chapters: data.chapters || [],
          introInterval,
          outroInterval,
          family: isMp4 ? 'anihoshi' : 'waves',
          rank: isMp4 ? 3 : 2,
          provider: isMp4 ? 'AniHoshi MP4' : 'MegaVid',
          _fromScraper: 'MegaVid'
        };
      } catch (err) {
        console.warn(`[MegaVid p=${mvProvider}] Failed to fetch ${type} stream for ep ${epNum}:`, err.message);
      }
    }
    return null;
  };

  const fetchSeg0Fingerprint = async (masterUrl, referer = 'https://zokoanime.video/') => {
    try {
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 2200) : null;
      try {
        const hdrs = { 'User-Agent': UA, ...(referer ? { Referer: referer } : {}) };
        const mRes = await fetch(masterUrl, { headers: hdrs, ...(ctrl ? { signal: ctrl.signal } : {}) });
        if (!mRes?.ok) return null;
        const mTxt = await mRes.text();
        const mLines = mTxt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        let mediaUrl = masterUrl;
        let mediaTxt = mTxt;
        if (mTxt.includes('#EXT-X-STREAM-INF')) {
          const vLine = mLines.find((l, i) => !l.startsWith('#') && i > 0 && /720/i.test(mLines[i - 1]))
            || mLines.find(l => !l.startsWith('#'));
          if (!vLine) return null;
          mediaUrl = new URL(vLine, masterUrl).toString();
          const vRes = await fetch(mediaUrl, { headers: hdrs, ...(ctrl ? { signal: ctrl.signal } : {}) });
          if (!vRes?.ok) return null;
          mediaTxt = await vRes.text();
        }
        const seg0 = mediaTxt.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith('#'));
        if (!seg0) return null;
        const segUrl = new URL(seg0, mediaUrl).toString();
        const sRes = await fetch(segUrl, { headers: { ...hdrs, Range: 'bytes=0-16383' }, ...(ctrl ? { signal: ctrl.signal } : {}) });
        if (!sRes?.ok) return null;
        const bytes = new Uint8Array(await sRes.arrayBuffer());
        return bytes.length >= 1024 ? bytes.subarray(0, 16384) : null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch {
      return null;
    }
  };

  const bytesEqual = (a, b) => {
    if (!a || !b || a.length !== b.length || a.length < 1024) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };

  const fetchTrack = async (type) => {
    const z = await fetchZokoOnly(type);
    if (z) return z;
    return fetchMegaVidOnly(type);
  };

  const [subRes, dubRes] = await Promise.allSettled([
    fetchTrack('sub'),
    fetchTrack('dub')
  ]);

  const subSrv = subRes.status === 'fulfilled' ? subRes.value : null;
  let dubSrv = dubRes.status === 'fulfilled' ? dubRes.value : null;

  // Guard against ZokoAnime returning the exact Japanese SUB stream under /dub (e.g. Kaiju No. 8 Ep 1).
  if (subSrv?.provider === 'ZokoAnime' && dubSrv?.provider === 'ZokoAnime') {
    let isFakeDub = Boolean(subSrv.videoUrl && dubSrv.videoUrl && subSrv.videoUrl === dubSrv.videoUrl);
    if (!isFakeDub && subSrv.videoUrl && dubSrv.videoUrl) {
      const [subFp, dubFp] = await Promise.all([
        fetchSeg0Fingerprint(subSrv.videoUrl, subSrv.referer || 'https://zokoanime.video/'),
        fetchSeg0Fingerprint(dubSrv.videoUrl, dubSrv.referer || 'https://zokoanime.video/'),
      ]);
      isFakeDub = bytesEqual(subFp, dubFp);
    }
    if (isFakeDub) {
      console.warn(`[ZokoAnime] Detected fake DUB identical to SUB for MAL ${idMal} ep ${epNum} — falling back to MegaVid DUB`);
      dubSrv = await fetchMegaVidOnly('dub');
    }
  }

  const servers = [];
  if (subSrv) servers.push(subSrv);
  if (dubSrv) servers.push(dubSrv);

  if (servers.length === 0) {
    throw new Error(`[MegaVid] No active streams found for MAL ${idMal} ep ${epNum}`);
  }

  const result = {
    animeTitle: title,
    slug: `megavid-${idMal}`,
    servers
  };

  megavidCache.set(cacheKey, { data: result, ts: Date.now() });
  return result;
}

// AniWaves is completely disabled — Server 1 (Primary) is now powered by MegaVid
export async function scrapeAniWaves(title, episode, isMovie = false, animeId = null, allTitles = null, language = 'english', idMal = null, isFallback = false, targetMeta = null, targetShowMapping = null) {
  return scrapeMegaVid(title, episode, isMovie, animeId, allTitles, language, idMal, isFallback, targetMeta, targetShowMapping);
}

// ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ AniNeko Scraper ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â€šÂ¬Ã‚ÂÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬

// Persistent cache for Neko episode servers: slug+episode -> { servers, expires }
// 2 hours — MegaPlay embed URLs and video IDs expire/rotate frequently.
// Using 48h caused stale embed IDs to break playback on revisit.
const NEKO_CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

function getNekoEpisodeCache(slug, episode) {
  try {
    const key = `neko_ep_v21_${slug}_${episode}`;
    const raw = localStorage.getItem(key) || sessionStorage.getItem(key);
    if (!raw) return null;
    const { data, expires } = JSON.parse(raw);
    if (Date.now() > expires) {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
      return null;
    }
    console.log(`[AniNeko] Cache HIT for ${slug} ep${episode} ➔ instant play (0.05ms)`);
    return data;
  } catch { return null; }
}

function setNekoEpisodeCache(slug, episode, servers) {
  try {
    const key = `neko_ep_v21_${slug}_${episode}`;
    localStorage.setItem(key, JSON.stringify({ data: servers, expires: Date.now() + NEKO_CACHE_TTL_MS }));
  } catch { }
}

const nekoMissCache = new Map();
const kotoMissCache = new Map();
const wavesMissCache = new Map();
const MISS_TTL = 15 * 60 * 1000;

export async function scrapeAniNeko(title, episode, isMovie = false, animeId = null, allTitles = null, language = 'english', idMal = null, isFallback = false, targetMeta = null, targetShowMapping = null) {
  let best, results, cachedPrimaryHtml = null;

  if (typeof title === 'object' && title !== null) {
    const obj = title;
    title = obj.title?.english || obj.title?.romaji || obj.title?.native || obj.name || '';
    if (!animeId) animeId = obj.id;
    if (!idMal) idMal = obj.idMal;
    if (!allTitles) allTitles = [obj.title?.english, obj.title?.romaji, obj.title?.native, ...(Array.isArray(obj.synonyms) ? obj.synonyms : [])].filter(t => t && typeof t === 'string');
    if (obj.format === 'MOVIE') isMovie = true;
    if (!targetMeta) {
      targetMeta = {
        year: obj.startDate?.year || obj.year || (obj.releaseDate ? parseInt(obj.releaseDate, 10) : null),
        format: obj.format,
        episodes: obj.episodes,
        romaji: obj.title?.romaji,
        season: extractSeasonNumber(title)
      };
    }
  }

  if (!targetMeta) {
    targetMeta = {
      season: extractSeasonNumber(title),
      format: isMovie ? 'MOVIE' : 'TV',
      romaji: (allTitles && allTitles[0]) || ''
    };
  }
  const allKnown = Array.from(new Set([title, ...(Array.isArray(allTitles) ? allTitles : [])].filter(Boolean)));
  const kotoMemKey = animeId ? `${animeId}:${title}` : title;
  const expectedMal = (idMal || targetMeta?.idMal) ? String(idMal || targetMeta.idMal) : '';

  const missKey = String(animeId || title).toLowerCase();
  if (!isFallback && nekoMissCache.has(missKey)) {
    const exp = nekoMissCache.get(missKey);
    if (Date.now() < exp) {
      throw new Error(`[AniNeko] Cached negative hit for "${title}" — skipping (0ms)`);
    }
  }

  const LANG_SUFFIXES = {
    german: 'German Dub',
    french: 'French Dub',
    italian: 'Italian Dub',
    spanish: 'Spanish Dub'
  };

  // ── Step -1: Reusable Anime Show Session Slug (Zero Search / Instant Play) ──
  const sessionKnownSlug = targetShowMapping?.neko || (animeId && getVerifiedSlug(animeId, 'neko'));
  if (sessionKnownSlug && !isFallback) {
    best = { slug: sessionKnownSlug, title, isMapped: true };
    results = [best];
    console.log(`[AniNeko] ⚡ Reusing discovered show slug for ep ${episode}: "${sessionKnownSlug}" (0.00ms, zero search queries)`);
  }

  // ── Step 0A: Server Slug Map (highest priority — covers ALL seeded anime) ──
  // The Cloudflare Worker has verified slugs for 20,000+ anime from bulk seeding.
  // This is the fastest and most accurate path — NO title matching involved.
  let serverMapping = null;
  if (!isFallback && animeId) {
    serverMapping = await getSlugMapping(animeId);
    if (serverMapping?.neko && (serverMapping.status === 'verified' || serverMapping.status === 'partial')) {
      const candSeason = extractSeasonNumber(serverMapping.neko);
      const qSeason = extractSeasonNumber(title);
      const allKnown = Array.from(new Set([title, ...(allTitles || [])].filter(Boolean)));
      const score = Math.max(...allKnown.map(qt => calculateMatchScore({ title: serverMapping.neko.replace(/-/g, ' '), slug: serverMapping.neko }, qt, isMovie, targetMeta)));
      if (candSeason === qSeason && score >= 0.75) {
        console.log(`[AniNeko] 🌐 Server slug HIT for ${animeId}: "${serverMapping.neko}" (score: ${score.toFixed(2)})`);
        best = { slug: serverMapping.neko, title };
        results = [best];
      } else {
        console.warn(`[AniNeko] 🌐 Server slug REJECTED for ${animeId}: "${serverMapping.neko}" (score: ${score.toFixed(2)}, season: ${candSeason} vs ${qSeason})`);
      }
    }
  }

  // ── Step 0B: Instant 1-Step Exact Slug Matcher (O(1) multi-hash index, < 0.05ms) ──
  // Skipped during fallback search pass to prevent recursive loops
  const exactHit = (isFallback || best) ? null : findExactNekoSlug({
    id: animeId,
    idMal,
    title: { english: title, romaji: (allTitles && allTitles[0]) || title },
    synonyms: allTitles,
    format: isMovie ? 'MOVIE' : 'TV'
  }, isMovie);

  const mappedSlug = (isFallback || best) ? null : (exactHit?.slug || getMappedSlug(animeId, 'neko'));
  const knownSlug = mappedSlug;

  if (!best && knownSlug) {
    best = { slug: knownSlug, title: exactHit?.title || title, isMapped: true };
    results = [best];
    console.log(`[AniNeko] ⚡ Instant Known/Mapped Slug HIT: "${knownSlug}" in 0.00ms`);
  } else if (!best) {
    // Fallback to memory search cache
    const cached = nekoSearchCache.get(title);
    if (cached) {
      best = cached.best;
      results = cached.results;
    } else {
      // Step 1: Speculative Target Episode Canonical Slug Probing (Zero-search instant hit in < 700ms)
      const safeAllTitles = Array.isArray(allTitles) ? allTitles : (allTitles && typeof allTitles === 'object' ? Object.values(allTitles) : []);
      const canonicalCandidates = [
        ...generateCanonicalSlugs(title, isMovie),
        ...safeAllTitles.flatMap(t => typeof t === 'string' ? generateCanonicalSlugs(t, isMovie) : [])
      ];
      const uniqueCanonical = Array.from(new Set(canonicalCandidates)).slice(0, 3);
      if (uniqueCanonical.length > 0) {
        try {
          const targetEp = episode || 1;
          const probePromises = uniqueCanonical.map(async (candSlug) => {
            try {
              // Direct target episode probe: loads ep-N directly in a single request!
              const probeHtml = await clientFetch(`${ANINEKO}/watch/${candSlug}/ep-${targetEp}`, { referer: ANINEKO, timeout: 2500 });
              const isHome = probeHtml.includes('<title>AniNeko - Stream Free') || probeHtml.includes('class="home-') || !probeHtml.includes('ep-servers');
              const hasServers = probeHtml.includes('data-link-id') || probeHtml.includes('ep-server-item') || /\<button[^\>]*class="[^"]*server/i.test(probeHtml);
              if (probeHtml && !isHome && hasServers) {
                // ── CRITICAL: Validate page title matches our anime before accepting this slug ──
                // Without this, a wrong slug that matches a different anime's AniNeko page
                // would be accepted, causing an entirely different anime to play.
                const pageTitleMatch = probeHtml.match(/<title>([^<]+)<\/title>/i);
                const pageH1Match = probeHtml.match(/<h1[^>]*class="[^"]*(?:title|name|anime)[^"]*"[^>]*>([^<]+)<\/h1>/i)
                  || probeHtml.match(/<h2[^>]*class="[^"]*(?:title|name)[^"]*"[^>]*>([^<]+)<\/h2>/i);
                const pageTitleRaw = (pageH1Match?.[1] || pageTitleMatch?.[1] || '').replace(/\s*[-–—|]\s*Episode.*$/i, '').replace(/\s*[-–—|]\s*(AniNeko|Watch|Stream).*$/i, '').trim();

                const candSeason = extractSeasonNumber(candSlug);
                const qSeason = extractSeasonNumber(title);
                if (candSeason !== qSeason) {
                  console.warn(`[AniNeko] Slug probe "${candSlug}" rejected: season mismatch (slug: ${candSeason} vs query: ${qSeason})`);
                  return null;
                }

                if (pageTitleRaw) {
                  // Score the page title against all our known title variants
                  const allKnown = Array.from(new Set([title, ...(allTitles || [])].filter(Boolean)));
                  const titleMatchScore = Math.max(...allKnown.map(qt => calculateMatchScore(
                    { title: pageTitleRaw, jp: '', slug: candSlug },
                    qt,
                    isMovie,
                    targetMeta
                  )));

                  const normP = pageTitleRaw.toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
                  const hasInclusion = allKnown.some(qt => {
                    const normQ = qt.toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
                    return normP && normQ && (normP.includes(normQ) || normQ.includes(normP));
                  });

                  if (titleMatchScore < 0.85 && !hasInclusion) {
                    console.warn(`[AniNeko] Slug probe "${candSlug}" returned WRONG ANIME page: "${pageTitleRaw}" (score: ${titleMatchScore.toFixed(2)} < 0.85 for "${title}") — REJECTED`);
                    // Auto-evict this canonical slug from the verified store if it was cached
                    if (animeId) {
                      try {
                        const raw = localStorage.getItem('aniplay_verified_slugs_v2');
                        if (raw) {
                          const store = JSON.parse(raw);
                          if (store[String(animeId)]?.neko === candSlug) {
                            delete store[String(animeId)].neko;
                            localStorage.setItem('aniplay_verified_slugs_v2', JSON.stringify(store));
                            console.warn(`[AniNeko] Auto-evicted poisoned verified slug "${candSlug}" for anime ${animeId}`);
                          }
                        }
                      } catch { }
                    }
                    return null; // Reject wrong anime
                  }
                  console.log(`[AniNeko] Slug probe "${candSlug}" validated: "${pageTitleRaw}" (score: ${titleMatchScore.toFixed(2)}) ✓`);
                  return { slug: candSlug, html: probeHtml, score: titleMatchScore };
                }

                return { slug: candSlug, html: probeHtml, score: 0.85 };
              }
              // Fallback for ep > 1: check if ep-1 exists to confirm valid slug
              if (targetEp > 1) {
                const ep1Html = await clientFetch(`${ANINEKO}/watch/${candSlug}/ep-1`, { referer: ANINEKO, timeout: 1800 });
                const hasEp1 = ep1Html && !ep1Html.includes('<title>AniNeko - Stream Free') && (ep1Html.includes('data-link-id') || ep1Html.includes('ep-server-item'));
                if (hasEp1) {
                  const candSeason = extractSeasonNumber(candSlug);
                  const qSeason = extractSeasonNumber(title);
                  if (candSeason !== qSeason) return null;

                  // Validate ep-1 page too
                  const pageTitleMatch = ep1Html.match(/<title>([^<]+)<\/title>/i);
                  const pageTitleRaw = (pageTitleMatch?.[1] || '').replace(/\s*[-–—|]\s*Episode.*$/i, '').replace(/\s*[-–—|]\s*(AniNeko|Watch|Stream).*$/i, '').trim();
                  if (pageTitleRaw) {
                    const allKnown = Array.from(new Set([title, ...(allTitles || [])].filter(Boolean)));
                    const titleMatchScore = Math.max(...allKnown.map(qt => calculateMatchScore({ title: pageTitleRaw, jp: '', slug: candSlug }, qt, isMovie, targetMeta)));
                    if (titleMatchScore < 0.85) {
                      console.warn(`[AniNeko] ep-1 slug probe "${candSlug}" returned WRONG ANIME: "${pageTitleRaw}" (score: ${titleMatchScore.toFixed(2)}) — REJECTED`);
                      return null;
                    }
                    return { slug: candSlug, html: null, score: titleMatchScore };
                  }
                  return { slug: candSlug, html: null, score: 0.85 };
                }
              }
            } catch (_) { }
            return null;
          });

          const probeResults = await Promise.all(probePromises);
          // Prefer hit with actual target HTML; fall back to slug-only
          const validHit = probeResults.find(p => p && p.html) || probeResults.find(p => p && p.slug);
          if (validHit) {
            best = { slug: validHit.slug, title };
            results = [best];
            if (validHit.html) cachedPrimaryHtml = validHit.html;
            console.log(`[AniNeko] Parallel Canonical Slug Probe HIT: "${validHit.slug}" (instant)`);
            if (animeId && (validHit.score === undefined || validHit.score >= 0.85)) {
              saveVerifiedSlug(animeId, 'neko', validHit.slug, { title });
            }
          }
        } catch (_) { }
      }

      // Step 1.5: MAL-Sync primary cross-reference (ground-truth slug lookup before fuzzy search)
      // MAL-Sync provides verified slugs for 90%+ of anime — far more reliable than string matching.
      // We cache results in localStorage with a 24h TTL to avoid hammering the free API.
      if (!best && (idMal || animeId)) {
        const malSyncCacheKey = `malsync_neko_${idMal || animeId}`;
        let malSyncSlugs = null;
        try {
          const cached = localStorage.getItem(malSyncCacheKey);
          if (cached) {
            const { slugs, expires } = JSON.parse(cached);
            if (Date.now() < expires) malSyncSlugs = slugs;
          }
        } catch { }

        if (!malSyncSlugs) {
          try {
            malSyncSlugs = await fetchMalSyncCandidateSlugs(idMal || animeId);
            localStorage.setItem(malSyncCacheKey, JSON.stringify({
              slugs: malSyncSlugs,
              expires: Date.now() + 24 * 60 * 60 * 1000
            }));
          } catch { malSyncSlugs = []; }
        }

        if (malSyncSlugs?.length) {
          console.log(`[AniNeko] MAL-Sync primary: checking ${malSyncSlugs.length} candidate slugs for "${title}"`);
          // Check each slug in parallel — first confirmed hit wins
          const targetEp = episode || 1;
          const msProbeResults = await Promise.allSettled(
            malSyncSlugs.slice(0, 6).map(async (ms) => {
              try {
                const probeHtml = await clientFetch(`${ANINEKO}/watch/${ms}/ep-${targetEp}`, { referer: ANINEKO, timeout: 3000 });
                const hasServers = probeHtml && (probeHtml.includes('data-link-id') || probeHtml.includes('ep-server-item'));
                if (!hasServers) return null;
                // Validate page title
                const pageTitleMatch = probeHtml.match(/<title>([^<]+)<\/title>/i);
                const pageH1Match = probeHtml.match(/<h1[^>]*class="[^"]*(?:title|name|anime)[^"]*"[^>]*>([^<]+)<\/h1>/i);
                const pageTitleRaw = (pageH1Match?.[1] || pageTitleMatch?.[1] || '').replace(/\s*[-–—|]\s*Episode.*$/i, '').replace(/\s*[-–—|]\s*(AniNeko|Watch|Stream).*$/i, '').trim();
                if (!pageTitleRaw) return null;
                const allKnown = Array.from(new Set([title, ...(allTitles || [])].filter(Boolean)));
                const titleMatchScore = Math.max(...allKnown.map(qt => calculateMatchScore({ title: pageTitleRaw, jp: '', slug: ms }, qt, isMovie, targetMeta)));
                if (titleMatchScore < 0.85) return null;
                console.log(`[AniNeko] MAL-Sync primary HIT: "${ms}" validated "${pageTitleRaw}" (score: ${titleMatchScore.toFixed(2)})`);
                return { slug: ms, html: probeHtml, score: titleMatchScore };
              } catch { return null; }
            })
          );
          const msHit = msProbeResults.find(r => r.status === 'fulfilled' && r.value);
          if (msHit?.value) {
            best = { slug: msHit.value.slug, title };
            results = [best];
            cachedPrimaryHtml = msHit.value.html;
            if (animeId) saveVerifiedSlug(animeId, 'neko', msHit.value.slug, { title, confidence: msHit.value.score });
            console.log(`[AniNeko] ⚡ MAL-Sync primary resolved: "${msHit.value.slug}" (skipped fuzzy search)`);
          }
        }
      }

      // Step 2: Smart Query Expansion with Fast REST Suggestions & Bilingual Scoring
      if (!best) {
        const searchQueries = generateSearchQueries(title, allTitles, language);
        results = [];
        const allQueryTitles = Array.from(new Set([title, ...(allTitles || [])].filter(Boolean)));
        const RE_PATTERN_OLD = /<h3 class="nv-anime-title"><a href="\/watch\/([^"]+)">([^<]+)<\/a>/g;

        if (searchQueries.length === 0) throw new Error('No search queries generated for AniNeko');

        // Fast parallel dual search: Query both REST Suggestions AND HTML Filter concurrently
        const topQueries = searchQueries.slice(0, 4);
        const seenSlugs = new Set();
        const addResult = (r) => {
          if (!r || !r.slug || seenSlugs.has(r.slug)) return;
          seenSlugs.add(r.slug);
          results.push(r);
        };

        await Promise.all(topQueries.map(async (keyword) => {
          // 2A. Fast native REST suggestions (up to 5 items)
          const p1 = (async () => {
            try {
              const raw = await clientFetch(`${ANINEKO}/wp-json/v1/aniwaves/search/suggestions?keyword=${encodeURIComponent(keyword)}`, {
                referer: ANINEKO,
                timeout: 3000
              });
              if (raw && raw.includes('"html"')) {
                const parsed = JSON.parse(raw);
                if (parsed?.html) {
                  const itemRe = /<a[^>]*class="item"[^>]*href="[^"]*\/watch\/([^"\/]+)(?:\/ep-\d+)?"[^>]*>([\s\S]*?)<\/a>/g;
                  let m;
                  while ((m = itemRe.exec(parsed.html)) !== null) {
                    const slug = m[1];
                    const inner = m[2];
                    const nameMatch = inner.match(/<div[^>]*class="[^"]*name[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
                    const jpMatch = inner.match(/data-jp="([^"]+)"/i);
                    const yrMatch = inner.match(/<span[^>]*class="dot"[^>]*>(\d{4})<\/span>/i);
                    const fmtMatch = inner.match(/<span[^>]*class="dot"[^>]*>(TV|Movie|OVA|ONA|Special)<\/span>/i);
                    const itemTitle = nameMatch ? cleanAnimeTitle(nameMatch[1].replace(/<[^>]+>/g, '')) : slug;
                    const jp = jpMatch ? cleanAnimeTitle(jpMatch[1]) : '';
                    const year = yrMatch ? parseInt(yrMatch[1], 10) : null;
                    const format = fmtMatch ? fmtMatch[1].toUpperCase() : null;
                    addResult({ slug, title: itemTitle, jp, year, format });
                  }
                }
              }
            } catch (_) { }
          })();

          // 2B. Full HTML Filter search (up to 30 items per page with data-jp)
          const p2 = (async () => {
            try {
              const searchHtml = await clientFetch(`${ANINEKO}/filter?keyword=${encodeURIComponent(keyword)}`, {
                referer: ANINEKO,
                timeout: 4500
              });
              const localRe1 = /<a\s+class="name d-title"\s+href="[^"]*\/watch\/([^/"\s]+)(?:\/ep-\d+)?"([^>]*)>([\s\S]*?)<\/a>/gi;
              let m;
              let foundAny = false;

              while ((m = localRe1.exec(searchHtml)) !== null) {
                foundAny = true;
                const slug = m[1];
                const attrs = m[2];
                const inner = m[3];
                const jpM = attrs.match(/data-jp="([^"]+)"/i);
                const idx = m.index;
                const precedingSnippet = searchHtml.slice(Math.max(0, idx - 600), idx);
                const yrM = precedingSnippet.match(/<span[^>]*class="dot"[^>]*>(\d{4})<\/span>/i);
                const fmtM = precedingSnippet.match(/<div[^>]*class="right"[^>]*>(TV|Movie|OVA|ONA|Special)<\/div>/i) || precedingSnippet.match(/<span[^>]*class="dot"[^>]*>(TV|Movie|OVA|ONA|Special)<\/span>/i);
                addResult({
                  slug,
                  title: cleanAnimeTitle(inner.replace(/<[^>]+>/g, '')),
                  jp: jpM ? cleanAnimeTitle(jpM[1]) : '',
                  year: yrM ? parseInt(yrM[1], 10) : null,
                  format: fmtM ? fmtM[1].toUpperCase() : null
                });
              }
              if (!foundAny) {
                const localRe2 = new RegExp(RE_PATTERN_OLD.source, 'g');
                while ((m = localRe2.exec(searchHtml)) !== null) {
                  addResult({ slug: m[1], title: cleanAnimeTitle(m[2]), jp: '' });
                }
              }
            } catch (_) { }
          })();

          await Promise.all([p1, p2]);
        }));

        // Step 3: Comprehensive Industry-Standard Scoring
        let maxScore = 0;
        for (const r of results) {
          let score = 0;
          for (const qt of allQueryTitles) {
            score = Math.max(score, calculateMatchScore(r, qt, isMovie, targetMeta));
          }
          if (score > maxScore) { maxScore = score; best = r; }
        }

        // Step 3.5: AI Ambiguity Resolution (Gemini Nano on-device + Micro-Vector AI fallback)
        if (results.length > 1 && best && maxScore < 0.90) {
          try {
            const aiMatch = await resolveAmbiguityWithAI(
              {
                title,
                romaji: (typeof allTitles === 'object' && allTitles?.romaji) ? allTitles.romaji : '',
                season: extractSeasonNumber(title),
                isMovie
              },
              results
            );
            if (aiMatch && aiMatch.slug) {
              const matchedCand = results.find(r => r.slug === aiMatch.slug);
              if (matchedCand) {
                console.log(`[AniNeko] AI Ambiguity Resolution HIT (${aiMatch.source}):`, matchedCand.slug);
                best = matchedCand;
                maxScore = Math.max(maxScore, 0.92);
              }
            }
          } catch (aiErr) {
            console.warn('[AniNeko] AI ambiguity resolution error:', aiErr.message);
          }
        }

        // Step 4: MAL-Sync Cloud Cross-Reference Fallback if search score is low
        if ((!best || maxScore < 0.70) && (idMal || animeId)) {
          try {
            console.log(`[AniNeko] Attempting MAL-Sync cross-reference for anime ${idMal || animeId}...`);
            const malSlugs = await fetchMalSyncCandidateSlugs(idMal || animeId);
            for (const ms of malSlugs) {
              const probeHtml = await clientFetch(`${ANINEKO}/watch/${ms}/ep-${episode}`, { referer: ANINEKO, timeout: 3500 });
              if (probeHtml && (probeHtml.includes('data-link-id') || probeHtml.includes('data-video') || probeHtml.includes('player'))) {
                best = { slug: ms, title };
                results = [best];
                cachedPrimaryHtml = probeHtml;
                maxScore = 0.90;
                console.log(`[AniNeko] MAL-Sync Fallback HIT: "${ms}"`);
                break;
              }
            }
          } catch (e) {
            console.warn('[AniNeko] MAL-Sync fallback error:', e.message);
          }
        }

        // Raised from 0.80 → 0.85 to prevent accepting wrong-anime near-misses.
        if (!best || maxScore < 0.85) {
          nekoMissCache.set(missKey, Date.now() + MISS_TTL);
          throw new Error(`No confident match on AniNeko for "${title}" (score: ${maxScore.toFixed(2)})`);
        }

        if (animeId && best?.slug && maxScore >= 0.85) {
          saveVerifiedSlug(animeId, 'neko', best.slug, { title: best.title });
        }

        nekoSearchCache.set(title, { best, results });
      }
    }
  }

  // Check episode-level session cache before fetching any watch pages
  const nekoEpCached = getNekoEpisodeCache(best.slug, episode);
  if (nekoEpCached) return { servers: nekoEpCached, animeTitle: best.title, slug: best.slug };

  let primaryHtml = cachedPrimaryHtml;
  if (!primaryHtml) {
    const primaryWatchUrl = `${ANINEKO}/watch/${best.slug}/ep-${episode}`;
    try {
      primaryHtml = await clientFetch(primaryWatchUrl, { referer: ANINEKO, timeout: 8000 });
      if (primaryHtml) {
        const pageTitleMatch = primaryHtml.match(/<title>([^<]+)<\/title>/i);
        const pageH1Match = primaryHtml.match(/<h1[^>]*class="[^"]*(?:title|name|anime)[^"]*"[^>]*>([^<]+)<\/h1>/i)
          || primaryHtml.match(/<h2[^>]*class="[^"]*(?:title|name)[^"]*"[^>]*>([^<]+)<\/h2>/i);
        const pageTitleRaw = (pageH1Match?.[1] || pageTitleMatch?.[1] || '').replace(/\s*[-–—|]\s*Episode.*$/i, '').replace(/\s*[-–—|]\s*(AniNeko|Watch|Stream).*$/i, '').trim();
        if (pageTitleRaw && !pageTitleRaw.toLowerCase().includes('not found') && !pageTitleRaw.toLowerCase().includes('404')) {
          const allKnown = Array.from(new Set([title, ...(allTitles || [])].filter(Boolean)));
          const titleMatchScore = Math.max(...allKnown.map(qt => calculateMatchScore({ title: pageTitleRaw, jp: '', slug: best.slug }, qt, isMovie, targetMeta)));
          const normP = pageTitleRaw.toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
          const hasInclusion = allKnown.some(qt => {
            const normQ = qt.toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
            return normP && normQ && (normP.includes(normQ) || normQ.includes(normP));
          });
          if (titleMatchScore < 0.65 && !best?.isMapped && !hasInclusion) {
            console.warn(`[AniNeko] Primary page title "${pageTitleRaw}" does NOT match "${title}" (score: ${titleMatchScore.toFixed(2)} < 0.65) — WRONG ANIME DETECTED, discarding AniNeko page`);
            primaryHtml = null;
          }
        }
        if (primaryHtml && animeId) {
          const allRanges = Array.from(primaryHtml.matchAll(/data-range="\d+-(\d+)"/gi)).map(m => parseInt(m[1], 10));
          const allNums = Array.from(primaryHtml.matchAll(/data-num(?:ber)?="(\d+)"/gi)).map(m => parseInt(m[1], 10));
          const maxNekoEp = Math.max(0, ...allRanges, ...allNums);
          if (maxNekoEp > 0) {
            try {
              const curStored = Number(localStorage.getItem(`discovered_ep_count_${animeId}`)) || 0;
              if (maxNekoEp >= curStored) {
                localStorage.setItem(`discovered_ep_count_${animeId}`, String(maxNekoEp));
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('anime:discovered_eps', { detail: { animeId, count: maxNekoEp } }));
                }
              }
            } catch (_) { }
          }
        }
      }
    } catch (err) {
      console.warn(`[scrapeAniNeko] Primary watch page fetch failed:`, err.message);
    }
  }

  const fetchedPages = [{ html: primaryHtml, isDubPage: best.slug.endsWith('-dub') }];

  // Only fetch separate -dub page if primary page returned no dub servers and a -dub slug exists
  const hasDubInPrimary = Boolean(primaryHtml && (primaryHtml.includes('data-type="dub"') || primaryHtml.includes('/dub') || primaryHtml.includes('DUB')));
  if (!hasDubInPrimary && !best.slug.endsWith('-dub')) {
    const dubCand = results.find(r => r.slug === `${best.slug}-dub`);
    if (dubCand) {
      try {
        const dubHtml = await clientFetch(`${ANINEKO}/watch/${dubCand.slug}/ep-${episode}`, { referer: ANINEKO, timeout: 6000 });
        if (dubHtml) fetchedPages.push({ html: dubHtml, isDubPage: true });
      } catch (_) { }
    }
  }

  const rawServers = [];

  // AniNeko uses two button formats depending on the site version:
  // OLD (anineko.to): <button data-video="https://embed.url"> (direct iframe url in attribute)
  // NEW (anineko.es): <li class="ep-server-item" data-link-id="BASE64=="> (base64 encoded megaplay.buzz url)
  const btnRe = /<button[^>]*class="[^"]*server[^"]*"[^>]*data-video="([^"]+)"[^>]*>([\s\S]+?)<\/button>/g;
  const linkIdRe = /<li[^>]*class="[^"]*(?:ep-server-item|server-item)[^"]*"[^>]*data-link-id="([^"]+)"[^>]*>([\s\S]+?)<\/li>/g;

  for (const page of fetchedPages) {
    const html = page.html || (page.status === 'fulfilled' ? page.value?.html : '');
    const isDubPage = page.isDubPage ?? (page.status === 'fulfilled' ? page.value?.isDubPage : false);
    if (!html) continue;

    // Format 1: Old-style direct data-video buttons (anineko.to style)
    btnRe.lastIndex = 0;
    let m;
    while ((m = btnRe.exec(html)) !== null) {
      let videoUrl = m[1];
      if (videoUrl.startsWith('//')) videoUrl = 'https:' + videoUrl;
      const rawText = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const low = rawText.toLowerCase();

      let isDub = false;
      if (low.includes('dub')) isDub = true;
      else if (low.includes('sub') || low.includes('soft') || low.includes('hard')) isDub = false;
      else isDub = isDubPage;

      const isHardSub = !isDub && low.includes('hard');
      const isSoftSub = !isDub && (low.includes('sort') || low.includes('soft'));

      rawServers.push({ videoUrl, rawText, isDub, isHardSub, isSoftSub });
    }

    // Format 2: New-style data-link-id (base64 encoded megaplay.buzz URL) from anineko.es
    linkIdRe.lastIndex = 0;
    while ((m = linkIdRe.exec(html)) !== null) {
      const b64 = m[1];
      const rawText = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      let videoUrl = '';
      try { videoUrl = atob(b64); } catch { continue; }
      if (!videoUrl.startsWith('http')) continue;

      const low = rawText.toLowerCase();
      // anineko.es labels: "HD-1" / "Vidstream-2" etc. + SUB/DUB section container
      // Detect dub by checking the videoUrl (/dub) or the parent section label
      const matchIdx = m.index || 0;
      const dubSectionMatch = html.slice(Math.max(0, matchIdx - 800), matchIdx);
      const isDub = videoUrl.includes('/dub') || dubSectionMatch.includes('data-type="dub"') || dubSectionMatch.includes('title="DUB"') || low.includes('dub');
      rawServers.push({ videoUrl, rawText: rawText || 'MegaPlay', isDub, isHardSub: false, isSoftSub: false });
    }
  }

  if (rawServers.length === 0) {
    if (mappedSlug && !isFallback) {
      console.warn(`[AniNeko] Mapped slug "${mappedSlug}" yielded 0 servers on anineko.es — falling back to live search`);
      // Evict the poisoned slug from the persistent verified store so future visits re-run search
      if (animeId) clearVerifiedSlug(animeId, 'neko', mappedSlug);
      try {
        const raw = localStorage.getItem(VERIFIED_SLUGS_KEY);
        if (raw) {
          const store = JSON.parse(raw);
          if (store[String(animeId)]?.neko) {
            delete store[String(animeId)].neko;
            localStorage.setItem(VERIFIED_SLUGS_KEY, JSON.stringify(store));
          }
        }
      } catch { }
      const searchRes = await scrapeAniNeko(title, episode, isMovie, null, allTitles, language, idMal, true, targetMeta);
      if (searchRes?.slug && animeId) {
        saveVerifiedSlug(animeId, 'neko', searchRes.slug);
      }
      return searchRes;
    }
    throw new Error(`AniNeko watch page for "${best?.slug || title}" yielded 0 active video servers`);
  }

  // Subtitle strategy: AniNeko uses MegaPlay embeds whose subtitle tracks are only
  // available inside the getSources API response (tracks[]), NOT in URL query params.
  // Instead of guessing subtitle URLs here, we mark every SUB server stub with
  // `_subtitlesPending: true`. resolveSingleServer reads this flag and always
  // extracts the real tracks[] from getSources when it decrypts the embed — giving
  // 100% subtitle accuracy for every anime and every server.

  const cleanServerName = (rawText, isDub, isHardSub) => {
    const low = rawText.toLowerCase();
    let base = 'HD-1';
    if (low.includes('vidstream-2') || low.includes('vidstream')) base = 'Vidstream';
    else if (low.includes('hd-1')) base = 'HD-1';
    else if (low.includes('hd-2')) base = 'HD-2';
    else if (low.includes('megaplay') || low.includes('mega')) base = 'MegaPlay';
    else if (low.includes('streamhg')) base = 'StreamHG';
    else if (low.includes('earnvid')) base = 'Earnvids';
    else base = rawText.split(' ')[0] || 'Vidstream';

    if (isDub) return `${base} (DUB)`;
    if (isHardSub) return `${base}-HardSub`;
    return base;
  };

  const seen = new Set();
  const servers = [];

  // Sort order: Prioritize verified working direct HLS servers (StreamHG > Earnvids)
  const sortedRaw = [...rawServers].sort((a, b) => {
    const score = (item) => {
      const low = item.rawText.toLowerCase();
      // SUB ordering
      if (!item.isDub && low.includes('streamhg')) return 1;
      if (!item.isDub && low.includes('earnvid')) return 2;
      if (!item.isDub && !item.isHardSub) return 3;
      if (!item.isDub) return 4;
      // DUB ordering
      if (item.isDub && low.includes('streamhg')) return 5;
      if (item.isDub && low.includes('earnvid')) return 6;
      if (item.isDub) return 7;
      return 8;
    };
    return score(a) - score(b);
  });

  for (const s of sortedRaw) {
    const cleanEmbedUrl = (s.videoUrl || '').replace(/[?&]s=tcdn/g, '');
    const cleanKey = `${cleanEmbedUrl}_${s.isDub ? 'dub' : 'sub'}`;
    if (seen.has(cleanKey)) continue;
    seen.add(cleanKey);

    // Skip dead embed hosts (dood: DMCA-gone, playmogo: domain parked, bibiemb/vivibebe/ibyteimg: ByteDance 403 Forbidden)
    const sNameLow = s.rawText.toLowerCase();
    const sUrlLow = (s.videoUrl || '').toLowerCase();
    if (sNameLow.includes('dood') || sUrlLow.includes('dood') || sUrlLow.includes('playmogo')) continue;
    if (sUrlLow.includes('bibiemb') || sUrlLow.includes('vibevibe.workers.dev') || sUrlLow.includes('vivibebe') || sUrlLow.includes('ibyteimg')) continue;

    // MegaPlay/MegaCloud detection: match only by actual embed domain, not by server label.
    // The old check (sNameLow.includes('hd') || sNameLow.includes('vidstream')) matched
    // non-MegaPlay servers like StreamHG and Earnvids, routing them through the wrong referer.
    const embedUrlLow = (s.videoUrl || '').toLowerCase();
    const isMega = embedUrlLow.includes('megaplay') || embedUrlLow.includes('megacloud') ||
      embedUrlLow.includes('anineko.es') ||
      embedUrlLow.includes('kryntal') || embedUrlLow.includes('norami') ||
      embedUrlLow.includes('imgnex') || embedUrlLow.includes('shiora') ||
      embedUrlLow.includes('mikora') || embedUrlLow.includes('akirax') ||
      embedUrlLow.includes('dokicloud');
    const serverReferer = isMega ? 'https://megaplay.buzz/' :
      (embedUrlLow.includes('otakuhg') || embedUrlLow.includes('cdn-centaurus')) ? 'https://otakuhg.site/' :
        (embedUrlLow.includes('otakuvid') || embedUrlLow.includes('dramiyos') || embedUrlLow.includes('acek-cdn')) ? 'https://otakuvid.online/' :
          (ANINEKO + '/');

    const serverDisplayName = cleanServerName(s.rawText, s.isDub, s.isHardSub);
    // Subtitles are resolved on-demand via resolveSingleServer → getSources tracks[].
    // The _subtitlesPending flag instructs the resolver to always fetch them even when
    // a cached stream URL is returned.
    const proxiedUrl = formatIframeProxyUrl(cleanEmbedUrl, serverReferer);

    servers.push({
      name: serverDisplayName,
      videoUrl: proxiedUrl,
      embedUrl: cleanEmbedUrl,
      referer: serverReferer,
      type: s.isDub ? 'dub' : 'sub',
      subtitles: [],
      // Flag: instructs resolveSingleServer to always extract subtitle tracks from
      // the getSources API response even when a cached stream URL is available.
      _subtitlesPending: !s.isDub && !s.isHardSub,
      isHLS: false
    });
  }

  // ── Return servers IMMEDIATELY so UI shows them without waiting for m3u8 extraction ──
  // Pre-extraction used to block here for up to 8s (4s per embed × 2 servers),
  // causing the Neko server list to arrive after timeout — appearing invisible.
  // Now we return servers first, then resolve .m3u8 URLs in the background.
  // When each embed URL is resolved, the session cache is updated transparently.

  // Keep servers that have a valid URL — prefer direct HLS but fall back to embed proxy.
  const validServers = servers.filter(s => s.videoUrl && s.videoUrl.startsWith('http'));
  const finalServers = validServers.length > 0 ? validServers : servers;

  // Cache immediately so the player can discover servers in <400ms
  if (finalServers.length > 0) setNekoEpisodeCache(best.slug, episode, finalServers);

  // Return server stubs immediately without running heavy parallel decryptions
  // The selected server will be decrypted on-demand via resolveSingleServer (<300ms)
  return { servers: finalServers, animeTitle: best.title, slug: best.slug };
}


// ─── AniKoto Scraper ───

const kotoSearchCache = new Map();  // title → { slug, animeId, animeTitle, watchUrl }
const kotoEpListCache = new Map();  // animeId -> epsHtml (full episode list HTML)
const kotoEpMapCache = new Map();   // animeId -> Map<epNum, targetIds> (indexed O(1) episode map)
const kotoEpCache = new Map();      // slug-episode -> { servers, animeTitle, slug }

/**
 * Fast lightweight JSON search on AniKoto (same pattern as AniWaves).
 * Returns a results array or throws on failure.
 */
async function kotoJsonSearch(domain, keyword) {
  const url = `${domain}/ajax/anime/search?keyword=${encodeURIComponent(keyword)}`;
  const rawText = await clientFetch(url, {
    headers: { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, */*' },
    referer: domain,
    timeout: 4000,
  });
  const parsed = JSON.parse(rawText);
  if (parsed.status === 404 || !parsed.result?.html) return [];
  const html = parsed.result.html;
  const itemRe = /<a[^>]*class="item"[^>]*href="[^"]*\/watch\/([^"\/]+)(?:\/ep-\d+)?"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  const results = [];
  while ((m = itemRe.exec(html)) !== null) {
    const slug = m[1];
    const inner = m[2];
    const nameM = inner.match(/class="[^"]*name[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const jpM = inner.match(/data-jp="([^"]+)"/i);
    const yrM = inner.match(/<span[^>]*class="dot"[^>]*>(\d{4})<\/span>/i);
    const fmtM = inner.match(/<span[^>]*class="dot"[^>]*>(TV|Movie|OVA|ONA|Special)<\/span>/i);
    const tipM = inner.match(/data-tip="(\d+)"/i) || inner.match(/data-id="(\d+)"/i);
    results.push({
      slug,
      animeTitle: nameM ? cleanAnimeTitle(nameM[1].replace(/<[^>]+>/g, '')) : slug,
      jp: jpM ? cleanAnimeTitle(jpM[1]) : '',
      year: yrM ? parseInt(yrM[1], 10) : null,
      format: fmtM ? fmtM[1].toUpperCase() : null,
      animeId: tipM ? tipM[1] : null
    });
  }
  return results;
}

/**
 * Filter-page HTML search (heavier, but more complete result set).
 * Fetches /filter?keyword= and parses the full page HTML.
 */
async function kotoFilterSearch(domain, keyword) {
  const filterUrl = `${domain}/filter?keyword=${encodeURIComponent(keyword)}`;
  const searchHtml = await clientFetch(filterUrl, { referer: domain, timeout: 7000 });
  const itemRe = /<a\s+class="name d-title"\s+href="[^"]*\/watch\/([^/"\s]+)(?:\/ep-\d+)?"([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  const results = [];
  while ((m = itemRe.exec(searchHtml)) !== null) {
    const slug = m[1];
    const attrs = m[2];
    const rawTitle = m[3].replace(/<[^>]*>/g, '').trim();
    const jpM = attrs.match(/data-jp="([^"]+)"/i);
    const idx = m.index;
    const rawPre = searchHtml.slice(Math.max(0, idx - 700), idx);
    const cardStart = Math.max(
      rawPre.lastIndexOf('class="item"'),
      rawPre.lastIndexOf('class="flw-item"'),
      rawPre.lastIndexOf('<article')
    );
    const precedingSnippet = cardStart >= 0 ? rawPre.slice(cardStart) : rawPre.slice(-260);
    const tipM = precedingSnippet.match(/data-tip="(\d+)"/i) || precedingSnippet.match(/data-id="(\d+)"/i);
    const fmtM = precedingSnippet.match(/<div[^>]*class="right"[^>]*>(TV|Movie|OVA|ONA|Special)<\/div>/i) || precedingSnippet.match(/<span[^>]*class="dot"[^>]*>(TV|Movie|OVA|ONA|Special)<\/span>/i);
    const yrM = precedingSnippet.match(/<span[^>]*class="dot"[^>]*>(\d{4})<\/span>/i) || precedingSnippet.match(/<span>(\d{4})<\/span>/i);

    results.push({
      fullUrl: `${domain}/watch/${slug}`,
      slug,
      animeTitle: cleanAnimeTitle(rawTitle),
      jp: jpM ? cleanAnimeTitle(jpM[1]) : '',
      year: yrM ? parseInt(yrM[1], 10) : null,
      format: fmtM ? fmtM[1].toUpperCase() : null,
      animeId: tipM ? tipM[1] : null
    });
  }
  return results;
}

export async function scrapeAniKoto(title, episode, isMovie = false, animeId = null, allTitles = null, language = 'english', idMal = null, isFallback = false, targetMeta = null, targetShowMapping = null, options = {}) {
  const { skipCachedSlugs = false } = options || {};
  if (typeof title === 'object' && title !== null) {
    const obj = title;
    title = obj.title?.english || obj.title?.romaji || obj.title?.native || obj.name || '';
    if (!animeId) animeId = obj.id;
    if (!idMal) idMal = obj.idMal;
    if (!allTitles) allTitles = [obj.title?.english, obj.title?.romaji, obj.title?.native, ...(Array.isArray(obj.synonyms) ? obj.synonyms : [])].filter(t => t && typeof t === 'string');
    if (obj.format === 'MOVIE') isMovie = true;
    if (!targetMeta) {
      targetMeta = {
        year: obj.startDate?.year || obj.year || (obj.releaseDate ? parseInt(obj.releaseDate, 10) : null),
        format: obj.format,
        episodes: obj.episodes,
        romaji: obj.title?.romaji,
        season: extractSeasonNumber(title)
      };
    }
  }

  if (!targetMeta) {
    targetMeta = {
      season: extractSeasonNumber(title),
      format: isMovie ? 'MOVIE' : 'TV',
      romaji: (allTitles && allTitles[0]) || ''
    };
  }
  const allKnown = Array.from(new Set([title, ...(Array.isArray(allTitles) ? allTitles : [])].filter(Boolean)));
  const kotoMemKey = animeId ? `${animeId}:${title}` : title;
  const expectedMal = (idMal || targetMeta?.idMal) ? String(idMal || targetMeta.idMal) : '';

  const missKey = String(animeId || title).toLowerCase();
  if (kotoMissCache.has(missKey)) {
    const exp = kotoMissCache.get(missKey);
    if (Date.now() < exp) {
      throw new Error(`[AniKoto] Cached negative hit for "${title}" — skipping (0ms)`);
    }
  }

  const domain = ANIKOTO;

  // ── Step -1: Reusable Anime Show Session Slug (Zero Search / Instant Play) ──
  const sessionKnownSlug = !skipCachedSlugs ? (targetShowMapping?.koto || (animeId && getVerifiedSlug(animeId, 'anikoto'))) : null;
  let sessionKnownId = !skipCachedSlugs ? (targetShowMapping?.kotoId || (animeId && getMappedId(animeId, 'anikoto'))) : null;
  if (!sessionKnownId && sessionKnownSlug) {
    sessionKnownId = lsGet(`koto_int_id_${sessionKnownSlug}`);
  }
  let best = null;
  if (!skipCachedSlugs && sessionKnownSlug && !isFallback) {
    best = { slug: sessionKnownSlug, animeTitle: title, animeId: sessionKnownId || null };
    console.log(`[AniKoto] ⚡ Reusing discovered show slug for ep ${episode}: "${sessionKnownSlug}" (id: ${sessionKnownId || 'auto'}, 0.00ms, zero search queries)`);
  }

  // ── Step 0: Cloudflare Edge Server Mapping (<15ms, zero search) ──
  if (!skipCachedSlugs && !best && animeId) {
    const serverMapping = await getSlugMapping(animeId, { ...(targetMeta || {}), titles: allKnown, title });
    if (serverMapping?.koto && (serverMapping.status === 'verified' || serverMapping.status === 'partial')) {
      const candSeason = extractSeasonNumber(serverMapping.koto);
      const qSeason = extractSeasonNumber(title);
      const cleanSlugText = serverMapping.koto.replace(/-\d+$/, '').replace(/-/g, ' ');
      const score = Math.max(...allKnown.map(qt => calculateMatchScore({ title: cleanSlugText, slug: serverMapping.koto }, qt, isMovie, targetMeta)));
      if (candSeason === qSeason && score >= 0.72) {
        console.log(`[AniKoto] 🌐 Server slug HIT for ${animeId}: "${serverMapping.koto}" (id: ${serverMapping.kotoId || 'resolve'}, score=${score.toFixed(2)})`);
        best = { slug: serverMapping.koto, animeTitle: title, animeId: serverMapping.kotoId || null };
      } else {
        console.warn(`[AniKoto] 🌐 Server slug REJECTED for ${animeId}: "${serverMapping.koto}" (score: ${score.toFixed(2)}, season: ${candSeason} vs ${qSeason})`);
      }
    }
  }

  // ── Step 1: ID mapping (Industry-standard ground truth — bypass search & stale cache) ──
  if (!skipCachedSlugs && !best) {
    const mappedSlug = getMappedSlug(animeId, 'anikoto');
    const mappedInternalId = getMappedId(animeId, 'anikoto');

    if (mappedSlug) {
      best = { slug: mappedSlug, animeTitle: title, animeId: mappedInternalId };
      console.log(`[AniKoto] ID Cross-Ref HIT for AniList ID ${animeId} ➔ "${mappedSlug}" (internalId: ${mappedInternalId || 'resolve'})`);
    }
  }

  // ── Step 2: Search cache (memory first, then localStorage) ──
  let searchResult = (!skipCachedSlugs && !best) ? kotoSearchCache.get(kotoMemKey) : null;
  if (!skipCachedSlugs && !best && !searchResult) {
    const lsCached = lsGet(lsSearchKey('koto', title, animeId, targetMeta));
    if (lsCached) {
      console.log(`[AniKoto] localStorage cache HIT for "${title}" — instant`);
      searchResult = lsCached;
      kotoSearchCache.set(kotoMemKey, searchResult);
    }
  }

  // ── Step 2.5: MAL-Sync primary cross-reference (before fuzzy search) ──
  // Probes MAL-Sync confirmed slugs with title validation — far more reliable than fuzzy matching.
  if (!skipCachedSlugs && !searchResult && !best && animeId) {
    const malSyncCacheKey = `malsync_koto_${animeId}`;
    let malSyncSlugs = null;
    try {
      const cachedMs = localStorage.getItem(malSyncCacheKey);
      if (cachedMs) {
        const { slugs, expires } = JSON.parse(cachedMs);
        if (Date.now() < expires) malSyncSlugs = slugs;
      }
    } catch { }

    if (!malSyncSlugs) {
      try {
        malSyncSlugs = await fetchMalSyncCandidateSlugs(animeId);
        localStorage.setItem(malSyncCacheKey, JSON.stringify({
          slugs: malSyncSlugs,
          expires: Date.now() + 24 * 60 * 60 * 1000
        }));
      } catch { malSyncSlugs = []; }
    }

    if (malSyncSlugs?.length) {
      console.log(`[AniKoto] MAL-Sync primary: checking ${malSyncSlugs.length} slugs in parallel batches for "${title}"`);
      const allQueryTitlesMs = allTitles?.length ? allTitles : [title];
      const checkCandidate = async (ms) => {
        const watchUrl = `${domain}/watch/${ms}`;
        const probeHtml = await clientFetch(watchUrl, { referer: domain, timeout: 3500 });
        if (!probeHtml || (!probeHtml.includes('data-id="') && !probeHtml.includes('data-id ='))) return null;
        const pageTitleMatch = probeHtml.match(/<title>([^<]+)<\/title>/i);
        const pageH1Match = probeHtml.match(/<h1[^>]*>([^<]+)<\/h1>/i);
        const pageTitleRaw = (pageH1Match?.[1] || pageTitleMatch?.[1] || '').replace(/\s*[-–—|]\s*(AniKoto|Watch|Stream).*$/i, '').trim();
        if (!pageTitleRaw) return null;
        const msScore = Math.max(...allQueryTitlesMs.map(qt =>
          calculateMatchScore({ title: pageTitleRaw, slug: ms }, qt, isMovie, targetMeta)
        ));
        if (msScore < 0.85) return null;
        const idM = probeHtml.match(/data-id="(\d+)"/i);
        const kotoInternalId = idM?.[1];
        if (!kotoInternalId) return null;
        return { ms, kotoInternalId, msScore, watchUrl };
      };
      const candidates = malSyncSlugs.slice(0, 6);
      for (let i = 0; i < candidates.length; i += 3) {
        const batch = candidates.slice(i, i + 3);
        const settled = await Promise.allSettled(batch.map(checkCandidate));
        const hit = settled
          .filter(r => r.status === 'fulfilled' && r.value)
          .map(r => r.value)
          .sort((a, b) => b.msScore - a.msScore)[0];
        if (hit) {
          console.log(`[AniKoto] ⚡ MAL-Sync primary HIT: "${hit.ms}" (score: ${hit.msScore.toFixed(2)}, id: ${hit.kotoInternalId})`);
          best = { slug: hit.ms, animeTitle: title, animeId: hit.kotoInternalId };
          searchResult = { slug: hit.ms, animeId: hit.kotoInternalId, animeTitle: title, watchUrl: hit.watchUrl };
          kotoSearchCache.set(title, searchResult);
          lsSet(lsSearchKey('koto', title), searchResult);
          if (animeId) saveVerifiedSlug(animeId, 'anikoto', hit.ms, { title, confidence: hit.msScore });
          break;
        }
      }
    }
  }

  // ── Step 3: Fuzzy search fallback if neither ID mapping nor cache matched ──
  if (!searchResult && !best) {

    const safeAllTitles = Array.isArray(allTitles) ? allTitles : (allTitles && typeof allTitles === 'object' ? Object.values(allTitles) : []);
    const titlesToSearch = safeAllTitles.length ? safeAllTitles : [title];
    const allQueryTitles = safeAllTitles.length ? safeAllTitles : [title];
    const strategiesSet = new Set();
    for (const t of titlesToSearch) {
      if (typeof t !== 'string') continue;
      const cleanT = cleanAnimeTitle(t);
      const engWords = cleanT.split(/[^a-zA-Z0-9]/).filter(w => w.length > 3);
      const longest = engWords.length ? engWords.reduce((a, b) => a.length >= b.length ? a : b) : null;
      strategiesSet.add(cleanT);
      strategiesSet.add(cleanT.split(' ').slice(0, 3).join(' '));
      strategiesSet.add(cleanT.split(' ').slice(0, 2).join(' '));
      if (longest) strategiesSet.add(longest);

      // Expand "Part X" -> "Season X" and "Xnd Season"
      const pMatch = cleanT.match(/\bpart\s*(\d+)\b/i);
      if (pMatch) {
        const pNum = pMatch[1];
        const ord = (pNum === '1') ? '1st' : (pNum === '2') ? '2nd' : (pNum === '3') ? '3rd' : `${pNum}th`;
        strategiesSet.add(cleanT.replace(/\bpart\s*(\d+)\b/i, `Season ${pNum}`));
        strategiesSet.add(cleanT.replace(/\bpart\s*(\d+)\b/i, `${ord} Season`));
      }
      // Expand 86
      if (/\b86\b/.test(cleanT)) {
        const stripped = cleanT.replace(/\b86\s*/gi, '').trim();
        if (stripped) {
          strategiesSet.add(stripped);
          strategiesSet.add(stripped.split(' ').slice(0, 2).join(' '));
        }
      }
    }
    const strategies = [...strategiesSet].filter(Boolean);
    const primaryCleanTitle = cleanAnimeTitle(title);

    console.log(`[AniKoto] Racing JSON search + filter page for "${title}" (${strategies.length} strategies)...`);

    let settled = false;
    // Score results against ALL title variants — best cross-title pairing wins
    const scoreResults = (results) => {
      // 1. Exact normalized match against any query title or romaji
      for (const qt of allQueryTitles) {
        const normQuery = norm(qt);
        const exactMatch = results.find(r => {
          if (norm(r.animeTitle) === normQuery) return true;
          if (r.jp && norm(r.jp) === normQuery) return true;
          if (r.jp && targetMeta?.romaji && norm(r.jp) === norm(targetMeta.romaji)) return true;
          return false;
        });
        if (exactMatch) {
          const sMatch = calculateMatchScore({ title: exactMatch.animeTitle, jp: exactMatch.jp, slug: exactMatch.slug, year: exactMatch.year, format: exactMatch.format }, qt, isMovie, targetMeta);
          if (sMatch >= 0.85) return { best: exactMatch, score: Math.max(sMatch, 0.96), isExact: true };
        }
      }
      let localBest = null, localMax = 0;
      for (const r of results) {
        let s = 0;
        for (const qt of allQueryTitles) {
          s = Math.max(s, calculateMatchScore({ title: r.animeTitle, jp: r.jp, slug: r.slug, year: r.year, format: r.format }, qt, isMovie, targetMeta));
        }
        if (s > localMax) { localMax = s; localBest = r; }
      }
      return { best: localBest, score: localMax, isExact: false };
    };

    // Strict confidence threshold: 0.88 for confident matches
    const STRICT_MATCH_THRESHOLD = 0.88;
    let anySearchSucceeded = false;
    const raceResult = await new Promise((resolve) => {
      let pending = strategies.length + 1; // +1 for filter page
      let bestSoFar = null;
      let earlyTimer = null;

      const tryResolve = (results, source = 'fast') => {
        anySearchSucceeded = true;
        if (settled) return;
        const { best: b, score: s, isExact } = scoreResults(results);

        // Immediate resolution on exact match OR high confidence (>= 0.88)
        if (b && (isExact || s >= STRICT_MATCH_THRESHOLD)) {
          if (earlyTimer) clearTimeout(earlyTimer);
          settled = true;
          resolve({ best: b, score: s, source });
          return;
        }

        // Potential match (>= 0.75): record and debounce 200ms in case a better query settles
        if (b && s >= 0.75) {
          if (!bestSoFar || s > bestSoFar.score) bestSoFar = { best: b, score: s, source };
          if (s >= 0.88 && !earlyTimer) {
            earlyTimer = setTimeout(() => {
              if (!settled && bestSoFar) {
                settled = true;
                resolve(bestSoFar);
              }
            }, 250);
          }
        }

        pending--;
        if (pending <= 0 && !settled) {
          if (earlyTimer) clearTimeout(earlyTimer);
          settled = true;
          resolve(bestSoFar);
        }
      };

      for (const kw of strategies) {
        kotoJsonSearch(domain, kw).then(res => tryResolve(res, 'fast')).catch(() => {
          pending--;
          if (pending <= 0 && !settled) {
            if (earlyTimer) clearTimeout(earlyTimer);
            settled = true;
            resolve(bestSoFar);
          }
        });
      }
      kotoFilterSearch(domain, primaryCleanTitle).then(results => {
        tryResolve(results, 'filter');
      }).catch(() => {
        pending--;
        if (pending <= 0 && !settled) {
          if (earlyTimer) clearTimeout(earlyTimer);
          settled = true;
          resolve(bestSoFar);
        }
      });
    });

    if (!raceResult) {
      if (anySearchSucceeded) {
        kotoMissCache.set(missKey, Date.now() + MISS_TTL);
      }
      throw new Error(`No confident match on AniKoto for "${title}"`);
    }
    best = raceResult.best;
    const matchType = raceResult.score >= STRICT_MATCH_THRESHOLD ? 'same-lang' : 'cross-lang';
    console.log(`[AniKoto] Best match [${raceResult.source}/${matchType}]: "${best.animeTitle}" (score: ${raceResult.score.toFixed(2)})`);
    if (animeId && best?.slug && raceResult.score >= STRICT_MATCH_THRESHOLD) {
      saveVerifiedSlug(animeId, 'anikoto', best.slug, { title: best.animeTitle });
    }
  }

  // ── Step 4: Resolve internal numeric anime ID ──
  if (!searchResult) {
    const currentSlug = best ? best.slug : '';
    const currentTitle = best ? best.animeTitle : '';
    let kotoInternalId = (best?.animeId && best.animeId !== 'resolve') ? best.animeId : lsGet(`koto_int_id_${currentSlug}`);
    const watchUrl = (best?.fullUrl && best?.fullUrl.startsWith('http'))
      ? best.fullUrl
      : `${domain}/watch/${currentSlug}`;

    if (!kotoInternalId) {
      console.log(`[AniKoto] Fetching watch page to resolve real ID: ${watchUrl}`);
      const watchHtml = await clientFetch(watchUrl, { referer: domain, timeout: 7000 });
      const h1M = watchHtml.match(/<h1[^>]*class="[^"]*title[^"]*"[^>]*data-jp="([^"]*)"[^>]*>([^<]+)<\/h1>/i)
        || watchHtml.match(/<h1[^>]*data-jp="([^"]*)"[^>]*class="[^"]*title[^"]*"[^>]*>([^<]+)<\/h1>/i)
        || watchHtml.match(/<h1[^>]*class="[^"]*title[^"]*"[^>]*>([^<]+)<\/h1>/i)
        || watchHtml.match(/<h1[^>]*>([^<]+)<\/h1>/i);
      let pageTitle = '';
      let pageJp = '';
      if (h1M) {
        if (h1M.length >= 3) {
          pageJp = cleanAnimeTitle(h1M[1]);
          pageTitle = cleanAnimeTitle(h1M[2]);
        } else {
          pageTitle = cleanAnimeTitle(h1M[1]);
        }
      } else {
        const tM = watchHtml.match(/<title>([^<]+)<\/title>/i);
        if (tM) {
          pageTitle = cleanAnimeTitle(tM[1].replace(/^\s*Watch\s+/i, '').replace(/\s*(?:English|Sub\/Dub|Online).*$/i, ''));
        }
      }
      if (pageTitle && pageTitle.length > 2 && !/^(anikoto|home|watch|404)/i.test(pageTitle)) {
        const pageScore = Math.max(...allKnown.map(qt => calculateMatchScore({ title: pageTitle, jp: pageJp, slug: currentSlug }, qt, isMovie, targetMeta)));
        if (pageScore < 0.35) {
          console.warn(`[AniKoto] 🚫 Watch page title mismatch for "${title}": got "${pageTitle}" (jp="${pageJp}", score=${pageScore.toFixed(2)}) on slug "${currentSlug}"`);
          if (animeId) {
            clearVerifiedSlug(animeId, 'anikoto');
            evictLocalCache(animeId);
          }
          try {
            localStorage.removeItem(`koto_int_id_${currentSlug}`);
            localStorage.removeItem(lsSearchKey('koto', title, animeId, targetMeta));
            localStorage.removeItem(lsSearchKey('koto', title));
          } catch (_) { }
          if (!skipCachedSlugs) {
            return scrapeAniKoto(title, episode, isMovie, animeId, allTitles, language, idMal, isFallback, targetMeta, null, { skipCachedSlugs: true });
          }
          throw new Error(`Watch page mismatch on AniKoto for "${title}": "${pageTitle}"`);
        }
      }
      const idMatch = watchHtml.match(/data-id="(\d+)"/i)
        || watchHtml.match(/const mangaId = (\d+);/i)
        || watchHtml.match(/\/getinfo\/(\d+)/i);
      if (!idMatch) throw new Error('Could not resolve anime ID on AniKoto');
      kotoInternalId = idMatch[1];
      console.log(`[AniKoto] Extracted internal animeId: ${kotoInternalId}`);
      lsSet(`koto_int_id_${currentSlug}`, kotoInternalId);
      if (animeId) saveVerifiedSlug(animeId, 'anikoto', currentSlug, { kotoId: kotoInternalId });
      searchResult = { slug: currentSlug, animeId: kotoInternalId, animeTitle: pageTitle || currentTitle, watchUrl };
    } else {
      console.log(`[AniKoto] Using verified internal animeId: ${kotoInternalId}`);
      searchResult = { slug: currentSlug, animeId: kotoInternalId, animeTitle: currentTitle, watchUrl };
    }

    kotoSearchCache.set(kotoMemKey, searchResult);
    lsSet(lsSearchKey('koto', title, animeId, targetMeta), searchResult);
  }

  const { slug, animeId: kotoId, animeTitle, watchUrl } = searchResult;

  const evictPoisonedKoto = (reason) => {
    console.warn(`[AniKoto] 🚫 ${reason} — evicting caches for "${title}" (slug="${slug}", kotoId="${kotoId}")`);
    kotoSearchCache.delete(kotoMemKey);
    kotoSearchCache.delete(title);
    kotoEpCache.delete(`${slug}-${episode}`);
    kotoEpListCache.delete(kotoId);
    kotoEpMapCache.delete(kotoId);
    try {
      localStorage.removeItem(lsSearchKey('koto', title, animeId, targetMeta));
      localStorage.removeItem(lsSearchKey('koto', title));
      localStorage.removeItem(`koto_ep_${slug}-${episode}`);
      localStorage.removeItem(`koto_eplist_${kotoId}`);
      localStorage.removeItem(`koto_epmap_${kotoId}`);
      localStorage.removeItem(`koto_ep_mal_${kotoId}`);
      localStorage.removeItem(`koto_int_id_${slug}`);
    } catch (_) { }
    if (animeId) {
      clearVerifiedSlug(animeId, 'anikoto');
      evictLocalCache(animeId);
    }
  };

  const publishKotoMaxEp = (mapOrMax) => {
    if (!animeId) return;
    const maxEp = typeof mapOrMax === 'number'
      ? mapOrMax
      : (mapOrMax && mapOrMax.size > 0 ? Math.max(...mapOrMax.keys()) : 0);
    if (maxEp > 0) {
      try {
        localStorage.setItem(`discovered_ep_count_${animeId}`, String(maxEp));
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          window.dispatchEvent(new CustomEvent('anime:discovered_eps', { detail: { animeId, count: maxEp } }));
        }
      } catch (_) { }
    }
  };

  // Per-episode result cache (verified against MAL ID when available)
  const cacheKey = `${slug}-${episode}`;
  if (!skipCachedSlugs && kotoEpCache.has(cacheKey)) {
    const cachedEp = kotoEpCache.get(cacheKey);
    const cachedMalIds = lsGet(`koto_ep_mal_${kotoId}`);
    const malConflict = expectedMal && (
      (cachedEp?.verifiedMal && String(cachedEp.verifiedMal) !== expectedMal) ||
      (Array.isArray(cachedMalIds) && cachedMalIds.length > 0 && !cachedMalIds.includes(expectedMal))
    );
    if (malConflict) {
      evictPoisonedKoto(`Cached episode MAL mismatch (expected ${expectedMal}, cached=${cachedEp?.verifiedMal || cachedMalIds?.join(',')})`);
      return scrapeAniKoto(title, episode, isMovie, animeId, allTitles, language, idMal, isFallback, targetMeta, null, { skipCachedSlugs: true });
    }
    publishKotoMaxEp(cachedEp?.maxKotoEp || kotoEpMapCache.get(kotoId));
    return cachedEp;
  }
  const lsCachedEp = !skipCachedSlugs ? lsGet(`koto_ep_${cacheKey}`) : null;
  if (lsCachedEp?.servers?.length) {
    const cachedMalIds = lsGet(`koto_ep_mal_${kotoId}`);
    const malConflict = expectedMal && (
      (lsCachedEp?.verifiedMal && String(lsCachedEp.verifiedMal) !== expectedMal) ||
      (Array.isArray(cachedMalIds) && cachedMalIds.length > 0 && !cachedMalIds.includes(expectedMal))
    );
    if (malConflict) {
      evictPoisonedKoto(`Persistent episode MAL mismatch (expected ${expectedMal}, cached=${lsCachedEp?.verifiedMal || cachedMalIds?.join(',')})`);
      return scrapeAniKoto(title, episode, isMovie, animeId, allTitles, language, idMal, isFallback, targetMeta, null, { skipCachedSlugs: true });
    }
    kotoEpCache.set(cacheKey, lsCachedEp);
    publishKotoMaxEp(lsCachedEp?.maxKotoEp || kotoEpMapCache.get(kotoId) || lsGet(`koto_epmap_${kotoId}`) ? Math.max(...Object.keys(lsGet(`koto_epmap_${kotoId}`) || {}).map(Number).filter(Boolean), lsCachedEp?.maxKotoEp || 0) : 0);
    console.log(`[AniKoto] ⚡ Persistent epCache HIT for "${cacheKey}" (0.01ms)`);
    return lsCachedEp;
  }

  // ── Super-Fast O(1) Episode Lookup Algorithm ──
  let targetIds = null;

  // 0. Check in-memory or persisted episode Map cache (0.0001 ms instant hash lookup)
  let epMap = kotoEpMapCache.get(kotoId);
  if (!epMap) {
    const lsMap = lsGet(`koto_epmap_${kotoId}`);
    if (lsMap && typeof lsMap === 'object') {
      epMap = new Map(Object.entries(lsMap).map(([k, v]) => [Number(k), v]));
      kotoEpMapCache.set(kotoId, epMap);
    }
  }
  if (epMap && epMap.has(Number(episode))) {
    const cachedMalIds = lsGet(`koto_ep_mal_${kotoId}`);
    if (expectedMal && Array.isArray(cachedMalIds) && cachedMalIds.length > 0 && !cachedMalIds.includes(expectedMal)) {
      evictPoisonedKoto(`Episode map MAL mismatch (expected ${expectedMal}, got [${cachedMalIds.join(', ')}])`);
      if (!skipCachedSlugs) {
        return scrapeAniKoto(title, episode, isMovie, animeId, allTitles, language, idMal, isFallback, targetMeta, null, { skipCachedSlugs: true });
      }
      throw new Error(`MAL mismatch on AniKoto for "${title}" (expected ${expectedMal}, got ${cachedMalIds.join(',')})`);
    }
    targetIds = epMap.get(Number(episode));
    publishKotoMaxEp(epMap);
  }

  // If not found in epMap, the episode might have recently aired (stale cache).
  // Always fetch fresh HTML from AniKoto if the episode is missing or higher than cached max!
  let epsHtml = '';
  if (!targetIds) {
    const maxCachedEp = epMap && epMap.size > 0 ? Math.max(...epMap.keys()) : 0;
    const isPotentiallyStale = Number(episode) > maxCachedEp;

    if (!isPotentiallyStale) {
      epsHtml = kotoEpListCache.get(kotoId) || '';
      if (!epsHtml) {
        const lsEps = lsGet(`koto_eplist_${kotoId}`);
        if (lsEps) {
          epsHtml = typeof lsEps === 'object' && lsEps?.html ? lsEps.html : (typeof lsEps === 'string' ? lsEps : '');
          if (epsHtml) kotoEpListCache.set(kotoId, epsHtml);
        }
      }
    }

    if (!epsHtml || isPotentiallyStale) {
      const epsUrl = `${domain}/ajax/episode/list/${kotoId}`;
      console.log(`[AniKoto] Fetching fresh episode list (requested ep ${episode}, cached max ${maxCachedEp}): ${epsUrl}`);
      const epsResp = await clientFetch(epsUrl, {
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
        referer: watchUrl,
        timeout: 4500
      });
      const epsParsed = JSON.parse(epsResp);
      if (epsParsed.status !== 200 || !epsParsed.result) {
        throw new Error(`Failed to load episodes for ${animeTitle}`);
      }
      epsHtml = typeof epsParsed.result === 'object' && epsParsed.result?.html ? epsParsed.result.html : (typeof epsParsed.result === 'string' ? epsParsed.result : '');
      if (!epsHtml) throw new Error(`Empty episode HTML for ${animeTitle}`);
      kotoEpListCache.set(kotoId, epsHtml);
      lsSet(`koto_eplist_${kotoId}`, epsHtml);
      if (animeId) recordAnimeEpisodeListDubs(animeId, epsHtml);
    }
    if (animeId && epsHtml) recordAnimeEpisodeListDubs(animeId, epsHtml);

    // ── Ground-Truth MAL Verification via episode list data-mal ──
    if (epsHtml) {
      const malIds = [...new Set([...epsHtml.matchAll(/data-mal="(\d+)"/gi)].map(m => m[1]).filter(x => Number(x) > 0))];
      if (malIds.length > 0) {
        lsSet(`koto_ep_mal_${kotoId}`, malIds);
      }
      if (expectedMal && malIds.length > 0 && !malIds.includes(expectedMal)) {
        evictPoisonedKoto(`MAL ID mismatch (expected MAL ${expectedMal}, got [${malIds.join(', ')}])`);
        if (!skipCachedSlugs) {
          return scrapeAniKoto(title, episode, isMovie, animeId, allTitles, language, idMal, isFallback, targetMeta, null, { skipCachedSlugs: true });
        }
        throw new Error(`MAL mismatch on AniKoto for "${title}" (expected ${expectedMal}, got ${malIds.join(',')})`);
      }
    }

    // Direct Boyer-Moore needle search scoped strictly to the opening <a ...> anchor tag
    const epNumStr = String(episode).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const anchorRe = new RegExp(`<a\\b[^>]*\\bdata-num="${epNumStr}"[^>]*>`, 'i');
    const aMatch = epsHtml.match(anchorRe);
    if (aMatch) {
      const mIds = aMatch[0].match(/\bdata-ids="([^"]+)"/i);
      if (mIds) {
        targetIds = mIds[1];
      }
    }

    // Parse & index all episodes into kotoEpMapCache & localStorage for 0ms future lookups
    epMap = new Map();
    const looserRe = /data-num="(\d+)"[^>]*data-ids="([^"]+)"|data-ids="([^"]+)"[^>]*data-num="(\d+)"/g;
    let lMatch;
    while ((lMatch = looserRe.exec(epsHtml)) !== null) {
      const num = parseInt(lMatch[1] || lMatch[4], 10);
      const ids = lMatch[2] || lMatch[3];
      if (!isNaN(num) && ids) {
        epMap.set(num, ids);
      }
    }
    if (epMap.size > 0) {
      kotoEpMapCache.set(kotoId, epMap);
      lsSet(`koto_epmap_${kotoId}`, Object.fromEntries(epMap));
      if (!targetIds && epMap.has(Number(episode))) {
        targetIds = epMap.get(Number(episode));
      }
      const maxKotoEp = Math.max(...epMap.keys());
      if (animeId && maxKotoEp > 0) {
        try {
          localStorage.setItem(`discovered_ep_count_${animeId}`, String(maxKotoEp));
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('anime:discovered_eps', { detail: { animeId, count: maxKotoEp } }));
          }
        } catch (_) { }
      }
    }

    // Ultimate fallback: original regex
    if (!targetIds) {
      const epRe = /data-id="([^"]+)"[^>]*data-num="(\d+)"[^>]*data-slug="[^"]*"[^>]*data-mal="[^"]*"[^>]*data-timestamp="[^"]*"[^>]*data-sub="[^"]*"[^>]*data-dub="[^"]*"[^>]*data-ids="([^"]+)"/g;
      let epMatch;
      while ((epMatch = epRe.exec(epsHtml)) !== null) {
        const epNum = epMatch[2];
        const epIds = epMatch[3];
        if (parseInt(epNum, 10) === parseInt(episode, 10)) {
          targetIds = epIds;
          break;
        }
      }
    }
  }

  if (!targetIds) {
    const maxEpFound = epMap && epMap.size > 0 ? Math.max(...epMap.keys()) : 0;
    throw new Error(`Episode ${episode} not found on AniKoto (max available is ${maxEpFound}) — server hidden`);
  }

  // Get server list
  const srvUrl = `${domain}/ajax/server/list?servers=${encodeURIComponent(targetIds)}`;
  console.log(`[AniKoto] Fetching server list: ${srvUrl}`);
  const srvResp = await clientFetch(srvUrl, {
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
    referer: watchUrl,
    timeout: 6000
  });
  const srvParsed = JSON.parse(srvResp);
  if (srvParsed.status !== 200 || !srvParsed.result) {
    throw new Error(`Failed to load server list for episode ${episode}`);
  }

  const srvHtml = srvParsed.result;
  const sections = srvHtml.split(/<div\s+class="type"/i);
  const rawServers = [];
  for (const sec of sections) {
    const typeMatch = sec.match(/data-type="(sub|dub|hsub|raw)"/i);
    if (!typeMatch) continue;
    const type = typeMatch[1];
    if (type !== 'sub' && type !== 'dub') continue;
    const liRe = /<li[^>]+data-link-id="([^"]+)"[^>]*>([\s\S]+?)<\/li>/g;
    let liMatch;
    while ((liMatch = liRe.exec(sec)) !== null) {
      const linkId = liMatch[1];
      const name = liMatch[2].replace(/<[^>]+>/g, '').trim();
      rawServers.push({ type, linkId, serverName: name });
    }
  }

  if (rawServers.length === 0) {
    throw new Error(`No servers found for episode ${episode} on AniKoto`);
  }

  // Resolve AniHD, MegaPlay, and AniVid from distinct server streams
  // ⚡ NEVER prioritize or map to HD-1 (s=tcdn / TikTok CDN is blocked in multiple regions like India)
  // Instead, AniHD maps to Vidstream-2 (standard clean MegaPlay CDN) or HD-2 (Akirax)
  const ALLOWED_SERVERS = [
    { match: name => /vidstream-?2/i.test(name), label: 'AniHD', isHLS: false },
    { match: name => /vidstream-?1/i.test(name), label: 'AniHD-1', isHLS: false },
    { match: name => name === 'HD-2', label: 'AniHD-B', isHLS: false },
    { match: name => (/vidstream/i.test(name) && !/vidstream-?[12]/i.test(name)) || /mega/i.test(name) || name === 'HD-1', label: 'MegaPlay', isHLS: false },
    { match: name => /vidplay|vidtube/i.test(name), label: 'AniVid', isHLS: false },
  ];

  const filteredServers = [];
  const assignedLinks = new Set();
  for (const allowed of ALLOWED_SERVERS) {
    for (const s of rawServers) {
      const key = `${s.type}_${s.linkId}`;
      if (!assignedLinks.has(key) && allowed.match(s.serverName)) {
        assignedLinks.add(key);
        filteredServers.push({ ...s, label: allowed.label, isHLS: allowed.isHLS });
      }
    }
  }

  if (filteredServers.length === 0) {
    throw new Error(`No AniHD/MegaPlay servers found for episode ${episode} on AniKoto`);
  }

  const resolved = await Promise.allSettled(
    filteredServers.map(async (s) => {
      try {
        const getUrl = `${domain}/ajax/server?get=${encodeURIComponent(s.linkId)}`;
        const resp = await clientFetch(getUrl, {
          headers: { 'X-Requested-With': 'XMLHttpRequest' },
          referer: watchUrl,
          timeout: 3000
        });
        const parsed = JSON.parse(resp);
        let embedUrl = parsed.result?.url || '';
        if (embedUrl.includes('s=tcdn')) {
          try {
            const u = new URL(embedUrl);
            u.searchParams.delete('s');
            embedUrl = u.toString();
          } catch (_) {
            embedUrl = embedUrl.replace(/([?&])s=tcdn(&|$)/g, (_, p1, p2) => (p1 === '?' && p2 === '&' ? '?' : p2 ? p1 : ''));
          }
        }
        if (!embedUrl) return null;

        let serverReferer = domain + '/';
        try {
          if (embedUrl) serverReferer = new URL(embedUrl).origin + '/';
        } catch (_) { }

        const displayName = s.type === 'dub' && !s.label.includes('DUB') ? `${s.label} (DUB)` : s.label;

        return {
          name: displayName,
          videoUrl: formatIframeProxyUrl(embedUrl, domain),
          embedUrl,
          referer: serverReferer,
          type: s.type,
          subtitles: [],
          isHLS: false
        };
      } catch (err) {
        return null;
      }
    })
  );

  const seenKeys = new Set();
  const seenUrls = new Set();
  const servers = resolved
    .filter(r => r.status === 'fulfilled' && r.value)
    .map(r => r.value)
    .filter(srv => {
      const k = `${srv.name}_${srv.type}`;
      if (seenKeys.has(k)) return false;
      const u = (srv.embedUrl || srv.videoUrl || '').trim();
      const uKey = `${srv.type}_${u}`;
      if (u && seenUrls.has(uKey)) return false;
      seenKeys.add(k);
      if (u) seenUrls.add(uKey);
      return true;
    });

  if (servers.length === 0) {
    throw new Error(`Failed to resolve KotoHD/KotoVid stream URLs for episode ${episode}`);
  }

  const maxKotoEpFound = epMap && epMap.size > 0 ? Math.max(...epMap.keys()) : 0;
  const resultData = {
    servers,
    animeTitle,
    slug,
    kotoId,
    ...(expectedMal ? { verifiedMal: expectedMal } : {}),
    ...(maxKotoEpFound > 0 ? { maxKotoEp: maxKotoEpFound } : {})
  };
  kotoEpCache.set(cacheKey, resultData);
  lsSet(`koto_ep_${cacheKey}`, resultData);
  return resultData;
}

// Ã¢â€â‚¬Ã¢â€â‚¬ Animetsu Scraper Ã¢â€â‚¬Ã¢â€â‚¬

// Stream URL cache: animeId/episode/type -> { data, expires } (TTL: 4 hours)
const STREAM_CACHE_TTL_MS = 4 * 60 * 60 * 1000;

function getStreamCache(animeId, episode, sourceType) {
  try {
    const key = `animetsu_stream_${animeId}_${episode}_${sourceType}`;
    const raw = localStorage.getItem(key) || sessionStorage.getItem(key);
    if (!raw) return null;
    const { data, expires } = JSON.parse(raw);
    if (Date.now() > expires) {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
      return null;
    }
    console.log(`[Animetsu] Cache HIT for ${sourceType} ep${episode} ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â instant play`);
    return data;
  } catch { return null; }
}

function setStreamCache(animeId, episode, sourceType, data) {
  try {
    const key = `animetsu_stream_${animeId}_${episode}_${sourceType}`;
    localStorage.setItem(key, JSON.stringify({ data, expires: Date.now() + STREAM_CACHE_TTL_MS }));
  } catch { }
}

// Fetches a stream URL from Animetsu ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â all servers race in PARALLEL, fastest wins.
async function fetchAnimetsuStream(animeId, episode, sourceType) {
  // Check session cache first ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â avoids re-fetching same episode within 25 min
  const cached = getStreamCache(animeId, episode, sourceType);
  if (cached) return cached;

  const proxyBase = 'https://swiftstream.top/proxy';
  const SERVERS = ['hd1', 'vidstream', 'filemoon'];

  const attempts = SERVERS.map(async (server) => {
    const url = `${ANIMETSU}/v2/api/anime/oppai/${animeId}/${episode}?server=${server}&source_type=${sourceType}`;
    const html = await clientFetch(url, { referer: `${ANIMETSU}/watch/${animeId}`, timeout: 12000 });
    const data = JSON.parse(html);
    if (!data.sources?.length) throw new Error(`${server}: no sources`);
    const source = data.sources[0];
    const rawVideoUrl = source.url.startsWith('http') ? source.url : `${proxyBase}${source.url}`;
    console.log(`[Animetsu] ${sourceType} resolved via server: ${server}`);
    return { rawVideoUrl, subs: data.subs || [], server };
  });

  try {
    // Promise.any returns the FIRST fulfilled promise ÃƒÆ’Ã‚Â¢ÃƒÂ¢Ã¢â‚¬Å¡Ã‚Â¬ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â fastest server wins
    const result = await Promise.any(attempts);
    // Cache the result for repeat plays
    setStreamCache(animeId, episode, sourceType, result);
    return result;
  } catch {
    // AggregateError: all servers failed
    return null;
  }
}


export async function scrapeAnimetsu(title, episode, isMovie = false) {
  let best = animetsuSearchCache.get(title);
  if (!best) {
    const cleanTitle = title.replace(/[\u2018\u2019\u0060\u00B4'`']/g, '').replace(/[^a-zA-Z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim(); // Strip all apostrophe variants
    const words = cleanTitle.split(' ').filter(w => w.length > 1);
    let searchQueries = [cleanTitle];
    if (words.length > 2) {
      searchQueries.push(words.slice(0, 3).join(' '));
    }
    searchQueries = [...new Set(searchQueries)].filter(Boolean);

    let results = [];
    for (const query of searchQueries) {
      try {
        const searchUrl = `${ANIMETSU}/v2/api/anime/search/?query=${encodeURIComponent(query)}`;
        const searchHtml = await clientFetch(searchUrl, { referer: `${ANIMETSU}/watch/`, timeout: 10000 });
        const searchData = JSON.parse(searchHtml);
        if (searchData.results && searchData.results.length > 0) {
          searchData.results.forEach(r => {
            results.push({ id: r.id, title: r.title.english || r.title.romaji || r.title.native || '' });
          });
          break;
        }
      } catch { }
    }

    if (!results.length) throw new Error(`Anime not found on Animetsu`);

    best = null;
    let maxScore = -1;
    for (const r of results) {
      const score = titleScore(r.title, title, isMovie);
      if (score > maxScore) { maxScore = score; best = r; }
    }
    if (!best || maxScore < 0.75) throw new Error(`No match on Animetsu (score too low: ${maxScore.toFixed(2)})`);  // Strict threshold prevents wrong-anime matches

    animetsuSearchCache.set(title, best);
  }

  // Use cached episode list if available (saves 1 round-trip per episode click)
  let epsData = animetsuEpsCache.get(best.id);
  if (!epsData) {
    const epsUrl = `${ANIMETSU}/v2/api/anime/eps/${best.id}`;
    const epsHtml = await clientFetch(epsUrl, { referer: `${ANIMETSU}/watch/${best.id}`, timeout: 10000 });
    epsData = JSON.parse(epsHtml);
    if (epsData && epsData.length) {
      animetsuEpsCache.set(best.id, epsData);
    }
  }
  if (!epsData || !epsData.length) throw new Error(`No episodes found`);

  let epItem = null;
  const targetEpNum = Number(episode);
  if (epsData[targetEpNum - 1] && Number(epsData[targetEpNum - 1].ep_num) === targetEpNum) {
    epItem = epsData[targetEpNum - 1];
  } else {
    epItem = epsData.find(x => Number(x.ep_num) === targetEpNum);
  }
  if (!epItem) throw new Error(`Episode not found`);

  // Fetch sub and dub streams in parallel, each trying multiple servers
  const [subResult, dubResult] = await Promise.allSettled([
    fetchAnimetsuStream(best.id, episode, 'sub'),
    fetchAnimetsuStream(best.id, episode, 'dub'),
  ]);

  const servers = [];
  if (subResult.status === 'fulfilled' && subResult.value) {
    const { rawVideoUrl, subs } = subResult.value;
    const videoUrl = formatProxyUrl(rawVideoUrl, `${ANIMETSU}/`);
    const subtitles = subs.map((sub, i) => {
      const absoluteSubUrl = sub.url.startsWith('http') ? sub.url : `${ANIMETSU}${sub.url.startsWith('/') ? '' : '/'}${sub.url}`;
      return {
        id: i,
        label: sub.lang || 'English',
        file: absoluteSubUrl,
        referer: `${ANIMETSU}/`,
      };
    });
    servers.push({ name: 'AniHD', videoUrl, type: 'sub', embedUrl: rawVideoUrl, referer: `${ANIMETSU}/`, subtitles, isHLS: true });
  }
  if (dubResult.status === 'fulfilled' && dubResult.value) {
    const { rawVideoUrl } = dubResult.value;
    const videoUrl = formatProxyUrl(rawVideoUrl, `${ANIMETSU}/`);
    servers.push({ name: 'AniHD (DUB)', videoUrl, type: 'dub', embedUrl: rawVideoUrl, subtitles: [], isHLS: true });
  }

  if (!servers.length) throw new Error(`No sources available from Animetsu for episode ${episode}`);

  return { servers, animeTitle: best.title, slug: best.id };
}
