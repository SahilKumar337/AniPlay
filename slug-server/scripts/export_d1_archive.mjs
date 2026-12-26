#!/usr/bin/env node
/**
 * One-Time Bulk Exporter: Cloudflare D1 -> Frozen Sharded Archive (`v1/archive/000..999.json`)
 * ============================================================================================
 * Reads ALL rows from `anime_slugs LEFT JOIN episode_availability` in a SINGLE remote query
 * (~20k row reads total = ~0.4% of D1's 5M/day free read cap, zero AniList/scraper calls!).
 * Preserves any richer `detail` or `episodes.data` already present in existing shard files.
 *
 * Usage:
 *   node scripts/export_d1_archive.mjs [--out=dist-catalog] [--include-unmapped]
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_ROOT = path.resolve(__dirname, '..');

function parseArg(name, fallback = null) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const OUT_DIR = path.resolve(parseArg('out', path.join(WORKER_ROOT, 'dist-catalog')), 'v1');
const ARCHIVE_DIR = path.join(OUT_DIR, 'archive');
const INCLUDE_UNMAPPED = process.argv.includes('--include-unmapped');
const BUCKET_COUNT = 1000;
const DB_NAME = parseArg('db', 'aniplay-slugmap');

function bucketOf(id) {
  return String(Math.abs(Number(id)) % BUCKET_COUNT).padStart(3, '0');
}

function safeParseJson(str) {
  if (!str || typeof str !== 'string') return null;
  try {
    const parsed = JSON.parse(str);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function queryRemoteD1(sql) {
  const isWin = process.platform === 'win32';
  const npxCmd = isWin ? 'npx.cmd' : 'npx';
  const cmdArg = isWin ? `"${sql.replace(/"/g, '""')}"` : sql;
  const { stdout } = await execFileAsync(
    npxCmd,
    ['--yes', 'wrangler@4', 'd1', 'execute', DB_NAME, '--remote', '--json', '--command', cmdArg],
    {
      cwd: WORKER_ROOT,
      maxBuffer: 64 * 1024 * 1024,
      shell: isWin,
    }
  );
  const jsonStart = stdout.indexOf('[');
  if (jsonStart === -1) {
    throw new Error(`No JSON array in D1 output: ${stdout.slice(0, 400)}`);
  }
  const parsed = JSON.parse(stdout.slice(jsonStart));
  if (!Array.isArray(parsed) || !parsed[0]?.success) {
    throw new Error(`D1 query failed: ${stdout.slice(0, 400)}`);
  }
  return {
    rows: Array.isArray(parsed[0].results) ? parsed[0].results : [],
    meta: parsed[0].meta || {},
  };
}

async function fetchAllD1Rows() {
  const pageSize = 2500;
  const allRows = [];
  let totalRowsRead = 0;
  let lastId = 0;
  while (true) {
    const sql = `SELECT s.anilist_id, s.mal_id, s.title_english, s.title_romaji, s.format, s.episodes, s.status AS anime_status, s.neko_slug, s.koto_slug, s.koto_id, s.waves_slug, s.hi_slug, s.resolve_status, s.updated_at, s.verified_at, e.verified_eps, e.koto_max, e.neko_max, e.waves_max, e.aired_hint, e.updated_at AS ep_updated_at, e.ep_meta FROM anime_slugs s LEFT JOIN episode_availability e ON s.anilist_id = e.anilist_id WHERE s.anilist_id > ${lastId} ORDER BY s.anilist_id ASC LIMIT ${pageSize}`;
    const { rows, meta } = await queryRemoteD1(sql);
    totalRowsRead += Number(meta.rows_read || rows.length);
    if (!rows.length) break;
    allRows.push(...rows);
    lastId = Number(rows[rows.length - 1].anilist_id);
    if (rows.length < pageSize) break;
  }
  return { rows: allRows, meta: { rows_read: totalRowsRead } };
}

async function readExistingBucket(bName) {
  const p = path.join(ARCHIVE_DIR, `${bName}.json`);
  try {
    const parsed = JSON.parse(await fs.readFile(p, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.items && typeof parsed.items === 'object') {
      return parsed;
    }
  } catch {}
  return { bucket: bName, updatedAt: new Date().toISOString(), items: {} };
}

async function main() {
  const startedAt = Date.now();
  await fs.mkdir(ARCHIVE_DIR, { recursive: true });

  const { rows, meta } = await fetchAllD1Rows();
  const buckets = new Map();
  let exportedCount = 0;
  let mappedCount = 0;
  let episodeBackedCount = 0;
  let skippedEmptyCount = 0;

  for (const r of rows) {
    const id = Number(r.anilist_id);
    if (!Number.isFinite(id) || id <= 0) continue;

    const hasSlug = Boolean(r.neko_slug || r.koto_slug || r.waves_slug || r.hi_slug);
    const hasEpAvail = typeof r.verified_eps === 'number';
    const isFailed = r.resolve_status === 'failed';
    if (!INCLUDE_UNMAPPED && !hasSlug && !hasEpAvail && !isFailed && !r.mal_id) {
      skippedEmptyCount += 1;
      continue;
    }

    const bName = bucketOf(id);
    let bucket = buckets.get(bName);
    if (!bucket) {
      bucket = await readExistingBucket(bName);
      buckets.set(bName, bucket);
    }

    const idKey = String(id);
    const prev = bucket.items[idKey] || {};
    const status = r.resolve_status === 'failed' && !hasSlug
      ? 'unavailable'
      : (hasSlug ? (r.resolve_status || 'partial') : (r.resolve_status || 'pending'));

    const slugs = {
      anilistId: id,
      malId: r.mal_id ? Number(r.mal_id) : null,
      neko: r.neko_slug || null,
      koto: r.koto_slug || null,
      kotoId: r.koto_id || null,
      waves: r.waves_slug || null,
      hi: r.hi_slug || null,
      status,
      streamAvailable: hasSlug ? true : (isFailed ? false : null),
      animeStatus: r.anime_status || null,
      format: r.format || null,
      episodes: r.episodes ? Number(r.episodes) : null,
      updatedAt: r.updated_at ? Number(r.updated_at) : null,
      verifiedAt: r.verified_at ? Number(r.verified_at) : null,
    };

    let episodes = (Array.isArray(prev.episodes?.data) && prev.episodes.data.length > 0)
      ? prev.episodes
      : null;
    if (hasEpAvail) {
      const epMeta = safeParseJson(r.ep_meta);
      const mergedEps = {
        animeId: id,
        verifiedEpisodes: Number(r.verified_eps),
        airedHint: Number(r.aired_hint || r.episodes || 0),
        confident: true,
        subMaxEp: typeof epMeta?.subMaxEp === 'number' ? epMeta.subMaxEp : null,
        dubMaxEp: typeof epMeta?.dubMaxEp === 'number' ? epMeta.dubMaxEp : null,
        subEpisodes: Array.isArray(epMeta?.subEpisodes) ? epMeta.subEpisodes : null,
        dubEpisodes: Array.isArray(epMeta?.dubEpisodes) ? epMeta.dubEpisodes : null,
        episodes: Array.isArray(epMeta?.episodes) ? epMeta.episodes : null,
        data: Array.isArray(prev.episodes?.data) ? prev.episodes.data : null,
        syncedAt: r.ep_updated_at ? new Date(Number(r.ep_updated_at) * 1000).toISOString() : new Date().toISOString(),
      };
      episodes = mergedEps;
      episodeBackedCount += 1;
    }

    bucket.items[idKey] = {
      slugs,
      detail: prev.detail || null,
      episodes,
    };
    bucket.updatedAt = new Date().toISOString();
    exportedCount += 1;
    if (hasSlug) mappedCount += 1;
  }

  let totalBytes = 0;
  await Promise.all(
    Array.from(buckets.entries()).map(async ([bName, payload]) => {
      const jsonStr = JSON.stringify(payload);
      totalBytes += Buffer.byteLength(jsonStr, 'utf8');
      await fs.writeFile(path.join(ARCHIVE_DIR, `${bName}.json`), jsonStr);
    })
  );

  const manifest = {
    version: 2,
    source: 'd1',
    db: DB_NAME,
    bucketCount: BUCKET_COUNT,
    shardsWritten: buckets.size,
    totalRowsInD1: rows.length,
    exportedCount,
    mappedCount,
    episodeBackedCount,
    skippedEmptyCount,
    totalRawBytes: totalBytes,
    d1RowsRead: Number(meta.rows_read || rows.length),
    exportedAt: new Date().toISOString(),
  };

  await fs.writeFile(path.join(OUT_DIR, 'archive-manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(
    `[D1ArchiveExport] Exported ${exportedCount}/${rows.length} rows (${mappedCount} mapped, ${episodeBackedCount} w/ep_avail, ${skippedEmptyCount} empty skipped) into ${buckets.size} shards (${(totalBytes / 1024 / 1024).toFixed(2)} MB raw, d1RowsRead=${manifest.d1RowsRead}) in ${Date.now() - startedAt}ms -> ${ARCHIVE_DIR}`
  );
}

main().catch((err) => {
  console.error('[D1ArchiveExport] Fatal:', err?.message || err);
  process.exit(1);
});
