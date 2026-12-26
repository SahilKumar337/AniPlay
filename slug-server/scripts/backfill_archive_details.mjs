#!/usr/bin/env node
/**
 * Permanent Static Archive Detail Backfiller (AniList GraphQL -> v1/archive/000..999.json)
 * =========================================================================================
 * Fetches full AniList metadata (synopsis, covers, banner, studios, trailer, 10 characters
 * + JP VAs, relations, 10 recommendations) in batches of 50 IDs/request and stores it
 * permanently inside `dist-catalog/v1/archive/{id % 1000}.json`.
 *
 * By default skips RELEASING and NOT_YET_RELEASED rows so installed APKs never freeze an
 * airing countdown (`nextAiringEpisode`) — those belong in `v1/airing.json` / live AniList.
 *
 * Usage:
 *   node scripts/backfill_archive_details.mjs [--out=dist-catalog] [--include-airing] [--limit=0] [--mapped-only]
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_ROOT = path.resolve(__dirname, '..');
const ANILIST_URL = 'https://graphql.anilist.co';
const BATCH_SIZE = 50;

function parseArg(name, fallback = null) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const OUT_DIR = path.resolve(parseArg('out', path.join(WORKER_ROOT, 'dist-catalog')), 'v1');
const ARCHIVE_DIR = path.join(OUT_DIR, 'archive');
const INCLUDE_AIRING = process.argv.includes('--include-airing');
const MAPPED_ONLY = process.argv.includes('--mapped-only');
const LIMIT = Math.max(0, Number(parseArg('limit', '0')) || 0);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BATCH_DETAIL_QUERY = `
query($ids:[Int]) {
  Page(perPage:50) {
    media(id_in:$ids, type:ANIME) {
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
}
`;

function bucketOf(id) {
  return String(Math.abs(Number(id)) % 1000).padStart(3, '0');
}

async function fetchBatch(ids) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const res = await fetch(ANILIST_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'AniPlay-ArchiveDetailBackfill/1.0',
        },
        body: JSON.stringify({ query: BATCH_DETAIL_QUERY, variables: { ids } }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);

      const rem = Number(res.headers.get('x-ratelimit-remaining'));
      const resetSec = Number(res.headers.get('x-ratelimit-reset'));
      const retryAfter = Number(res.headers.get('retry-after'));

      if (res.status === 429) {
        const waitMs = Math.max(5000, ((Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 30) + 2) * 1000);
        console.log(`[Backfill] 429 rate-limited — sleeping ${(waitMs / 1000).toFixed(1)}s...`);
        await sleep(waitMs);
        continue;
      }
      if (!res.ok) {
        const waitMs = Math.min(20000, 2500 * (attempt + 1));
        console.warn(`[Backfill] HTTP ${res.status} on batch (attempt ${attempt + 1}) — retrying in ${(waitMs / 1000).toFixed(1)}s`);
        await sleep(waitMs);
        continue;
      }

      const json = await res.json();
      const media = json?.data?.Page?.media;
      if (!Array.isArray(media)) {
        if (json?.errors?.length) {
          console.warn(`[Backfill] GraphQL error:`, json.errors[0]?.message || json.errors);
        }
        await sleep(2500);
        continue;
      }
      return { media, rem: Number.isFinite(rem) ? rem : null, resetSec: Number.isFinite(resetSec) ? resetSec : null };
    } catch (err) {
      clearTimeout(timer);
      const waitMs = Math.min(15000, 2000 * (attempt + 1));
      console.warn(`[Backfill] Fetch error (${err?.message || err}) — retry ${attempt + 1}`);
      await sleep(waitMs);
    }
  }
  return { media: [], rem: null, resetSec: null, failed: true };
}

async function main() {
  const startedAt = Date.now();
  const files = (await fs.readdir(ARCHIVE_DIR)).filter((f) => f.endsWith('.json')).sort();
  const buckets = new Map();
  const pendingIds = [];
  let alreadyHasDetail = 0;
  let skippedAiring = 0;
  let totalItems = 0;

  for (const f of files) {
    const bName = f.replace(/\.json$/, '');
    const data = JSON.parse(await fs.readFile(path.join(ARCHIVE_DIR, f), 'utf8'));
    buckets.set(bName, data);
    for (const [idStr, item] of Object.entries(data.items || {})) {
      totalItems += 1;
      const id = Number(idStr);
      if (!Number.isFinite(id) || id <= 0) continue;
      if (item?.detail && item.detail.characters !== undefined) {
        alreadyHasDetail += 1;
        continue;
      }
      const st = item?.slugs?.animeStatus || '';
      if (!INCLUDE_AIRING && (st === 'RELEASING' || st === 'NOT_YET_RELEASED')) {
        skippedAiring += 1;
        continue;
      }
      if (MAPPED_ONLY && !(item?.slugs?.koto || item?.slugs?.neko || item?.slugs?.waves || item?.slugs?.hi)) {
        continue;
      }
      pendingIds.push(id);
    }
  }

  pendingIds.sort((a, b) => a - b);
  const targets = LIMIT > 0 ? pendingIds.slice(0, LIMIT) : pendingIds;
  const totalBatches = Math.ceil(targets.length / BATCH_SIZE);
  console.log(
    `[Backfill] Loaded ${files.length} shards (${totalItems} items). alreadyHasDetail=${alreadyHasDetail}, skippedAiring=${skippedAiring}, toFetch=${targets.length} (${totalBatches} batches of ${BATCH_SIZE}).`
  );

  if (targets.length === 0) {
    console.log('[Backfill] Nothing to fetch!');
    return;
  }

  const dirtyBuckets = new Set();
  const flushDirty = async () => {
    if (dirtyBuckets.size === 0) return;
    const toFlush = Array.from(dirtyBuckets);
    dirtyBuckets.clear();
    const nowIso = new Date().toISOString();
    await Promise.all(
      toFlush.map(async (bName) => {
        const b = buckets.get(bName);
        if (!b) return;
        b.updatedAt = nowIso;
        await fs.writeFile(path.join(ARCHIVE_DIR, `${bName}.json`), JSON.stringify(b));
      })
    );
  };

  let fetchedOk = 0;
  let missingOnAniList = 0;
  let failedBatches = 0;

  for (let i = 0; i < targets.length; i += BATCH_SIZE) {
    const batchNum = Math.floor(i / BATCH_SIZE) + 1;
    const slice = targets.slice(i, i + BATCH_SIZE);
    const { media, rem, resetSec, failed } = await fetchBatch(slice);

    if (failed) {
      failedBatches += 1;
    } else {
      const seen = new Set();
      const syncedAt = new Date().toISOString();
      for (const m of media) {
        const mid = Number(m?.id);
        if (!mid) continue;
        seen.add(mid);
        const bName = bucketOf(mid);
        const bucket = buckets.get(bName);
        const entry = bucket?.items?.[String(mid)];
        if (!entry) continue;

        // Avoid freezing an active RELEASING countdown if AniList says it's still airing
        if (!INCLUDE_AIRING && (m.status === 'RELEASING' || m.status === 'NOT_YET_RELEASED')) {
          skippedAiring += 1;
          continue;
        }

        const eps = entry.episodes;
        entry.detail = {
          ...m,
          verifiedEpisodes: eps?.confident && typeof eps.verifiedEpisodes === 'number' ? eps.verifiedEpisodes : null,
          subMaxEp: typeof eps?.subMaxEp === 'number' ? eps.subMaxEp : null,
          dubMaxEp: typeof eps?.dubMaxEp === 'number' ? eps.dubMaxEp : null,
          subEpisodes: Array.isArray(eps?.subEpisodes) ? eps.subEpisodes : null,
          dubEpisodes: Array.isArray(eps?.dubEpisodes) ? eps.dubEpisodes : null,
          episodesVerified: Boolean(eps?.confident),
          syncedAt,
        };
        dirtyBuckets.add(bName);
        fetchedOk += 1;
      }
      missingOnAniList += Math.max(0, slice.length - seen.size);
    }

    if (batchNum % 20 === 0 || batchNum === totalBatches) {
      await flushDirty();
      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(0);
      console.log(
        `[Backfill] Batch ${batchNum}/${totalBatches} (${Math.min(i + BATCH_SIZE, targets.length)}/${targets.length}) | ok=${fetchedOk} missing=${missingOnAniList} failedBatches=${failedBatches} rem=${rem ?? '?'} | ${elapsedSec}s`
      );
    }

    if (i + BATCH_SIZE < targets.length) {
      if (rem !== null && rem <= 2) {
        const waitMs = resetSec && resetSec * 1000 > Date.now()
          ? Math.min(65000, resetSec * 1000 - Date.now() + 1500)
          : 6000;
        console.log(`[Backfill] Low rate-limit remaining (${rem}) — pausing ${(waitMs / 1000).toFixed(1)}s`);
        await sleep(waitMs);
      } else {
        // Stay comfortably under AniList's 30 req/min burst ceiling (~2.15s spacing)
        await sleep(2150);
      }
    }
  }

  await flushDirty();

  let totalRawBytes = 0;
  let maxShardBytes = 0;
  let totalWithDetail = 0;
  for (const f of files) {
    const p = path.join(ARCHIVE_DIR, f);
    const stat = await fs.stat(p);
    totalRawBytes += stat.size;
    if (stat.size > maxShardBytes) maxShardBytes = stat.size;
    const b = buckets.get(f.replace(/\.json$/, ''));
    for (const item of Object.values(b?.items || {})) {
      if (item?.detail && item.detail.characters !== undefined) totalWithDetail += 1;
    }
  }

  console.log(
    `[Backfill] DONE in ${((Date.now() - startedAt) / 1000).toFixed(1)}s | fetchedOk=${fetchedOk} missing=${missingOnAniList} failedBatches=${failedBatches} totalWithDetail=${totalWithDetail}/${totalItems} | totalRawMB=${(totalRawBytes / 1048576).toFixed(2)} maxShardKB=${(maxShardBytes / 1024).toFixed(1)}`
  );
}

main().catch((err) => {
  console.error('[Backfill] Fatal:', err);
  process.exit(1);
});
