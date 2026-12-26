// Client-Side Stream API (Way 4)
// High-performance streaming engine with persistent local caching

/**
 * Client-Side Stream API (Way 4)
 * Runs anime stream scraper logic directly in the React frontend.
 * Bypasses CORS via Capacitor native network stack, routing HLS segments
 * through a lightweight Cloudflare Worker header proxy if configured.
 */

import { scrapeAniNeko, scrapeMegaVid, scrapeAniWaves, scrapeAniKoto, clientFetch, formatSubtitleProxyUrl, extractWavesDirectStream, deobfuscateZokoBlob } from './scrapers.js';
import { scrapeHStream, scrapeHentaiCity } from './adultScraper.js';
import { resolveMegaPlayStream } from '../utils/megaplayDecrypt.js';
import { resolveVidPlayStream, isVidPlayEmbed } from '../utils/vidplayDecrypt.js';
import { scrapeEmbedDirectly, unpackUniversalJS } from './embedScraper.js';
import { getNetworkProfile } from '../utils/networkSpeed.js';
import { extractSeasonNumber, saveVerifiedSlug, getVerifiedSlug } from '../utils/slugMatcher.js';
import { reportSuccessfulPlay, getCloudStream, reportCloudStream, getCdnHealthPenalty } from '../utils/slugMapClient.js';
import { getEpisodeDubAvailability, setEpisodeDubAvailability, getServerFamily, getCanonicalFamilyRank, isFamilyStreamContaminated, sortServers, noteStreamCacheBase, hasStreamCacheForBase } from '../utils/animeStreamUtils.js';
import { getSessionPreferredTrack } from '../utils/serverSessionManager.js';
import { Capacitor, CapacitorHttp, getAniPlayNative } from '../utils/nativeHttp.js';
import { pruneStreamCacheNamespace } from '../utils/cache.js';
import { sanitizeSkipInterval, extractIntervalsFromChapters } from './skipTimes.js';
const registerPlugin = () => null;

const clientStreamCache = new Map();
const CACHE_TTL = 12 * 60 * 60 * 1000; // 12 hours cache life for provider metadata
const TOKEN_CACHE_TTL = 20 * 60 * 1000; // 20 minutes max for signed CDN URLs with tokens

// ── Global Session Dead Stream & Dead Server Registry ──
// Filters out any dead stream links (403, 404, 500, network errors, timeouts, or stall errors)
// so the app NEVER keeps retrying dead links or showing broken servers.
const sessionDeadUrls = new Set();
const sessionDeadServerKeys = new Set();
const urlCooldowns = new Map();
const serverCooldowns = new Map();

const normalizeCooldownUrl = (url) => {
  if (!url || typeof url !== 'string') return [];
  const clean = url.trim();
  if (!clean) return [];
  const keys = [clean];
  try {
    const parsed = new URL(clean);
    keys.push(parsed.origin + parsed.pathname);
  } catch (_) { }
  return keys;
};

const getCooldownServerKey = (server, episodeContext = null) => {
  if (!server) return '';
  const ep = episodeContext || '';
  const trk = (server.type || 'sub').toLowerCase();
  const fam = server.family || getServerFamily(server) || '';
  return `${ep}_${server.name || ''}_${trk}_${fam}`;
};

export function markUrlCooldown(url, durationMs = 60_000) {
  const until = Date.now() + Math.max(5_000, durationMs);
  for (const k of normalizeCooldownUrl(url)) {
    urlCooldowns.set(k, until);
  }
}

export function isUrlOnCooldown(url) {
  const now = Date.now();
  for (const k of normalizeCooldownUrl(url)) {
    const until = urlCooldowns.get(k);
    if (until && until > now) return true;
    if (until && until <= now) urlCooldowns.delete(k);
  }
  return false;
}

export function markServerCooldown(server, episodeContext = null, durationMs = 60_000) {
  const sKey = getCooldownServerKey(server, episodeContext);
  const until = Date.now() + Math.max(5_000, durationMs);
  if (sKey) serverCooldowns.set(sKey, until);
  if (server?.videoUrl) markUrlCooldown(server.videoUrl, durationMs);
  return until;
}

export function getServerCooldownUntil(server, episodeContext = null) {
  const now = Date.now();
  const sKey = getCooldownServerKey(server, episodeContext);
  const srvUntil = sKey ? (serverCooldowns.get(sKey) || 0) : 0;
  if (srvUntil && srvUntil <= now) serverCooldowns.delete(sKey);
  let urlUntil = 0;
  for (const k of normalizeCooldownUrl(server?.videoUrl)) {
    const u = urlCooldowns.get(k) || 0;
    if (u > now) urlUntil = Math.max(urlUntil, u);
  }
  const activeUntil = Math.max(srvUntil > now ? srvUntil : 0, urlUntil);
  return activeUntil;
}

export function isServerOnCooldown(server, episodeContext = null) {
  return getServerCooldownUntil(server, episodeContext) > Date.now();
}

export function clearServerCooldown(server, episodeContext = null) {
  const sKey = getCooldownServerKey(server, episodeContext);
  if (sKey) serverCooldowns.delete(sKey);
  for (const k of normalizeCooldownUrl(server?.videoUrl)) {
    urlCooldowns.delete(k);
  }
  for (const k of normalizeCooldownUrl(server?.embedUrl)) {
    urlCooldowns.delete(k);
  }
}

export function rankWorkingServers(serverList, episodeContext = null) {
  const working = filterWorkingServers(serverList, episodeContext);
  const now = Date.now();
  return working
    .map((s, idx) => ({
      srv: s,
      idx,
      cdUntil: Math.max(s._cooldownUntil || 0, getServerCooldownUntil(s, episodeContext)),
      qoePenalty: getCdnHealthPenalty(s),
    }))
    .sort((a, b) => {
      const aHot = a.cdUntil > now ? 1 : 0;
      const bHot = b.cdUntil > now ? 1 : 0;
      if (aHot !== bHot) return aHot - bHot;
      if (Math.abs(a.qoePenalty - b.qoePenalty) >= 0.45) {
        return a.qoePenalty - b.qoePenalty;
      }
      return a.idx - b.idx;
    })
    .map(x => x.srv);
}

export function markStreamUrlDead(url, serverKey = null) {
  if (url && typeof url === 'string') {
    const clean = url.trim();
    if (clean) {
      sessionDeadUrls.add(clean);
      try {
        const parsed = new URL(clean);
        sessionDeadUrls.add(parsed.origin + parsed.pathname);
      } catch (_) { }
    }
  }

  if (serverKey && typeof serverKey === 'string' && serverKey.trim()) {
    sessionDeadServerKeys.add(serverKey.trim());
  }

  // Purge from clientStreamCache immediately
  for (const [k, v] of clientStreamCache.entries()) {
    if (v?.data?.servers && Array.isArray(v.data.servers)) {
      v.data.servers = v.data.servers.filter(s => {
        if (s.videoUrl && isStreamUrlDead(s.videoUrl)) return false;
        if (s.embedUrl && isStreamUrlDead(s.embedUrl)) return false;
        return true;
      });
    }
  }

  // Purge from browser localStorage and sessionStorage
  if (typeof localStorage !== 'undefined') {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('stream_v30_') || key.startsWith('res_srv_v30_'))) {
          const raw = localStorage.getItem(key);
          if (raw && ((url && raw.includes(url)) || (serverKey && raw.includes(serverKey)))) {
            localStorage.removeItem(key);
          }
        }
      }
    } catch (_) { }
  }
}

export function isStreamUrlDead(url, serverKey = null) {
  if (url && typeof url === 'string') {
    const clean = url.trim();
    if (sessionDeadUrls.has(clean)) return true;
    try {
      const parsed = new URL(clean);
      if (sessionDeadUrls.has(parsed.origin + parsed.pathname)) return true;
    } catch (_) { }
  }
  if (serverKey && sessionDeadServerKeys.has(serverKey)) return true;
  return false;
}

export function filterWorkingServers(serverList, episodeContext = null) {
  if (!Array.isArray(serverList)) return [];
  return serverList.filter(s => {
    if (!s) return false;
    if (s.videoUrl && isStreamUrlDead(s.videoUrl)) return false;
    if (s.embedUrl && isStreamUrlDead(s.embedUrl)) return false;
    if (episodeContext) {
      const epKey = `${episodeContext}_${s.name || ''}_${s.type || ''}_${s.family || ''}`;
      if (sessionDeadServerKeys.has(epKey)) return false;
    }
    return true;
  });
}

// Defer legacy cache purge well past cold startup and run once per install version
if (typeof localStorage !== 'undefined') {
  setTimeout(() => {
    try {
      const PURGE_KEY = 'aniplay_stream_v32_legacy_purged_v1';
      if (localStorage.getItem(PURGE_KEY) === '1') return;
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && (
          k.startsWith('stream_v') && !k.startsWith('stream_v32_') ||
          k.startsWith('res_srv_') && !k.startsWith('res_srv_v30_') ||
          k.startsWith('neko_ep_') && !k.startsWith('neko_ep_v30_') ||
          k.startsWith('waves_servers_') && !k.startsWith('waves_servers_v30_') ||
          k.startsWith('ep_subs_v1_') ||
          k.includes('212503') ||
          k.toLowerCase().includes('animo') ||
          k.toLowerCase().includes('abyss')
        )) {
          localStorage.removeItem(k);
        }
      }
      localStorage.setItem(PURGE_KEY, '1');
    } catch (_) { }
  }, 2500);
}

/**
 * Strict validator for genuine direct video streams (HLS/MP4).
 * Returns false for iframe/embed pages (e.g. megaplay.buzz/stream/..., echovideo.ru/embed/...).
 */
export function isDirectStreamUrl(url) {
  if (!url || typeof url !== 'string') return false;
  if (isStreamUrlDead(url)) return false;
  if (!url.startsWith('http') && !url.startsWith('/api/stream/')) return false;
  const low = url.toLowerCase();
  if (low.includes('proxy/iframe') || low.includes('proxy/placeholder')) return false;
  if (low.includes('megaplay.buzz/stream/') || low.includes('megaplay.buzz/videojs/')) return false;
  if (low.includes('/embed') || low.includes('echovideo.ru/embed')) return false;
  if (low.includes('anineko.to/watch') || low.includes('anineko.es/watch')) return false;
  return (
    low.includes('.m3u8') ||
    low.includes('/master.txt') ||
    low.includes('megavid.se/') ||
    low.includes('/cdn/') ||
    low.includes('.mp4') ||
    low.includes('.webm') ||
    low.includes('token=') ||
    low.includes('savedly.net') ||
    low.includes('cdn.') ||
    low.includes('/sora/') ||
    low.includes('sssrr.org') ||
    low.includes('trycloudflare.com') ||
    low.includes('/api/stream/') ||
    low.includes('stream/segment') ||
    low.includes('stream/hls') ||
    low.includes('1anime.site/stream/') ||
    low.includes('1anime.site/videos/')
  );
}

// â”€â”€ Slug Persistence Cache â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// After successfully resolving a slug for an anime on any scraper, persist it
// in localStorage. Next time the scraper skips the slow title-search step and
// jumps directly to the episode fetch â€” turns ~1.5s search â†’ ~150ms direct.
const SLUG_CACHE_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days

export function getPersistedSlug(animeId, provider) {
  if (!animeId || !provider) return null;
  try {
    const raw = localStorage.getItem(`ani_slug_${provider}_${animeId}`);
    if (!raw) return null;
    const { slug, expires } = JSON.parse(raw);
    if (Date.now() > expires) { localStorage.removeItem(`ani_slug_${provider}_${animeId}`); return null; }
    return slug;
  } catch { return null; }
}

export function persistSlug(animeId, provider, slug) {
  if (!animeId || !provider || !slug) return;
  try {
    localStorage.setItem(`ani_slug_${provider}_${animeId}`,
      JSON.stringify({ slug, expires: Date.now() + SLUG_CACHE_TTL }));
  } catch { }
}

function runWithTimeout(promise, ms, name) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Timeout: ${name}`)), ms))
  ]);
}

/**
 * Adaptive timeout â€” scales based on real network speed.
 * On fast networks (4G/WiFi) keeps original fast timeouts for instant playback.
 * On slow networks (2G/3G/KBs) extends timeouts so scrapers can still complete.
 * This is how YouTube shows all quality options even on 2G.
 */
function getAdaptiveTimeout(baseMs) {
  try {
    const net = getNetworkProfile();
    if (net.isCriticalSlow) return baseMs * 5;   // 2G / < 0.8 Mbps â†’ 5Ã— (e.g. 4500 â†’ 22500ms)
    if (net.isSlow) return baseMs * 3;   // 3G / < 2 Mbps  â†’ 3Ã— (e.g. 4500 â†’ 13500ms)
    return baseMs;                               // 4G / WiFi      â†’ keep original
  } catch { return baseMs; }
}

/**
 * Known server placeholders â€” these are shown INSTANTLY in the UI while scraping runs.
 * Same approach YouTube uses: show all quality options immediately, resolve URLs lazily.
 * Placeholders have isPlaceholder=true so the UI can show a loading spinner on them.
 */
const KNOWN_SERVER_PLACEHOLDERS = [
  { name: 'MegaVid', type: 'sub', isPlaceholder: true },
  { name: 'MegaVid', type: 'dub', isPlaceholder: true },
  { name: 'AniHD', type: 'sub', isPlaceholder: true },
  { name: 'AniHD', type: 'dub', isPlaceholder: true },
  { name: 'MegaPlay', type: 'sub', isPlaceholder: true },
];

export const KNOWN_ADULT_SERVER_PLACEHOLDERS = [
  { name: 'HStream-HD', type: 'sub', isPlaceholder: true },
  { name: 'HentaiCity', type: 'sub', isPlaceholder: true },
];

/**
 * Universal adult / hentai content detector.
 * Checks official AniList isAdult flag, Hentai genres, tags, and ratings.
 */
export function checkIsAdultAnime(anime) {
  if (!anime) return false;
  if (String(anime.id) === '2697') return true;
  if (anime.isAdult === true) return true;
  if (Array.isArray(anime.genres) && anime.genres.some(g => typeof g === 'string' && /hentai|erotica/i.test(g))) return true;
  if (Array.isArray(anime.tags) && anime.tags.some(t => {
    const name = typeof t === 'string' ? t : (t?.name || '');
    return /hentai|erotica/i.test(name) || t?.isAdult === true;
  })) return true;
  if (typeof anime.rating === 'string' && /r18|rx/i.test(anime.rating)) return true;
  const titles = [anime.title?.romaji, anime.title?.english, ...(anime.synonyms || [])].filter(Boolean);
  if (titles.some(t => /donburi kazoku|like mother.*like daughter/i.test(t))) return true;
  return false;
}

/**
 * Detects whether a candidate stream URL or embed URL belongs to a different episode of this anime.
 * Checks both explicit URL episode tags (e.g. Episode_1 vs ep 3) and all other cached episodes
 * in memory and localStorage. If a collision is found, returns true (duplicate / contaminated).
 */
export function isCrossEpisodeDuplicate(anime, episode, url) {
  if (!anime || !episode || !url || typeof url !== 'string') return false;
  const epNum = Number(episode);
  if (isNaN(epNum) || epNum <= 0) return false;

  const urlNorm = url.trim().toLowerCase();
  if (!urlNorm) return false;

  // 1. Explicit Episode Tag Mismatch Check
  const tagMatch = urlNorm.match(/(?:_episode_|[\/-]episode[\/-]|[\/-]ep[\.\/-]|(?:[?&]ep=))(\d+)(?:[_\.\/-]|$)/i);
  if (tagMatch) {
    const taggedEp = Number(tagMatch[1]);
    if (taggedEp > 0 && taggedEp !== epNum) {
      console.warn(`[CrossEpisodeGuard] Tagged mismatch: URL has ep ${taggedEp}, expected ep ${epNum}`);
      return true;
    }
  }

  // 2. Cross-Episode Memory & LocalStorage Cache Check
  const baseKey = anime?.id || anime?.idMal || anime?.title?.romaji || 'unknown';

  const getStreamSignature = (rawUrl) => {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const clean = rawUrl.split('?')[0].trim().toLowerCase();
    const parts = clean.split('/').filter(Boolean);
    if (parts.length >= 2) {
      return parts.slice(-2).join('/');
    }
    return clean;
  };

  const candidateSig = getStreamSignature(url);
  const knownOtherUrls = new Set();

  // Scan in-memory cache
  for (const [key, val] of clientStreamCache.entries()) {
    if (key.startsWith(`${baseKey}-`)) {
      const keyEp = Number(key.replace(`${baseKey}-`, ''));
      if (keyEp > 0 && keyEp !== epNum) {
        const srvs = val?.data?.servers || [];
        srvs.forEach(s => {
          if (s.videoUrl) {
            knownOtherUrls.add(s.videoUrl.trim().toLowerCase());
            const sig = getStreamSignature(s.videoUrl);
            if (sig) knownOtherUrls.add(sig);
          }
          if (s.embedUrl) {
            knownOtherUrls.add(s.embedUrl.trim().toLowerCase());
          }
        });
      }
    }
  }

  // Scan localStorage cache for all other episodes of this anime
  if (!hasStreamCacheForBase(baseKey)) {
    return false;
  }

  try {
    const prefix32 = `stream_v32_cache_${baseKey}-`;
    const prefix28 = `stream_v28_cache_${baseKey}-`;
    const prefix27 = `stream_v27_cache_${baseKey}-`;
    const len = localStorage.length;
    for (let i = 0; i < len; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      let otherEp = 0;
      if (k.startsWith(prefix32)) {
        otherEp = Number(k.substring(prefix32.length));
      } else if (k.startsWith(prefix28)) {
        otherEp = Number(k.substring(prefix28.length));
      } else if (k.startsWith(prefix27)) {
        otherEp = Number(k.substring(prefix27.length));
      }
      if (otherEp > 0 && otherEp !== epNum) {
        try {
          const raw = localStorage.getItem(k);
          if (raw) {
            const parsed = JSON.parse(raw);
            const srvs = parsed?.data?.servers || [];
            srvs.forEach(s => {
              if (s.videoUrl) {
                knownOtherUrls.add(s.videoUrl.trim().toLowerCase());
                const sig = getStreamSignature(s.videoUrl);
                if (sig) knownOtherUrls.add(sig);
              }
              if (s.embedUrl) {
                knownOtherUrls.add(s.embedUrl.trim().toLowerCase());
              }
            });
          }
        } catch (_) { }
      }
    }
  } catch (_) { }

  if (knownOtherUrls.has(urlNorm)) {
    console.warn(`[CrossEpisodeGuard] Collision detected: stream URL identical to another episode of anime ${baseKey}!`);
    return true;
  }

  if (candidateSig && knownOtherUrls.has(candidateSig)) {
    console.warn(`[CrossEpisodeGuard] Collision detected: stream signature "${candidateSig}" identical to another episode!`);
    return true;
  }

  return false;
}

export function getCachedServers(anime, episode) {
  const cacheKey = `${anime?.id || anime?.idMal || anime?.title?.romaji || 'unknown'}-${episode}`;

  const validateResult = (data) => {
    if (!data) return null;
    if (data.servers && Array.isArray(data.servers)) {
      data.servers = data.servers.filter(s => {
        const n = (s.name || '').toLowerCase();
        const u = ((s.videoUrl || '') + ' ' + (s.embedUrl || '')).toLowerCase();
        if (n.includes('abyss') || n.includes('animo') || u.includes('abyssplayer') || u.includes('sssrr.org')) return false;
        // Purge any dead URLs or dead servers
        if (s.videoUrl && isStreamUrlDead(s.videoUrl)) return false;
        if (s.embedUrl && isStreamUrlDead(s.embedUrl)) return false;
        const sKey = `${s.name || ''}_${s.type || ''}_${s.family || ''}`;
        if (sessionDeadServerKeys.has(sKey)) return false;
        // Purge any legacy Hindi servers completely
        if (s.type === 'hindi' || s.isHindi || n.includes('hindi') || n.includes('dekho') || n.includes('salt') || (s.family || '').startsWith('hindi_')) return false;
        // Purge legacy duplicated fake (DUB) entries cached by older adult scrapers
        if ((n.includes('hstream') || n.includes('hentaicity')) && (s.type || '').toLowerCase() === 'dub' && !/\b(eng(?:lish)?\s*dub(?:bed)?|dubbed|dub)\b/i.test(`${s.embedUrl || ''} ${s.videoUrl || ''}`)) return false;

        // Purge expired signed CDN tokens
        const expMatch = u.match(/[?&]expires=(\d+)/i) || u.match(/[?&]exp=(\d+)/i);
        if (expMatch) {
          const expSec = Number(expMatch[1]);
          if (expSec > 0 && Math.floor(Date.now() / 1000) >= expSec - 60) return false;
        }

        return true;
      });
    }
    const epNum = Number(episode);
    if (data.episode && Number(data.episode) !== epNum) {
      console.warn(`[getCachedServers] Episode mismatch in cache for ${cacheKey} (has ep ${data.episode}, requested ${epNum}) — invalidating`);
      invalidateStreamCache(anime, episode);
      return null;
    }
    if (data.servers && Array.isArray(data.servers)) {
      data.servers = data.servers.filter(s => {
        if (s.episode && Number(s.episode) !== epNum) {
          console.warn(`[getCachedServers] Stripping server "${s.name}" with mismatched ep ${s.episode} (expected ${epNum})`);
          return false;
        }
        return true;
      });
    }
    if (data.servers?.length > 0) {
      // ⚡ Cross-Episode Anti-Contamination Filter:
      // Strip any server whose videoUrl or embedUrl collides with another episode!
      data.servers = data.servers.filter(s => {
        if (s.videoUrl && isCrossEpisodeDuplicate(anime, episode, s.videoUrl)) {
          console.warn(`[getCachedServers] Stripping server "${s.name}" for ep ${episode}: stream collides with another episode!`);
          return false;
        }
        if (s.embedUrl && isCrossEpisodeDuplicate(anime, episode, s.embedUrl)) {
          console.warn(`[getCachedServers] Stripping server "${s.name}" for ep ${episode}: embed collides with another episode!`);
          return false;
        }
        const fam = s.family || getServerFamily(s);
        if (s.videoUrl && isFamilyStreamContaminated(fam, s.videoUrl)) {
          console.warn(`[getCachedServers] Stripping contaminated stream for server "${s.name}" (${fam})`);
          s.videoUrl = '';
          s.isHLS = false;
        }
        if (s.embedUrl && isFamilyStreamContaminated(fam, s.embedUrl)) {
          return false;
        }
        return true;
      });

      if (data.servers.length === 0) {
        console.warn(`[getCachedServers] Purging cache for ep ${episode}: all servers were cross-episode collisions!`);
        invalidateStreamCache(anime, episode);
        return null;
      }
    }
    return data;
  };

  if (clientStreamCache.has(cacheKey)) {
    const cached = clientStreamCache.get(cacheKey);
    if (!cached.data?.isPartial) {
      const hasTokenizedUrl = cached.data?.servers?.some(s => s.videoUrl && (s.videoUrl.includes('token=') || s.videoUrl.includes('.m3u8')));
      const effectiveTtl = hasTokenizedUrl ? TOKEN_CACHE_TTL : CACHE_TTL;
      if (Date.now() - cached.timestamp < effectiveTtl) {
        return validateResult(cached.data);
      } else {
        clientStreamCache.delete(cacheKey);
      }
    }
  }
  // Check localStorage persistence (0.05ms instant hit across app restarts)
  try {
    const raw = localStorage.getItem(`stream_v32_cache_${cacheKey}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.data?.isPartial) {
        localStorage.removeItem(`stream_v32_cache_${cacheKey}`);
        return null;
      }
      const hasTokenizedUrl = parsed.data?.servers?.some(s => s.videoUrl && (s.videoUrl.includes('token=') || s.videoUrl.includes('.m3u8')));
      const effectiveTtl = hasTokenizedUrl ? TOKEN_CACHE_TTL : CACHE_TTL;
      if (Date.now() - parsed.timestamp < effectiveTtl) {
        clientStreamCache.set(cacheKey, parsed);
        if (anime?.id && parsed.data?.servers) {
          const hasDub = parsed.data.servers.some(s => s.type === 'dub');
          setEpisodeDubAvailability(anime.id, episode, hasDub);
        }
        return validateResult(parsed.data);
      } else {
        localStorage.removeItem(`stream_v32_cache_${cacheKey}`);
      }
    }
  } catch { }
  return null;
}

/** Invalidates the in-memory and persisted stream cache for the given anime + episode. */
export function invalidateStreamCache(anime, episode) {
  const cacheKey = `${anime?.id || anime?.idMal || anime?.title?.romaji || 'unknown'}-${episode}`;
  clientStreamCache.delete(cacheKey);
  try {
    localStorage.removeItem(`stream_v32_cache_${cacheKey}`);
    localStorage.removeItem(`stream_v30_cache_${cacheKey}`);
    localStorage.removeItem(`stream_v28_cache_${cacheKey}`);
    localStorage.removeItem(`stream_v27_cache_${cacheKey}`);
    localStorage.removeItem(`stream_v26_cache_${cacheKey}`);
    localStorage.removeItem(`stream_v25_cache_${cacheKey}`);
    localStorage.removeItem(`stream_v24_cache_${cacheKey}`);
    localStorage.removeItem(`stream_v23_cache_${cacheKey}`);
    localStorage.removeItem(`stream_v22_cache_${cacheKey}`);
    localStorage.removeItem(`stream_v21_cache_${cacheKey}`);
    localStorage.removeItem(`stream_v20_cache_${cacheKey}`);
    localStorage.removeItem(`stream_v19_cache_${cacheKey}`);
    localStorage.removeItem(`stream_v17_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v32_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v30_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v28_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v27_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v26_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v25_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v24_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v23_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v22_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v21_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v20_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v19_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v17_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v16_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v15_cache_${cacheKey}`);
    sessionStorage.removeItem(`stream_v9_cache_${cacheKey}`);
  } catch { }
  console.log(`[ClientEngine] Invalidated stream cache for: ${cacheKey}`);
}

/**
 * Persists an episode's servers, merging with already cached ones and keeping direct HLS streams.
 */
export function saveCachedServers(anime, episode, servers, isPartial = false) {
  if (!anime || !episode || !servers || servers.length === 0) return;
  const cacheKey = `${anime?.id || anime?.idMal || anime?.title?.romaji || 'unknown'}-${episode}`;

  let existingServers = [];
  if (clientStreamCache.has(cacheKey)) {
    existingServers = clientStreamCache.get(cacheKey)?.data?.servers || [];
  } else {
    try {
      const raw = localStorage.getItem(`stream_v32_cache_${cacheKey}`);
      if (raw) {
        existingServers = JSON.parse(raw)?.data?.servers || [];
      }
    } catch { }
  }

  const merged = [...servers].filter(s => {
    const n = (s?.name || '').toLowerCase();
    if (s.type === 'hindi' || s.isHindi || n.includes('hindi') || n.includes('dekho') || n.includes('salt') || (s.family || '').startsWith('hindi_')) return false;
    if (s.videoUrl && isCrossEpisodeDuplicate(anime, episode, s.videoUrl)) return false;
    if (s.embedUrl && isCrossEpisodeDuplicate(anime, episode, s.embedUrl)) return false;
    const fam = s?.family || getServerFamily(s);
    if (s?.videoUrl && isFamilyStreamContaminated(fam, s.videoUrl)) {
      s.videoUrl = '';
      s.isHLS = false;
    }
    if (s?.embedUrl && isFamilyStreamContaminated(fam, s.embedUrl)) return false;
    return true;
  }).map(s => ({
    ...s,
    episode: Number(episode)
  }));
  for (const ex of existingServers) {
    const exName = (ex.name || '').trim().toLowerCase();
    if (ex.type === 'hindi' || ex.isHindi || exName.includes('hindi') || exName.includes('dekho') || exName.includes('salt') || (ex.family || '').startsWith('hindi_')) continue;
    if (ex.videoUrl && isCrossEpisodeDuplicate(anime, episode, ex.videoUrl)) continue;
    if (ex.embedUrl && isCrossEpisodeDuplicate(anime, episode, ex.embedUrl)) continue;
    const exType = (ex.type || 'sub').trim().toLowerCase();
    const exFamily = ex.family || getServerFamily(ex);
    const matchIdx = merged.findIndex(m => {
      const mFamily = m.family || getServerFamily(m);
      if (mFamily && exFamily && mFamily !== exFamily) return false;
      return (m.name || '').trim().toLowerCase() === exName &&
        (m.type || 'sub').trim().toLowerCase() === exType;
    });
    if (matchIdx === -1) {
      merged.push({ ...ex, episode: Number(episode) });
    } else {
      // PRESERVE SUBTITLES & SKIP INTERVALS: Carry existing subtitles and timestamps over if merged lacks them!
      if ((!merged[matchIdx].subtitles || merged[matchIdx].subtitles.length === 0) && ex.subtitles?.length > 0) {
        merged[matchIdx].subtitles = ex.subtitles;
      }
      if (!merged[matchIdx].introInterval && ex.introInterval) {
        merged[matchIdx].introInterval = ex.introInterval;
      }
      if (!merged[matchIdx].outroInterval && ex.outroInterval) {
        merged[matchIdx].outroInterval = ex.outroInterval;
      }
      if (ex.isHLS && isDirectStreamUrl(ex.videoUrl) && !merged[matchIdx].isHLS) {
        // Keep previously resolved direct HLS stream ONLY if embed URLs match and NOT cross-episode duplicate or contaminated
        const isEmbedMatch = ex.embedUrl && merged[matchIdx].embedUrl && ex.embedUrl === merged[matchIdx].embedUrl;
        const isSafe = !isCrossEpisodeDuplicate(anime, episode, ex.videoUrl) && !isFamilyStreamContaminated(exFamily, ex.videoUrl);
        if (isEmbedMatch && isSafe) {
          merged[matchIdx] = { ...merged[matchIdx], ...ex, episode: Number(episode) };
        }
      }
    }
  }

  const hasS1Sub = merged.some(s => (s.family === 'anihd' || s.name === 'S1' || (s.name || '').includes('Server 1')) && (s.type || 'sub') === 'sub');
  const hasS2Sub = merged.some(s => (s.family === 'waves' || s.name === 'S2' || (s.name || '').includes('Server 2')) && (s.type || 'sub') === 'sub');
  const effectivePartial = Boolean(isPartial || !(hasS1Sub && hasS2Sub));
  const resultData = {
    ok: true,
    episode: Number(episode),
    servers: merged,
    animeTitle: anime?.title?.romaji || anime?.title?.english || 'Anime',
    isPartial: effectivePartial,
  };

  const entry = { data: resultData, timestamp: Date.now() };
  clientStreamCache.set(cacheKey, entry);
  try {
    const serialized = JSON.stringify(entry);
    localStorage.setItem(`stream_v32_cache_${cacheKey}`, serialized);
    sessionStorage.setItem(`stream_v32_cache_${cacheKey}`, serialized);
    noteStreamCacheBase(anime);
    pruneStreamCacheNamespace(cacheKey, serialized);
    if (anime?.id && merged.length > 0) {
      const hasDub = merged.some(s => s.type === 'dub');
      setEpisodeDubAvailability(anime.id, episode, hasDub);
      if (!effectivePartial && hasDub) {
        localStorage.setItem(`anime_has_dub_${anime.id}`, 'true');
      }
    }
  } catch { }
}

/**
 * Updates a single resolved direct server in the episode cache so reloads are 0ms instant!
 */
export function updateCachedEpisodeServer(anime, episode, resolvedServer) {
  if (!anime || !episode || !resolvedServer?.videoUrl || !isDirectStreamUrl(resolvedServer.videoUrl)) return;
  if (isCrossEpisodeDuplicate(anime, episode, resolvedServer.videoUrl)) {
    console.warn(`[updateCachedEpisodeServer] Aborted cache update for ep ${episode}: URL collides with another episode!`);
    return;
  }
  const resFamily = resolvedServer.family || getServerFamily(resolvedServer);
  if (isFamilyStreamContaminated(resFamily, resolvedServer.videoUrl)) {
    console.warn(`[updateCachedEpisodeServer] Aborted cache update for ep ${episode}: URL contaminated for family ${resFamily}!`);
    return;
  }
  const cacheKey = `${anime?.id || anime?.idMal || anime?.title?.romaji || 'unknown'}-${episode}`;

  let entry = clientStreamCache.get(cacheKey);
  if (!entry) {
    try {
      const raw = localStorage.getItem(`stream_v32_cache_${cacheKey}`);
      if (raw) entry = JSON.parse(raw);
    } catch { }
  }

  if (entry?.data?.servers) {
    entry.data.episode = Number(episode);
    const targetName = (resolvedServer.name || '').trim().toLowerCase();
    const targetType = (resolvedServer.type || 'sub').trim().toLowerCase();
    let updated = false;

    entry.data.servers = entry.data.servers.map(s => {
      const sName = (s.name || '').trim().toLowerCase();
      const sType = (s.type || 'sub').trim().toLowerCase();
      const sFamily = s.family || getServerFamily(s);
      // Strictly prevent cross-family overwrite!
      if (sFamily && resFamily && sFamily !== resFamily) return s;
      if (sName === targetName && sType === targetType) {
        updated = true;
        return {
          ...s,
          episode: Number(episode),
          videoUrl: resolvedServer.videoUrl,
          isHLS: Boolean(resolvedServer.isHLS),
          subtitles: (resolvedServer.subtitles?.length > 0) ? resolvedServer.subtitles : s.subtitles,
          chapters: (resolvedServer.chapters?.length > 0) ? resolvedServer.chapters : s.chapters,
          introInterval: resolvedServer.introInterval || s.introInterval || null,
          outroInterval: resolvedServer.outroInterval || s.outroInterval || null,
          referer: resolvedServer.referer || s.referer,
          _subtitlesPending: false
        };
      }
      return s;
    });

    if (!updated) {
      entry.data.servers.push({
        ...resolvedServer,
        episode: Number(episode),
        isHLS: Boolean(resolvedServer.isHLS),
        _subtitlesPending: false
      });
    }

    entry.timestamp = Date.now();
    clientStreamCache.set(cacheKey, entry);
    try {
      const serialized = JSON.stringify(entry);
      localStorage.setItem(`stream_v32_cache_${cacheKey}`, serialized);
      sessionStorage.setItem(`stream_v32_cache_${cacheKey}`, serialized);
      pruneStreamCacheNamespace(cacheKey, serialized);
    } catch { }
  }
}

// Persistent in-memory cache for lazily resolved single server streams
const resolvedServerStreamCache = new Map();
const inFlightResolutions = new Map();
const resolvedUrlStreamCache = new Map();

// â”€â”€ Episode Subtitles Persistent Cache â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const episodeSubtitlesCache = new Map();
const EPISODE_SUBS_CACHE_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days

export function getEpisodeSubtitles(animeId, episode) {
  if (!animeId || !episode) return [];
  const key = `${animeId}_${episode}`;
  if (episodeSubtitlesCache.has(key)) {
    return episodeSubtitlesCache.get(key);
  }
  try {
    const raw = localStorage.getItem(`ep_subs_v2_${key}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (!parsed.expires || Date.now() < parsed.expires) {
        if (Array.isArray(parsed.subtitles) && parsed.subtitles.length > 0) {
          episodeSubtitlesCache.set(key, parsed.subtitles);
          return parsed.subtitles;
        }
      } else {
        localStorage.removeItem(`ep_subs_v2_${key}`);
      }
    }
  } catch (_) { }
  return [];
}

export function saveEpisodeSubtitles(animeId, episode, subtitles) {
  if (!animeId || !episode || !Array.isArray(subtitles) || subtitles.length === 0) return;
  const key = `${animeId}_${episode}`;
  const existing = getEpisodeSubtitles(animeId, episode) || [];

  const seenUrls = new Set(existing.map(s => s.file || s.url));
  const merged = [...existing];
  for (const s of subtitles) {
    const url = s.file || s.url;
    if (url && !seenUrls.has(url)) {
      seenUrls.add(url);
      merged.push(s);
    }
  }

  episodeSubtitlesCache.set(key, merged);
  try {
    localStorage.setItem(`ep_subs_v2_${key}`, JSON.stringify({
      subtitles: merged,
      expires: Date.now() + EPISODE_SUBS_CACHE_TTL
    }));
  } catch (_) { }
}

/**
 * Quietly retrieves English dialogue subtitles in background for dub playback
 * without blocking or conflicting with video stream initial load.
 */
export async function fetchSubtitlesForEpisode(anime, episode, knownServer = null) {
  if (!anime || !episode) return [];
  const animeId = anime?.id || anime?.idMal || anime?.title?.romaji || 'anime';
  const cached = getEpisodeSubtitles(animeId, episode);
  if (cached && cached.length > 0) return cached;

  // Strategy 0: Instant hit if any already-cached server for this episode has AniHD or MegaPlay subtitles
  try {
    const cachedData = getCachedServers(anime, episode);
    if (cachedData?.servers?.length > 0) {
      for (const s of cachedData.servers) {
        const sName = (s.originalName || s.name || '').toLowerCase();
        if (sName.includes('anihd') || sName.includes('megaplay') || sName.includes('server 1')) {
          if (s.subtitles && Array.isArray(s.subtitles) && s.subtitles.length > 0) {
            saveEpisodeSubtitles(animeId, episode, s.subtitles);
            return s.subtitles;
          }
        }
      }
    }
  } catch (_) { }

  // Strategy 0.1: Fast Direct Extraction if knownServer is AniHD or MegaPlay
  if (knownServer?.embedUrl && typeof knownServer.embedUrl === 'string' && knownServer.embedUrl.startsWith('http')) {
    const sName = (knownServer.originalName || knownServer.name || '').toLowerCase();
    if (sName.includes('anihd') || sName.includes('megaplay') || sName.includes('server 1')) {
      try {
        const resolved = await resolveSingleServer({ ...knownServer, _isSubFallback: true }, anime, episode);
        if (resolved?.subtitles && resolved.subtitles.length > 0) {
          saveEpisodeSubtitles(animeId, episode, resolved.subtitles);
          return resolved.subtitles;
        }
      } catch (_) { }
    }
  }

  // Strategy 0.2: Fast resolution from AniHD (primary) or MegaPlay (fallback) in cachedServers
  try {
    const cachedData = getCachedServers(anime, episode);
    if (cachedData?.servers?.length > 0) {
      const anihdCand = cachedData.servers.find(s =>
        (s.type || 'sub') === 'sub' &&
        s.embedUrl &&
        typeof s.embedUrl === 'string' &&
        s.embedUrl.startsWith('http') &&
        ((s.originalName || s.name || '').toLowerCase().includes('anihd') || (s.originalName || s.name || '').toLowerCase().includes('server 1'))
      );
      if (anihdCand) {
        const resolved = await resolveSingleServer({ ...anihdCand, _isSubFallback: true }, anime, episode);
        if (resolved?.subtitles && resolved.subtitles.length > 0) {
          saveEpisodeSubtitles(animeId, episode, resolved.subtitles);
          return resolved.subtitles;
        }
      }

      const megaCand = cachedData.servers.find(s =>
        (s.type || 'sub') === 'sub' &&
        s.embedUrl &&
        typeof s.embedUrl === 'string' &&
        s.embedUrl.startsWith('http') &&
        (s.originalName || s.name || '').toLowerCase().includes('megaplay')
      );
      if (megaCand) {
        const resolved = await resolveSingleServer({ ...megaCand, _isSubFallback: true }, anime, episode);
        if (resolved?.subtitles && resolved.subtitles.length > 0) {
          saveEpisodeSubtitles(animeId, episode, resolved.subtitles);
          return resolved.subtitles;
        }
      }
    }
  } catch (_) { }

  const title = anime?.title?.romaji || anime?.title?.english || (anime?.synonyms && anime.synonyms[0]) || '';
  const isMovie = Boolean(anime?.format === 'MOVIE');
  const allTitles = [anime?.title?.romaji, anime?.title?.english, ...(anime?.synonyms || [])].filter(Boolean);
  const targetMeta = {
    year: anime?.startDate?.year || anime?.year || null,
    format: anime?.format || (isMovie ? 'MOVIE' : 'TV'),
    episodes: anime?.episodes || null,
    romaji: anime?.title?.romaji || null,
    season: extractSeasonNumber(title)
  };

  // Strategy 1: Fetch from AniKoto (AniHD primary, MegaPlay fallback)
  try {
    const kotoRes = await scrapeAniKoto(title, episode, isMovie, anime?.id, allTitles, 'english', anime?.idMal, false, targetMeta);
    if (kotoRes?.servers?.length > 0) {
      // 1. Try AniHD first
      const anihdSrv = kotoRes.servers.find(s => (s.type || 'sub') === 'sub' && s.name.includes('AniHD'));
      if (anihdSrv) {
        try {
          const resolved = await resolveSingleServer({ ...anihdSrv, _isSubFallback: true }, anime, episode);
          if (resolved?.subtitles && resolved.subtitles.length > 0) {
            saveEpisodeSubtitles(animeId, episode, resolved.subtitles);
            return resolved.subtitles;
          }
        } catch (_) { }
      }

      // 2. Fallback to MegaPlay if AniHD has no subtitles or failed
      const megaSrv = kotoRes.servers.find(s => (s.type || 'sub') === 'sub' && s.name.includes('MegaPlay'));
      if (megaSrv) {
        try {
          const resolved = await resolveSingleServer({ ...megaSrv, _isSubFallback: true }, anime, episode);
          if (resolved?.subtitles && resolved.subtitles.length > 0) {
            saveEpisodeSubtitles(animeId, episode, resolved.subtitles);
            return resolved.subtitles;
          }
        } catch (_) { }
      }
    }
  } catch (_) { }

  return [];
}

/**
 * Invalidates the cached stream URL for a single server (e.g. on fatal HLS error / 403).
 * Clears both in-memory cache and localStorage so the next resolution re-fetches a fresh URL.
 * Call this from onStreamExpired before retrying a failed server.
 */
function buildResolvedServerCacheKey(server, animeId, episode, sFamily) {
  const canonicalId = (sFamily && sFamily !== 'other') ? sFamily : (server.originalName || server.name || 'srv');
  const rawEmbedKey = (server.embedUrl || '').trim();
  const srvNameTag = (server.originalName || server.name || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 14);
  const embedTag = rawEmbedKey
    ? `_${rawEmbedKey.replace(/[^a-z0-9]/gi, '').slice(-24)}`
    : (srvNameTag ? `_${srvNameTag}` : '');
  return `srv_${canonicalId}_${animeId}_${episode}_${server.type || 'sub'}${embedTag}`;
}

export function invalidateServerStreamCache(server, anime, episode) {
  if (!server) return;
  const animeId = anime?.id || anime?.idMal || anime?.title?.english || anime?.title?.romaji || 'anime';
  const sFamily = server.family || getServerFamily(server);
  const canonicalId = (sFamily && sFamily !== 'other') ? sFamily : (server.originalName || server.name || 'srv');
  const cacheKey = buildResolvedServerCacheKey(server, animeId, episode, sFamily);
  const baseKey = `srv_${canonicalId}_${animeId}_${episode}_${server.type || 'sub'}`;
  const legacyKey = `${server.name}_${animeId}_${episode}_${server.type || 'sub'}`;
  resolvedServerStreamCache.delete(cacheKey);
  resolvedServerStreamCache.delete(baseKey);
  resolvedServerStreamCache.delete(legacyKey);
  inFlightResolutions.delete(cacheKey);
  inFlightResolutions.delete(baseKey);
  inFlightResolutions.delete(legacyKey);
  const targetEmbed = server.embedUrl || server.videoUrl;
  if (targetEmbed) {
    resolvedUrlStreamCache.delete(`url_ep${episode}_${targetEmbed}`);
  }
  try {
    localStorage.removeItem(`res_srv_v30_${cacheKey}`);
    localStorage.removeItem(`res_srv_v30_${baseKey}`);
    localStorage.removeItem(`res_srv_v28_${baseKey}`);
    localStorage.removeItem(`res_srv_v27_${baseKey}`);
    localStorage.removeItem(`res_srv_v30_${legacyKey}`);
    localStorage.removeItem(`res_srv_v28_${legacyKey}`);
    localStorage.removeItem(`res_srv_v27_${legacyKey}`);
    localStorage.removeItem(`waves_servers_v21_${animeId}_${episode}`);
  } catch { }
  // Also clear the episode's stream cache so auto-failover/retry gets fresh servers
  const epCacheKey = `${anime?.id || anime?.idMal || anime?.title?.romaji || 'unknown'}-${episode}`;
  clientStreamCache.delete(epCacheKey);
  try {
    localStorage.removeItem(`stream_v32_cache_${epCacheKey}`);
    localStorage.removeItem(`stream_v30_cache_${epCacheKey}`);
    localStorage.removeItem(`stream_v28_cache_${epCacheKey}`);
    localStorage.removeItem(`stream_v27_cache_${epCacheKey}`);
    localStorage.removeItem(`stream_v26_cache_${epCacheKey}`);
    localStorage.removeItem(`stream_v25_cache_${epCacheKey}`);
    localStorage.removeItem(`stream_v24_cache_${epCacheKey}`);
    localStorage.removeItem(`stream_v23_cache_${epCacheKey}`);
    localStorage.removeItem(`stream_v22_cache_${epCacheKey}`);
    localStorage.removeItem(`stream_v21_cache_${epCacheKey}`);
    localStorage.removeItem(`stream_v20_cache_${epCacheKey}`);
    localStorage.removeItem(`stream_v19_cache_${epCacheKey}`);
    localStorage.removeItem(`stream_v17_cache_${epCacheKey}`);
  } catch { }
  console.log(`[StreamEngine] Invalidated server stream cache for: ${server.name} (${sFamily}) (ep ${episode})`);
}

/**
 * Lazily resolve a single streaming server on demand.
 * Scrapes and decrypts ONLY the selected server when chosen in the UI.
 * Results are cached in memory and sessionStorage for 0ms instant playback on re-selection.
 */
export async function resolveSingleServer(server, anime, episode, options = {}) {
  if (!server) return null;

  const { bypassCache = false, blockedHosts = null } = options || {};
  const blockedHostSet = blockedHosts instanceof Set
    ? blockedHosts
    : new Set(Array.isArray(blockedHosts) ? blockedHosts.map(h => String(h).toLowerCase()) : []);
  const isHostBlocked = (candidateUrl) => {
    if (!candidateUrl || blockedHostSet.size === 0) return false;
    try {
      return blockedHostSet.has(new URL(candidateUrl).hostname.toLowerCase());
    } catch {
      return false;
    }
  };

  const animeId = anime?.id || anime?.idMal || anime?.title?.english || anime?.title?.romaji || 'anime';
  const sFamily = server.family || getServerFamily(server);
  const cacheKey = buildResolvedServerCacheKey(server, animeId, episode, sFamily);
  const isDub = server.type === 'dub' || (server.name || '').toLowerCase().includes('dub');

  const srvNameLow = (server.name || '').toLowerCase();
  const srvOrigLow = (server.originalName || '').toLowerCase();
  const srvUrlLow = (server.videoUrl || '').toLowerCase();
  const isWaves = (sFamily === 'waves') ||
    (sFamily === 'anihoshi') ||
    (server.provider === 'AniWaves') ||
    (server.provider === 'MegaVid') ||
    (server.provider === 'AniHoshi MP4') ||
    (server.provider === 'Vidstreaming') ||
    srvNameLow.includes('megavid') ||
    srvOrigLow.includes('megavid') ||
    srvUrlLow.includes('anihoshi.tv') ||
    srvUrlLow.includes('zokoanime') ||
    srvUrlLow.includes('dramahot') ||
    srvUrlLow.includes('drama1.cfd') ||
    srvNameLow.includes('waves') ||
    srvOrigLow.includes('waves') ||
    srvUrlLow.includes('winghoster') ||
    srvUrlLow.includes('echovideo') ||
    srvUrlLow.includes('roburnt') ||
    srvUrlLow.includes('dpopdrop') ||
    srvUrlLow.includes('burntburst') ||
    srvUrlLow.includes('savedly') ||
    srvUrlLow.includes('eclipseharbor') ||
    srvUrlLow.includes('emeralddrift');

  // Helper to merge cached episode dialogue subtitles into any server (SUB or DUB)
  const enrichWithCachedSubs = (srv) => {
    const cachedSubs = getEpisodeSubtitles(animeId, episode);
    if (!cachedSubs || cachedSubs.length === 0) return srv;
    const existing = Array.isArray(srv.subtitles) ? [...srv.subtitles] : [];
    const seenFiles = new Set(existing.map(s => s.file || s.url));
    const combined = [...existing];
    for (const cs of cachedSubs) {
      const f = cs.file || cs.url;
      if (f && !seenFiles.has(f)) {
        seenFiles.add(f);
        combined.push(cs);
      }
    }
    return { ...srv, subtitles: combined };
  };

  const isHardSub = server.isHardSub || (server.name || '').toLowerCase().includes('hardsub') || (server.name || '').toLowerCase().includes('hard');
  // A server needs subtitle resolution if it currently has 0 subtitles and is not a hardsub stream.
  // Note: WavesHD streams are direct HLS; subtitles are injected from the episode subtitle cache.
  const needsSubtitles = !isHardSub && !isWaves && (!server.subtitles || server.subtitles.length === 0);

  const isDirect = (server.isHLS || server.isDirectVideo || isDirectStreamUrl(server.videoUrl)) && isDirectStreamUrl(server.videoUrl);
  if (!bypassCache && !needsSubtitles && isDirect && !isHostBlocked(server.videoUrl)) {
    if (isCrossEpisodeDuplicate(anime, episode, server.videoUrl) || isFamilyStreamContaminated(sFamily, server.videoUrl)) {
      console.warn(`[resolveSingleServer] Rejecting contaminated direct stream for ep ${episode} on "${server.name}" (${sFamily})`);
      server.videoUrl = '';
      server.isHLS = false;
    } else {
      const isVidHls = server.isHLS !== undefined ? server.isHLS : Boolean(server.videoUrl?.includes('.m3u8'));
      return enrichWithCachedSubs({ ...server, isHLS: isVidHls });
    }
  }

  // 1. In-memory cache check (0ms)
  if (!bypassCache && resolvedServerStreamCache.has(cacheKey)) {
    const cached = resolvedServerStreamCache.get(cacheKey);
    if (isDirectStreamUrl(cached.videoUrl) && !isHostBlocked(cached.videoUrl)) {
      if (isCrossEpisodeDuplicate(anime, episode, cached.videoUrl) || isFamilyStreamContaminated(sFamily, cached.videoUrl)) {
        console.warn(`[resolveSingleServer] Purging memory cached collision for ep ${episode} (${sFamily})`);
        resolvedServerStreamCache.delete(cacheKey);
      } else {
        const isCachedHls = cached.isHLS !== undefined ? cached.isHLS : Boolean(cached.videoUrl?.includes('.m3u8'));
        const merged = enrichWithCachedSubs({ ...server, ...cached, isHLS: isCachedHls });
        if (!isHardSub && (!merged.subtitles || merged.subtitles.length === 0)) {
          // fall through to full resolution to obtain subtitle tracks
        } else {
          return merged;
        }
      }
    }
  }

  // 2. In-flight resolution deduplication (coalesces background pre-warm and active playback)
  if (!bypassCache && inFlightResolutions.has(cacheKey)) {
    return inFlightResolutions.get(cacheKey);
  }

  const embedUrl = server.embedUrl || server.videoUrl;
  if (!embedUrl || !embedUrl.startsWith('http')) return server;

  // ⚡ CRITICAL FIX: URL-based dedup key MUST include episode to prevent cross-episode stream contamination.
  // Without the episode, ep1 and ep12 sharing the same embed URL would return ep1's resolved stream for ep12!
  const urlKey = `url_ep${episode}_${embedUrl}`;
  if (!bypassCache && inFlightResolutions.has(urlKey)) {
    const res = await inFlightResolutions.get(urlKey);
    if (res?.videoUrl && !isFamilyStreamContaminated(sFamily, res.videoUrl) && !isHostBlocked(res.videoUrl)) {
      return enrichWithCachedSubs({ ...server, ...res, name: server.name, type: server.type });
    }
  }

  // ⚡ Fast path: if this exact embed URL was already resolved for this episode by an alias server
  // (e.g. AniHD and Vidstream sharing the same MegaPlay endpoint), return it instantly (0ms)!
  if (!bypassCache && resolvedUrlStreamCache.has(urlKey)) {
    const cachedUrl = resolvedUrlStreamCache.get(urlKey);
    if (isDirectStreamUrl(cachedUrl.videoUrl) && !isFamilyStreamContaminated(sFamily, cachedUrl.videoUrl) && !isHostBlocked(cachedUrl.videoUrl)) {
      const isCachedHls = cachedUrl.isHLS !== undefined ? cachedUrl.isHLS : Boolean(cachedUrl.videoUrl?.includes('.m3u8'));
      const merged = enrichWithCachedSubs({ ...server, ...cachedUrl, name: server.name, type: server.type, isHLS: isCachedHls });
      if (isHardSub || (merged.subtitles && merged.subtitles.length > 0)) {
        return merged;
      }
    }
  }

  // 3. LocalStorage persistence check (0.05ms instant hit across app restarts)
  if (!bypassCache) {
    try {
      const sess = localStorage.getItem(`res_srv_v30_${cacheKey}`);
      if (sess) {
        const parsed = JSON.parse(sess);
        const isFresh = !parsed.expires || Date.now() < parsed.expires;
        if (parsed?.videoUrl && isDirectStreamUrl(parsed.videoUrl) && !isHostBlocked(parsed.videoUrl) && isFresh) {
          if (isCrossEpisodeDuplicate(anime, episode, parsed.videoUrl) || isFamilyStreamContaminated(sFamily, parsed.videoUrl)) {
            console.warn(`[resolveSingleServer] Purging localStorage cached collision for ep ${episode} (${sFamily})`);
            localStorage.removeItem(`res_srv_v30_${cacheKey}`);
          } else {
            const merged = enrichWithCachedSubs({ ...server, ...parsed });
            if (!isHardSub && (!merged.subtitles || merged.subtitles.length === 0)) {
              // fall through — need to fetch subtitles even though stream URL is cached
            } else {
              resolvedServerStreamCache.set(cacheKey, merged);
              const isParsedHls = merged.isHLS !== undefined ? merged.isHLS : Boolean(merged.videoUrl?.includes('.m3u8'));
              return { ...merged, isHLS: isParsedHls };
            }
          }
        }
      }
    } catch { }
  }

  let resolutionPromise;
  resolutionPromise = (async () => {
    console.log(`[StreamEngine] Lazily resolving single server "${server.name}" (${embedUrl.slice(0, 80)})...`);

    let resolvedStreamUrl = null;
    let resolvedSubtitles = server.subtitles || [];
    let resolvedQualities = server.qualities || [];
    let resolvedChapters = Array.isArray(server.chapters) ? server.chapters : [];
    let resolvedIntro = sanitizeSkipInterval(server.introInterval, 'intro');
    let resolvedOutro = sanitizeSkipInterval(server.outroInterval, 'outro');
    let isHls = false;
    let serverReferer = server.referer;

    // ⚡ Auto-retry wrapper: On transient network failures (TCP cold-start, Cloudflare hiccup),
    // retry the entire resolution once after a short delay before giving up.
    // This is the root fix for "Failed to load video stream" on first attempt — retry always works
    // because the TCP connection is already established on the second request.
    const resolveWithRetry = async (resolveFn) => {
      try {
        return await resolveFn();
      } catch (err) {
        const isTransient = err?.message?.includes('timeout') ||
          err?.message?.includes('Timeout') ||
          err?.message?.includes('Network') ||
          err?.message?.includes('network') ||
          err?.message?.includes('ECONNRESET') ||
          err?.message?.includes('ECONNREFUSED') ||
          err?.message?.includes('ERR_') ||
          err?.message?.includes('Failed to fetch') ||
          err?.message?.includes('HTTP 5') ||
          err?.message?.includes('HTTP 429') ||
          err?.message?.includes('Cloudflare');
        if (isTransient) {
          console.log(`[StreamEngine] Transient error on "${server.name}" — retrying in 600ms: ${err.message}`);
          await new Promise(r => setTimeout(r, 600));
          return await resolveFn(); // single retry
        }
        throw err;
      }
    };

    try {
      const urlObj = new URL(embedUrl);
      const lowEmbed = (embedUrl || '').toLowerCase();
      serverReferer = serverReferer || `${urlObj.origin}/`;



      // ── Handler: Vidstreaming / ZokoAnime Direct API Resolver (strictly Zoko/DramaHot, never hijack MegaVid) ──
      if (!resolvedStreamUrl && (lowEmbed.includes('zokoanime') || lowEmbed.includes('dramahot') || lowEmbed.includes('drama1'))) {
        try {
          let malId = anime?.idMal;
          const malMatch = embedUrl.match(/\/mal\/(\d+)\/(\d+)\/(sub|dub)/i);
          let epNum = episode;
          let sType = server.type || 'sub';
          if (malMatch) {
            malId = malMatch[1];
            epNum = malMatch[2];
            sType = malMatch[3];
          }
          if (malId) {
            const zokoUrl = `https://zokoanime.video/stream/mal/${malId}/${epNum}/${sType}`;
            const zokoResp = await resolveWithRetry(() => clientFetch(zokoUrl, {
              headers: { 'Accept': 'text/html,application/xhtml+xml,application/xml' },
              referer: 'https://hianime.fm/',
              timeout: 6000
            }));
            const pMatch = typeof zokoResp === 'string' && zokoResp.match(/window\.__P\s*=\s*"([^"]*)"/);
            if (pMatch) {
              const jsonStr = deobfuscateZokoBlob(pMatch[1]);
              if (jsonStr) {
                const zokoData = JSON.parse(jsonStr);
                if (zokoData?.src) {
                  resolvedStreamUrl = zokoData.src;
                  isHls = true;
                  serverReferer = 'https://zokoanime.video/';
                  if (Array.isArray(zokoData.subtitles)) {
                    resolvedSubtitles = zokoData.subtitles.map((t, idx) => ({
                      id: idx,
                      label: t.label || t.lang || 'English',
                      file: t.src,
                      referer: 'https://zokoanime.video/',
                      default: Boolean(t.default)
                    }));
                  }
                  if (zokoData?.intro) resolvedIntro = sanitizeSkipInterval(zokoData.intro, 'intro') || resolvedIntro;
                  if (zokoData?.outro) resolvedOutro = sanitizeSkipInterval(zokoData.outro, 'outro') || resolvedOutro;
                  if (Array.isArray(zokoData?.chapters) && zokoData.chapters.length > 0) {
                    resolvedChapters = zokoData.chapters;
                    const chExt = extractIntervalsFromChapters(zokoData.chapters);
                    resolvedIntro = resolvedIntro || chExt.intro;
                    resolvedOutro = resolvedOutro || chExt.outro;
                  }
                }
              }
            }
          }
        } catch (zErr) {
          console.warn('[StreamEngine] Vidstreaming/Zoko resolver error:', zErr.message);
        }
      }

      // ── Handler: MegaVid Direct API Resolver (provider=1 -> provider=2 CDN failover) ──
      if (!resolvedStreamUrl && lowEmbed.includes('megavid.buzz')) {
        try {
          let malId = anime?.idMal;
          const malMatch = embedUrl.match(/\/mal\/(\d+)\/(\d+)\/(sub|dub)/i);
          let epNum = episode;
          let sType = server.type || 'sub';
          if (malMatch) {
            malId = malMatch[1];
            epNum = malMatch[2];
            sType = malMatch[3];
          }
          if (malId) {
            for (const mvProvider of [1, 2]) {
              if (resolvedStreamUrl) break;
              try {
                const mvUrl = `https://megavid.buzz/mal/${malId}/${epNum}/${sType}/source?provider=${mvProvider}`;
                const mvResp = await resolveWithRetry(() => clientFetch(mvUrl, {
                  headers: { 'Accept': 'application/json' },
                  referer: `https://megavid.buzz/mal/${malId}/${epNum}/${sType}`,
                  timeout: 6000
                }));
                const mvData = typeof mvResp === 'string' ? JSON.parse(mvResp) : mvResp;
                if (
                  mvData?.status === 'ok' &&
                  mvData.source &&
                  !isStreamUrlDead(mvData.source) &&
                  !isUrlOnCooldown(mvData.source) &&
                  !isHostBlocked(mvData.source)
                ) {
                  resolvedStreamUrl = mvData.source;
                  isHls = true;
                  serverReferer = 'https://megavid.buzz/';
                  if (Array.isArray(mvData.tracks)) {
                    resolvedSubtitles = mvData.tracks
                      .filter(t => t.kind === 'captions' || t.kind === 'subtitles' || (t.file && t.file.includes('.vtt')))
                      .map((t, idx) => ({
                        id: idx,
                        label: t.label || 'English',
                        file: t.file,
                        referer: 'https://megavid.buzz/',
                        default: !!t.default
                      }));
                  }
                  if (mvData?.intro) resolvedIntro = sanitizeSkipInterval(mvData.intro, 'intro') || resolvedIntro;
                  if (mvData?.outro) resolvedOutro = sanitizeSkipInterval(mvData.outro, 'outro') || resolvedOutro;
                  if (Array.isArray(mvData?.chapters) && mvData.chapters.length > 0) {
                    resolvedChapters = mvData.chapters;
                    const chExt = extractIntervalsFromChapters(mvData.chapters);
                    resolvedIntro = resolvedIntro || chExt.intro;
                    resolvedOutro = resolvedOutro || chExt.outro;
                  }
                }
              } catch (_) { }
            }
          }
        } catch (mvErr) {
          console.warn('[StreamEngine] MegaVid resolver error:', mvErr.message);
        }
      }

      // ── Handler A: MegaPlay / MegaCloud / VidTube embeds (including Akirax, DokiCloud, CrystalDrift, NekoTube, etc.) ──
      const isVidTubeEmbed = lowEmbed.includes('vidtube.site') || lowEmbed.includes('crystaldrift') || lowEmbed.includes('mistyhorizon') || lowEmbed.includes('vidplay');
      const isMega = !resolvedStreamUrl && (isVidTubeEmbed || lowEmbed.includes('megaplay') || lowEmbed.includes('megacloud') || lowEmbed.includes('anineko.es')
        || lowEmbed.includes('rabbitstream') || lowEmbed.includes('mfast') || lowEmbed.includes('rapid-cloud')
        || lowEmbed.includes('kryntal') || lowEmbed.includes('norami') || lowEmbed.includes('imgnex')
        || lowEmbed.includes('dokicloud') || lowEmbed.includes('akirax') || lowEmbed.includes('shiora')
        || lowEmbed.includes('mikora') || lowEmbed.includes('quavex') || lowEmbed.includes('nexabloom')
        || lowEmbed.includes('nekotube') || lowEmbed.includes('veloxcdn')
        || lowEmbed.includes('wanderingworlds') || lowEmbed.includes('midnightvoyage')
        || lowEmbed.includes('goldenanchor') || lowEmbed.includes('twilightharbor')
        || lowEmbed.includes('streamzone') || lowEmbed.includes('silverorbit') || lowEmbed.includes('midnightvale')
        || lowEmbed.includes('hiddenvertex') || lowEmbed.includes('vertex'));
      if (isMega) {
        serverReferer = urlObj.origin.includes('vidtube.site') ? 'https://vidtube.site/' : 'https://megaplay.buzz/';
        let dataId = null;

        const megaHost = urlObj.origin.includes('vidtube.site')
          ? 'https://vidtube.site'
          : ((urlObj.origin.includes('anineko.es') || lowEmbed.includes('megaplay')) ? 'https://megaplay.buzz' : urlObj.origin);
        const rawSParam = urlObj.searchParams.get('s');
        // ⚡ CRITICAL: Never pass 'tcdn' (TikTok CDN). In India and other countries, *.tiktokcdn.com is blocked
        // by ISPs at the network firewall level, causing Hls.js to hang at 0:00/0:00 indefinitely.
        // Omitting s=tcdn forces MegaPlay to return the fast global CDN (nexabloom.top / midnightvale.top).
        const sParam = (rawSParam && rawSParam !== 'tcdn') ? rawSParam : null;

        try {
          const cachedDid = typeof localStorage !== 'undefined' ? localStorage.getItem(`mp_did_${embedUrl}`) : null;
          if (cachedDid && /^\d+$/.test(cachedDid)) {
            dataId = cachedDid;
            console.log(`[StreamEngine] ⚡ Instant MegaPlay data-id hit: ${dataId}`);
          }
        } catch (_) { }

        // ── ROOT-CAUSE FIX FOR WRONG ANIME PLAYBACK ──
        // On MegaPlay, URL path segments (e.g. /stream/s-2/3303/sub) contain the host site's
        // internal episode index (realid=3303), NOT MegaPlay's source file ID!
        // Passing that episode index to /stream/getSources?id=3303 loads a completely different, random anime.
        // The true source file ID (data-id) MUST ALWAYS be parsed from the embed page HTML!
        try {
          if (!dataId) {
            const pageHtml = await resolveWithRetry(() => clientFetch(embedUrl, {
              referer: serverReferer,
              timeout: 6000
            }));

            if (!pageHtml || pageHtml.includes('Oops! Something went wrong') || pageHtml.includes('Error Code: <span>404</span>')) {
              console.warn(`[StreamEngine] Embed ${embedUrl} returned 404 error page — skipping`);
              return server;
            }

            const idMatch = pageHtml.match(/data-id="(\d+)"/i) ||
              pageHtml.match(/id="player"\s+data-id="(\d+)"/i) ||
              pageHtml.match(/File\s+(\d+)/i) ||
              pageHtml.match(/"id"\s*:\s*(\d+)/i) ||
              pageHtml.match(/cid\s*:\s*'([^']+)'/i);
            if (idMatch) {
              dataId = idMatch[1];
              try { localStorage.setItem(`mp_did_${embedUrl}`, dataId); } catch (_) { }
            }

            if (!dataId) {
              const directUnpack = unpackUniversalJS(pageHtml);
              if (directUnpack) {
                resolvedStreamUrl = directUnpack;
                isHls = true;
              }
            }
          }

          if (dataId && !resolvedStreamUrl) {
            const sUrl = sParam
              ? `${megaHost}/stream/getSources?id=${dataId}&s=${sParam}`
              : `${megaHost}/stream/getSources?id=${dataId}`;

            const sourcesResp = await resolveWithRetry(() => clientFetch(sUrl, {
              headers: { 'X-Requested-With': 'XMLHttpRequest' },
              referer: embedUrl,
              timeout: 6000
            }));

            const sourcesData = typeof sourcesResp === 'string' ? JSON.parse(sourcesResp) : sourcesResp;
            let activeSourcesData = sourcesData;
            let directM3u8 = await resolveMegaPlayStream(sourcesData);
            if (directM3u8 && directM3u8.includes('tiktokcdn.com')) {
              // Guard: If it ever returns a TikTok CDN URL, retry without s parameter to get clean CDN
              try {
                const fbResp = await clientFetch(`${megaHost}/stream/getSources?id=${dataId}`, {
                  headers: { 'X-Requested-With': 'XMLHttpRequest' },
                  referer: embedUrl,
                  timeout: 5000
                });
                const fbData = typeof fbResp === 'string' ? JSON.parse(fbResp) : fbResp;
                const cleanM3u8 = await resolveMegaPlayStream(fbData);
                if (cleanM3u8 && !cleanM3u8.includes('tiktokcdn.com')) {
                  directM3u8 = cleanM3u8;
                  activeSourcesData = fbData;
                }
              } catch (_) { }
            }
            if (directM3u8) {
              resolvedStreamUrl = directM3u8;
              isHls = true;
              const lowDirect = directM3u8.toLowerCase();
              if (lowDirect.includes('crystaldrift') || lowDirect.includes('mistyhorizon') || lowDirect.includes('vidtube')) {
                serverReferer = 'https://vidtube.site/';
              } else {
                serverReferer = 'https://megaplay.buzz/';
              }
            }
            const mpIntro = sanitizeSkipInterval(activeSourcesData?.intro || sourcesData?.intro, 'intro');
            const mpOutro = sanitizeSkipInterval(activeSourcesData?.outro || sourcesData?.outro, 'outro');
            if (mpIntro) resolvedIntro = mpIntro;
            if (mpOutro) resolvedOutro = mpOutro;
            const rawMpChapters = activeSourcesData?.chapters || sourcesData?.chapters;
            if (Array.isArray(rawMpChapters) && rawMpChapters.length > 0) {
              resolvedChapters = rawMpChapters;
              const chExt = extractIntervalsFromChapters(rawMpChapters);
              resolvedIntro = resolvedIntro || chExt.intro;
              resolvedOutro = resolvedOutro || chExt.outro;
            }
            const tracks = activeSourcesData?.tracks || sourcesData?.tracks || [];
            const hasCleanEng = tracks.some(t => (t.label || '').trim().toLowerCase() === 'english');
            const fetchedSubs = tracks
              .filter(t => t.kind === 'captions' || t.kind === 'subtitles')
              .map((t, i) => {
                const lbl = (t.label || 'English').trim();
                const isCleanEng = lbl.toLowerCase() === 'english';
                const isForced = /forced/i.test(lbl);
                return {
                  id: i,
                  label: lbl,
                  file: formatSubtitleProxyUrl(t.file, serverReferer),
                  referer: serverReferer,
                  default: isCleanEng ? true : (isForced ? false : !!t.default)
                };
              });
            if (fetchedSubs.length > 0) {
              resolvedSubtitles = fetchedSubs;
            }
          }
        } catch (e) {
          console.warn(`[StreamEngine] Failed to resolve MegaPlay for ${server.name}:`, e.message);
        }
      }

      // ── Handler B: EchoVideo / AniWaves embeds ──
      const isWavesEmbed = embedUrl.includes('echovideo') || embedUrl.includes('waves') || embedUrl.includes('vhscdn') || isWaves;
      if (!resolvedStreamUrl && isWavesEmbed) {
        const targetEmbed = (embedUrl.includes('http') && !embedUrl.includes('.store') && !embedUrl.includes('.to/cdn/')) ? embedUrl : (server.embedUrl || embedUrl);
        const wavesRes = await resolveWithRetry(() => extractWavesDirectStream(targetEmbed));
        if (wavesRes?.videoUrl) {
          resolvedStreamUrl = wavesRes.videoUrl;
          isHls = wavesRes.isHLS;
          if (wavesRes.qualities?.length) resolvedQualities = wavesRes.qualities;
          if (wavesRes.subtitles?.length) resolvedSubtitles = wavesRes.subtitles;
          serverReferer = 'https://play.vhscdn.to/';
        }
      }

      // â”€â”€ Handler C.5: VidPlay / VidTube (AniVid) â”€â”€
      // Dedicated futoken-based request-signing decryptor â€” like MegaPlay but for VidPlay.
      // Replaces the slow iframe proxy fallback with a direct <500ms API call.
      if (!resolvedStreamUrl && isVidPlayEmbed(embedUrl)) {
        console.log(`[StreamEngine] VidPlay detected, using dedicated decryptor for: ${embedUrl.slice(0, 80)}`);
        try {
          const vidRes = await resolveWithRetry(() => resolveVidPlayStream(embedUrl, serverReferer));
          if (vidRes?.videoUrl) {
            resolvedStreamUrl = vidRes.videoUrl;
            isHls = vidRes.isHLS !== false;
            serverReferer = vidRes.referer || serverReferer;
            if (vidRes.subtitles?.length > 0) {
              resolvedSubtitles = vidRes.subtitles;
            }
            console.log(`[StreamEngine] VidPlay decryptor SUCCESS: ${resolvedStreamUrl.slice(0, 80)}`);
          } else {
            console.warn('[StreamEngine] VidPlay decryptor returned no URL â€” falling back to universal scraper');
          }
        } catch (vidErr) {
          console.warn('[StreamEngine] VidPlay decryptor threw:', vidErr.message);
        }
      }

      // ── Handler C.5: Universal Direct Embed Scraper Fallback ──
      if (!resolvedStreamUrl) {
        const low = (embedUrl || '').toLowerCase();
        // Skip dead endpoints and 404s to prevent mobile WebView freeze
        if (!low.includes('megaplay.buzz/stream/mal') && !low.includes('/404') && !server.videoUrl?.includes('404')) {
          const direct = await scrapeEmbedDirectly(embedUrl, serverReferer);
          if (direct?.videoUrl || direct?.url) {
            resolvedStreamUrl = direct.videoUrl || direct.url;
            isHls = direct.isHLS !== undefined ? direct.isHLS : (resolvedStreamUrl.includes('.m3u8'));
            if (direct.subtitles?.length) {
              resolvedSubtitles = direct.subtitles;
            }
          }
        }
      }
    } catch (err) {
      console.warn(`[StreamEngine] Error resolving ${server.name}:`, err.message);
    }

    // Always merge any cached episode dialogue subtitles
    const cachedSubs = getEpisodeSubtitles(animeId, episode);
    if (cachedSubs && cachedSubs.length > 0) {
      const seenFiles = new Set((resolvedSubtitles || []).map(s => s.file || s.url));
      const combined = [...(resolvedSubtitles || [])];
      for (const cs of cachedSubs) {
        const f = cs.file || cs.url;
        if (f && !seenFiles.has(f)) {
          seenFiles.add(f);
          combined.push(cs);
        }
      }
      resolvedSubtitles = combined;
    }

    // If subtitles were resolved, save them to the episode cache for sharing across SUB/DUB
    if (resolvedSubtitles && resolvedSubtitles.length > 0) {
      saveEpisodeSubtitles(animeId, episode, resolvedSubtitles);
    } else if (!isHardSub && !server._isSubFallback) {
      // ⚡ Guaranteed 100% Subtitle Fallback: If this server returned 0 subtitles, fetch in background via fetchSubtitlesForEpisode!
      try {
        const fallbackSubs = await fetchSubtitlesForEpisode(anime, episode, server);
        if (fallbackSubs && fallbackSubs.length > 0) {
          resolvedSubtitles = fallbackSubs;
          saveEpisodeSubtitles(animeId, episode, resolvedSubtitles);
        }
      } catch (_) { }
    }

    // Persist resolved data — always update cache with latest subtitles even if
    const isValidDirectStream = isDirectStreamUrl(resolvedStreamUrl) && !isFamilyStreamContaminated(sFamily, resolvedStreamUrl);
    const resolvedData = {
      videoUrl: isValidDirectStream ? resolvedStreamUrl : server.videoUrl,
      subtitles: resolvedSubtitles,
      qualities: resolvedQualities,
      chapters: resolvedChapters,
      introInterval: resolvedIntro,
      outroInterval: resolvedOutro,
      isHLS: Boolean(isValidDirectStream && isHls),
      referer: serverReferer
    };

    if (isValidDirectStream) {
      resolvedServerStreamCache.set(cacheKey, resolvedData);
      resolvedUrlStreamCache.set(urlKey, resolvedData);
      try {
        const storageEntry = { ...resolvedData, expires: Date.now() + TOKEN_CACHE_TTL }; // 20 min TTL — CDN tokens expire fast
        localStorage.setItem(`res_srv_v30_${cacheKey}`, JSON.stringify(storageEntry));
      } catch { }

      // âš¡ Instant Reload: Update the episode's cached server list so reloads are 0ms!
      updateCachedEpisodeServer(anime, episode, {
        ...server,
        ...resolvedData,
        isHLS: Boolean(isHls),
        _subtitlesPending: false
      });
    }

    if (isValidDirectStream) {
      return { ...server, ...resolvedData, _subtitlesPending: false };
    }

    // ⚡ Auto-Mirror Failover in resolveSingleServer:
    // If primary link failed, try mirrors from the same server family before giving up!
    if (!isValidDirectStream && Array.isArray(server.mirrors) && server.mirrors.length > 0) {
      for (const mirror of server.mirrors) {
        const mEmbed = mirror.embedUrl || mirror.videoUrl;
        if (!mEmbed || mEmbed === embedUrl) continue;
        try {
          console.log(`[StreamEngine] Primary resolution for "${server.name}" (${embedUrl}) failed — auto-trying backup mirror "${mirror.originalName || mirror.name}"...`);
          const mirrorRes = await resolveSingleServer({ ...mirror, mirrors: [] }, anime, episode);
          if (mirrorRes?.videoUrl && isDirectStreamUrl(mirrorRes.videoUrl)) {
            const finalMirrorData = {
              ...server,
              ...mirrorRes,
              name: server.name,
              displayName: server.displayName,
              type: server.type,
              mirrors: server.mirrors.filter(m => m !== mirror)
            };
            resolvedServerStreamCache.set(cacheKey, finalMirrorData);
            return finalMirrorData;
          }
        } catch (_) { }
      }
    }

    // Neither primary nor mirrors resolved right now — place on short cooldown rather than permanently deleting the server from UI
    markUrlCooldown(embedUrl, 45_000);
    if (server.videoUrl) markUrlCooldown(server.videoUrl, 45_000);
    markServerCooldown(server, `${anime?.id || ''}_ep${episode || ''}`, 45_000);

    // Stream URL not resolved but subtitles were fetched — return merged
    if (resolvedSubtitles.length > 0) {
      return { ...server, subtitles: resolvedSubtitles, _subtitlesPending: false, _transientFail: true };
    }

    return { ...server, _transientFail: true };
  })();

  inFlightResolutions.set(cacheKey, resolutionPromise);
  inFlightResolutions.set(urlKey, resolutionPromise);
  try {
    return await resolutionPromise;
  } finally {
    inFlightResolutions.delete(cacheKey);
    inFlightResolutions.delete(urlKey);
  }
}

/**
 * Priority lineup strictly requested by user:
 * AniHD (1) â†’ AniVid (2) â†’ Neko-HD-2 (3) â†’ WavesHD (4) â†’ NekoHD (5)
 * HardSub variants are placed immediately after their softsub counterparts (+0.5).
 * DUB variants are placed after SUB servers (+100).
 */
// Re-exported from animeStreamUtils
// (see export below)


/**
 * ⚡ AniFam / Netflix Next-Episode Pre-Resolution Engine:
 * Silently pre-scrapes and resolves episode N+1 in the background during active playback.
 * 1. Fetches server list for episode N+1 without blocking UI.
 * 2. Pre-resolves the direct stream URL for the user's preferred server (e.g. AniHD).
 * 3. Pre-warms the master HLS M3U8 manifest into memory.
 * Result: When episode N finishes or user taps Next Episode, episode N+1 plays in 0ms!
 */
export async function prefetchNextEpisode(anime, currentEpisode, totalEps, preferredServerName = null, preferredTrack = null) {
  if (!anime || !currentEpisode) return;
  // If critically slow (< 60 KB/s), skip background prefetch to protect live video buffer
  if (getNetworkProfile().isCriticalSlow) {
    console.log('[Prefetch] Connection is critically slow — deferring next-episode prefetch to protect live buffer');
    return;
  }
  const epNum = Number(currentEpisode);
  if (isNaN(epNum) || epNum <= 0) return;
  const nextEp = epNum + 1;
  if (totalEps && nextEp > Number(totalEps)) return; // already at last episode

  const desiredTrack = (preferredTrack || '').toLowerCase() === 'dub' ? 'dub' : 'sub';

  // Check if next episode is already cached with a resolved stream + subtitles
  const cachedData = getCachedServers(anime, nextEp);
  const cachedResolvedSrv = cachedData?.servers?.find(
    s => isDirectStreamUrl(s.videoUrl) && ((s.type || 'sub').toLowerCase() === desiredTrack)
  ) || cachedData?.servers?.find(s => isDirectStreamUrl(s.videoUrl));
  if (cachedResolvedSrv) {
    // Also ensure next-episode subtitles and master playlist remain hot in RAM
    const cachedNextSubs = getEpisodeSubtitles(anime?.id, nextEp);
    if (!cachedNextSubs || cachedNextSubs.length === 0) {
      fetchSubtitlesForEpisode(anime, nextEp, cachedResolvedSrv)
        .then(subs => { if (subs?.length) saveEpisodeSubtitles(anime?.id, nextEp, subs); })
        .catch(() => { });
    }
    const refUrl = cachedResolvedSrv.referer || cachedResolvedSrv.headers?.Referer || '';
    prefetchM3U8AndFirstSegment(cachedResolvedSrv.videoUrl, typeof refUrl === 'string' ? refUrl : '');
    console.log(`[Prefetch] Episode ${nextEp} already cached and resolved — ready for 0ms transition`);
    return;
  }

  console.log(`[Prefetch] ⚡ [AniFam Mode] Pre-warming episode ${nextEp} (${desiredTrack}, preferred: "${preferredServerName || 'top'}")`);

  try {
    // Fetch server list for next episode (queries AniKoto + AniNeko in parallel with deduplication)
    const res = await getAniNekoServers(anime, nextEp, null, false);
    if (!res?.servers || res.servers.length === 0) return;

    const srvs = res.servers;
    const prefLow = (preferredServerName || '').toLowerCase().trim();
    const trackMatches = srvs.filter(s => (s.type || 'sub').toLowerCase() === desiredTrack);
    const pool = trackMatches.length > 0 ? trackMatches : srvs;

    // Target the same server the user is currently watching on the active audio track
    let target = null;
    if (prefLow) {
      target = pool.find(s => (s.name || '').toLowerCase().trim() === prefLow)
        || pool.find(s => (s.name || '').toLowerCase().includes(prefLow));
    }
    if (!target) {
      target = pool[0];
    }

    // Warm next episode subtitles in parallel so episode N+1 switches with subs immediately ready
    const existingNextSubs = getEpisodeSubtitles(anime?.id, nextEp);
    if (!existingNextSubs || existingNextSubs.length === 0) {
      const subSourceSrv = srvs.find(s => (s.type || 'sub') === 'sub' && (s.embedUrl || s.videoUrl)) || target;
      if (subSourceSrv) {
        fetchSubtitlesForEpisode(anime, nextEp, subSourceSrv)
          .then(subs => { if (subs?.length) saveEpisodeSubtitles(anime?.id, nextEp, subs); })
          .catch(() => { });
      }
    }

    if (target && !isDirectStreamUrl(target.videoUrl)) {
      console.log(`[Prefetch] Pre-resolving stream URL for episode ${nextEp} on server "${target.name}"...`);
      const resolved = await resolveSingleServer(target, anime, nextEp);
      if (resolved?.videoUrl && isDirectStreamUrl(resolved.videoUrl)) {
        const enriched = {
          ...target,
          videoUrl: resolved.videoUrl,
          referer: resolved.referer || target.referer,
          headers: resolved.headers || target.headers,
          subtitles: resolved.subtitles || target.subtitles
        };
        updateCachedEpisodeServer(anime, nextEp, enriched);
        const refUrl = enriched.referer || enriched.headers?.Referer || '';
        prefetchM3U8AndFirstSegment(resolved.videoUrl, typeof refUrl === 'string' ? refUrl : '');
        console.log(`[Prefetch] ⚡ SUCCESS: Episode ${nextEp} stream pre-warmed on "${target.name}"! Ready for instant playback.`);
      }
    } else if (target && isDirectStreamUrl(target.videoUrl)) {
      const refUrl = target.referer || target.headers?.Referer || '';
      prefetchM3U8AndFirstSegment(target.videoUrl, typeof refUrl === 'string' ? refUrl : '');
    }
  } catch (e) {
    console.warn(`[Prefetch] Non-fatal prefetch error for ep ${nextEp}:`, e.message);
  }
}

export function getAnimeSessionKey(anime) {
  if (!anime) return '';
  return String(anime.id || anime.idMal || anime.title?.romaji || anime.title?.english || anime.name || '').toLowerCase();
}

const animeShowSessionCache = new Map();

export function getAnimeShowSessionMapping(anime) {
  const key = getAnimeSessionKey(anime);
  if (!key) return null;
  if (animeShowSessionCache.has(key)) {
    return animeShowSessionCache.get(key);
  }
  try {
    if (typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(`ani_show_map_${key}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        animeShowSessionCache.set(key, parsed);
        return parsed;
      }
    }
  } catch (_) { }
  return null;
}

export function setAnimeShowSessionMapping(anime, partialMapping) {
  const key = getAnimeSessionKey(anime);
  if (!key || !partialMapping) return;
  const existing = getAnimeShowSessionMapping(anime) || {};
  const updated = { ...existing, ...partialMapping };
  animeShowSessionCache.set(key, updated);
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(`ani_show_map_${key}`, JSON.stringify(updated));
    }
  } catch (_) { }
}

const inFlightScrapes = new Map();

export async function getAniNekoServers(anime, episode, onServersFound, onlyNeko = false, forceFresh = false) {
  const cacheKey = `${anime?.id || anime?.idMal || anime?.title?.romaji || 'unknown'}-${episode}`;

  // Check client cache & persistent localStorage first (0.05ms) unless forceFresh is requested
  let initialEdgeServers = [];
  if (!forceFresh) {
    const cachedServers = getCachedServers(anime, episode);
    if (cachedServers?.servers?.length > 0) {
      const hasDub = cachedServers.servers.some(s => s.type === 'dub');
      const hasS1 = cachedServers.servers.some(s => (s.family === 'anihd' || s.name === 'S1' || (s.name || '').includes('AniHD')) && s.type !== 'dub');
      const hasS2 = cachedServers.servers.some(s => (s.family === 'waves' || s.name === 'S2' || (s.name || '').toLowerCase().includes('megavid') || (s.name || '').toLowerCase().includes('zoko')) && s.type !== 'dub');
      let dubKnownUnavailable = false;
      try {
        dubKnownUnavailable = Boolean(anime?.id && getEpisodeDubAvailability(anime.id, episode) === false);
      } catch (_) { }
      if (hasS1 && hasS2 && (hasDub || (dubKnownUnavailable && !cachedServers.isPartial))) {
        console.log(`[ClientEngine] [Cache Hit] Serving cached servers instantly (0.05ms) for: ${cacheKey}`);
        if (onServersFound) onServersFound(cachedServers.servers, true);
        return cachedServers;
      }
      // Seed partial cached servers while Cloud Edge & live scrapers run in background
      initialEdgeServers = [...cachedServers.servers];
      if (onServersFound) onServersFound(cachedServers.servers, false);
    }

    // ⚡ Race Cloudflare Edge Global Stream Cache alongside live client scrapers after a brief 450ms fast-hit window.
    // Fast Edge hits short-circuit without launching scrapers; Edge misses never block scrapers for 5.5s.
    var pendingEdgePromise = null;
    if (anime?.id) {
      const primaryTitle = anime.title?.english || anime.title?.romaji || anime.name || '';
      const edgeAllTitles = [anime.title?.english, anime.title?.romaji, anime.title?.native, anime.name, ...(Array.isArray(anime.synonyms) ? anime.synonyms : [])].filter(t => t && typeof t === 'string');
      const cloudTargetMeta = {
        idMal: anime.idMal || null,
        format: anime.format || null,
        year: anime.startDate?.year || anime.year || null,
        episodes: anime.episodes || null,
        romaji: anime.title?.romaji || '',
        english: anime.title?.english || '',
        titles: edgeAllTitles,
      };
      const edgeLookupTask = (async () => {
        try {
          const cloudData = await getCloudStream(anime.id, episode, primaryTitle, null, { allTitles: edgeAllTitles, targetMeta: cloudTargetMeta });
          if (!cloudData?.servers?.length) return null;

          console.log(`[ClientEngine] ⚡ Cloudflare Edge Stream Hit for anime ${anime.id} ep ${episode} (${cloudData.servers.length} servers)`);
          const rawEdgeSubs = (cloudData.subtitles || []).filter(Boolean);
          const formattedEdgeSubs = rawEdgeSubs.map((t, idx) => ({
            id: t.id !== undefined ? t.id : idx,
            label: t.label || 'English',
            file: formatSubtitleProxyUrl(t.file || t.url, t.referer || 'https://megaplay.buzz/'),
            referer: t.referer || 'https://megaplay.buzz/',
            default: !!t.default
          }));

          if (formattedEdgeSubs.length > 0) {
            saveEpisodeSubtitles(anime.id, episode, formattedEdgeSubs);
          }

          const mappedEdgeServers = (cloudData.servers || [])
            .filter(s => {
              if (!s) return false;
              if (s.videoUrl && isCrossEpisodeDuplicate(anime, episode, s.videoUrl)) return false;
              if (s.embedUrl && isCrossEpisodeDuplicate(anime, episode, s.embedUrl)) return false;
              const u = ((s.videoUrl || '') + ' ' + (s.embedUrl || '')).toLowerCase();
              if (u.includes('bibiemb') || u.includes('vivibebe')) return false;
              const expMatch = u.match(/[?&]expires=(\d+)/i) || u.match(/[?&]exp=(\d+)/i);
              if (expMatch) {
                const expSec = Number(expMatch[1]);
                if (expSec > 0 && Math.floor(Date.now() / 1000) >= expSec - 60) return false;
              }
              return true;
            })
            .map(s => {
              const sRawSubs = (s.subtitles && s.subtitles.length > 0) ? s.subtitles : formattedEdgeSubs;
              const sSubs = sRawSubs.map((t, idx) => ({
                id: t.id !== undefined ? t.id : idx,
                label: t.label || 'English',
                file: formatSubtitleProxyUrl(t.file || t.url, s.referer || t.referer || 'https://megaplay.buzz/'),
                referer: s.referer || t.referer || 'https://megaplay.buzz/',
                default: !!t.default
              }));

              const sFamily = s.family || getServerFamily(s);
              const isContam = isFamilyStreamContaminated(sFamily, s.videoUrl, s.referer) || isFamilyStreamContaminated(sFamily, s.embedUrl, s.referer);
              const sVideo = isContam ? '' : s.videoUrl;
              const sHls = isContam ? false : Boolean(s.isHLS !== undefined ? s.isHLS : (sVideo?.includes('.m3u8')));
              const defaultRef = sFamily === 'anihoshi'
                ? 'https://megavid.buzz/'
                : (sFamily === 'waves'
                  ? ((s.videoUrl || '').toLowerCase().includes('dramahot') || (s.videoUrl || '').toLowerCase().includes('drama1.cfd') || (s.embedUrl || '').toLowerCase().includes('zokoanime') ? 'https://zokoanime.video/' : 'https://megavid.buzz/')
                  : 'https://megaplay.buzz/');

              let sName = s.name;
              if (sFamily === 'anihoshi' || (s.videoUrl || '').toLowerCase().includes('anihoshi.tv')) {
                sName = 'S3';
              } else if (sFamily === 'anihd' || (s.name || '').toLowerCase().includes('anihd') || (s.name || '').toLowerCase().includes('megaplay')) {
                sName = 'S1';
              } else if (sFamily === 'waves' || (s.name || '').toLowerCase().includes('waves') || (s.name || '').toLowerCase().includes('megavid') || (s.name || '').toLowerCase().includes('zoko')) {
                sName = 'S2';
              }

              return {
                ...s,
                name: sName,
                displayName: sName,
                videoUrl: sVideo,
                subtitles: sSubs,
                introInterval: s.introInterval || cloudData.introInterval || cloudData.skip?.intro || null,
                outroInterval: s.outroInterval || cloudData.outroInterval || cloudData.skip?.outro || null,
                referer: s.referer || defaultRef,
                isHLS: sHls,
                family: sFamily
              };
            });

          if (!mappedEdgeServers.length) return null;

          const mergedSeed = [...mappedEdgeServers];
          for (const cs of initialEdgeServers) {
            const csFam = cs.family || getServerFamily(cs);
            const csType = (cs.type || 'sub').toLowerCase();
            const csName = (cs.name || '').trim().toLowerCase();
            const already = mergedSeed.some(es => {
              const esType = (es.type || 'sub').toLowerCase();
              if (esType !== csType) return false;
              const esFam = es.family || getServerFamily(es);
              return (esFam && csFam && esFam === csFam) || (es.name || '').trim().toLowerCase() === csName;
            });
            if (!already) mergedSeed.push(cs);
          }

          const sortedEdge = sortServers(mergedSeed);
          const hasServer1 = sortedEdge.some(s => (s.family === 'anihd' || s.name === 'S1') && s.type !== 'dub');
          const hasServer1Dub = sortedEdge.some(s => (s.family === 'anihd' || s.name === 'S1') && s.type === 'dub');
          const hasServer2 = sortedEdge.some(s => (s.family === 'waves' || s.name === 'S2') && s.type !== 'dub');
          const hasServer2Dub = sortedEdge.some(s => (s.family === 'waves' || s.name === 'S2') && s.type === 'dub');
          const hasDub = hasServer1Dub || hasServer2Dub;
          let dubKnownUnavailable = false;
          try {
            dubKnownUnavailable = Boolean(anime?.id && getEpisodeDubAvailability(anime.id, episode) === false);
          } catch (_) { }
          const isComplete = Boolean(hasServer1 && hasServer2 && ((hasServer1Dub && hasServer2Dub) || dubKnownUnavailable));

          return { sortedEdge, isComplete, hasDub, dubKnownUnavailable };
        } catch (e) {
          console.warn(`[ClientEngine] Edge stream lookup error:`, e?.message);
          return null;
        }
      })();

      const fastEdge = await Promise.race([
        edgeLookupTask,
        new Promise((resolve) => setTimeout(() => resolve({ timedOutGate: true }), 2800)),
      ]);

      if (fastEdge && !fastEdge.timedOutGate && fastEdge.sortedEdge?.length > 0) {
        initialEdgeServers = fastEdge.sortedEdge;
        if (onServersFound) {
          onServersFound([...fastEdge.sortedEdge], fastEdge.isComplete);
        }
        saveCachedServers(anime, episode, fastEdge.sortedEdge, !fastEdge.isComplete);
        clientStreamCache.set(cacheKey, { data: { servers: fastEdge.sortedEdge }, timestamp: Date.now() });
        if (fastEdge.isComplete) {
          console.log(`[ClientEngine] ⚡ Cloud Edge provided ALL ${fastEdge.sortedEdge.length} servers (SUB + DUB). Instant start complete.`);
          return {
            ok: true,
            servers: fastEdge.sortedEdge,
            animeTitle: primaryTitle,
            episode,
            isEdge: true
          };
        }
      } else if (fastEdge?.timedOutGate) {
        // Still resolving in background: let live scrapers launch immediately and merge Edge whenever it arrives
        pendingEdgePromise = edgeLookupTask;
      }
    }
  }

  // Deduplicate concurrent scrape requests for the same anime + episode
  const scrapeKey = `${cacheKey}_${onlyNeko}_${forceFresh}`;
  if (inFlightScrapes.has(scrapeKey)) {
    console.log(`[ClientEngine] Deduplicating concurrent scrape for: ${scrapeKey}`);
    const inFlightPromise = inFlightScrapes.get(scrapeKey);
    return inFlightPromise.then(res => {
      if (onServersFound && res?.servers?.length > 0) {
        onServersFound(res.servers);
      }
      return res;
    });
  }

  const scrapePromise = (async () => {
    // Collect all title variants (romaji, english, native) plus useful synonyms
    const isMini = anime.format === 'TV_SHORT' ||
      /\bmini\b/i.test(anime.title?.english || '') ||
      /\bmini\b/i.test(anime.title?.romaji || '') ||
      (anime.synonyms || []).some(s => /\bmini\b/i.test(s));

    const baseTitles = [
      anime.title?.romaji,
      anime.title?.english,
      anime.title?.native,
    ].filter(Boolean).filter((t, i, arr) => arr.indexOf(t) === i);

    // Include English-looking synonyms (no CJK characters, reasonable length)
    // These help cross-site matching where a site may use an alternate English/romaji title
    const usefulSynonyms = (anime.synonyms || [])
      .filter(s =>
        s &&
        s.length >= 4 &&
        s.length <= 100 &&
        !/[\u3000-\u9fff\uff00-\uffef]/.test(s) // no CJK characters
      )
      .slice(0, 3); // cap at 3 synonyms to avoid too many search queries

    // Full list: romaji first (best for Japanese-named sites), then english, then synonyms
    const allTitles = [
      anime.title?.romaji,
      anime.title?.english,
      ...usefulSynonyms,
    ].filter(Boolean).filter((t, i, arr) => arr.indexOf(t) === i);

    // For mini-series: also try searching with " Mini" appended so scrapers can
    // match entries like "Anime Title Mini" or "Anime Title (Mini)" on streaming sites
    const titles = isMini
      ? [...baseTitles, ...baseTitles.map(t => `${t} Mini`)].filter((t, i, arr) => arr.indexOf(t) === i)
      : baseTitles;

    if (titles.length === 0) throw new Error('No anime title available');

    const isAdultAnime = checkIsAdultAnime(anime);

    const combinedServers = [...initialEdgeServers];
    const errors = [];
    let mainTitle = anime.title?.english || anime.title?.romaji || '';
    let activeSlug = '';
    const isMovie = anime.format === 'MOVIE';

    // â”€â”€ Smart Primary/Backup Server System â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // PRIMARY servers: one best server per scraper (AniNeko top-ranked, WavesHD, AniHD from AniKoto)
    // BACKUP servers:  all remaining servers from each scraper, stored and expanded lazily
    //                  only when the user clicks a primary server that fails to resolve.
    // This drastically reduces scraping load (3 requests â†’ shown immediately)
    // and prevents app freeze from massive parallel scrapes.

    // PRIMARY server names per scraper (ordered by preference)
    const NEKO_PRIMARY_SERVERS = ['Vidstream', 'HD-1', 'HD-2', 'Vidstream-2'];
    const WAVES_PRIMARY_SERVERS = ['S2', 'S3', 'MegaVid', 'ZokoAnime', 'WavesHD', 'Waves', 'Server 2', 'Server 1 (Fastest)'];
    const KOTO_PRIMARY_SERVERS = ['S1', 'AniHD', 'MegaPlay', 'Server 2'];

    // Backup server registry: cacheKey → Array of remaining servers not yet shown
    // These are only injected into the UI when a primary server fails
    const backupServerRegistry = new Map();

    /**
     * Picks primary servers from a scraper's server list based on primaryNames.
     * Multiple distinct primary servers (e.g. AniHD + MegaPlay) are preserved.
     * Remaining servers are stored in backupServerRegistry for lazy expansion.
     */
    const selectPrimaryServer = (scraperLabel, allScraperServers, primaryNames) => {
      const validServers = allScraperServers.filter(s => {
        const sNameLow = (s.name || '').toLowerCase();
        const sEmbedLow = (s.embedUrl || '').toLowerCase();
        const sVideoLow = (s.videoUrl || '').toLowerCase();
        if (sNameLow.includes('dood') || sNameLow.includes('playmogo') || sEmbedLow.includes('dood') || sEmbedLow.includes('playmogo')) return false;
        if (sEmbedLow.includes('bibiemb') || sVideoLow.includes('bibiemb') || sVideoLow.includes('vibevibe.workers.dev')) return false;
        if (sEmbedLow.includes('vivibebe') || sVideoLow.includes('vivibebe') || sVideoLow.includes('ibyteimg')) return false;
        return true;
      });

      const subServers = validServers.filter(s => s.type !== 'dub');
      const dubServers = validServers.filter(s => s.type === 'dub');

      // Collect all designated primary sub servers
      const primarySubs = [];
      for (const pName of primaryNames) {
        const found = subServers.find(s => {
          const base = (s.name || '').replace(/\s*\(DUB\)\s*/i, '').trim();
          const orig = (s.originalName || '').replace(/\s*\(DUB\)\s*/i, '').trim();
          return base === pName || base.startsWith(pName) || orig === pName || orig.startsWith(pName) || ((pName.includes('Waves') || pName.includes('MegaVid')) && (s.family === 'waves' || (s.name || '').includes('Server 1')));
        });
        if (found && !primarySubs.some(x => x.name === found.name)) {
          const extraMirrors = subServers.filter(s => s !== found && (s.embedUrl !== found.embedUrl));
          const mergedMirrors = [...extraMirrors, ...(found.mirrors || [])].filter(m =>
            (m.embedUrl || m.videoUrl) !== (found.embedUrl || found.videoUrl)
          );
          primarySubs.push({ ...found, mirrors: mergedMirrors });
        }
      }
      if (primarySubs.length === 0 && subServers.length > 0) {
        const best = [...subServers].sort((a, b) => getServerSortPriority(a.name, a.type, a.isHLS) - getServerSortPriority(b.name, b.type, b.isHLS))[0];
        const extraMirrors = subServers.filter(s => s !== best && (s.embedUrl !== best.embedUrl));
        const mergedMirrors = [...extraMirrors, ...(best.mirrors || [])].filter(m =>
          (m.embedUrl || m.videoUrl) !== (best.embedUrl || best.videoUrl)
        );
        primarySubs.push({ ...best, mirrors: mergedMirrors });
      }

      // Collect all designated primary dub servers
      const primaryDubs = [];
      for (const pName of primaryNames) {
        const found = dubServers.find(s => {
          const base = (s.name || '').replace(/\s*\(DUB\)\s*/i, '').trim();
          const orig = (s.originalName || '').replace(/\s*\(DUB\)\s*/i, '').trim();
          return base === pName || base.startsWith(pName) || orig === pName || orig.startsWith(pName) || ((pName.includes('Waves') || pName.includes('MegaVid')) && (s.family === 'waves' || (s.name || '').includes('Server 1')));
        });
        if (found && !primaryDubs.some(x => x.name === found.name)) {
          const extraMirrors = dubServers.filter(s => s !== found && (s.embedUrl !== found.embedUrl));
          const mergedMirrors = [...extraMirrors, ...(found.mirrors || [])].filter(m =>
            (m.embedUrl || m.videoUrl) !== (found.embedUrl || found.videoUrl)
          );
          primaryDubs.push({ ...found, mirrors: mergedMirrors });
        }
      }
      if (primaryDubs.length === 0 && dubServers.length > 0) {
        const best = [...dubServers].sort((a, b) => getServerSortPriority(a.name, a.type, a.isHLS) - getServerSortPriority(b.name, b.type, b.isHLS))[0];
        const extraMirrors = dubServers.filter(s => s !== best && (s.embedUrl !== best.embedUrl));
        const mergedMirrors = [...extraMirrors, ...(best.mirrors || [])].filter(m =>
          (m.embedUrl || m.videoUrl) !== (best.embedUrl || best.videoUrl)
        );
        primaryDubs.push({ ...best, mirrors: mergedMirrors });
      }

      const primarySet = [...primarySubs, ...primaryDubs].filter(Boolean);
      const primaryNames_ = new Set(primarySet.map(s => `${s.name}_${s.type}`));
      const backups = validServers.filter(s => !primaryNames_.has(`${s.name}_${s.type}`));

      // Store backups for this scraper under epCacheKey and target family keys for easy retrieval
      if (backups.length > 0) {
        const existing = backupServerRegistry.get(cacheKey) || [];
        const mergedBackups = [...existing, ...backups];
        backupServerRegistry.set(cacheKey, mergedBackups);
        backupServerRegistry.set(`${cacheKey}_anihd`, mergedBackups);
        backupServerRegistry.set(`${cacheKey}_waves`, mergedBackups);
      }

      console.log(`[ClientEngine] [${scraperLabel}] Primary: [${primarySet.map(s => s.name + '(' + s.type + ')').join(', ')}] | Backups stored: ${backups.length}`);
      return primarySet;
    };

    const handleScraperResult = (data, primaryNames, scraperLabel) => {
      if (data?.servers?.length) {
        // Select primary servers and store backups
        const primaryServers = primaryNames
          ? selectPrimaryServer(scraperLabel, data.servers, primaryNames)
          : data.servers; // onlyNeko path: use all

        primaryServers.forEach(s => {
          const baseName = s.name.replace(/\s*\(DUB\)\s*/i, '').trim().split(' ')[0];
          const sNameLow = (s.name || '').toLowerCase();

          // Adult vs Mainstream isolation: keep explicit Hentai on adult servers,
          // while allowing Ecchi/TV shows with AniList isAdult:true (e.g. Interspecies Reviewers)
          // to play on mainstream servers when Adult Mode is ON.
          const isExplicitHentaiSrv = Array.isArray(anime.genres) && anime.genres.some(g => typeof g === 'string' && /hentai/i.test(g));
          if (isAdultAnime && isExplicitHentaiSrv) {
            const isAdultServer = sNameLow.includes('hstream') || sNameLow.includes('hentaicity') || sNameLow.includes('hentai');
            if (!isAdultServer) return;
          } else if (!isAdultAnime) {
            const isAdultServer = sNameLow.includes('hstream') || sNameLow.includes('hentaicity');
            if (isAdultServer) return;
          }

          // Strictly block all Abyss MP4 servers (progressive MP4 causes seeking freeze)
          if (sNameLow.includes('abyss') || sNameLow.includes('animo') || (s.embedUrl || '').includes('abyss') || (s.videoUrl || '').includes('sssrr.org')) {
            return;
          }

          const sFamily = s.family || getServerFamily(s);
          const isAllowed = sFamily === 'anihd' || sFamily === 'waves' || sFamily === 'anihoshi' || ['S1', 'S2', 'S3'].includes(s.name) || (s.name || '').includes('Server 2') || (s.name || '').includes('Server 1') || (onlyNeko
            ? (baseName.startsWith('Neko') || baseName.startsWith('Vidstream') || baseName.startsWith('HD-') || baseName.startsWith('HStream') || baseName.startsWith('HentaiCity') || baseName.startsWith('AniHD') || baseName.startsWith('MegaPlay') || baseName.startsWith('Waves') || ['WavesHD', 'AniHD', 'MegaPlay', 'AniVid', 'S1', 'S2', 'S3', 'Server 2', 'Server 1 (Fastest)'].includes(baseName))
            : (baseName.startsWith('Neko') || baseName.startsWith('Waves') || baseName.startsWith('HStream') || baseName.startsWith('HentaiCity') || baseName.startsWith('MegaPlay') || ['WavesHD', 'AniHD', 'AniVid', 'MegaPlay', 'Vidstream', 'Vidstream-2', 'HD-1', 'HD-2', 'HStream-HD', 'HentaiCity', 'S1', 'S2', 'S3', 'Server 2', 'Server 1 (Fastest)'].includes(baseName)));
          if (!isAllowed) return;

          let sFinalName = s.name;
          if (sFamily === 'anihoshi' || (s.videoUrl || '').toLowerCase().includes('anihoshi.tv')) {
            sFinalName = 'S3';
          } else if (sFamily === 'anihd' || (s.name || '').toLowerCase().includes('anihd') || (s.name || '').toLowerCase().includes('megaplay')) {
            sFinalName = 'S1';
          } else if (sFamily === 'waves' || (s.name || '').toLowerCase().includes('waves') || (s.name || '').toLowerCase().includes('megavid') || (s.name || '').toLowerCase().includes('zoko')) {
            sFinalName = 'S2';
          }

          // Prevent duplicate server items by normalized name + type
          const normName = sFinalName.trim().toLowerCase();
          const normType = (s.type || 'sub').trim().toLowerCase();

          // 1. Check if same server name & type exists (or matching placeholder)
          const existingIdx = combinedServers.findIndex(x => {
            const xFam = x.family || getServerFamily(x);
            const xNameNorm = (x.name || '').trim().toLowerCase();
            const xTypeNorm = (x.type || 'sub').trim().toLowerCase();
            if (xTypeNorm !== normType) return false;
            return xNameNorm === normName || (xFam && sFamily && xFam === sFamily);
          });

          if (existingIdx !== -1) {
            const prev = combinedServers[existingIdx];
            const currentMirrors = Array.isArray(prev.mirrors) ? [...prev.mirrors] : [];
            const newEmbed = s.embedUrl || s.videoUrl;
            const prevEmbed = prev.embedUrl || prev.videoUrl;
            if (newEmbed && newEmbed !== prevEmbed && !currentMirrors.some(m => (m.embedUrl || m.videoUrl) === newEmbed)) {
              currentMirrors.push({ ...s, mirrors: [] });
            }
            if (Array.isArray(s.mirrors)) {
              for (const sm of s.mirrors) {
                const smEmbed = sm.embedUrl || sm.videoUrl;
                if (smEmbed && smEmbed !== prevEmbed && !currentMirrors.some(m => (m.embedUrl || m.videoUrl) === smEmbed)) {
                  currentMirrors.push({ ...sm, mirrors: [] });
                }
              }
            }
            combinedServers[existingIdx] = {
              ...prev,
              ...s,
              name: sFinalName,
              displayName: sFinalName,
              type: s.type || 'sub',
              family: sFamily,
              mirrors: currentMirrors,
              slug: s.slug || data.slug || prev.slug || null,
              kotoId: s.kotoId || data.kotoId || prev.kotoId || null,
              isPlaceholder: false
            };
          } else {
            combinedServers.push({
              ...s,
              name: sFinalName,
              displayName: sFinalName,
              type: s.type || 'sub',
              family: sFamily,
              slug: s.slug || data.slug || null,
              kotoId: s.kotoId || data.kotoId || null,
              isPlaceholder: false,
              _isBackupAvailable: (backupServerRegistry.get(cacheKey) || []).length > 0
            });
          }
        });

        if (data.animeTitle) mainTitle = data.animeTitle;
        if (data.slug) {
          activeSlug = data.slug;
          const sName = (scraperLabel || '').toLowerCase();
          const mapUpdate = {};
          if (sName.includes('koto')) {
            mapUpdate.koto = data.slug;
            if (data.kotoId) mapUpdate.kotoId = data.kotoId;
            if (anime?.id) saveVerifiedSlug(anime.id, 'anikoto', data.slug, { kotoId: data.kotoId });
          } else if (sName.includes('waves')) {
            mapUpdate.waves = data.slug;
            if (anime?.id) saveVerifiedSlug(anime.id, 'aniwaves', data.slug);
          } else {
            mapUpdate.neko = data.slug;
            if (anime?.id) saveVerifiedSlug(anime.id, 'neko', data.slug);
          }
          setAnimeShowSessionMapping(anime, mapUpdate);
        }

        // ⚡ Auto-track verified slug to Cloudflare Worker D1 + KV for all users worldwide
        if (anime?.id && data.slug) {
          const sName = (scraperLabel || '').toLowerCase();
          const payload = {};
          if (sName.includes('koto')) {
            payload.koto = data.slug;
            if (data.kotoId) payload.kotoId = data.kotoId;
          } else if (sName.includes('waves')) {
            payload.waves = data.slug;
          } else {
            payload.neko = data.slug;
          }
          reportSuccessfulPlay(anime.id, payload);
        }

        // ⚡ Smart Sort & Consistent naming
        const sortedList = sortServers(combinedServers);

        if (onServersFound) {
          onServersFound([...sortedList]);
        }

        // ⚡ Instant Scraper-to-Stream Pipeline:
        // Resolve ONLY top primary SUB and DUB candidate embed URLs to speed up initial play;
        // segment prefetching waits for native ExoPlayer/AniStreamProxy once playback buffer is healthy.
        const topSub = combinedServers.find(s => s.type !== 'dub' && !s.isHLS && s.embedUrl && !s._resolving);
        const topDub = combinedServers.find(s => s.type === 'dub' && !s.isHLS && s.embedUrl && !s._resolving);
        const unresolvedCandidates = [topSub, topDub].filter(Boolean);

        unresolvedCandidates.forEach(srv => {
          srv._resolving = true;
          resolveSingleServer(srv, anime, episode).then(resolved => {
            srv._resolving = false;
            if (resolved?.videoUrl && isDirectStreamUrl(resolved.videoUrl)) {
              const idx = combinedServers.findIndex(x => x.name === srv.name && x.type === srv.type);
              if (idx !== -1) {
                const isHlsStream = Boolean(resolved.isHLS !== undefined ? resolved.isHLS : (resolved.videoUrl?.includes('.m3u8')));
                combinedServers[idx] = {
                  ...combinedServers[idx],
                  ...resolved,
                  name: combinedServers[idx].name,
                  type: combinedServers[idx].type,
                  isHLS: isHlsStream
                };
                if (onServersFound) {
                  onServersFound([...combinedServers]);
                }
              }
            } else {
              // Primary failed — expand backups now so user has alternatives
              expandBackupServers(cacheKey, combinedServers, onServersFound);
            }
          }).catch(() => {
            srv._resolving = false;
            // Primary failed — expand backups
            expandBackupServers(cacheKey, combinedServers, onServersFound);
          });
        });

        // Update stream cache with primary servers (marked partial)
        try {
          const entry = {
            data: {
              ok: true,
              episode: Number(episode),
              servers: [...combinedServers],
              animeTitle: mainTitle,
              slug: activeSlug,
              isPartial: true,
              errors
            },
            timestamp: Date.now()
          };
          clientStreamCache.set(cacheKey, entry);
          // ⚡ Write to v31 (the version getCachedServers reads) so partial results are instantly
          // available on retry without re-scraping from scratch.
          const serialized = JSON.stringify(entry);
          sessionStorage.setItem(`stream_v32_cache_${cacheKey}`, serialized);
          localStorage.setItem(`stream_v32_cache_${cacheKey}`, serialized);
          pruneStreamCacheNamespace(cacheKey, serialized);
        } catch (_) { }
      }
    };

    /**
     * Expands backup servers into the active server list when a primary fails.
     * Injects stored backup servers and notifies the UI callback.
     * Idempotent â€” safe to call multiple times.
     */
    const expandBackupServers = (epCacheKey, activeServers, notifyFn, targetFamily = 'anihd') => {
      const registryKey = `${epCacheKey}_${targetFamily}`;
      const backups = backupServerRegistry.get(registryKey) || backupServerRegistry.get(epCacheKey);
      if (!backups || backups.length === 0) return;
      backupServerRegistry.delete(registryKey);
      backupServerRegistry.delete(epCacheKey); // consume once

      let added = 0;
      for (const srv of backups) {
        // For Server 1 backups, ONLY keep main servers with subtitle extraction support
        if (targetFamily === 'anihd') {
          const sFam = srv.family || getServerFamily(srv);
          if (sFam !== 'anihd') continue;
          if (isFamilyStreamContaminated('anihd', srv.videoUrl, srv.referer) || isFamilyStreamContaminated('anihd', srv.embedUrl, srv.referer)) {
            continue;
          }
        }

        const normName = (srv.name || '').trim().toLowerCase();
        const normType = (srv.type || 'sub').trim().toLowerCase();
        const alreadyPresent = activeServers.some(x =>
          (x.name || '').trim().toLowerCase() === normName &&
          (x.type || 'sub').trim().toLowerCase() === normType
        );
        if (!alreadyPresent) {
          activeServers.push({ ...srv, _fromBackup: true, family: targetFamily });
          added++;
        }
      }

      if (added > 0) {
        activeServers.sort((a, b) => getServerSortPriority(a.name, a.type, a.isHLS, a.family) - getServerSortPriority(b.name, b.type, b.isHLS, b.family));
        console.log(`[ClientEngine] Backup expansion (${targetFamily}): +${added} servers added for episode ${episode}`);
        if (notifyFn) notifyFn([...activeServers]);
      }
    };

    // Single call per scraper — each scraper handles all title variants internally.
    const primaryTitle = anime.title?.romaji || anime.title?.english || titles[0];

    const combinedAllTitlesString = [
      anime.title?.english,
      anime.title?.romaji,
      anime.title?.native,
      primaryTitle,
      ...(Array.isArray(anime.synonyms) ? anime.synonyms : [])
    ].filter(Boolean).join(' ');

    const defaultMeta = {
      year: anime?.startDate?.year || anime?.year || null,
      format: anime?.format || (isMovie ? 'MOVIE' : 'TV'),
      episodes: anime?.episodes || null,
      romaji: anime?.title?.romaji || null,
      season: extractSeasonNumber(combinedAllTitlesString)
    };

    const cachedShowMap = getAnimeShowSessionMapping(anime) || {};
    if (Object.keys(cachedShowMap).length > 0) {
      console.log(`[ClientEngine] ⚡ Reusing discovered show mappings for ep ${episode}:`, JSON.stringify(cachedShowMap));
    }

    const tryScraper = async (scraperFn, scraperName, primaryNames, customTitle, customTitlesList) => {
      const targetTitle = customTitle || primaryTitle;
      const targetTitlesList = customTitlesList || allTitles;
      const scraperMeta = {
        ...defaultMeta,
        season: defaultMeta.season || extractSeasonNumber(targetTitle || primaryTitle)
      };
      try {
        console.log(`[ClientEngine] ${scraperName} scraping ep ${episode} (primary: "${targetTitle}")`);
        const data = await scraperFn(
          targetTitle,
          episode,
          isMovie,
          anime.id,
          targetTitlesList,
          'english',
          anime.idMal,
          false,
          scraperMeta,
          cachedShowMap
        );
        if (data?.servers?.length) { handleScraperResult(data, primaryNames, scraperName); return data; }
        errors.push(`${scraperName}: returned no servers`);
        return null;
      } catch (e) {
        console.warn(`[ClientEngine] ${scraperName} failed: ${e.message}`);
        errors.push(`${scraperName}: ${e.message}`);
        return null;
      }
    };

    // ── Adult (18+) anime always unlocked (explicit Hentai routes to adult hosts; Ecchi/TV uses mainstream) ──
    if (isAdultAnime) {
      const isExplicitHentai =
        String(anime.id) === '2697' ||
        (Array.isArray(anime.genres) && anime.genres.some(g => typeof g === 'string' && /hentai/i.test(g)));
      if (isExplicitHentai) {
        const adultPromises = [
          runWithTimeout(tryScraper(scrapeHStream, 'HStream', ['HStream-HD']), getAdaptiveTimeout(10000), 'HStream').catch(() => null),
          runWithTimeout(tryScraper(scrapeHentaiCity, 'HentaiCity', ['HentaiCity']), getAdaptiveTimeout(10000), 'HentaiCity').catch(() => null),
        ];
        const adultResults = await Promise.allSettled(adultPromises);
        const finalAdultServers = [...combinedServers];
        if (finalAdultServers.length > 0) {
          saveCachedServers(anime, episode, finalAdultServers, false);
          if (onServersFound) {
            onServersFound(finalAdultServers, true);
          }
          return { servers: finalAdultServers, isPartial: false, errors, adult: true, results: adultResults };
        }
      }
      // Non-Hentai isAdult TV/Ecchi (e.g. Interspecies Reviewers) or fallback when adult hosts return 0:
      // continue directly into the mainstream Worker + AniKoto + MegaVid pipeline below!
    }

    // ── Mainstream Non-Adult Anime Scraper Pipeline (Primary/Backup Tier System) ──

    // Only emit real discovered servers to UI — no fake placeholders!

    let results;
    let raceWinner = 'all';
    let allPrimarySettled = false;

    if (onlyNeko) {
      // Fast path: fetch AniNeko only (prefetch path)
      const nekoPromise = tryScraper(scrapeAniNeko, 'AniNeko', NEKO_PRIMARY_SERVERS);
      results = await Promise.allSettled([
        runWithTimeout(nekoPromise, getAdaptiveTimeout(10000), 'AniNeko').catch(e => { console.warn(e.message); return null; })
      ]);
      // Graceful fallback: If AniNeko had no servers for this anime, query AniKoto & MegaVid
      if (combinedServers.length === 0) {
        const wavesPromise2 = tryScraper(scrapeMegaVid, 'MegaVid', WAVES_PRIMARY_SERVERS);
        const anikotoPromise2 = tryScraper(scrapeAniKoto, 'AniKoto', KOTO_PRIMARY_SERVERS);
        const fallbackResults = await Promise.allSettled([
          runWithTimeout(anikotoPromise2, getAdaptiveTimeout(12000), 'AniKoto').catch(() => null),
          runWithTimeout(wavesPromise2, getAdaptiveTimeout(12000), 'MegaVid').catch(() => null),
        ]);
        results.push(...fallbackResults);
      }
      allPrimarySettled = true;
    } else {
      // ── Phase 1: Primary server scrape (prioritized by preferred audio track) ──
      let preferredTrack = 'sub';
      try {
        preferredTrack =
          getSessionPreferredTrack() ||
          (typeof localStorage !== 'undefined' && localStorage.getItem('anilab_preferred_track')) ||
          'sub';
      } catch (_) { }

      // AniKoto is English-indexed: ensure english title is prioritized for AniKoto
      const kotoTargetTitle = anime.title?.english || anime.title?.romaji || primaryTitle;
      const kotoTitlesList = [
        anime.title?.english,
        anime.title?.romaji,
        ...(Array.isArray(anime.synonyms) ? anime.synonyms : [])
      ].filter(Boolean);

      const isEdgeS1 = (s) => (s.family === 'anihd' || s.name === 'S1' || (s.name || '').toLowerCase().includes('megaplay') || (s.name || '').toLowerCase().includes('anihd')) && !s.isPlaceholder && (s.videoUrl || s.embedUrl);
      const isEdgeS2 = (s) => (s.family === 'waves' || s.name === 'S2' || (s.name || '').toLowerCase().includes('megavid') || (s.name || '').toLowerCase().includes('waves')) && !s.isPlaceholder && (s.videoUrl || s.embedUrl);
      let dubKnownUnavailable = false;
      try {
        dubKnownUnavailable = Boolean(anime?.id && getEpisodeDubAvailability(anime.id, episode) === false);
      } catch (_) { }

      // Check if S1 (AniKoto/AniHD) was already supplied by Cloud Edge across BOTH SUB and DUB
      const hasInitialServer1Sub = combinedServers.some(s => isEdgeS1(s) && s.type !== 'dub');
      const hasInitialServer1Dub = combinedServers.some(s => isEdgeS1(s) && s.type === 'dub');
      const skipAniKoto = hasInitialServer1Sub && (hasInitialServer1Dub || dubKnownUnavailable);

      // Only skip AniKoto if Cloud Edge already supplied both S1 SUB and S1 DUB!
      const anikotoPromise = skipAniKoto
        ? Promise.resolve(null)
        : tryScraper(scrapeAniKoto, 'AniKoto', KOTO_PRIMARY_SERVERS, kotoTargetTitle, kotoTitlesList);

      // Check if S2 (Zoko/MegaVid) was already supplied by Cloud Edge across BOTH SUB and DUB
      const hasInitialServer2Sub = combinedServers.some(s => isEdgeS2(s) && s.type !== 'dub');
      const hasInitialServer2Dub = combinedServers.some(s => isEdgeS2(s) && s.type === 'dub');
      const skipMegaVid = hasInitialServer2Sub && (hasInitialServer2Dub || dubKnownUnavailable);

      // Only skip MegaVid if Cloud Edge already supplied both S2 SUB and S2 DUB!
      const wavesPromise = skipMegaVid
        ? Promise.resolve(null)
        : tryScraper(scrapeMegaVid, 'MegaVid', WAVES_PRIMARY_SERVERS);

      const anikotoTimeout = getAdaptiveTimeout(14000);
      const wavesTimeout = getAdaptiveTimeout(14000);

      const edgeRacePromise = pendingEdgePromise
        ? pendingEdgePromise.then((edgeRes) => {
          if (edgeRes?.sortedEdge?.length) {
            handleScraperResult({ servers: edgeRes.sortedEdge }, null, 'CloudEdge');
            return edgeRes;
          }
          return null;
        }).catch(() => null)
        : Promise.resolve(null);

      // Race Cloud Edge (if still resolving past 450ms), MegaVid (Server 1: Zoko/MegaVid), and AniKoto (Server 2: AniHD & MegaPlay) concurrently.
      const primaryScrapers = [
        edgeRacePromise,
        runWithTimeout(wavesPromise, wavesTimeout, 'MegaVid').catch(e => { console.warn(e.message); return null; }),
        runWithTimeout(anikotoPromise, anikotoTimeout, 'AniKoto').catch(e => { console.warn(e.message); return null; }),
      ];

      // ⚡ Adaptive Early Resolution:
      // Return to UI as soon as we have Server 1 (MegaVid/Zoko) or both servers
      const eagerResolutionPromise = new Promise((resolve) => {
        let timer = null;
        const onScraperDone = () => {
          if (combinedServers.length > 0) {
            const hasServer1 = hasInitialServer1Sub || combinedServers.some(s => isEdgeS1(s) && s.type !== 'dub');
            const hasServer2 = hasInitialServer2Sub || combinedServers.some(s => isEdgeS2(s) && s.type !== 'dub');
            const hasBothServers = hasServer1 && hasServer2;
            const subCount = combinedServers.filter(s => s.type !== 'dub').length;
            const hasDub = combinedServers.some(s => s.type === 'dub');
            const hasServer1Dub = combinedServers.some(s => isEdgeS1(s) && s.type === 'dub');

            let targetDelay = 250;
            if (preferredTrack === 'dub') {
              targetDelay = hasServer1Dub ? 80 : (hasDub ? 180 : (dubKnownUnavailable ? 150 : 720));
            } else {
              // User prefers SUB: if both servers are present, resolve immediately.
              targetDelay = hasBothServers ? 20 : (hasServer1 ? 150 : (subCount >= 2 ? 150 : 280));
            }

            if (timer) clearTimeout(timer);
            timer = setTimeout(() => resolve('eager'), targetDelay);
          }
        };

        edgeRacePromise.then(onScraperDone).catch(() => { });
        wavesPromise.then(onScraperDone).catch(() => { });
        anikotoPromise.then(onScraperDone).catch(() => { });
      });

      const primaryAllPromise = Promise.allSettled(primaryScrapers).then((settledRes) => {
        allPrimarySettled = true;
        return settledRes;
      });

      raceWinner = await Promise.race([
        primaryAllPromise.then(() => 'all'),
        eagerResolutionPromise
      ]);

      // ⚡ Per-Scraper Delivery: as EACH individual scraper settles, immediately notify UI & update cache!
      const notifyLateArrival = () => {
        if (combinedServers.length > 0) {
          saveCachedServers(anime, episode, combinedServers, !allPrimarySettled);
          if (onServersFound) {
            onServersFound([...combinedServers], allPrimarySettled);
          }
        }
      };
      anikotoPromise.then(notifyLateArrival).catch(() => { });
      wavesPromise.then(notifyLateArrival).catch(() => { });

      // If both AniKoto and MegaVid failed or returned 0 servers, emergency fallback to AniNeko
      if (combinedServers.length === 0) {
        console.log('[ClientEngine] AniKoto & MegaVid returned 0 servers. Trying emergency fallback: AniNeko...');
        const nekoPromise = tryScraper(scrapeAniNeko, 'AniNeko', NEKO_PRIMARY_SERVERS);
        nekoPromise.then(notifyLateArrival).catch(() => { });
        await Promise.allSettled([
          runWithTimeout(nekoPromise, getAdaptiveTimeout(10000), 'AniNeko').catch(() => null)
        ]);
        allPrimarySettled = true;
        if (combinedServers.length > 0) {
          saveCachedServers(anime, episode, combinedServers, false);
          if (onServersFound) {
            onServersFound([...combinedServers], true);
          }
        }
      }

      // Final background merge: when all primary scrapers have settled, mark cache & UI complete
      primaryAllPromise.then(() => {
        if (combinedServers.length > 0) {
          saveCachedServers(anime, episode, combinedServers, false);
          if (onServersFound) {
            onServersFound([...combinedServers], true);
          }
        }
      }).catch(() => { });

      if (combinedServers.length === 0) {
        results = await primaryAllPromise;
      }
    }

    // ── Phase 2 Safety Net: If 0 sub servers were found at all, expand backups ──
    const currentSubCount = combinedServers.filter(s => s.type === 'sub').length;
    if (currentSubCount === 0) {
      expandBackupServers(cacheKey, combinedServers, onServersFound);
    }

    if (combinedServers.length === 0) {
      const hasTransientOutage = errors.some((msg) =>
        /(timeout|timed out|network|econn|http 5\d\d|http 429|cloudflare|sqlstate|failed to fetch|proxy)/i.test(String(msg || ''))
      );
      const err = new Error(`Failed to resolve any video servers. Details:\n${errors.join('\n')}`);
      if (!hasTransientOutage) {
        err.code = 'NO_STREAM_RELEASED';
      }
      throw err;
    }

    const isPartial = raceWinner === 'eager' && !allPrimarySettled;
    saveCachedServers(anime, episode, combinedServers, isPartial);

    return {
      ok: true,
      servers: combinedServers,
      animeTitle: mainTitle,
      slug: activeSlug,
      isPartial,
      errors,
      // Expose backup expander so the player can trigger it on server failure
      expandBackups: () => expandBackupServers(cacheKey, combinedServers, onServersFound)
    };
  })();

  inFlightScrapes.set(scrapeKey, scrapePromise);
  try {
    return await scrapePromise;
  } finally {
    inFlightScrapes.delete(scrapeKey);
  }
}

export async function checkProxy() {
  // Client-side scraper engine is always ready in Capacitor mobile app!
  return true;
}

// Re-exported from animeStreamUtils
// (see export below)

export function parseMasterPlaylist(playlistUrl, playlistText) {
  const lines = playlistText.split('\n');
  const variants = [];

  let currentInfo = null;
  const baseUrl = playlistUrl.substring(0, playlistUrl.lastIndexOf('/') + 1);

  for (let line of lines) {
    line = line.trim();
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      currentInfo = line;
    } else if (line && !line.startsWith('#') && currentInfo) {
      // This is the URL line for the previous stream info
      let resolution = '';
      const resMatch = currentInfo.match(/RESOLUTION=(\d+x\d+)/i);
      if (resMatch) {
        const res = resMatch[1];
        if (res.includes('1920x1080')) resolution = '1080p (FHD)';
        else if (res.includes('1280x720')) resolution = '720p (HD)';
        else if (res.includes('854x480')) resolution = '480p (SD)';
        else if (res.includes('640x360')) resolution = '360p (LQ)';
        else {
          const height = res.split('x')[1];
          resolution = `${height}p`;
        }
      }

      // If resolution is not found, try to estimate by bandwidth
      if (!resolution) {
        const bwMatch = currentInfo.match(/BANDWIDTH=(\d+)/i);
        if (bwMatch) {
          const bw = parseInt(bwMatch[1], 10);
          if (bw > 2500000) resolution = '1080p (FHD)';
          else if (bw > 1200000) resolution = '720p (HD)';
          else if (bw > 600000) resolution = '480p (SD)';
          else resolution = '360p (LQ)';
        } else {
          resolution = 'Auto';
        }
      }

      let resolvedUrl = line;
      if (!resolvedUrl.startsWith('http://') && !resolvedUrl.startsWith('https://')) {
        if (resolvedUrl.startsWith('/')) {
          try {
            const parsedUrl = new URL(playlistUrl);
            resolvedUrl = `${parsedUrl.origin}${resolvedUrl}`;
          } catch {
            resolvedUrl = `${baseUrl}${resolvedUrl}`;
          }
        } else {
          resolvedUrl = `${baseUrl}${resolvedUrl}`;
        }
      }

      variants.push({
        label: resolution,
        url: resolvedUrl
      });
      currentInfo = null;
    }
  }

  // Sort variants by quality high to low
  variants.sort((a, b) => {
    const getResValue = (lbl) => {
      if (lbl.includes('1080')) return 1080;
      if (lbl.includes('720')) return 720;
      if (lbl.includes('480')) return 480;
      if (lbl.includes('360')) return 360;
      const parsed = parseInt(lbl, 10);
      return isNaN(parsed) ? 0 : parsed;
    };
    return getResValue(b.label) - getResValue(a.label);
  });

  return variants;
}

/**
 * Resolve a server to a direct streamable URL on demand.
 *
 * Previously this function contained dead code (`let data = null`) that always
 * threw. It is now a thin delegation layer over `resolveSingleServer`, the same
 * proven resolution path used during live playback.
 *
 * The cache (`resolvedServerStreamCache` + sessionStorage) means a second call
 * for the same server/episode pair returns instantly from memory at 0ms.
 *
 * @param {object} anime    - Anime metadata object (needs .id/.idMal/.title)
 * @param {number} episode  - Episode number
 * @param {string} serverName - Display name of the target server
 * @param {string} serverType - 'sub' | 'dub'
 */
export async function resolvePlaceholderServer(anime, episode, serverName, serverType) {
  // Look up the server object from the client stream cache
  const cacheKey = `${anime?.id || anime?.idMal || anime?.title?.romaji || 'unknown'}-${episode}`;
  const cached = clientStreamCache.get(cacheKey);
  const servers = cached?.data?.servers || [];

  // Find the specific server by exact name + type, ensuring it is a real resolved server
  const srv = servers.find(s => s.name === serverName && s.type === serverType && !s.isPlaceholder && (s.embedUrl || s.videoUrl));

  if (!srv) {
    const nameLow = (serverName || '').toLowerCase();

    // ⚡ Direct Fast Path for S2 (Zoko/MegaVid HLS) or S3 (AniHoshi MP4)
    if (nameLow === 's2' || nameLow === 's3' || nameLow.includes('waves') || nameLow.includes('server 2') || nameLow.includes('megavid') || nameLow.includes('anihoshi')) {
      console.log(`[StreamEngine] resolvePlaceholderServer: directly resolving ${serverName} via scrapeMegaVid (${serverType})...`);
      try {
        const megaData = await scrapeMegaVid(anime, episode);
        const wantMp4 = nameLow === 's3' || nameLow.includes('anihoshi');
        const megaSrv = megaData?.servers?.find(s =>
          (wantMp4 ? s.family === 'anihoshi' : s.family === 'waves') && s.type === serverType
        ) || megaData?.servers?.find(s => s.type === serverType) || megaData?.servers?.[0];
        if (megaSrv) {
          const resolved = await resolveSingleServer(megaSrv, anime, episode);
          const lbl = resolved?.family === 'anihoshi' ? 'S3' : 'S2';
          return { ...resolved, name: lbl, displayName: lbl, type: serverType, isPlaceholder: false };
        }
      } catch (wErr) {
        console.warn(`[StreamEngine] Direct scrapeMegaVid failed:`, wErr.message);
      }
    }

    // ⚡ Direct Fast Path for S1 / AniHD: directly query scrapeAniKoto
    if (nameLow === 's1' || nameLow.includes('anihd') || nameLow.includes('server 1') || nameLow.includes('megaplay')) {
      console.log(`[StreamEngine] resolvePlaceholderServer: directly resolving S1 (AniHD) via scrapeAniKoto (${serverType})...`);
      try {
        const kotoData = await scrapeAniKoto(anime, episode);
        const kotoSrv = kotoData?.servers?.find(s =>
          ((s.name || '').toLowerCase() === 's1' || (s.name || '').toLowerCase().includes('anihd') || (s.name || '').toLowerCase().includes('megaplay') || s.family === 'anihd') &&
          s.type === serverType
        );
        if (kotoSrv) {
          const resolved = await resolveSingleServer(kotoSrv, anime, episode);
          return { ...resolved, name: 'S1', displayName: 'S1', type: serverType, isPlaceholder: false };
        }
      } catch (kErr) {
        console.warn(`[StreamEngine] Direct scrapeAniKoto failed:`, kErr.message);
      }
    }

    // Server not in cache or still unresolved — re-fetch all servers and try again
    console.log(`[StreamEngine] resolvePlaceholderServer: server "${serverName}" not in cache, fetching...`);
    const freshData = await getAniNekoServers(anime, episode, null, false);
    const freshSrv = freshData?.servers?.find(s =>
      ((s.name || '').toLowerCase() === nameLow ||
        ((nameLow === 's1' || nameLow.includes('server 1')) && s.family === 'anihd') ||
        ((nameLow === 's2' || nameLow.includes('server 2')) && s.family === 'waves') ||
        ((nameLow === 's3' || nameLow.includes('server 3')) && s.family === 'anihoshi')) &&
      s.type === serverType && !s.isPlaceholder && (s.embedUrl || s.videoUrl)
    );
    if (!freshSrv) throw new Error(`Server "${serverName}" not found after re-fetch`);
    const resolved = await resolveSingleServer(freshSrv, anime, episode);
    return { ...resolved, name: serverName, displayName: serverName, type: serverType, isPlaceholder: false };
  }

  return resolveSingleServer(srv, anime, episode);
}

// â”€â”€ M3U8 Prefetch Cache â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Stores pre-fetched and pre-parsed HLS playlist variants keyed by videoUrl.
// TTL: 20 minutes (playlist segments typically expire in ~30 min).
const m3u8PrefetchCache = new Map();
const M3U8_PREFETCH_TTL = 20 * 60 * 1000;

/**
 * Prefetch and parse an HLS master playlist immediately after server resolution.
 * The parsed quality variants are stored in cache AND attached to the server obj
 * as `server._prefetchedVariants`, so AniPlayer reads them with zero extra wait.
 *
 * Called fire-and-forget: errors are silently swallowed.
 */
export const playlistTextCache = new Map(); // url -> { text, timestamp }

const MEGAPLAY_REFERER_HOSTS = [
  'kryntal.top', 'megaplay', 'megacloud', 'norami', 'imgnex', 'dokicloud',
  'megap', 'shiora', 'mikora', 'akirax', 'quavex', 'nexabloom', 'nekotube',
  'veloxcdn', 'midnightvale', 'wanderingworlds', 'midnightvoyage', 'goldenanchor',
  'twilightharbor', 'streamzone', 'silverorbit', 'stellarfrontier', 'frontier.space',
  'shadownest', 'hiddenvertex', 'vertex'
];
const VIDTUBE_REFERER_HOSTS = ['vidtube', 'crystaldrift', 'mistyhorizon'];

function inferStreamReferer(url, explicitReferer) {
  const low = String(url || '').toLowerCase();
  if (VIDTUBE_REFERER_HOSTS.some(h => low.includes(h))) return 'https://vidtube.site/';
  if (MEGAPLAY_REFERER_HOSTS.some(h => low.includes(h))) return 'https://megaplay.buzz/';
  if (explicitReferer) {
    return typeof explicitReferer === 'string'
      ? explicitReferer
      : (explicitReferer?.Referer || explicitReferer?.referer || 'https://megaplay.buzz/');
  }
  return 'https://megaplay.buzz/';
}

/**
 * âš¡ Fast Streaming: Pre-fetches Master Playlist and Level Playlist text.
 * Warms playlist text in RAM for 0ms HLS initialization without downloading media chunks.
 */
export async function prefetchM3U8AndFirstSegment(videoUrl, referer) {
  if (!videoUrl || !videoUrl.startsWith('http')) return;
  if (getNetworkProfile().isSlow) return;

  // On native Android, warm master + variant + initial chunks directly in AniStreamProxy LRU RAM
  const Native = typeof getAniPlayNative === 'function' ? getAniPlayNative() : null;
  if (typeof Native?.prewarmStreamUrl === 'function') {
    const refStr = inferStreamReferer(videoUrl, referer);
    let origin = '';
    try { origin = new URL(refStr).origin; } catch (_) { }
    const ua = 'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';
    Native.prewarmStreamUrl(videoUrl, refStr, origin, ua);
    return;
  }

  try {
    // 1. Fetch & cache Master Playlist text
    const playlistText = await fetchM3U8Playlist(videoUrl, referer);
    if (!playlistText || typeof playlistText !== 'string') return;
    playlistTextCache.set(videoUrl, { text: playlistText, timestamp: Date.now() });

    const variants = parseMasterPlaylist(videoUrl, playlistText);
    if (variants.length > 0) {
      m3u8PrefetchCache.set(videoUrl, { variants, timestamp: Date.now() });
    }

    // 2. Fetch & cache primary Level Playlist text (align with AniPlayer fast-start)
    let levelUrl = null;
    if (variants && variants.length > 0) {
      const fastVariant = variants.find(v => v.label?.includes('480p') || v.label?.includes('360p')) || variants.find(v => v.label?.includes('720p')) || variants[0];
      levelUrl = fastVariant.url;
    } else {
      const lines = playlistText.split('\n');
      const levelLine = lines.find(l => l.trim().endsWith('.m3u8') || l.trim().includes('.m3u8'));
      if (levelLine) {
        levelUrl = new URL(levelLine.trim(), videoUrl).href;
      }
    }
    if (!levelUrl) return;

    const levelText = await fetchM3U8Playlist(levelUrl, referer);
    if (!levelText || typeof levelText !== 'string') return;
    playlistTextCache.set(levelUrl, { text: levelText, timestamp: Date.now() });

    // 3. Speculatively pre-warm segment 0 for instant 0ms playback
    const segLines = levelText.split('\n');
    const firstSegLine = segLines.find(l => {
      const trimmed = l.trim();
      return trimmed && !trimmed.startsWith('#') && (trimmed.includes('.ts') || trimmed.includes('.m4s') || trimmed.includes('.mp4') || trimmed.includes('/'));
    });
    if (firstSegLine) {
      const segUrl = new URL(firstSegLine.trim(), levelUrl).href;
      fetchFirstSegmentBuffer(segUrl, referer);
    }
  } catch (err) {
    // Silent non-blocking fail for background prefetch
  }
}

export const mediaSegmentCache = new Map(); // url -> { buffer, timestamp }
const MAX_MEDIA_SEGMENTS = 2; // Keep at most 2 segment buffers in RAM to avoid Android OOM
const SEGMENT_CACHE_TTL = 3 * 60 * 1000; // 3 min TTL

async function fetchFirstSegmentBuffer(segUrl, referer) {
  if (!segUrl || mediaSegmentCache.has(segUrl)) return;
  // âš¡ On native Android: Skip background segment binary downloads!
  // Downloading multi-megabyte Base64 strings across the Capacitor bridge while video is playing
  // exhausts the Dalvik/V8 heap and freezes the UI thread. AniPlayer's HlsLoader loads segments on demand.
  if (Capacitor.isNativePlatform?.()) return;

  try {
    const lowSeg = segUrl.toLowerCase();
    const isVidTube = VIDTUBE_REFERER_HOSTS.some(h => lowSeg.includes(h));
    const isMega = MEGAPLAY_REFERER_HOSTS.some(h => lowSeg.includes(h)) || lowSeg.includes('anihd');
    const effectiveReferer = isVidTube
      ? 'https://vidtube.site/'
      : (isMega ? 'https://megaplay.buzz/' : (referer || 'https://megaplay.buzz/'));

    const originToUse = (effectiveReferer.includes('echovideo') || effectiveReferer.includes('vhscdn'))
      ? 'https://play.echovideo.ru'
      : (effectiveReferer.includes('vidtube.site') ? 'https://vidtube.site' : 'https://megaplay.buzz');
    const resp = await fetch(segUrl, { headers: { Referer: effectiveReferer, Origin: originToUse } });
    if (resp.ok) {
      const buf = await resp.arrayBuffer();
      if (buf && buf.byteLength > 0) {
        if (mediaSegmentCache.size >= MAX_MEDIA_SEGMENTS) {
          const oldestKey = mediaSegmentCache.keys().next().value;
          if (oldestKey) mediaSegmentCache.delete(oldestKey);
        }
        mediaSegmentCache.set(segUrl, { buffer: buf, timestamp: Date.now() });
      }
    }
  } catch (_) { }
}

const prewarmedEpisodeKeys = new Map();
const PREWARM_DEDUP_TTL_MS = 90_000;

export function prewarmEpisodeForPlayback(anime, episode) {
  if (!anime?.id || !episode || Number(episode) <= 0) return;
  if (getNetworkProfile().isSlow) return;
  if (String(anime.status || '').toUpperCase() === 'NOT_YET_RELEASED') return;
  if (Array.isArray(anime.genres) && anime.genres.some(g => typeof g === 'string' && /hentai/i.test(g))) return;

  const key = `${anime.id}_${episode}`;
  const prevAt = prewarmedEpisodeKeys.get(key) || 0;
  if (Date.now() - prevAt < PREWARM_DEDUP_TTL_MS) return;
  prewarmedEpisodeKeys.set(key, Date.now());
  if (prewarmedEpisodeKeys.size > 32) {
    const oldest = prewarmedEpisodeKeys.keys().next().value;
    if (oldest) prewarmedEpisodeKeys.delete(oldest);
  }

  const cached = getCachedServers(anime, episode);
  if (cached?.servers?.length > 0) {
    const firstDirect = cached.servers.find(s => (s.type || 'sub') === 'sub' && s.isHLS !== false && isDirectStreamUrl(s.videoUrl))
      || cached.servers.find(s => s.isHLS !== false && isDirectStreamUrl(s.videoUrl));
    if (firstDirect?.videoUrl) {
      prefetchM3U8AndFirstSegment(firstDirect.videoUrl, firstDirect.referer || '');
      return;
    }
  }

  const primaryTitle = anime.title?.english || anime.title?.romaji || anime.name || '';
  const allTitles = [anime.title?.english, anime.title?.romaji, anime.title?.native, anime.name, ...(Array.isArray(anime.synonyms) ? anime.synonyms : [])].filter(t => t && typeof t === 'string');
  const meta = {
    idMal: anime.idMal || null,
    format: anime.format || null,
    year: anime.startDate?.year || anime.year || null,
    episodes: anime.episodes || null,
    romaji: anime.title?.romaji || '',
    english: anime.title?.english || '',
    titles: allTitles,
  };

  getCloudStream(anime.id, episode, primaryTitle, null, { allTitles, targetMeta: meta })
    .then((cloudData) => {
      if (!cloudData?.servers?.length) return;
      const mapped = cloudData.servers
        .filter(s => s && s.videoUrl && isDirectStreamUrl(s.videoUrl))
        .map(s => {
          const fam = s.family || getServerFamily(s);
          const lbl = fam === 'anihoshi' ? 'S3' : (fam === 'waves' ? 'S2' : (fam === 'anihd' ? 'S1' : s.name));
          const defRef = fam === 'anihoshi'
            ? 'https://megavid.buzz/'
            : (fam === 'waves' ? 'https://zokoanime.video/' : 'https://megaplay.buzz/');
          return {
            ...s,
            name: lbl,
            displayName: lbl,
            family: fam,
            referer: s.referer || defRef,
            isHLS: s.isHLS !== false && fam !== 'anihoshi',
          };
        });
      if (!mapped.length) return;
      const sorted = sortServers(mapped);
      saveCachedServers(anime, episode, sorted, sorted.length < 2);
      const prefTrack = (() => {
        try {
          return (typeof localStorage !== 'undefined' && localStorage.getItem('anilab_preferred_track')) || 'sub';
        } catch { return 'sub'; }
      })();
      const s1 = sorted.find(s => (s.type || 'sub') === prefTrack && s.isHLS !== false && isDirectStreamUrl(s.videoUrl))
        || sorted.find(s => s.isHLS !== false && isDirectStreamUrl(s.videoUrl));
      if (s1?.videoUrl) {
        prefetchM3U8AndFirstSegment(s1.videoUrl, s1.referer || '');
      }
    })
    .catch(() => { });
}

export function prefetchM3U8(videoUrl, referer) {
  return prefetchM3U8AndFirstSegment(videoUrl, referer);
}

/**
 * Returns raw pre-fetched M3U8 playlist text if available in RAM.
 * Allows Hls.js loader to resolve master playlist in 0ms without network roundtrip.
 */
export function getCachedPlaylistText(videoUrl) {
  if (!videoUrl) return null;
  const target = Array.isArray(videoUrl) ? videoUrl[0] : (typeof videoUrl === 'string' ? videoUrl : '');
  if (!target) return null;
  const cached = playlistTextCache.get(target);
  if (cached && Date.now() - cached.timestamp < M3U8_PREFETCH_TTL) {
    return cached.text;
  }
  return null;
}

export function getCachedMediaSegment(fragUrl) {
  if (!fragUrl) return null;
  const target = Array.isArray(fragUrl) ? fragUrl[0] : (typeof fragUrl === 'string' ? fragUrl : '');
  if (!target) return null;
  const cached = mediaSegmentCache.get(target);
  if (cached && Date.now() - cached.timestamp < SEGMENT_CACHE_TTL) {
    return cached.buffer;
  }
  return null;
}

/**
 * Returns pre-fetched HLS variants if available and still fresh.
 * Call this before parsing the playlist from scratch in the player.
 */
export function getPrefetchedM3U8Variants(videoUrl) {
  if (!videoUrl) return null;
  const cached = m3u8PrefetchCache.get(videoUrl);
  if (cached && Date.now() - cached.timestamp < M3U8_PREFETCH_TTL) {
    console.log(`[Prefetch] M3U8 cache HIT â€” serving ${cached.variants.length} variants instantly`);
    return cached.variants;
  }
  return null;
}



export function getServerSortPriority(name, type, isHLS, family) {
  const fam = (family || '').toLowerCase();
  const n = (name || '').trim();
  const low = n.toLowerCase();
  const isDub = (type && type.toLowerCase() === 'dub') || low.includes('dub') || low.includes('(dub)') || low.includes('hindi') || fam.startsWith('hindi_');
  const isHard = low.includes('hardsub') || low.includes('hard');
  const hasHls = Boolean(isHLS || low.includes('.m3u8') || low.includes('megaplay') || low.includes('megavid') || low.includes('waves') || low.includes('anihd') || low.includes('vidstream'));

  let base = 6;
  if (low.includes('hstream') || low.includes('hentaicity') || low.includes('hentai') || low.includes('adult') || fam === 'hstream') {
    base = low.includes('hstream') ? 0.5 : 0.6; // Dedicated adult CDNs — top priority
  } else if (fam === 'hindi_megavid' || fam === 'hindi_megaplay') {
    base = 1.3; // MegaVid Hindi (AnimeSalt primary mirror — 1080p clean HLS)
  } else if (fam === 'anihoshi' || low === 's3' || low.includes('anihoshi')) {
    base = 3.0; // S3: Light Direct MP4 (cdn.anihoshi.tv — separate from HLS S1/S2)
  } else if (fam === 'waves' || n.startsWith('Waves') || n.startsWith('MegaVid') || low.includes('waves') || low.includes('megavid') || low.includes('zoko') || low === 's2' || low.includes('server 2')) {
    base = 2.0; // S2: Zoko / MegaVid adaptive HLS (hls1.drama1.cfd primary)
  } else if (n.startsWith('AniHD-B') || low.includes('anihd-b') || low === 'hd-2' || low.startsWith('hd-2') || low.includes('neko-hd-2')) {
    base = 1.20; // ?s=bcdn (veloxcdn — best S1 backup CDN)
  } else if (n.startsWith('AniVid') || low.includes('anivid')) {
    base = 1.35; // vidtube.site -> crystaldrift/mistyhorizon (last-resort S1 backup)
  } else if (n.startsWith('MegaPlay') || low.includes('megaplay')) {
    base = 1.25; // MegaPlay (S1 mirror)
  } else if (n.startsWith('AniHD-1') || low.includes('anihd-1')) {
    base = 1.40; // Vidstream-1 (alias sharing nekotube.cc with S1)
  } else if (fam === 'anihd' || n.startsWith('AniHD') || low.includes('anihd') || low === 's1' || low.includes('server 1')) {
    base = 1.0; // S1: Fastest adaptive HLS (Vidstream-2 -> nekotube.cc ~27-79ms TTFB)
  } else if (low.includes('vidstream-2') || low.includes('vidstream') || low.includes('neko-vidstream') || low.includes('vidstreaming')) {
    base = 1.4; // Vidstream / Vidstream-2 (1080p clean video)
  } else if (fam === 'hindi_vidmoly' || low.includes('vidmoly')) {
    base = 2.4; // Vidmoly Hindi (Dekho)
  } else if (fam === 'hindi_dekho' || low.includes('dekho')) {
    base = 2.8; // Dekho Hindi Direct
  } else if (fam === 'gogo' || low.includes('streamhg') || low.includes('neko-streamhg')) {
    base = 3.5; // StreamHG (otakuhg direct 1080p HLS via unpackUniversalJS)
  } else if (low.includes('earnvids') || low.includes('neko-earnvids')) {
    base = 4.0; // Earnvids (otakuvid direct 1080p HLS via unpackUniversalJS)
  } else if (low === 'hd-1' || low.startsWith('hd-1') || low.includes('nekohd')) {
    base = 5.0; // HD-1 (AniNeko MP4 fallback — never default!)
  } else if (low.includes('vivibebe') || low.includes('bibiemb')) {
    base = 9.0; // Deprecated/broken servers (ibyteimg 403)
  }

  // ⚡ Smart HLS Preference: Native HLS (.m3u8) streams receive priority over monolithic MP4
  const hlsBonus = isHLS === true ? -0.15 : (isHLS === false ? 0.35 : 0);
  const hardOffset = isHard ? 0.5 : 0;
  const dubOffset = isDub ? 100 : 0;
  return dubOffset + base + hardOffset + hlsBonus;
}

export async function fetchM3U8Playlist(url, referer) {
  const isCapacitor = typeof window !== 'undefined' && window.Capacitor && window.Capacitor.isNativePlatform();
  if (isCapacitor) {
    const { CapacitorHttp } = await import('../utils/nativeHttp.js');

    // Build referer candidates with trailing slash
    const refererCandidates = [];
    if (referer) {
      try {
        const origin = new URL(referer).origin;
        refererCandidates.push(`${origin}/`);
      } catch (_) { }
    }
    const lowUrl = url.toLowerCase();
    if (VIDTUBE_REFERER_HOSTS.some(h => lowUrl.includes(h))) {
      refererCandidates.push('https://vidtube.site/');
    }
    if (MEGAPLAY_REFERER_HOSTS.some(h => lowUrl.includes(h))) {
      refererCandidates.push('https://megaplay.buzz/');
    }
    if (url.includes('otakuhg') || url.includes('streamhg') || url.includes('streamerhg')) {
      refererCandidates.push('https://otakuhg.site/');
    }
    if (url.includes('otakuvid') || url.includes('dramiyos') || url.includes('acek-cdn')) {
      refererCandidates.push('https://otakuvid.online/');
    }
    if (url.includes('vmpx') || url.includes('vmbox') || url.includes('vmnow') || url.includes('vidmoly')) {
      refererCandidates.push('https://vidmoly.biz/');
    }
    if (url.includes('ravok.buzz')) {
      refererCandidates.push('https://animedekho.com/');
    }
    try {
      const urlOrigin = new URL(url).origin;
      refererCandidates.push(`${urlOrigin}/`);
    } catch (_) { }

    let lastErr = null;
    for (const ref of refererCandidates) {
      try {
        const headers = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          'Referer': ref,
          'Accept': '*/*'
        };
        try {
          const origin = new URL(ref).origin;
          headers['Origin'] = origin;
        } catch (_) { }

        const res = await CapacitorHttp.request({
          url,
          method: 'GET',
          headers,
          responseType: 'text',
          connectTimeout: 8000,
          readTimeout: 8000
        });

        if (res.status >= 200 && res.status < 400 && res.data) {
          const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
          if (text.includes('#EXTM3U') || text.includes('#EXT-X-STREAM-INF') || text.includes('.m3u8') || text.includes('.ts') || text.includes('.m4s')) {
            return text;
          }
        }
      } catch (e) {
        lastErr = e;
      }
    }
    if (lastErr) throw lastErr;
    throw new Error('Failed to fetch M3U8 playlist: status error or empty response');
  } else {
    // Dev browser fallback - proxy it if possible, or try direct
    const PROXY_URL = '';
    let fetchUrl = url;
    if (PROXY_URL) {
      fetchUrl = `${PROXY_URL}?url=${encodeURIComponent(url)}&referer=${encodeURIComponent(referer || '')}`;
    }
    const isMega = (url.includes('quavex') || url.includes('nexabloom') || url.includes('streamzone') || url.includes('silverorbit') || url.includes('stellarfrontier') || url.includes('frontier.space') || url.includes('shadownest') || url.includes('mikora') || url.includes('akirax') || url.includes('imgnex') || url.includes('norami') || url.includes('shiora') || url.includes('megaplay') || url.includes('megacloud') || url.includes('anihd'));
    const isVidmoly = (url.includes('vmpx') || url.includes('vmbox') || url.includes('vmnow') || url.includes('vidmoly'));
    const effectiveReferer = isVidmoly ? 'https://vidmoly.biz/' : (isMega ? 'https://megaplay.buzz/' : (referer || 'https://megaplay.buzz/'));

    const response = await fetch(fetchUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        'Referer': effectiveReferer
      }
    });
    if (!response.ok) {
      throw new Error(`HTTP error ${response.status}`);
    }
    return response.text();
  }
}
