#!/usr/bin/env node
/**
 * AniPlay Zero-Cost Sharded Static Catalog Builder (Archive-Once + 12h Airing)
 * ============================================================================
 * Splits the catalog into two lanes so finished anime are NEVER re-scraped:
 *   1. v1/archive/{000..999}.json  (anilistId % 1000 — ~20 anime per bucket, ~40 KB gzip)
 *      Built once; unchanged finished anime are skipped automatically.
 *   2. v1/airing.json + v1/home.json
 *      Small bundle covering ONLY currently releasing / recently finished shows (~150-250).
 *
 * Keeps total files ~1,002 (20x under Cloudflare Pages' 20,000-file cap) and fits
 * easily within 500 deploys/mo on a 12h cron (~60 deploys/mo).
 *
 * Usage:
 *   node scripts/build_static_catalog.mjs [--mode=airing|full] [--limit=120] [--out=dist-catalog] [--concurrency=4]
 */

import fs from 'node:fs/promises';
import path from 'node:path';

const ANILIST_URL = 'https://graphql.anilist.co';
const ANIZIP_URL = 'https://api.ani.zip/mappings';
const WORKER_API = process.env.ANIPLAY_WORKER_URL || 'https://aniplay-slugmap.skr246357.workers.dev';

function parseArg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const MODE = String(parseArg('mode', process.env.CATALOG_MODE || 'airing')).toLowerCase() === 'full' ? 'full' : 'airing';
const MAX_ANIME = Math.max(1, Math.min(500, Number(parseArg('limit', process.env.CATALOG_LIMIT || '150')) || 150));
const OUT_DIR = path.resolve(parseArg('out', 'dist-catalog'), 'v1');
const ARCHIVE_DIR = path.join(OUT_DIR, 'archive');
const AIRING_DIR = path.join(OUT_DIR, 'airing');
const AIRING_DETAIL_DIR = path.join(OUT_DIR, 'airing-detail');
const CONCURRENCY = Math.max(1, Math.min(4, Number(parseArg('concurrency', '2')) || 2));
const RANGE_SIZE = 50;
const BUCKET_COUNT = 1000;

function getCurrentSeason() {
  const now = new Date();
  const m = now.getUTCMonth() + 1;
  const year = now.getUTCFullYear();
  const season = m <= 3 ? 'WINTER' : m <= 6 ? 'SPRING' : m <= 9 ? 'SUMMER' : 'FALL';
  return { season, year };
}

const HOME_QUERY = `
query($season:MediaSeason, $seasonYear:Int, $relFrom:Int, $relTo:Int) {
  trending: Page(page:1, perPage:25) { media(type:ANIME, sort:TRENDING_DESC, isAdult:false) { ...card } }
  airing: Page(page:1, perPage:40) { media(type:ANIME, status:RELEASING, sort:POPULARITY_DESC, isAdult:false) { ...card } }
  newReleases: Page(page:1, perPage:20) {
    airingSchedules(airingAt_greater:$relFrom, airingAt_lesser:$relTo, sort:TIME_DESC) {
      airingAt episode media { ...card }
    }
  }
  seasonal: Page(page:1, perPage:20) { media(season:$season, seasonYear:$seasonYear, sort:POPULARITY_DESC, type:ANIME, isAdult:false) { ...card } }
  popular: Page(page:1, perPage:25) { media(type:ANIME, sort:POPULARITY_DESC, isAdult:false) { ...card } }
  topRated: Page(page:1, perPage:25) { media(type:ANIME, sort:SCORE_DESC, isAdult:false) { ...card } }
  movies: Page(page:1, perPage:20) { media(type:ANIME, format:MOVIE, sort:POPULARITY_DESC, isAdult:false) { ...card } }
}
fragment card on Media {
  id idMal
  title { romaji english native }
  synonyms
  coverImage { medium large extraLarge color }
  bannerImage
  description(asHtml:false)
  genres averageScore popularity episodes duration status format isAdult season seasonYear
  startDate { year month day }
  endDate { year month day }
  studios(isMain:true) { nodes { name } }
  nextAiringEpisode { episode airingAt }
  trailer { id site }
}
`;

const DETAIL_QUERY = `
query($id:Int) {
  Media(id:$id, type:ANIME) {
    id idMal
    title { romaji english native }
    synonyms
    countryOfOrigin
    coverImage { medium large extraLarge color }
    bannerImage
    description(asHtml:false)
    genres averageScore popularity episodes duration status format isAdult season seasonYear
    startDate { year month day }
    endDate { year month day }
    studios(isMain:true) { nodes { name } }
    nextAiringEpisode { episode airingAt }
    trailer { id site }
    characters(sort:ROLE, perPage:10) {
      edges {
        node { id name { full } image { large } }
        voiceActors(language:JAPANESE, sort:LANGUAGE) { name { full } image { large } }
      }
    }
    relations {
      edges {
        relationType
        node { id type format status title { romaji english } coverImage { large } episodes }
      }
    }
    recommendations(sort:RATING_DESC, perPage:10) {
      nodes {
        mediaRecommendation {
          id title { romaji english } coverImage { large } averageScore format episodes status
        }
      }
    }
  }
}
`;

function bucketOf(id) {
  return String(Math.abs(Number(id)) % BUCKET_COUNT).padStart(3, '0');
}

function isFinishedOlderThan30Days(media) {
  if (!media || media.status !== 'FINISHED') return false;
  const y = Number(media.endDate?.year || 0);
  const m = Number(media.endDate?.month || 1);
  const d = Number(media.endDate?.day || 1);
  if (!y) return false;
  const endMs = Date.UTC(y, Math.max(0, m - 1), Math.max(1, d));
  return Date.now() - endMs > 30 * 86400_000;
}

async function fetchJson(url, options = {}, timeoutMs = 10000, retries = 2) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        ...options,
        signal: ctrl.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'AniPlay-StaticIndexer/2.0',
          ...(options.headers || {}),
        },
      });
      if (res.status === 429 && attempt < retries) {
        const retryAfter = Math.min(15, Math.max(2, Number(res.headers.get('retry-after')) || 4));
        await new Promise((r) => setTimeout(r, retryAfter * 1000));
        continue;
      }
      if (!res.ok) return null;
      return await res.json();
    } catch {
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function queryAniList(query, variables = {}) {
  const body = await fetchJson(
    ANILIST_URL,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    },
    12000
  );
  return body?.data || null;
}

function buildRanges(epNumbers) {
  if (!epNumbers.length) return [];
  const ranges = [];
  for (let i = 0; i < epNumbers.length; i += RANGE_SIZE) {
    const slice = epNumbers.slice(i, i + RANGE_SIZE);
    ranges.push({ start: slice[0], end: slice[slice.length - 1], count: slice.length });
  }
  return ranges;
}

function computeOfficialAired(media) {
  if (media?.nextAiringEpisode?.episode > 0) {
    return Math.max(0, Number(media.nextAiringEpisode.episode) - 1);
  }
  return Number(media?.episodes || 0);
}

async function readBucket(bucketName, cache) {
  if (cache.has(bucketName)) return cache.get(bucketName);
  const filePath = path.join(ARCHIVE_DIR, `${bucketName}.json`);
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.items && typeof parsed.items === 'object') {
      cache.set(bucketName, parsed);
      return parsed;
    }
  } catch {}
  const fresh = { bucket: bucketName, updatedAt: new Date().toISOString(), items: {} };
  cache.set(bucketName, fresh);
  return fresh;
}

async function buildAnimeBundle(id, cardFallback) {
  const [detailData, anizip] = await Promise.all([
    queryAniList(DETAIL_QUERY, { id }),
    fetchJson(`${ANIZIP_URL}?anilist_id=${id}`, {}, 8000),
  ]);

  const media = detailData?.Media || cardFallback;
  if (!media?.id) return null;

  const airedHint = computeOfficialAired(media);
  const statusQ = media.status ? `&status=${encodeURIComponent(media.status)}` : '';
  const epStatus = await fetchJson(
    `${WORKER_API}/episodes/${id}?airedHint=${airedHint}${statusQ}`,
    {},
    8000
  );

  const confident = Boolean(epStatus?.confident && typeof epStatus.verifiedEpisodes === 'number');
  const verifiedEpisodes = confident ? epStatus.verifiedEpisodes : null;
  const subSet = new Set(Array.isArray(epStatus?.subEpisodes) ? epStatus.subEpisodes.map(Number) : []);
  const dubSet = new Set(Array.isArray(epStatus?.dubEpisodes) ? epStatus.dubEpisodes.map(Number) : []);
  const epListRaw = Array.isArray(epStatus?.episodes) && epStatus.episodes.length > 0
    ? epStatus.episodes.map(Number).filter((n) => Number.isFinite(n) && n > 0)
    : Array.from({ length: confident ? verifiedEpisodes : airedHint }, (_, i) => i + 1);
  const epNumbers = Array.from(new Set(epListRaw)).sort((a, b) => a - b);

  const metaEps = anizip?.episodes && typeof anizip.episodes === 'object' ? anizip.episodes : {};
  const episodesData = epNumbers.map((num) => {
    const m = metaEps[String(num)] || {};
    const titleObj = m.title;
    const title = typeof titleObj === 'string'
      ? titleObj
      : (titleObj?.en || titleObj?.['x-jat'] || titleObj?.ja || null);
    return {
      number: num,
      title: title || `Episode ${num}`,
      thumbnail: m.image || media.bannerImage || media.coverImage?.extraLarge || media.coverImage?.large || null,
      airedAt: m.airDateUtc || m.airdate || null,
      hasSub: subSet.size > 0 ? subSet.has(num) : (confident ? num <= Number(epStatus?.subMaxEp || verifiedEpisodes || 0) : true),
      hasDub: dubSet.size > 0 ? dubSet.has(num) : Boolean(epStatus?.dubMaxEp && num <= Number(epStatus.dubMaxEp)),
      isFiller: Boolean(m.isFiller || false),
    };
  });

  const syncedAt = new Date().toISOString();
  return {
    detail: {
      ...media,
      verifiedEpisodes,
      subMaxEp: typeof epStatus?.subMaxEp === 'number' ? epStatus.subMaxEp : null,
      dubMaxEp: typeof epStatus?.dubMaxEp === 'number' ? epStatus.dubMaxEp : null,
      subEpisodes: Array.isArray(epStatus?.subEpisodes) ? epStatus.subEpisodes : null,
      dubEpisodes: Array.isArray(epStatus?.dubEpisodes) ? epStatus.dubEpisodes : null,
      episodesVerified: confident,
      syncedAt,
    },
    episodes: {
      animeId: id,
      verifiedEpisodes: confident ? verifiedEpisodes : epNumbers.length,
      airedHint,
      confident,
      subMaxEp: typeof epStatus?.subMaxEp === 'number' ? epStatus.subMaxEp : null,
      dubMaxEp: typeof epStatus?.dubMaxEp === 'number' ? epStatus.dubMaxEp : null,
      subEpisodes: Array.isArray(epStatus?.subEpisodes) ? epStatus.subEpisodes : null,
      dubEpisodes: Array.isArray(epStatus?.dubEpisodes) ? epStatus.dubEpisodes : null,
      ranges: buildRanges(epNumbers),
      data: episodesData,
      syncedAt,
    },
  };
}

async function runPool(items, workerFn, concurrency) {
  let idx = 0;
  async function next() {
    while (idx < items.length) {
      const i = idx++;
      await workerFn(items[i], i);
      await new Promise((r) => setTimeout(r, 850));
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => next()));
}

async function main() {
  const startedAt = Date.now();
  await fs.mkdir(ARCHIVE_DIR, { recursive: true });
  await fs.mkdir(AIRING_DIR, { recursive: true });
  await fs.mkdir(AIRING_DETAIL_DIR, { recursive: true });

  const { season, year } = getCurrentSeason();
  const nowSec = Math.floor(Date.now() / 1000);
  const homeData = await queryAniList(HOME_QUERY, {
    season,
    seasonYear: year,
    relFrom: nowSec - 7 * 86400,
    relTo: nowSec,
  });
  if (!homeData) {
    throw new Error('Failed to fetch home shelves from AniList GraphQL');
  }

  const pick = (k) => (Array.isArray(homeData[k]?.media) ? homeData[k].media : []);
  const rawSched = Array.isArray(homeData.newReleases?.airingSchedules) ? homeData.newReleases.airingSchedules : [];
  const seenNew = new Set();
  const newReleases = [];
  for (const s of rawSched) {
    const m = s?.media;
    if (!m?.id || m.isAdult || m.status === 'NOT_YET_RELEASED' || seenNew.has(m.id)) continue;
    seenNew.add(m.id);
    newReleases.push({ ...m, _latestEp: s.episode, _airedAt: s.airingAt });
  }
  const home = {
    trending: pick('trending'),
    airing: pick('airing'),
    newReleases,
    seasonal: pick('seasonal'),
    popular: pick('popular'),
    topRated: pick('topRated'),
    movies: pick('movies'),
    generatedAt: new Date().toISOString(),
  };

  const byId = new Map();
  for (const list of [home.airing, home.trending, home.newReleases, home.seasonal, home.popular, home.topRated, home.movies]) {
    for (const item of list) {
      if (item?.id && !byId.has(item.id)) byId.set(item.id, item);
    }
  }

  const bucketCache = new Map();
  const dirtyBuckets = new Set();
  const airingItems = {};
  const countMap = new Map();
  let fetchedCount = 0;
  let skippedArchivedCount = 0;

  const targetEntries = Array.from(byId.entries()).slice(0, MAX_ANIME);

  await runPool(
    targetEntries,
    async ([id, card]) => {
      const bName = bucketOf(id);
      const bucket = await readBucket(bName, bucketCache);
      const existing = bucket.items[String(id)];
      const frozen = isFinishedOlderThan30Days(card);

      // Archive-once rule: skip already-archived finished anime in `airing` mode
      if (MODE === 'airing' && frozen && existing?.detail && existing?.episodes?.confident) {
        skippedArchivedCount += 1;
        countMap.set(id, existing.episodes.verifiedEpisodes);
        return;
      }

      const bundle = await buildAnimeBundle(id, card);
      if (!bundle) return;
      fetchedCount += 1;

      if (bundle.episodes.confident) {
        countMap.set(id, bundle.episodes.verifiedEpisodes);
      }

      if (isFinishedOlderThan30Days(bundle.detail)) {
        bucket.items[String(id)] = {
          slugs: existing?.slugs || null,
          detail: bundle.detail,
          episodes: bundle.episodes,
        };
        bucket.updatedAt = new Date().toISOString();
        dirtyBuckets.add(bName);
      } else {
        airingItems[String(id)] = bundle;
      }
    },
    CONCURRENCY
  );

  // Persist only dirty archive shards
  await Promise.all(
    Array.from(dirtyBuckets).map((bName) =>
      fs.writeFile(path.join(ARCHIVE_DIR, `${bName}.json`), JSON.stringify(bucketCache.get(bName)))
    )
  );

  // Enrich home shelves with verified episode counts
  for (const shelf of ['trending', 'airing', 'newReleases', 'seasonal', 'popular', 'topRated', 'movies']) {
    home[shelf] = home[shelf].map((c) => (countMap.has(c.id) ? { ...c, verifiedEpisodes: countMap.get(c.id) } : c));
  }

  // Split bulky per-episode title/thumbnail arrays out of v1/airing.json into v1/airing/{id}.json
  // AND write compact per-anime v1/airing-detail/{id}.json (~5 KB raw / ~1.5 KB gzip) so opening
  // any airing anime NEVER downloads the full 622 KB airing.json bundle!
  const compactAiringItems = {};
  await Promise.all(
    Object.entries(airingItems).map(async ([idKey, bundle]) => {
      if (bundle?.episodes?.data?.length) {
        await fs.writeFile(path.join(AIRING_DIR, `${idKey}.json`), JSON.stringify(bundle.episodes));
      }
      const compactEntry = {
        slugs: bucketCache.get(bucketOf(idKey))?.items?.[idKey]?.slugs || null,
        detail: bundle.detail,
        episodes: {
          ...bundle.episodes,
          episodes: Array.isArray(bundle.episodes?.data)
            ? bundle.episodes.data.map((e) => Number(e?.number)).filter((n) => n > 0)
            : null,
          data: null,
        },
      };
      compactAiringItems[idKey] = compactEntry;
      await fs.writeFile(path.join(AIRING_DETAIL_DIR, `${idKey}.json`), JSON.stringify(compactEntry));
    })
  );

  await fs.writeFile(path.join(OUT_DIR, 'home.json'), JSON.stringify(home));
  await fs.writeFile(
    path.join(OUT_DIR, 'airing.json'),
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      count: Object.keys(compactAiringItems).length,
      items: compactAiringItems,
    })
  );

  // Count all existing archive buckets
  const archiveFiles = (await fs.readdir(ARCHIVE_DIR)).filter((f) => /^\d{3}\.json$/.test(f));
  let archiveCount = 0;
  for (const f of archiveFiles) {
    try {
      const b = bucketCache.get(f.slice(0, 3)) || JSON.parse(await fs.readFile(path.join(ARCHIVE_DIR, f), 'utf8'));
      archiveCount += Object.keys(b?.items || {}).length;
    } catch {}
  }

  await fs.writeFile(
    path.join(OUT_DIR, 'index.json'),
    JSON.stringify({
      version: 2,
      mode: MODE,
      sharded: true,
      bucketCount: BUCKET_COUNT,
      airingCount: Object.keys(airingItems).length,
      archiveCount,
      archiveBuckets: archiveFiles.length,
      fetchedCount,
      skippedArchivedCount,
      generatedAt: new Date().toISOString(),
    })
  );

  console.log(
    `[StaticCatalog] mode=${MODE} fetched=${fetchedCount} skippedArchived=${skippedArchivedCount} airing=${Object.keys(airingItems).length} archive=${archiveCount} (${archiveFiles.length} shards) in ${Date.now() - startedAt}ms -> ${OUT_DIR}`
  );
}

main().catch((err) => {
  console.error('[StaticCatalog] Fatal:', err?.message || err);
  process.exit(1);
});
