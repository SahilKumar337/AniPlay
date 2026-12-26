import { Capacitor, CapacitorHttp } from '../utils/nativeHttp.js';

const isCapacitorApp = typeof window !== 'undefined' && (
  Capacitor.isNativePlatform() || 
  (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) ||
  (!window.location.port && window.location.hostname === 'localhost')
);

const UA = isCapacitorApp 
  ? 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36'
  : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

const BASE_URL = 'https://hstream.moe';

async function adultHttp(url, opts = {}) {
  const method = opts.method || 'GET';
  const headers = {
    'User-Agent': UA,
    ...(opts.headers || {}),
  };

  if (isCapacitorApp) {
    try {
      const res = await CapacitorHttp.request({
        url,
        method,
        headers,
        data: opts.body ? (typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body) : undefined,
        connectTimeout: opts.timeout || 12000,
        readTimeout: opts.timeout || 12000,
      });

      const setCookies = res.headers?.['Set-Cookie'] || res.headers?.['set-cookie'] || '';
      const cookieArray = Array.isArray(setCookies) ? setCookies : (setCookies ? [setCookies] : []);
      const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
      return {
        status: res.status,
        ok: res.status >= 200 && res.status < 300,
        text: async () => text,
        json: async () => (typeof res.data === 'object' ? res.data : JSON.parse(text)),
        cookies: cookieArray,
      };
    } catch (e) {
      console.warn(`[adultHttp:CapacitorHttp] Failed for ${url}:`, e.message);
      throw e;
    }
  }

  // Desktop web / Local dev fallback
  try {
    const fetchOpts = {
      method,
      headers,
      signal: AbortSignal.timeout(opts.timeout || 15000),
    };
    if (opts.body) fetchOpts.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);

    const res = await fetch(url, fetchOpts);
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
    return {
      status: res.status,
      ok: res.ok,
      text: () => res.text(),
      json: () => res.json(),
      cookies: (setCookies || []).filter(Boolean),
    };
  } catch (e) {
    console.warn(`[adultHttp:fetch] Failed for ${url}:`, e.message);
    throw e;
  }
}

function cleanTitle(raw) {
  if (!raw) return '';
  return raw
    .replace(/\s*\(OVA\)\s*/gi, '')
    .replace(/\s*\(TV\)\s*/gi, '')
    .replace(/\s*\(Special\)\s*/gi, '')
    .replace(/\s*OVA\s*$/gi, '')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getAdultTitleVariants(rawTitles) {
  const titles = [];
  const seen = new Set();
  const add = (t) => {
    if (!t) return;
    const c = cleanTitle(t);
    if (c && !seen.has(c.toLowerCase())) {
      seen.add(c.toLowerCase());
      titles.push(c);
    }
  };

  for (const t of (rawTitles || [])) {
    if (!t) continue;
    add(t);
    const noAnim = t.replace(/\bthe animation\b/gi, '').replace(/\banimation\b/gi, '').trim();
    if (noAnim && noAnim !== t) add(noAnim);
    const noThe = t.replace(/^the\s+/gi, '').trim();
    if (noThe && noThe !== t) add(noThe);
  }
  return titles;
}

function toSlug(str) {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function normAdultCompare(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\b(ova|tv|special|episode|ep|part|uncensored|censored|hd|1080p|720p|480p|eng(?:lish)?\s*sub(?:bed)?|eng(?:lish)?\s*dub(?:bed)?|subbed|dubbed|sub|dub|the animation|animation)\b/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function adultDiceSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigrams = (s) => {
    const map = new Map();
    for (let i = 0; i < s.length - 1; i++) {
      const bg = s.slice(i, i + 2);
      map.set(bg, (map.get(bg) || 0) + 1);
    }
    return map;
  };
  const ba = bigrams(a);
  const bb = bigrams(b);
  let overlap = 0;
  for (const [bg, count] of ba.entries()) {
    overlap += Math.min(count, bb.get(bg) || 0);
  }
  return (2 * overlap) / (a.length + b.length - 2);
}

function scoreAdultCandidate(candidateText, titleVariants) {
  const candNorm = normAdultCompare(candidateText);
  if (!candNorm) return 0;
  const candTokens = new Set(candNorm.split(' ').filter(w => w.length >= 2));
  let best = 0;
  for (const tv of titleVariants) {
    const targetNorm = normAdultCompare(tv);
    if (!targetNorm) continue;
    const dice = adultDiceSimilarity(candNorm, targetNorm);
    const tTokens = targetNorm.split(' ').filter(w => w.length >= 2);
    const hitCount = tTokens.filter(w => candTokens.has(w)).length;
    const coverage = tTokens.length > 0 ? hitCount / tTokens.length : 0;
    // Require full-token coverage only when the target has >= 2 meaningful words;
    // blend so renamed SEO titles containing the entire anime title still match cleanly
    // while unrelated titles sharing only 1 generic word score low (< 0.50).
    const tokenScore = (tTokens.length >= 2 && coverage === 1)
      ? 0.9
      : (tTokens.length >= 3 && coverage >= 0.75 ? 0.74 : coverage * 0.65);
    const s = Math.max(dice, tokenScore);
    if (s > best) best = s;
  }
  return best;
}

function isExplicitDubLabel(text) {
  return /\b(eng(?:lish)?\s*dub(?:bed)?|dubbed|dub)\b/i.test(String(text || ''));
}

/**
 * Scrapes HStream for dedicated 18+ adult / Hentai anime episodes.
 */
export async function scrapeHStream(primaryTitle, episode = 1, isMovie = false, animeId = null, allTitles = []) {
  console.log(`[scrapeHStream] Initiating adult stream search for "${primaryTitle}" ep ${episode}`);
  const epNum = Number(episode) || 1;
  const rawTitles = [primaryTitle, ...(allTitles || [])].filter(Boolean);
  const titles = getAdultTitleVariants(rawTitles);

  let targetUrl = null;
  let pageHtml = null;
  let cookiesHeader = '';
  let xsrfToken = '';

  // 1. Fast direct probe — test candidate URLs directly (instant ~150ms hit)
  for (const t of titles) {
    const slug = toSlug(t);
    const candidateUrls = [
      `${BASE_URL}/hentai/${slug}-${epNum}`,
      `${BASE_URL}/hentai/${slug}-episode-${epNum}`,
      epNum === 1 ? `${BASE_URL}/hentai/${slug}` : null
    ].filter(Boolean);

    const probePromises = candidateUrls.map(async (cand) => {
      try {
        const res = await adultHttp(cand, { timeout: 4000 });
        if (res.status === 200) {
          const text = await res.text();
          if (text.includes('id="e_id"') || text.includes('id=\'e_id\'')) {
            const cookies = res.cookies.map(c => c.split(';')[0]).join('; ');
            let token = '';
            for (const c of res.cookies) {
              const m = c.match(/XSRF-TOKEN=([^;]+)/);
              if (m) { token = decodeURIComponent(m[1]); break; }
            }
            return { cand, text, cookies, token };
          }
        }
      } catch (_) {}
      return null;
    });

    const probeResults = await Promise.all(probePromises);
    const hit = probeResults.find(r => r !== null);
    if (hit) {
      targetUrl = hit.cand;
      pageHtml = hit.text;
      cookiesHeader = hit.cookies;
      xsrfToken = hit.token;
      console.log(`[scrapeHStream] Direct hit on candidate: ${targetUrl}`);
      break;
    }
  }

  // 2. Search fallback if direct candidate probe missed
  if (!targetUrl) {
    for (const t of titles) {
      try {
        const searchUrl = `${BASE_URL}/search?search=${encodeURIComponent(t)}&page=1`;
        const sRes = await adultHttp(searchUrl, { timeout: 6000 });
        if (!sRes.ok) continue;
        const sHtml = await sRes.text();
        const matches = [...sHtml.matchAll(/href=["'](https:\/\/hstream\.moe\/hentai\/[^"']+|(?:\/hentai\/[^"']+))["']/gi)]
          .map(m => m[1].startsWith('http') ? m[1] : `${BASE_URL}${m[1]}`);

        if (matches.length > 0) {
          // Deduplicate and score candidates strictly by title similarity + exact episode match.
          // Never fall back blindly to matches[0], which can play a completely unrelated series.
          const uniqueMatches = Array.from(new Set(matches));
          let bestUrl = null;
          let bestScore = 0;
          for (const u of uniqueMatches) {
            const rawSlug = decodeURIComponent(u.split('/').pop() || '').split(/[?#]/)[0];
            const epOk = new RegExp(`(?:^|[-_])(?:ep(?:isode)?[-_]?)?0?${epNum}$`, 'i').test(rawSlug)
              || (epNum === 1 && !/[-_]\d+$/.test(rawSlug));
            if (!epOk) continue;
            const slugTitle = rawSlug.replace(/[-_](?:ep(?:isode)?[-_]?)?0?\d+$/i, '').replace(/[-_]+/g, ' ');
            const sc = scoreAdultCandidate(slugTitle, titles);
            if (sc > bestScore) {
              bestScore = sc;
              bestUrl = u;
            }
          }

          if (bestUrl && bestScore >= 0.72) {
            const pRes = await adultHttp(bestUrl, { timeout: 6000 });
            if (pRes.status === 200) {
              targetUrl = bestUrl;
              pageHtml = await pRes.text();
              cookiesHeader = pRes.cookies.map(c => c.split(';')[0]).join('; ');
              for (const c of pRes.cookies) {
                const m = c.match(/XSRF-TOKEN=([^;]+)/);
                if (m) { xsrfToken = decodeURIComponent(m[1]); break; }
              }
              console.log(`[scrapeHStream] Verified search match (${bestScore.toFixed(2)}): ${bestUrl}`);
              break;
            }
          } else {
            console.warn(`[scrapeHStream] Rejected search hits for "${t}" ep ${epNum} (bestScore=${bestScore.toFixed(2)})`);
          }
        }
      } catch (err) {
        console.warn(`[scrapeHStream] Search probe error for "${t}":`, err.message);
      }
    }
  }

  if (!targetUrl || !pageHtml) {
    console.warn(`[scrapeHStream] No adult streaming source found for "${primaryTitle}" ep ${epNum}`);
    return { servers: [] };
  }

  // 3. Extract e_id
  const eidMatch = pageHtml.match(/id=["']e_id["'][^>]*value=["']([^"']+)["']/i) || pageHtml.match(/value=["']([^"']+)["'][^>]*id=["']e_id["']/i);
  if (!eidMatch) {
    console.warn(`[scrapeHStream] Missing episode ID on: ${targetUrl}`);
    return { servers: [] };
  }
  const episodeId = eidMatch[1];

  // 4. Resolve stream via /player/api
  const apiRes = await adultHttp(`${BASE_URL}/player/api`, {
    method: 'POST',
    headers: {
      'Referer': targetUrl,
      'Origin': BASE_URL,
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      'X-XSRF-TOKEN': xsrfToken,
      'Cookie': cookiesHeader
    },
    body: JSON.stringify({ episode_id: episodeId })
  });

  if (!apiRes.ok) {
    console.warn(`[scrapeHStream] Player API failed with HTTP ${apiRes.status}`);
    return { servers: [] };
  }

  const data = await apiRes.json();
  if (!data?.stream_domains?.length || !data?.stream_url) {
    console.warn('[scrapeHStream] Invalid player data received from upstream');
    return { servers: [] };
  }

  const primaryDomain = data.stream_domains[0];
  const streamBase = `${primaryDomain}/${data.stream_url}`;
  const video720p = `${streamBase}/x264.720p.mp4`;
  const subVtt = `${streamBase}/eng.vtt`;

  const isDub = isExplicitDubLabel(`${data.title || ''} ${targetUrl.split('/').pop() || ''}`);
  const servers = [
    {
      name: isDub ? 'HStream-HD (720p) (DUB)' : 'HStream-HD (720p)',
      type: isDub ? 'dub' : 'sub',
      videoUrl: video720p,
      embedUrl: targetUrl,
      referer: BASE_URL,
      isHLS: true,
      format: 'mp4',
      subtitles: [
        {
          id: 0,
          lang: 'English',
          label: 'English',
          url: subVtt
        }
      ]
    }
  ];

  console.log(`[scrapeHStream] Successfully resolved HStream for ep ${epNum}:`, video720p);
  return {
    ok: true,
    servers,
    animeTitle: data.title || primaryTitle,
    slug: targetUrl.split('/').pop()
  };
}

const HENTAICITY_BASE = 'https://www.hentaicity.com';

// Curated mapping for classic adult OVAs with renamed SEO titles on HentaiCity
const KNOWN_ADULT_SERIES_MAP = {
  // AniList ID 2697: Donburi Kazoku / Like Mother, Like Daughter (OVA) (2 episodes)
  2697: [
    'https://www.hentaicity.com/video/horny-housewife-titty-fucks-a-local-guys-cock-till-he-shoots-on-her-face-bJ6m56ka2Y9.html',
    'https://www.hentaicity.com/video/masked-intruder-forces-a-big-titty-milf-to-suck-his-swollen-cock-lGr4NrMtyWI.html'
  ]
};

/**
 * Scrapes HentaiCity for adult/hentai video streams (1080p, 720p, 480p master HLS).
 */
export async function scrapeHentaiCity(primaryTitle, episode = 1, isMovie = false, animeId = null, allTitles = []) {
  console.log(`[scrapeHentaiCity] Initiating adult stream search for "${primaryTitle}" ep ${episode}`);
  const epNum = Number(episode) || 1;
  const rawTitles = [primaryTitle, ...(allTitles || [])].filter(Boolean);
  const titles = getAdultTitleVariants(rawTitles);

  let matchedPageUrl = null;
  let matchedTitleText = '';

  // 1. Direct hit via KNOWN_ADULT_SERIES_MAP for classic titles with renamed SEO titles on HentaiCity
  const isDonburi = (animeId && String(animeId) === '2697') || 
                    titles.some(t => /donburi/i.test(t) || /like mother/i.test(t));
  if (isDonburi) {
    const eps = KNOWN_ADULT_SERIES_MAP[2697];
    if (epNum <= eps.length) {
      matchedPageUrl = eps[epNum - 1];
      matchedTitleText = primaryTitle;
      console.log(`[scrapeHentaiCity] Mapped Donburi Kazoku / Like Mother, Like Daughter ep ${epNum}:`, matchedPageUrl);
    } else {
      console.warn(`[scrapeHentaiCity] Donburi Kazoku has only 2 episodes. Requested ep ${epNum}`);
      return { servers: [] };
    }
  }

  // 2. Dynamic catalog search with strict full-title scoring (prevents unrelated series matching 1 word)
  if (!matchedPageUrl) {
    let bestUrl = null;
    let bestTitle = '';
    let bestScore = 0;

    for (const q of titles) {
      try {
        const searchUrl = `${HENTAICITY_BASE}/search/video/${encodeURIComponent(q)}`;
        const res = await adultHttp(searchUrl, { timeout: 6000 });
        if (!res.ok) continue;
        const html = await res.text();
        const matches = [...html.matchAll(/<a[^>]+class=["'][^"']*video-title[^"']*["'][^>]+href=["']([^"']+)["'][^>]*title=["']([^"']+)["']/gi)];
        if (matches.length === 0) continue;

        const epRegex = new RegExp(`(?:ep|episode|\\s|-|_|part)0?${epNum}(?:\\b|[^0-9]|$)`, 'i');
        for (const m of matches) {
          const href = m[1];
          const titleRaw = m[2];
          const titleLow = titleRaw.toLowerCase();
          const hrefLow = href.toLowerCase();
          if (!epRegex.test(titleLow) && !epRegex.test(hrefLow)) continue;

          const slugText = hrefLow.split('/').pop()?.replace(/\.html$/i, '').replace(/[-_][a-z0-9]{8,}$/i, '').replace(/[-_]+/g, ' ') || '';
          const sc = Math.max(
            scoreAdultCandidate(titleRaw, titles),
            scoreAdultCandidate(slugText, titles)
          );
          if (sc > bestScore) {
            bestScore = sc;
            bestUrl = href.startsWith('http') ? href : `${HENTAICITY_BASE}${href}`;
            bestTitle = titleRaw;
          }
        }
        if (bestScore >= 0.9) break;
      } catch (err) {
        console.warn(`[scrapeHentaiCity] Search probe failed for "${q}":`, err.message);
      }
    }

    if (bestUrl && bestScore >= 0.72) {
      matchedPageUrl = bestUrl;
      matchedTitleText = bestTitle;
      console.log(`[scrapeHentaiCity] Verified search match (${bestScore.toFixed(2)}): ${bestTitle} -> ${bestUrl}`);
    } else {
      console.warn(`[scrapeHentaiCity] Rejected search hits for "${primaryTitle}" ep ${epNum} (bestScore=${bestScore.toFixed(2)})`);
    }
  }

  if (!matchedPageUrl) {
    console.warn(`[scrapeHentaiCity] No adult video found for "${primaryTitle}" ep ${epNum}`);
    return { servers: [] };
  }

  try {
    const pageRes = await adultHttp(matchedPageUrl, { timeout: 6000 });
    if (!pageRes.ok) return { servers: [] };
    const pageHtml = await pageRes.text();

    const m3u8Match = pageHtml.match(/source\s*:\s*["']([^"']+\.m3u8[^"']*)["']/i) || pageHtml.match(/["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/i);
    const videoMatch = pageHtml.match(/<video[^>]+src=["']([^"']+)["']/i) || pageHtml.match(/<source[^>]+src=["']([^"']+)["']/i);
    const ogVideo = pageHtml.match(/meta\s+property=["']og:video:url["']\s+content=["']([^"']+)["']/i);

    const videoUrl = m3u8Match?.[1] || videoMatch?.[1] || ogVideo?.[1];
    if (!videoUrl) {
      console.warn(`[scrapeHentaiCity] Could not extract media URL from ${matchedPageUrl}`);
      return { servers: [] };
    }

    const isHLS = videoUrl.includes('.m3u8');
    const baseName = isHLS ? 'HentaiCity (Multi-Res)' : 'HentaiCity-HD';
    const isDub = isExplicitDubLabel(`${matchedTitleText} ${matchedPageUrl}`);
    const servers = [
      {
        name: isDub ? `${baseName} (DUB)` : baseName,
        type: isDub ? 'dub' : 'sub',
        videoUrl,
        embedUrl: matchedPageUrl,
        referer: HENTAICITY_BASE,
        isHLS,
        format: isHLS ? 'hls' : 'mp4',
        subtitles: []
      }
    ];

    console.log(`[scrapeHentaiCity] Successfully resolved stream for ep ${epNum}:`, videoUrl);
    return {
      ok: true,
      servers,
      animeTitle: primaryTitle,
      slug: matchedPageUrl.split('/').pop()
    };
  } catch (e) {
    console.warn(`[scrapeHentaiCity] Failed to load stream page:`, e.message);
    return { servers: [] };
  }
}

/**
 * Discovers the actual number of aired episodes for adult/hentai anime
 * by probing provider catalogs (e.g. HStream/HentaiCity) dynamically.
 */
export async function discoverAdultEpisodeCount(anime) {
  if (!anime) return 0;
  const animeId = anime.id;
  const cacheKey = `adult_ep_count_${animeId}`;

  // 1. Direct hit in curated series map (e.g. Donburi Kazoku / Like Mother, Like Daughter = 2 episodes)
  if (animeId && KNOWN_ADULT_SERIES_MAP[animeId]) {
    const knownCount = KNOWN_ADULT_SERIES_MAP[animeId].length;
    if (typeof localStorage !== 'undefined') {
      try { localStorage.setItem(cacheKey, String(knownCount)); } catch (_) {}
    }
    return knownCount;
  }
  const isDonburi = (animeId && String(animeId) === '2697') || 
    [anime.title?.romaji, anime.title?.english, ...(anime.synonyms || [])].some(t => /donburi/i.test(t || '') || /like mother/i.test(t || ''));
  if (isDonburi) {
    if (typeof localStorage !== 'undefined') {
      try { localStorage.setItem(cacheKey, '2'); } catch (_) {}
    }
    return 2;
  }

  // 2. If anime status is FINISHED and AniList specifies definitive episodes (> 1), trust AniList completely!
  if (anime.status === 'FINISHED' && anime.episodes && anime.episodes > 1) {
    if (typeof localStorage !== 'undefined') {
      try { localStorage.setItem(cacheKey, String(anime.episodes)); } catch (_) {}
    }
    return anime.episodes;
  }

  // 3. Cache check (clean out corrupted caches that exceed finished anime count)
  if (typeof localStorage !== 'undefined') {
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached) {
        const parsed = Number(cached);
        if (parsed > 0) {
          if (anime.status === 'FINISHED' && anime.episodes && anime.episodes > 1) {
            return anime.episodes;
          }
          return parsed;
        }
      }
    } catch (_) {}
  }

  const rawTitles = [
    anime.title?.romaji,
    anime.title?.english,
    ...(anime.synonyms || [])
  ].filter(Boolean);
  const titles = getAdultTitleVariants(rawTitles);

  let maxEp = 0;
  for (const clean of titles) {
    if (!clean) continue;
    try {
      const searchUrl = `${BASE_URL}/search?search=${encodeURIComponent(clean)}&page=1`;
      const res = await adultHttp(searchUrl, { timeout: 4500 });
      if (!res.ok) continue;
      const html = await res.text();
      const matches = [...html.matchAll(/href=["'](https:\/\/hstream\.moe\/hentai\/[^"']+|(?:\/hentai\/[^"']+))["']/gi)]
        .map(m => m[1]);

      for (const m of matches) {
        const slug = m.split('/').pop() || '';
        const epMatch = slug.match(/[-_](\d+)(?:$|[\?#])/) || slug.match(/(?:ep|episode)[-_](\d+)/i);
        if (epMatch) {
          const num = parseInt(epMatch[1], 10);
          if (num > maxEp && num < 100) {
            maxEp = num;
          }
        }
      }
      if (maxEp > 0) break;
    } catch (_) {}
  }

  // Fallback to checking HentaiCity if HStream had no results
  if (maxEp === 0) {
    for (const clean of titles) {
      if (!clean) continue;
      try {
        const searchUrl = `${HENTAICITY_BASE}/search/video/${encodeURIComponent(clean)}`;
        const res = await adultHttp(searchUrl, { timeout: 4500 });
        if (!res.ok) continue;
        const html = await res.text();
        const matches = [...html.matchAll(/<a[^>]+class=["'][^"']*video-title[^"']*["'][^>]+href=["']([^"']+)["'][^>]*title=["']([^"']+)["']/gi)];

        // Require at least one non-generic keyword match so unrelated search results are ignored
        const cleanWords = clean.toLowerCase().split(/\s+/).filter(w => w.length >= 4 && !['anime', 'hentai', 'animation'].includes(w));

        for (const m of matches) {
          const href = m[1];
          const title = m[2];
          
          if (cleanWords.length > 0) {
            const matchesWord = cleanWords.some(w => title.toLowerCase().includes(w) || href.toLowerCase().includes(w));
            if (!matchesWord) continue;
          }

          const epMatch = title.match(/(?:ep|episode|\s)(\d+)(?:\b|[^0-9]|$)/i) || href.match(/(?:ep|episode|\s|-|_|part)(\d+)(?:\b|[^0-9]|$)/i);
          if (epMatch) {
            const num = parseInt(epMatch[1], 10);
            if (num > maxEp && num < 100) {
              maxEp = num;
            }
          }
        }
        if (maxEp > 0) break;
      } catch (_) {}
    }
  }

  if (maxEp > 0) {
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(cacheKey, String(maxEp));
      } catch (_) {}
    }
    return maxEp;
  }
  return 0;
}

