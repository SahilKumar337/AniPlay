import { Image as ExpoImage } from 'expo-image';
import { getCover } from '../api/anilist.js';

const prefetchedUrls = new Set();
const MAX_TRACKED_URLS = 360;

function trackUrl(url) {
  if (prefetchedUrls.size >= MAX_TRACKED_URLS) {
    const oldest = prefetchedUrls.values().next().value;
    if (oldest) prefetchedUrls.delete(oldest);
  }
  prefetchedUrls.add(url);
}

/**
 * Speculatively warms upcoming anime artwork into expo-image (Glide) memory+disk cache
 * ahead of scroll so row & hero images land already decoded (Netflix RenderTasks pattern).
 */
export function prefetchUrls(urls, cachePolicy = 'memory-disk') {
  if (!Array.isArray(urls) || urls.length === 0) return;
  const fresh = [];
  for (let i = 0; i < urls.length; i++) {
    const u = urls[i];
    if (typeof u !== 'string' || !u.startsWith('http') || prefetchedUrls.has(u)) continue;
    trackUrl(u);
    fresh.push(u);
  }
  if (fresh.length === 0) return;
  try {
    const res = ExpoImage.prefetch(fresh, cachePolicy);
    if (res && typeof res.catch === 'function') {
      res.catch(() => {});
    }
  } catch (_) {}
}

export function prefetchAnimeCovers(items, limit = 8, kind = 'card') {
  if (!Array.isArray(items) || items.length === 0) return;
  const urls = [];
  const cap = Math.min(items.length, limit);
  for (let i = 0; i < cap; i++) {
    const cover = getCover(items[i], kind);
    if (cover) urls.push(cover);
  }
  prefetchUrls(urls, 'memory-disk');
}
