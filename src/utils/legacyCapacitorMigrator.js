export const CAP_MIGRATION_FLAG = 'aniplay_cap_migrated_v1';

const AIRING_STATUS_SET = new Set([
  'RELEASING',
  'FINISHED',
  'NOT_YET_RELEASED',
  'CANCELLED',
  'HIATUS',
]);

const SUBTITLE_SIZE_NAME_TO_PX = {
  small: 14,
  medium: 17,
  large: 21,
  xlarge: 25,
};

function safeParseJson(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isEmptyJsonRaw(raw) {
  if (raw == null) return true;
  const trimmed = String(raw).trim();
  return !trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed === '[]' || trimmed === '{}';
}

export function normalizeLegacyWatchlistStatus(rawStatus) {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'watching' || s === 'current') return 'Watching';
  if (s === 'completed') return 'Completed';
  if (s === 'dropped') return 'Dropped';
  if (s === 'plan to watch' || s === 'plan_to_watch' || s === 'planning' || s === 'favorite') {
    return 'Plan to Watch';
  }
  return 'Plan to Watch';
}

export function compactLegacyAnimeMeta(rawAnime) {
  if (!rawAnime || typeof rawAnime !== 'object') return null;
  const id = rawAnime.id ?? rawAnime.animeId ?? rawAnime.malId;
  if (id == null || id === '') return null;
  const airingStatus =
    rawAnime.airingStatus ||
    (rawAnime.status && AIRING_STATUS_SET.has(String(rawAnime.status)) ? rawAnime.status : null);

  return {
    id,
    idMal: rawAnime.idMal || null,
    title: rawAnime.title || {},
    synonyms: Array.isArray(rawAnime.synonyms) ? rawAnime.synonyms : [],
    coverImage: rawAnime.coverImage || {},
    bannerImage: rawAnime.bannerImage || null,
    averageScore: rawAnime.averageScore ?? null,
    episodes: rawAnime.episodes ?? null,
    format: rawAnime.format || null,
    genres: Array.isArray(rawAnime.genres) ? rawAnime.genres.slice(0, 5) : [],
    airingStatus,
    status: rawAnime.status || airingStatus || null,
    startDate: rawAnime.startDate || null,
    endDate: rawAnime.endDate || null,
    nextAiringEpisode: rawAnime.nextAiringEpisode || null,
    season: rawAnime.season || null,
    seasonYear: rawAnime.seasonYear || null,
    isAdult: Boolean(rawAnime.isAdult),
  };
}

export function convertLegacyWatchlist(rawInput) {
  const parsed = safeParseJson(rawInput);
  if (!parsed || typeof parsed !== 'object') return [];

  const entries = Array.isArray(parsed)
    ? parsed
    : Object.entries(parsed).map(([key, val]) => ({
        ...(val && typeof val === 'object' ? val : {}),
        _fallbackId: key,
      }));

  const deduped = new Map();
  for (const item of entries) {
    if (!item || typeof item !== 'object') continue;
    const rawAnime = item.anime && typeof item.anime === 'object'
      ? item.anime
      : (item.id != null ? item : (item._fallbackId != null ? { id: Number(item._fallbackId) || item._fallbackId } : null));
    const meta = compactLegacyAnimeMeta(rawAnime);
    if (!meta) continue;

    const addedAt = Number(item.addedAt || item.timestamp || Date.now());
    const updatedAt = Number(item.updatedAt || addedAt || Date.now());
    deduped.set(String(meta.id), {
      ...meta,
      status: normalizeLegacyWatchlistStatus(item.status),
      addedAt,
      updatedAt,
    });
  }

  return Array.from(deduped.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function convertLegacyFavorites(rawInput, watchlistList = []) {
  const parsed = safeParseJson(rawInput);
  if (!parsed || typeof parsed !== 'object') return [];

  const watchlistById = new Map();
  for (const w of watchlistList) {
    if (w?.id != null) watchlistById.set(String(w.id), w);
  }

  const deduped = new Map();
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (item == null) continue;
      if (typeof item === 'number' || typeof item === 'string') {
        const wlMatch = watchlistById.get(String(item));
        const idNum = Number(item) || item;
        deduped.set(String(item), wlMatch ? { ...compactLegacyAnimeMeta(wlMatch), addedAt: Date.now(), updatedAt: Date.now() } : { id: idNum, addedAt: Date.now(), updatedAt: Date.now() });
      } else if (typeof item === 'object') {
        const meta = compactLegacyAnimeMeta(item.anime || item);
        if (!meta) continue;
        const addedAt = Number(item.addedAt || Date.now());
        deduped.set(String(meta.id), {
          ...meta,
          addedAt,
          updatedAt: Number(item.updatedAt || addedAt),
        });
      }
    }
  } else {
    for (const [key, val] of Object.entries(parsed)) {
      if (!val) continue;
      const rawObj = typeof val === 'object' ? (val.anime || val) : { id: Number(key) || key };
      const withId = rawObj?.id != null ? rawObj : { ...rawObj, id: Number(key) || key };
      const meta = compactLegacyAnimeMeta(withId);
      if (!meta) continue;
      const addedAt = Number((typeof val === 'object' && (val.addedAt || val.timestamp)) || Date.now());
      deduped.set(String(meta.id), {
        ...meta,
        addedAt,
        updatedAt: Number((typeof val === 'object' && val.updatedAt) || addedAt),
      });
    }
  }

  return Array.from(deduped.values());
}

export function convertLegacyRecentlyViewed(rawInput) {
  const parsed = safeParseJson(rawInput);
  if (!Array.isArray(parsed)) return [];

  const deduped = new Map();
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const meta = compactLegacyAnimeMeta(item.anime || item);
    if (!meta) continue;
    const aid = String(meta.id);
    if (deduped.has(aid)) continue;
    deduped.set(aid, {
      ...meta,
      lastEp: Number(item.lastEp || item.episode || 1) || 1,
      audioTrack: item.audioTrack || 'sub',
      viewedAt: Number(item.viewedAt || item.timestamp || Date.now()),
    });
    if (deduped.size >= 60) break;
  }

  return Array.from(deduped.values());
}

export function convertLegacyProgress(rawInput, localStorageMap = {}) {
  const parsed = safeParseJson(rawInput);
  const out = {};

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const [aidRaw, entry] of Object.entries(parsed)) {
      if (!aidRaw || !entry || typeof entry !== 'object') continue;
      const aid = String(aidRaw);
      const epMap = {};

      // Already React Native shape: { [epNum]: { time, duration, updatedAt } }
      for (const [k, v] of Object.entries(entry)) {
        if (k === 'episodes' || !v || typeof v !== 'object' || Array.isArray(v)) continue;
        if ('time' in v || 'seekPosition' in v) {
          const epNum = Number(k);
          if (Number.isFinite(epNum) && epNum > 0) {
            const timeSec = Math.max(0, Math.floor(Number(v.time ?? v.seekPosition ?? 0) || 0));
            const durSec = Math.max(0, Math.floor(Number(v.duration ?? 0) || 0));
            epMap[String(epNum)] = {
              time: timeSec,
              duration: durSec,
              completed: Boolean(v.completed) || (durSec > 0 && timeSec / durSec >= 0.85),
              updatedAt: Number(v.updatedAt || v.timestamp || entry.timestamp || Date.now()),
            };
          }
        }
      }

      // Capacitor nested shape: { episode, seekPosition, duration, timestamp, episodes: { [ep]: { seekPosition, duration, timestamp } } }
      if (entry.episodes && typeof entry.episodes === 'object' && !Array.isArray(entry.episodes)) {
        for (const [epKey, epData] of Object.entries(entry.episodes)) {
          if (!epData || typeof epData !== 'object') continue;
          const epNum = Number(epKey);
          if (!Number.isFinite(epNum) || epNum <= 0) continue;
          const timeSec = Math.max(0, Math.floor(Number(epData.seekPosition ?? epData.time ?? 0) || 0));
          const durSec = Math.max(0, Math.floor(Number(epData.duration ?? 0) || 0));
          epMap[String(epNum)] = {
            time: timeSec,
            duration: durSec,
            completed: Boolean(epData.completed) || (durSec > 0 && timeSec / durSec >= 0.85),
            updatedAt: Number(epData.timestamp || epData.updatedAt || entry.timestamp || Date.now()),
          };
        }
      }

      const rawCurrentEp =
        typeof entry.episode === 'object' && entry.episode !== null
          ? entry.episode.episode
          : entry.episode;
      const curEpNum = Number(rawCurrentEp);
      if (Number.isFinite(curEpNum) && curEpNum > 0 && !epMap[String(curEpNum)]) {
        const timeSec = Math.max(0, Math.floor(Number(entry.seekPosition ?? entry.time ?? 0) || 0));
        const durSec = Math.max(0, Math.floor(Number(entry.duration ?? 0) || 0));
        epMap[String(curEpNum)] = {
          time: timeSec,
          duration: durSec,
          completed: durSec > 0 && timeSec / durSec >= 0.85,
          updatedAt: Number(entry.timestamp || entry.updatedAt || Date.now()),
        };
      }

      if (Object.keys(epMap).length > 0) {
        out[aid] = epMap;
      }
    }
  }

  // Merge Capacitor synchronous fast-cache keys (`aniplay_resume_<animeId>_<ep>`) if newer/missing
  if (localStorageMap && typeof localStorageMap === 'object') {
    for (const [k, rawVal] of Object.entries(localStorageMap)) {
      if (!k.startsWith('aniplay_resume_')) continue;
      const parts = k.slice('aniplay_resume_'.length).split('_');
      if (parts.length !== 2) continue;
      const [aid, epStr] = parts;
      const epNum = Number(epStr);
      const sec = Math.floor(parseFloat(rawVal));
      if (!aid || !Number.isFinite(epNum) || epNum <= 0 || !Number.isFinite(sec) || sec <= 0) continue;
      if (!out[aid]) out[aid] = {};
      if (!out[aid][String(epNum)] || (out[aid][String(epNum)].time || 0) < sec) {
        const prevDur = out[aid][String(epNum)]?.duration || 0;
        out[aid][String(epNum)] = {
          time: sec,
          duration: prevDur,
          completed: prevDur > 0 && sec / prevDur >= 0.85,
          updatedAt: out[aid][String(epNum)]?.updatedAt || Date.now(),
        };
      }
    }
  }

  return out;
}

export function convertLegacySettings(rawInput) {
  const parsed = safeParseJson(rawInput);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

  const out = {};
  if (typeof parsed.autoPlay === 'boolean') out.autoPlay = parsed.autoPlay;
  else if (typeof parsed.autoplay === 'boolean') out.autoPlay = parsed.autoplay;

  if (typeof parsed.autoNext === 'boolean') out.autoNext = parsed.autoNext;
  if (typeof parsed.darkMode === 'boolean') out.darkMode = parsed.darkMode;
  if (typeof parsed.accentColor === 'string' && parsed.accentColor.startsWith('#')) {
    out.accentColor = parsed.accentColor;
  }
  if (typeof parsed.defaultQuality === 'string' && parsed.defaultQuality) {
    out.defaultQuality = parsed.defaultQuality;
  }
  if (typeof parsed.downloadQuality === 'string' && parsed.downloadQuality) {
    out.downloadQuality = parsed.downloadQuality;
  }

  const rawSrv = String(parsed.preferredServer || '').trim();
  if (rawSrv) {
    const low = rawSrv.toLowerCase();
    if (low === 'server 1' || low === 'auto' || low === 'neko') {
      out.preferredServer = 'Server 1';
    } else if (low === 'server 2' || low === 'anihd' || low === 'waveshd') {
      out.preferredServer = 'Server 2';
    }
  }

  const rawSubSize = parsed.subtitleFontSize;
  if (typeof rawSubSize === 'number' && Number.isFinite(rawSubSize) && rawSubSize >= 10 && rawSubSize <= 36) {
    out.subtitleFontSize = rawSubSize;
  } else if (typeof rawSubSize === 'string') {
    const mapped = SUBTITLE_SIZE_NAME_TO_PX[rawSubSize.trim().toLowerCase()];
    if (mapped) out.subtitleFontSize = mapped;
  }

  if (typeof parsed.subtitleColor === 'string' && parsed.subtitleColor.startsWith('#')) {
    out.subtitleColor = parsed.subtitleColor;
  }
  if (typeof parsed.subtitleBgOpacity === 'number' && Number.isFinite(parsed.subtitleBgOpacity)) {
    out.subtitleBgOpacity = Math.max(0, Math.min(1, parsed.subtitleBgOpacity));
  }
  if (parsed.subtitlePosition === 'top' || parsed.subtitlePosition === 'bottom') {
    out.subtitlePosition = parsed.subtitlePosition;
  }
  if (typeof parsed.autoSkipIntro === 'boolean') out.autoSkipIntro = parsed.autoSkipIntro;
  if (typeof parsed.skipTimeSec === 'number' && Number.isFinite(parsed.skipTimeSec)) {
    out.skipTimeSec = parsed.skipTimeSec;
  }
  if (parsed.updatedAt) out.updatedAt = Number(parsed.updatedAt) || Date.now();

  return Object.keys(out).length > 0 ? out : null;
}

export function convertLegacyLikedComments(rawInput) {
  const parsed = safeParseJson(rawInput);
  if (!parsed) return {};
  if (Array.isArray(parsed)) {
    const map = {};
    for (const id of parsed) {
      if (id != null && id !== '') map[String(id)] = true;
    }
    return map;
  }
  if (typeof parsed === 'object') {
    return parsed;
  }
  return {};
}

export function convertLegacyReminders(rawInput) {
  const parsed = safeParseJson(rawInput);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out = {};
  for (const [k, item] of Object.entries(parsed)) {
    if (!item || typeof item !== 'object') continue;
    const aid = item.animeId || (k.startsWith('remind_') ? k.split('_')[1] : k);
    if (!aid) continue;
    out[String(aid)] = {
      id: Number(aid) || aid,
      title: item.title || 'Anime',
      coverImage: item.coverImage || null,
      episode: Number(item.episode || 1) || 1,
      airingAt: Number(item.airingAt || 0) || null,
      addedAt: Number(item.addedAt || Date.now()),
    };
  }
  return out;
}

/**
 * Applies legacy Capacitor `Preferences` + WebView `localStorage` data non-destructively
 * into React Native storage (`getLocal`/`setLocal` + `getAsync`/`setAsync`).
 */
export async function applyLegacyCapacitorMigration(payload, storageOps) {
  const {
    getLocal,
    setLocal,
    getAsync,
    setAsync,
  } = storageOps;

  if (!payload || !payload.found) {
    setLocal(CAP_MIGRATION_FLAG, '1');
    return { migrated: false, importedCount: 0, restoredAuth: false };
  }

  const prefs = payload.preferences && typeof payload.preferences === 'object' ? payload.preferences : {};
  const webLs = payload.localStorage && typeof payload.localStorage === 'object' ? payload.localStorage : {};

  let importedCount = 0;
  let restoredAuth = false;

  const setLocalIfEmpty = (targetKey, rawVal) => {
    if (isEmptyJsonRaw(rawVal)) return false;
    const existing = getLocal(targetKey);
    if (!isEmptyJsonRaw(existing)) return false;
    setLocal(targetKey, typeof rawVal === 'string' ? rawVal : JSON.stringify(rawVal));
    importedCount += 1;
    return true;
  };

  // 1. Watchlist
  const rawWatchlist = prefs.aniplay_watchlist || webLs.anilab_watchlist || webLs.aniplay_watchlist;
  const watchlistArr = convertLegacyWatchlist(rawWatchlist);
  if (watchlistArr.length > 0) {
    setLocalIfEmpty('anilab_watchlist', JSON.stringify(watchlistArr));
  }

  // 2. Favorites
  const rawFavs = prefs.aniplay_favorites || webLs.anilab_favorites || webLs.aniplay_favorites;
  const favsArr = convertLegacyFavorites(rawFavs, watchlistArr);
  if (favsArr.length > 0) {
    setLocalIfEmpty('anilab_favorites', JSON.stringify(favsArr));
  }

  // 3. Recently Viewed / History
  const rawRecent =
    prefs.aniplay_recently_viewed ||
    webLs.anilab_recently_viewed ||
    webLs.aniplay_recently_viewed ||
    webLs.anilab_recent;
  const recentArr = convertLegacyRecentlyViewed(rawRecent);
  if (recentArr.length > 0) {
    setLocalIfEmpty('anilab_recent', JSON.stringify(recentArr));
  }

  // 4. Episode Watch Progress
  const rawProgress = prefs.aniplay_progress || webLs.anilab_progress || webLs.aniplay_progress;
  const progressMap = convertLegacyProgress(rawProgress, webLs);
  if (Object.keys(progressMap).length > 0) {
    setLocalIfEmpty('anilab_progress', JSON.stringify(progressMap));
  }

  // 5. Settings
  const rawSettings = prefs.aniplay_settings || webLs.aniplay_settings || webLs.anilab_settings;
  const convertedSettings = convertLegacySettings(rawSettings);
  if (convertedSettings) {
    setLocalIfEmpty('anilab_settings', JSON.stringify(convertedSettings));
  }

  // 6. Liked Comments
  const rawLiked = prefs.aniplay_liked_comments || webLs.aniplay_liked_comments || webLs.anilab_liked_comments;
  const likedMap = convertLegacyLikedComments(rawLiked);
  if (Object.keys(likedMap).length > 0) {
    setLocalIfEmpty('anilab_liked_comments', JSON.stringify(likedMap));
  }

  // 7. Local Profile (nickname + avatar)
  const legacyNick = typeof webLs.user_nickname === 'string' ? webLs.user_nickname.trim() : '';
  const legacyAvatar = typeof webLs.user_avatar === 'string' ? webLs.user_avatar.trim() : '';
  if (legacyNick || legacyAvatar) {
    setLocalIfEmpty(
      'aniplay_local_profile',
      JSON.stringify({
        nickname: legacyNick || 'Anime Fan',
        avatar: legacyAvatar || 'accent',
      })
    );
  }

  // 8. Episode Reminders
  const remindersMap = convertLegacyReminders(webLs.aniplay_episode_reminders);
  if (Object.keys(remindersMap).length > 0) {
    setLocalIfEmpty('aniplay_airing_reminders_v1', JSON.stringify(remindersMap));
  }

  // 9. Misc scalar preferences (subtitle/player/scraper slugs/device ID)
  const directKeys = [
    'aniplay_preferred_sub_lang',
    'aniplay_sub_delay',
    'anilab_preferred_track',
    'aniplay_verified_slugs_v2',
    'aniplay_last_sync_at',
    'aniplay_device_id',
  ];
  for (const dk of directKeys) {
    const val = webLs[dk] ?? prefs[dk];
    if (typeof val === 'string' && val.length > 0) {
      const existing = getLocal(dk);
      if (existing == null || existing === '') {
        setLocal(dk, val);
        importedCount += 1;
      }
    }
  }

  // 10. Supabase Auth Session (`sb-*`) -> AsyncStorage (for supabase-js) + `aniplay_auth_user`
  if (typeof getAsync === 'function' && typeof setAsync === 'function') {
    for (const [k, v] of Object.entries(webLs)) {
      if (
        !k ||
        typeof v !== 'string' ||
        !v ||
        (!k.startsWith('sb-') && !k.includes('auth-token'))
      ) {
        continue;
      }
      try {
        const existingAsync = await getAsync(k);
        if (existingAsync == null || existingAsync === '') {
          await setAsync(k, v);
          importedCount += 1;
        }
        if (k.endsWith('-auth-token')) {
          const parsedSession = safeParseJson(v);
          const sessionUser =
            parsedSession?.user ||
            parsedSession?.currentSession?.user ||
            null;
          if (sessionUser?.id) {
            restoredAuth = true;
            setLocalIfEmpty('aniplay_auth_user', JSON.stringify(sessionUser));
          }
        }
      } catch (_) {}
    }
  }

  // Prevent returning users from being dropped back into brand-new-user onboarding
  if (importedCount > 0 || restoredAuth) {
    const existingFirstLaunch = getLocal('aniplay_first_launch_v2');
    if (existingFirstLaunch == null || existingFirstLaunch === '') {
      setLocal('aniplay_first_launch_v2', '1');
    }
  }

  setLocal(CAP_MIGRATION_FLAG, '1');
  return {
    migrated: importedCount > 0 || restoredAuth,
    importedCount,
    restoredAuth,
  };
}
