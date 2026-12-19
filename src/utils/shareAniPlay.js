import { Share } from 'react-native';
import { getAniPlayNative } from './nativeHttp.js';

const DEFAULT_SHARE_URL = 'https://sahilkumar337.github.io/AniPlay/';

export function getAniPlayShareUrl() {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = String(localStorage.getItem('aniplay_latest_release_url') || '').trim();
      if (/^https?:\/\//i.test(saved)) {
        return saved;
      }
    }
  } catch (_) {}
  return DEFAULT_SHARE_URL;
}

export async function shareViaNativeOrSheet({ title = 'AniPlay', text = '', url = '', dialogTitle = 'Share' } = {}) {
  const cleanTitle = String(title || 'AniPlay');
  const cleanText = String(text || '');
  const cleanUrl = String(url || '');
  const Native = getAniPlayNative();

  if (typeof Native?.share === 'function') {
    try {
      await Native.share(cleanTitle, cleanText, cleanUrl, dialogTitle || 'Share via');
      return true;
    } catch (_) {}
  }

  const message = cleanUrl && !cleanText.includes(cleanUrl)
    ? `${cleanText ? `${cleanText}\n` : ''}${cleanUrl}`
    : (cleanText || cleanUrl);

  await Share.share({
    title: cleanTitle,
    message,
    ...(cleanUrl ? { url: cleanUrl } : {}),
  });
  return true;
}

export function shareAniPlayApp() {
  const appUrl = getAniPlayShareUrl();
  return shareViaNativeOrSheet({
    title: 'AniPlay — Ad-Free Anime App',
    text: 'Watch & download anime in HD/1080p with Sub, Dub, live Sub Sync & offline MP4 — zero popup ads. Download AniPlay for Android:',
    url: appUrl,
    dialogTitle: 'Share AniPlay App',
  });
}

export function shareAnimeEntry(anime, resolvedTitle = '') {
  const title = String(resolvedTitle || anime?.title?.english || anime?.title?.romaji || 'Anime');
  const appUrl = getAniPlayShareUrl();
  const animeRef = anime?.id ? `\nAniList: https://anilist.co/anime/${anime.id}` : '';
  return shareViaNativeOrSheet({
    title,
    text: `Watch ${title} free with zero popup ads on AniPlay (Sub, Dub & Offline MP4).${animeRef}\nDownload AniPlay:`,
    url: appUrl,
    dialogTitle: `Share ${title}`,
  });
}
