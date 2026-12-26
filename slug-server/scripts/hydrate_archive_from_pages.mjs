#!/usr/bin/env node
/**
 * Live-CDN Archive Hydrator & Pre-Deploy Safety Gate
 * ==================================================
 * Ensures GitHub Actions (or any fresh machine) never wipes permanently cached
 * `detail` objects across `v1/archive/000..999.json` or `v1/overrides.json`
 * when `actions/cache@v4` starts cold or expires after 7 days.
 *
 * Modes:
 *   1. Hydrate (default): Downloads any missing shard or shard with 0 `detail`
 *      objects from `https://aniplay-catalog.pages.dev`, plus `v1/overrides.json`
 *      if missing locally. Never overwrites a shard that already has details.
 *   2. Verify (`--verify-only`): Asserts shard count, total `detail` count, and
 *      valid `v1/overrides.json` before `wrangler pages deploy` runs.
 *
 * Usage:
 *   node scripts/hydrate_archive_from_pages.mjs [--out=dist-catalog] [--base=https://aniplay-catalog.pages.dev]
 *   node scripts/hydrate_archive_from_pages.mjs --out=dist-catalog --verify-only --min-shards=1000 --min-details=17000
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_ROOT = path.resolve(__dirname, '..');

function parseArg(name, fallback = null) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const OUT_DIR = path.resolve(parseArg('out', path.join(WORKER_ROOT, 'dist-catalog')), 'v1');
const ARCHIVE_DIR = path.join(OUT_DIR, 'archive');
const BASE_URL = String(parseArg('base', process.env.STATIC_CATALOG_BASE || 'https://aniplay-catalog.pages.dev')).replace(/\/+$/, '');
const VERIFY_ONLY = process.argv.includes('--verify-only');
const MIN_SHARDS = Number(parseArg('min-shards', '1000')) || 1000;
const MIN_DETAILS = Number(parseArg('min-details', '17000')) || 17000;
const CONCURRENCY = Math.max(1, Math.min(32, Number(parseArg('concurrency', '20')) || 20));
const BUCKET_COUNT = 1000;

async function countDetailsInFile(filePath) {
  try {
    const data = JSON.parse(await fs.readFile(filePath, 'utf8'));
    if (!data || typeof data !== 'object' || !data.items || typeof data.items !== 'object') {
      return { valid: false, items: 0, details: 0 };
    }
    let items = 0;
    let details = 0;
    for (const entry of Object.values(data.items)) {
      items += 1;
      if (entry?.detail && entry.detail.characters !== undefined) details += 1;
    }
    return { valid: true, items, details };
  } catch {
    return { valid: false, items: 0, details: 0 };
  }
}

async function fetchJson(url, timeoutMs = 15000) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'Accept-Encoding': 'gzip, br' },
        signal: ctrl.signal,
      });
      if (!res.ok) {
        if (attempt < 2 && res.status >= 500) {
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          continue;
        }
        return null;
      }
      return await res.text();
    } catch {
      if (attempt < 2) await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function checkOverrides(hydrate) {
  const ovPath = path.join(OUT_DIR, 'overrides.json');
  try {
    const parsed = JSON.parse(await fs.readFile(ovPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && typeof parsed.version === 'number') {
      return { ok: true, version: parsed.version, source: 'local' };
    }
  } catch {}
  if (!hydrate) {
    return { ok: false, version: null, source: 'missing' };
  }
  const raw = await fetchJson(`${BASE_URL}/v1/overrides.json`);
  if (!raw) return { ok: false, version: null, source: 'download_failed' };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.version !== 'number') {
      return { ok: false, version: null, source: 'invalid_remote' };
    }
    await fs.writeFile(ovPath, raw, 'utf8');
    return { ok: true, version: parsed.version, source: 'pages' };
  } catch {
    return { ok: false, version: null, source: 'invalid_remote' };
  }
}

async function main() {
  const t0 = Date.now();
  await fs.mkdir(ARCHIVE_DIR, { recursive: true });

  const allBuckets = Array.from({ length: BUCKET_COUNT }, (_, i) => String(i).padStart(3, '0'));
  const toHydrate = [];
  let validShards = 0;
  let totalItems = 0;
  let totalDetails = 0;

  for (const bName of allBuckets) {
    const fp = path.join(ARCHIVE_DIR, `${bName}.json`);
    const st = await countDetailsInFile(fp);
    if (!st.valid || st.details === 0) {
      toHydrate.push({ bName, fp, prevValid: st.valid, prevDetails: st.details });
    } else {
      validShards += 1;
      totalItems += st.items;
      totalDetails += st.details;
    }
  }

  if (VERIFY_ONLY) {
    const ov = await checkOverrides(false);
    // Include valid shards that genuinely have 0 details in total count check
    for (const row of toHydrate) {
      if (row.prevValid) validShards += 1;
    }
    const ok = validShards >= MIN_SHARDS && totalDetails >= MIN_DETAILS && ov.ok;
    console.log(
      `[SafetyGate] ok=${ok} shards=${validShards}/${MIN_SHARDS} items=${totalItems} details=${totalDetails}/${MIN_DETAILS} overrides=${ov.source}(v${ov.version ?? '?'}) in ${Date.now() - t0}ms`
    );
    if (!ok) {
      process.exit(1);
    }
    return;
  }

  const ov = await checkOverrides(true);
  let hydrated = 0;
  let failed = 0;

  if (toHydrate.length > 0) {
    console.log(`[Hydrate] ${toHydrate.length}/${BUCKET_COUNT} shards missing or have 0 details — fetching from ${BASE_URL} (concurrency=${CONCURRENCY})...`);
    let idx = 0;
    const worker = async () => {
      while (idx < toHydrate.length) {
        const task = toHydrate[idx++];
        const raw = await fetchJson(`${BASE_URL}/v1/archive/${task.bName}.json`);
        if (!raw) {
          failed += 1;
          continue;
        }
        try {
          const parsed = JSON.parse(raw);
          if (!parsed || typeof parsed !== 'object' || !parsed.items || typeof parsed.items !== 'object') {
            failed += 1;
            continue;
          }
          let items = 0;
          let details = 0;
          for (const entry of Object.values(parsed.items)) {
            items += 1;
            if (entry?.detail && entry.detail.characters !== undefined) details += 1;
          }
          if (!task.prevValid || details > task.prevDetails) {
            await fs.writeFile(task.fp, raw, 'utf8');
            hydrated += 1;
            validShards += 1;
            totalItems += items;
            totalDetails += details;
          } else {
            validShards += 1;
          }
        } catch {
          failed += 1;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, toHydrate.length) }, worker));
  }

  console.log(
    `[Hydrate] DONE in ${Date.now() - t0}ms | hydrated=${hydrated} failed=${failed} validShards=${validShards}/${BUCKET_COUNT} items=${totalItems} details=${totalDetails} overrides=${ov.source}(v${ov.version ?? '?'})`
  );
  if (failed > 5) {
    console.error(`[Hydrate] Too many failed shard downloads (${failed}). Aborting to protect live catalog.`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[Hydrate] Fatal:', err?.message || err);
  process.exit(1);
});
