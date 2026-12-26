import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { AppState, DeviceEventEmitter, View, Text, StyleSheet } from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { NativeGlassBackdrop, SpringPressable } from '../components/MotionPrimitives.jsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  supabase,
  getCloudUser,
  fetchCloudWatchlist,
  syncCloudProgress,
  removeCloudWatchlistItem,
  removeCloudWatchlistItems,
  backupLocalDataOnUpdate,
  fetchUserProfile,
  updateCloudRecentlyViewed,
  updateCloudSettings,
} from '../api/supabase.js';
import { getAnimeByIds } from '../api/anilist.js';
import { subscribeUnreadCount, initNotifications } from '../api/notifications.js';
import {
  hydratePersistentStorage,
  hydratePersistentStorageSync,
  hasCompletedLegacyCapacitorMigration,
  flushPersistentStorage,
} from '../utils/rnPolyfills.js';
import { downloadManager } from '../utils/DownloadManager.js';
import { clearAllCachesAndSession } from '../utils/cache.js';
import { hasSessionFetched, markSessionFetched } from '../utils/sessionMemory.js';
import { schedulePostLaunchTask } from '../utils/transitionGate.js';
import { hexToRgba, TYPE } from '../constants/theme.js';

const ThemeAppContext = createContext(null);
const PlaybackSettingsContext = createContext(null);
const UnreadNotificationsContext = createContext(null);
const AuthAppContext = createContext(null);
const SyncStatusContext = createContext(false);
const WatchlistStateContext = createContext(null);
const WatchlistActionsContext = createContext(null);
const FavoritesStateContext = createContext(null);
const FavoritesActionsContext = createContext(null);
const RecentStateContext = createContext(null);
const RecentActionsContext = createContext(null);
const BackupActionsContext = createContext(null);
const CollectionsAppContext = createContext(null);
const CommentLikesContext = createContext(null);
const ProgressActionsContext = createContext(null);
const AppContext = createContext(null);

const passwordRecoveryListeners = new Set();
export function subscribePasswordRecovery(listener) {
  if (typeof listener !== 'function') return () => {};
  passwordRecoveryListeners.add(listener);
  return () => passwordRecoveryListeners.delete(listener);
}

const toastListeners = new Set();
function dispatchToast(msg, action = null) {
  toastListeners.forEach(fn => fn({ message: msg, action }));
}

function ToastOverlay({ accentColor }) {
  const insets = useSafeAreaInsets();
  const topInset = insets.top > 0 ? insets.top + 6 : 16;
  const [toastPayload, setToastPayload] = useState(null);
  const [toastVisible, setToastVisible] = useState(false);
  const toastTimer = useRef(null);
  const visibleRef = useRef(false);
  visibleRef.current = toastVisible;

  const toastProgress = useSharedValue(0);
  const clearToast = useCallback(() => {
    if (!visibleRef.current) {
      setToastPayload(null);
    }
  }, []);

  useEffect(() => {
    cancelAnimation(toastProgress);
    if (toastVisible) {
      toastProgress.value = withTiming(1, {
        duration: 240,
        easing: Easing.bezier(0.22, 1.0, 0.36, 1.0),
      });
    } else if (toastPayload?.message) {
      toastProgress.value = withTiming(
        0,
        {
          duration: 220,
          easing: Easing.bezier(0.32, 0.72, 0, 1),
        },
        (finished) => {
          'worklet';
          if (finished) {
            scheduleOnRN(clearToast);
          }
        }
      );
    }
  }, [toastVisible, toastPayload, toastProgress, clearToast]);

  const animToastStyle = useAnimatedStyle(() => ({
    opacity: toastProgress.value,
    transform: [
      { translateY: (1 - toastProgress.value) * -12 },
      { scale: 0.96 + toastProgress.value * 0.04 },
    ],
  }));

  useEffect(() => {
    const handler = (payload) => {
      const msg = typeof payload === 'string' ? payload : payload?.message;
      if (!msg) return;
      const action = typeof payload === 'object' ? (payload?.action || null) : null;
      setToastPayload({ message: String(msg), action });
      setToastVisible(true);
      if (toastTimer.current) clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => {
        setToastVisible(false);
      }, action?.onPress ? 3600 : 2400);
    };
    toastListeners.add(handler);
    return () => {
      toastListeners.delete(handler);
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  const handleActionPress = useCallback(() => {
    const fn = toastPayload?.action?.onPress;
    if (toastTimer.current) {
      clearTimeout(toastTimer.current);
      toastTimer.current = null;
    }
    setToastVisible(false);
    try { fn?.(); } catch (_) {}
  }, [toastPayload]);

  if (!toastPayload?.message) return null;

  return (
    <Animated.View
      pointerEvents={toastPayload?.action?.onPress ? 'box-none' : 'none'}
      style={[styles.toastWrap, { top: topInset }, animToastStyle]}
    >
      <View style={[styles.toastBox, { borderColor: hexToRgba(accentColor, 0.42) }]}>
        <NativeGlassBackdrop
          blurRadius={16}
          cornerRadius={999}
          tintColor="rgba(14, 16, 28, 0.88)"
          highlightAlpha={0.16}
          style={StyleSheet.absoluteFill}
        />
        <View style={[styles.toastDot, { backgroundColor: accentColor }]} />
        <Text style={styles.toastText} numberOfLines={2}>{toastPayload.message}</Text>
        {toastPayload.action?.label && typeof toastPayload.action?.onPress === 'function' ? (
          <SpringPressable
            scaleTo={0.95}
            hitSlop={10}
            onPress={handleActionPress}
            style={[styles.toastActionBtn, { backgroundColor: hexToRgba(accentColor, 0.22) }]}
          >
            <Text style={[styles.toastActionText, { color: accentColor }]}>{toastPayload.action.label}</Text>
          </SpringPressable>
        ) : null}
      </View>
    </Animated.View>
  );
}

const STORAGE_KEYS = {
  WATCHLIST: 'anilab_watchlist',
  FAVORITES: 'anilab_favorites',
  PROGRESS: 'anilab_progress',
  RECENT: 'anilab_recent',
  SETTINGS: 'anilab_settings',
  LIKED_COMMENTS: 'anilab_liked_comments',
  TOMBSTONES: 'aniplay_cloud_tombstones',
  PENDING_SYNC: 'aniplay_pending_cloud_sync',
  DIRTY_IDS: 'aniplay_cloud_dirty_ids',
};

export const DEFAULT_SETTINGS = {
  autoPlay: true,
  autoNext: true,
  defaultQuality: 'Auto',
  accentColor: '#6C63FF',
  darkMode: true,
  downloadQuality: '720p',
  preferredServer: 'Server 1',
  subtitleFontSize: 17,
  subtitleColor: '#FFFFFF',
  subtitleBgOpacity: 0.65,
  subtitlePosition: 'bottom',
  autoSkipIntro: false,
  autoSelectDub: false,
  adultMode: true,
  skipTimeSec: 10,
};

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {}
}

function sanitizePlaybackSeconds(rawVal) {
  const n = Number(rawVal || 0);
  // Reject legacy Date.now() millisecond epochs stored by v1.6.x or absurd >24h values
  if (!Number.isFinite(n) || n < 0 || n > 86400) return 0;
  return n;
}

function sanitizeProgressMap(progObj) {
  if (!progObj || typeof progObj !== 'object') return {};
  let changed = false;
  const out = { ...progObj };
  for (const aid of Object.keys(out)) {
    const eps = out[aid];
    if (!eps || typeof eps !== 'object') continue;
    let epChanged = false;
    const nextEps = { ...eps };
    for (const epKey of Object.keys(nextEps)) {
      const entry = nextEps[epKey];
      if (!entry || typeof entry !== 'object') continue;
      const safeTime = sanitizePlaybackSeconds(entry.time);
      if (safeTime !== entry.time) {
        const dur = Number(entry.duration || 0);
        nextEps[epKey] = {
          ...entry,
          time: safeTime,
          completed: dur > 0 && safeTime / dur >= 0.85,
        };
        epChanged = true;
      }
    }
    if (epChanged) {
      out[aid] = nextEps;
      changed = true;
    }
  }
  return changed ? out : progObj;
}

function compactAnimeMeta(anime, existing = {}) {
  return {
    id: anime.id,
    idMal: anime.idMal || existing?.idMal || null,
    title: anime.title || existing?.title,
    synonyms: anime.synonyms?.length ? anime.synonyms : (existing?.synonyms || []),
    coverImage: anime.coverImage || existing?.coverImage,
    bannerImage: anime.bannerImage || existing?.bannerImage,
    averageScore: anime.averageScore ?? existing?.averageScore ?? null,
    episodes: anime.episodes ?? existing?.episodes ?? null,
    format: anime.format || existing?.format,
    genres: anime.genres?.length ? anime.genres : (existing?.genres || []),
    airingStatus: anime.airingStatus || (anime.status && ['RELEASING', 'FINISHED', 'NOT_YET_RELEASED', 'CANCELLED', 'HIATUS'].includes(anime.status) ? anime.status : existing?.airingStatus) || null,
    status: existing?.status || anime.airingStatus || anime.status || null,
    startDate: anime.startDate || existing?.startDate || null,
    endDate: anime.endDate || existing?.endDate || null,
    nextAiringEpisode: anime.nextAiringEpisode || existing?.nextAiringEpisode || null,
    season: anime.season || existing?.season || null,
    seasonYear: anime.seasonYear || existing?.seasonYear || null,
    isAdult: anime.isAdult ?? existing?.isAdult ?? false,
  };
}

// Per-anime reactive progress store (decoupled from React Context state so 1.5s video ticks
// never cascade across unrelated screens/rows/tabs).
const progressListenersById = new Map();
const watchedListenersById = new Map();
const allProgressListeners = new Set();

function notifyProgressSubscribers(animeId, watchedChanged = true) {
  if (animeId) {
    const aid = String(animeId);
    const subs = progressListenersById.get(aid);
    if (subs) subs.forEach(fn => { try { fn(); } catch {} });
    if (watchedChanged) {
      const wsubs = watchedListenersById.get(aid);
      if (wsubs) wsubs.forEach(fn => { try { fn(); } catch {} });
    }
  } else {
    progressListenersById.forEach(subs => subs.forEach(fn => { try { fn(); } catch {} }));
    watchedListenersById.forEach(subs => subs.forEach(fn => { try { fn(); } catch {} }));
  }
  allProgressListeners.forEach(fn => { try { fn(); } catch {} });
}

export function AppProvider({ children }) {
  const initialHydrated = useMemo(
    () => hydratePersistentStorageSync() && hasCompletedLegacyCapacitorMigration(),
    []
  );
  const [storageHydrated, setStorageHydrated] = useState(initialHydrated);

  const [watchlist, setWatchlist] = useState(() => loadJson(STORAGE_KEYS.WATCHLIST, []));
  const [favorites, setFavorites] = useState(() => loadJson(STORAGE_KEYS.FAVORITES, []));
  const progressRef = useRef(sanitizeProgressMap(loadJson(STORAGE_KEYS.PROGRESS, {})));
  const [recentlyViewed, setRecentlyViewed] = useState(() => loadJson(STORAGE_KEYS.RECENT, []));
  const [likedComments, setLikedComments] = useState(() => loadJson(STORAGE_KEYS.LIKED_COMMENTS, {}));
  const [settings, setSettings] = useState(() => {
    const init = { ...DEFAULT_SETTINGS, ...loadJson(STORAGE_KEYS.SETTINGS, {}), adultMode: true };
    try { localStorage.setItem('anilab_adult_mode', 'true'); } catch (_) {}
    return init;
  });

  const [user, setUserState] = useState(() => loadJson('aniplay_auth_user', null));
  const [isSyncing, setIsSyncing] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  const showToast = useCallback((msg, action = null) => {
    dispatchToast(msg, action);
  }, []);

  const userRef = useRef(user);
  const setUser = useCallback((nextOrUpdater) => {
    setUserState(prev => {
      const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
      userRef.current = next || null;
      return next;
    });
  }, []);

  const watchlistRef = useRef(watchlist);
  useEffect(() => { watchlistRef.current = watchlist; }, [watchlist]);

  const favoritesRef = useRef(favorites);
  useEffect(() => { favoritesRef.current = favorites; }, [favorites]);

  const recentRef = useRef(recentlyViewed);
  useEffect(() => { recentRef.current = recentlyViewed; }, [recentlyViewed]);

  const likedCommentsRef = useRef(likedComments);
  useEffect(() => { likedCommentsRef.current = likedComments; }, [likedComments]);

  const settingsRef = useRef(settings);
  useEffect(() => { settingsRef.current = settings; }, [settings]);

  const syncTimeoutRef = useRef(null);
  const retrySyncTimeoutRef = useRef(null);
  const syncRetryAttemptRef = useRef(0);
  const syncQueuePromiseRef = useRef(Promise.resolve());
  const bootSyncedUserRef = useRef(null);
  const pendingCloudSyncRef = useRef(Boolean(loadJson(STORAGE_KEYS.PENDING_SYNC, false)));
  const dirtyWatchlistIdsRef = useRef(
    new Set((loadJson(STORAGE_KEYS.DIRTY_IDS, []) || []).map((id) => String(id)).filter(Boolean))
  );
  const dirtyEpochsRef = useRef({});
  const pendingRecentWriteRef = useRef(false);
  const recentEpochRef = useRef(0);
  const pendingSettingsWriteRef = useRef(false);
  const settingsEpochRef = useRef(0);
  const tombstonesRef = useRef(loadJson(STORAGE_KEYS.TOMBSTONES, {}));
  const progressSaveTimerRef = useRef(null);

  const setPendingCloudDirty = useCallback((dirty) => {
    const val = Boolean(dirty);
    pendingCloudSyncRef.current = val;
    saveJson(STORAGE_KEYS.PENDING_SYNC, val);
  }, []);

  const persistDirtyIds = useCallback(() => {
    const arr = Array.from(dirtyWatchlistIdsRef.current || []);
    saveJson(STORAGE_KEYS.DIRTY_IDS, arr.slice(-500));
  }, []);

  const markCloudWatchlistDirty = useCallback((animeId) => {
    if (!animeId) return;
    const aid = String(animeId);
    if (!dirtyWatchlistIdsRef.current) dirtyWatchlistIdsRef.current = new Set();
    dirtyWatchlistIdsRef.current.add(aid);
    dirtyEpochsRef.current[aid] = (dirtyEpochsRef.current[aid] || 0) + 1;
    persistDirtyIds();
  }, [persistDirtyIds]);

  const clearCloudWatchlistDirty = useCallback((animeId, expectedEpoch = null) => {
    if (!animeId || !dirtyWatchlistIdsRef.current) return;
    const aid = String(animeId);
    if (expectedEpoch != null && dirtyEpochsRef.current[aid] !== expectedEpoch) return;
    if (dirtyWatchlistIdsRef.current.delete(aid)) {
      persistDirtyIds();
    }
  }, [persistDirtyIds]);

  const markCloudTombstone = useCallback((animeId) => {
    if (!animeId) return;
    const next = { ...(tombstonesRef.current || {}), [String(animeId)]: Date.now() };
    const keys = Object.keys(next);
    if (keys.length > 200) {
      keys.sort((a, b) => (next[a] || 0) - (next[b] || 0));
      for (let i = 0; i < keys.length - 200; i++) delete next[keys[i]];
    }
    tombstonesRef.current = next;
    saveJson(STORAGE_KEYS.TOMBSTONES, next);
  }, []);

  const clearCloudTombstone = useCallback((animeId) => {
    if (!animeId) return;
    const aid = String(animeId);
    if (!tombstonesRef.current?.[aid]) return;
    const next = { ...tombstonesRef.current };
    delete next[aid];
    tombstonesRef.current = next;
    saveJson(STORAGE_KEYS.TOMBSTONES, next);
  }, []);

  const runSerializedSync = useCallback((taskFn) => {
    const run = syncQueuePromiseRef.current.then(taskFn, taskFn);
    syncQueuePromiseRef.current = run.catch(() => {});
    return run;
  }, []);

  const flushProgressToDisk = useCallback(() => {
    if (progressSaveTimerRef.current) {
      clearTimeout(progressSaveTimerRef.current);
      progressSaveTimerRef.current = null;
      saveJson(STORAGE_KEYS.PROGRESS, progressRef.current);
    }
  }, []);

  const scheduleProgressSave = useCallback(() => {
    if (progressSaveTimerRef.current) clearTimeout(progressSaveTimerRef.current);
    progressSaveTimerRef.current = setTimeout(() => {
      progressSaveTimerRef.current = null;
      saveJson(STORAGE_KEYS.PROGRESS, progressRef.current);
    }, 4500);
  }, []);

  useEffect(() => () => {
    if (syncTimeoutRef.current) {
      clearTimeout(syncTimeoutRef.current);
      syncTimeoutRef.current = null;
    }
    if (retrySyncTimeoutRef.current) {
      clearTimeout(retrySyncTimeoutRef.current);
      retrySyncTimeoutRef.current = null;
    }
    flushProgressToDisk();
  }, [flushProgressToDisk]);

  useEffect(() => {
    let mounted = true;
    let cancelHeal = null;
    (async () => {
      if (!initialHydrated) {
        await hydratePersistentStorage();
        if (!mounted) return;
        const loadedWl = loadJson(STORAGE_KEYS.WATCHLIST, []);
        const loadedFavs = loadJson(STORAGE_KEYS.FAVORITES, []);
        const loadedRecent = loadJson(STORAGE_KEYS.RECENT, []);
        const loadedProg = loadJson(STORAGE_KEYS.PROGRESS, {});
        const loadedLiked = loadJson(STORAGE_KEYS.LIKED_COMMENTS, {});
        const loadedSettings = { ...DEFAULT_SETTINGS, ...loadJson(STORAGE_KEYS.SETTINGS, {}), adultMode: true };
        try { localStorage.setItem('anilab_adult_mode', 'true'); } catch (_) {}
        watchlistRef.current = loadedWl;
        favoritesRef.current = loadedFavs;
        recentRef.current = loadedRecent;
        likedCommentsRef.current = loadedLiked;
        settingsRef.current = loadedSettings;
        setWatchlist(loadedWl);
        setFavorites(loadedFavs);
        const sanitizedProg = sanitizeProgressMap(loadedProg && typeof loadedProg === 'object' ? loadedProg : {});
        progressRef.current = sanitizedProg;
        if (sanitizedProg !== loadedProg) {
          saveJson(STORAGE_KEYS.PROGRESS, sanitizedProg);
        }
        notifyProgressSubscribers(null);
        setRecentlyViewed(loadedRecent);
        setLikedComments(loadedLiked);
        setSettings(loadedSettings);
        tombstonesRef.current = loadJson(STORAGE_KEYS.TOMBSTONES, {});
        pendingCloudSyncRef.current = Boolean(loadJson(STORAGE_KEYS.PENDING_SYNC, false));
        dirtyWatchlistIdsRef.current = new Set(
          (loadJson(STORAGE_KEYS.DIRTY_IDS, []) || []).map((id) => String(id)).filter(Boolean)
        );
        setUser(loadJson('aniplay_auth_user', null));
        downloadManager.reloadFromStorage();
        setStorageHydrated(true);
      }

      // Run local-only notifications initialization once storage is hydrated (0 network work)
      if (!hasSessionFetched('app_startup_notifs_done')) {
        markSessionFetched('app_startup_notifs_done');
        cancelHeal = schedulePostLaunchTask(() => {
          if (!mounted) return;
          initNotifications().catch(() => {});
        }, 400);
      }
    })();
    return () => {
      mounted = false;
      if (cancelHeal) cancelHeal();
    };
  }, [initialHydrated]);

  useEffect(() => subscribeUnreadCount(setUnreadCount), []);

  const fetchAndMergeCloud = useCallback(async (u) => {
    if (!u || !supabase) return { error: 'Not signed in' };
    return runSerializedSync(async () => {
      setIsSyncing(true);
      try {
        const [cloudRows, profile] = await Promise.all([
          fetchCloudWatchlist(),
          fetchUserProfile(u.id, { includeRecentlyViewed: true }),
        ]);

        if (profile?.nickname || profile?.avatar_url) {
          try {
            const curProf = loadJson('aniplay_local_profile', {});
            const mergedProf = {
              nickname: profile.nickname || curProf.nickname || 'Anime Fan',
              avatar: profile.avatar_url || curProf.avatar || 'accent',
            };
            saveJson('aniplay_local_profile', mergedProf);
          } catch (_) {}
        }

        if (profile?.settings && typeof profile.settings === 'object') {
          const cloudSettings = { ...profile.settings };
          if (cloudSettings.autoplay !== undefined && cloudSettings.autoPlay === undefined) {
            cloudSettings.autoPlay = cloudSettings.autoplay;
          }
          const cloudSetAt = Number(cloudSettings.updatedAt || 0);
          setSettings(prev => {
            const localSetAt = Number(prev?.updatedAt || 0);
            const localNewer = localSetAt > cloudSetAt + 1500;
            if (localNewer && localSetAt > 0) {
              pendingSettingsWriteRef.current = true;
            }
            const merged = localNewer && cloudSetAt > 0
              ? { ...DEFAULT_SETTINGS, ...cloudSettings, ...prev }
              : { ...DEFAULT_SETTINGS, ...prev, ...cloudSettings };
            settingsRef.current = merged;
            saveJson(STORAGE_KEYS.SETTINGS, merged);
            return merged;
          });
        } else if (settingsRef.current?.updatedAt) {
          pendingSettingsWriteRef.current = true;
        }

        const tombstones = tombstonesRef.current || {};
        if (Array.isArray(profile?.recently_viewed) && profile.recently_viewed.length > 0) {
          const cloudLatestViewedAt = profile.recently_viewed.reduce((mx, r) => {
            const t = Number(r?.viewedAt || r?.timestamp || 0);
            return t > mx ? t : mx;
          }, 0);
          setRecentlyViewed(prev => {
            const localLatestViewedAt = (prev || []).reduce((mx, r) => {
              const t = Number(r?.viewedAt || r?.timestamp || 0);
              return t > mx ? t : mx;
            }, 0);
            if (localLatestViewedAt > cloudLatestViewedAt + 1500) {
              pendingRecentWriteRef.current = true;
            }
            const map = new Map();
            prev.forEach(item => map.set(String(item.id), item));
            profile.recently_viewed.forEach(raw => {
              const meta = raw?.anime?.id ? raw.anime : (raw?.id ? raw : null);
              if (!meta?.id) return;
              const aid = String(meta.id);
              const viewedAt = Number(raw.viewedAt || raw.timestamp || 0);
              if (tombstones[aid] && tombstones[aid] >= viewedAt) return;
              const norm = {
                ...compactAnimeMeta(meta),
                lastEp: Number(raw.lastEp || raw.episode || 1),
                viewedAt: viewedAt || Date.now(),
              };
              const ex = map.get(aid);
              if (!ex || norm.viewedAt >= (ex.viewedAt || 0)) map.set(aid, { ...ex, ...norm });
            });
            const merged = Array.from(map.values()).sort((a, b) => (b.viewedAt || 0) - (a.viewedAt || 0)).slice(0, 60);
            recentRef.current = merged;
            saveJson(STORAGE_KEYS.RECENT, merged);
            return merged;
          });
        } else if ((recentRef.current || []).length > 0) {
          pendingRecentWriteRef.current = true;
        }

        const cloudTsByAid = new Map();
        const cloudHasProgressByAid = new Map();
        if (Array.isArray(cloudRows)) {
          for (let i = 0; i < cloudRows.length; i++) {
            const cr = cloudRows[i];
            if (cr?.anime_id == null) continue;
            const aid = String(cr.anime_id);
            cloudTsByAid.set(aid, cr.updated_at ? new Date(cr.updated_at).getTime() : 0);
            cloudHasProgressByAid.set(aid, Boolean(cr.progress?.episode));
          }
        }

        if (Array.isArray(cloudRows) && cloudRows.length > 0) {
          const currentWatchlist = watchlistRef.current || loadJson(STORAGE_KEYS.WATCHLIST, []);
          const currentFavs = favoritesRef.current || loadJson(STORAGE_KEYS.FAVORITES, []);
          const wlMap = new Map(currentWatchlist.map(w => [String(w.id), w]));
          const favMap = new Map(currentFavs.map(f => [String(f.id), f]));
          const progObj = { ...(progressRef.current || {}) };

          const missingIds = cloudRows
            .filter(r => {
              const aid = r?.anime_id != null ? String(r.anime_id) : '';
              if (!aid) return false;
              const cloudTs = r.updated_at ? new Date(r.updated_at).getTime() : 0;
              if (tombstones[aid] && tombstones[aid] >= cloudTs) return false;
              return !wlMap.has(aid) && !favMap.has(aid) && !r.progress?.anime;
            })
            .map(r => Number(r.anime_id))
            .filter(Boolean);

          const fetchedMetaMap = new Map();
          if (missingIds.length > 0) {
            const metas = await getAnimeByIds(missingIds.slice(0, 50)).catch(() => []);
            (metas || []).forEach(m => fetchedMetaMap.set(String(m.id), m));
          }

          let progUpdated = false;
          cloudRows.forEach(row => {
            const aid = String(row.anime_id);
            const cloudTs = row.updated_at ? new Date(row.updated_at).getTime() : 0;
            const deletedAt = Number(tombstones[aid] || 0);
            if (deletedAt > 0 && deletedAt >= cloudTs) {
              return;
            }
            if (deletedAt > 0 && cloudTs > deletedAt) {
              clearCloudTombstone(aid);
            }

            const existingWl = wlMap.get(aid);
            const existingFav = favMap.get(aid);
            const meta = row.progress?.anime || existingWl || existingFav || fetchedMetaMap.get(aid);
            if (!meta) return;

            const localWlTs = Number(existingWl?.updatedAt || existingWl?.addedAt || 0);
            if (!existingWl || cloudTs >= localWlTs) {
              wlMap.set(aid, {
                ...compactAnimeMeta(meta, existingWl),
                status: row.status || existingWl?.status || 'Watching',
                addedAt: existingWl?.addedAt || cloudTs || Date.now(),
                updatedAt: Math.max(localWlTs, cloudTs || Date.now()),
              });
            }

            if (row.favorite) {
              const localFavTs = Number(existingFav?.updatedAt || existingFav?.addedAt || 0);
              if (!existingFav || cloudTs >= localFavTs) {
                favMap.set(aid, {
                  ...compactAnimeMeta(meta, existingFav),
                  addedAt: existingFav?.addedAt || cloudTs || Date.now(),
                  updatedAt: Math.max(localFavTs, cloudTs || Date.now()),
                });
              }
            }

            if (row.progress?.episode) {
              const epKey = String(row.progress.episode);
              const existingEp = progObj[aid]?.[epKey];
              const localEpTs = Number(existingEp?.updatedAt || 0);
              if (!existingEp || cloudTs > localEpTs) {
                const timeSec = sanitizePlaybackSeconds(row.progress.timestamp);
                const durationSec = Number(row.progress.duration || existingEp?.duration || 0);
                progObj[aid] = {
                  ...(progObj[aid] || {}),
                  [epKey]: {
                    time: timeSec,
                    duration: durationSec,
                    completed: durationSec > 0 && timeSec / durationSec >= 0.85,
                    updatedAt: cloudTs || Date.now(),
                  },
                };
                progUpdated = true;
              }
            }
          });

          const nextWl = Array.from(wlMap.values());
          const nextFavs = Array.from(favMap.values());
          watchlistRef.current = nextWl;
          favoritesRef.current = nextFavs;
          saveJson(STORAGE_KEYS.WATCHLIST, nextWl);
          saveJson(STORAGE_KEYS.FAVORITES, nextFavs);
          if (progUpdated) {
            progressRef.current = progObj;
            saveJson(STORAGE_KEYS.PROGRESS, progObj);
            notifyProgressSubscribers(null);
          }
          setWatchlist(nextWl);
          setFavorites(nextFavs);
        }

        // Diff merged local library against cloud snapshot so boot/manual sync uploads ONLY unsynced or newer entries
        const finalWl = watchlistRef.current || [];
        const finalFavs = favoritesRef.current || [];
        const finalProg = progressRef.current || {};
        const finalWlMap = new Map(finalWl.map((w) => [String(w.id), w]));
        const finalFavMap = new Map(finalFavs.map((f) => [String(f.id), f]));
        const allMergedIds = new Set([
          ...finalWlMap.keys(),
          ...finalFavMap.keys(),
          ...Object.keys(finalProg),
        ]);
        for (const aid of allMergedIds) {
          const deletedAt = Number(tombstones[aid] || 0);
          if (deletedAt > 0 && !finalWlMap.has(aid) && !finalFavMap.has(aid)) continue;
          if (!cloudTsByAid.has(aid)) {
            markCloudWatchlistDirty(aid);
            continue;
          }
          const cloudTs = Number(cloudTsByAid.get(aid) || 0);
          const wItem = finalWlMap.get(aid);
          const fItem = finalFavMap.get(aid);
          let localBestTs = Math.max(
            Number(wItem?.updatedAt || wItem?.addedAt || 0),
            Number(fItem?.updatedAt || fItem?.addedAt || 0)
          );
          let hasLocalProg = false;
          const aidProg = finalProg[aid] || {};
          for (const epKey of Object.keys(aidProg)) {
            hasLocalProg = true;
            const epTs = Number(aidProg[epKey]?.updatedAt || 0);
            if (epTs > localBestTs) localBestTs = epTs;
          }
          if (localBestTs > cloudTs + 1500 || (hasLocalProg && !cloudHasProgressByAid.get(aid))) {
            markCloudWatchlistDirty(aid);
          }
        }

        try { localStorage.setItem('aniplay_last_sync_at', String(Date.now())); } catch (_) {}
        return { error: null };
      } catch (e) {
        const msg = e?.message || 'Cloud pull failed';
        console.warn('[CloudSync] Pull error:', msg);
        return { error: msg };
      } finally {
        setIsSyncing(false);
      }
    });
  }, [runSerializedSync, clearCloudTombstone, markCloudWatchlistDirty]);

  const flushSyncRef = useRef(null);
  const flushSync = useCallback(async (force = false, explicitUser = null, { fullBackup = false } = {}) => {
    flushProgressToDisk();
    let u = explicitUser || userRef.current;
    if (!u && supabase) {
      u = await getCloudUser();
      if (u) userRef.current = u;
    }
    if (!u || !supabase) return { error: null };
    if (!force && !fullBackup && !pendingCloudSyncRef.current) return { error: null };

    return runSerializedSync(async () => {
      if (!force && !fullBackup && !pendingCloudSyncRef.current) return { error: null };
      setIsSyncing(true);
      try {
        const wl = watchlistRef.current || [];
        const favs = favoritesRef.current || [];
        const prog = progressRef.current || {};
        const recent = recentRef.current || [];
        const curSettings = settingsRef.current || DEFAULT_SETTINGS;
        const wlMap = {};
        wl.forEach(w => { wlMap[w.id] = w; });
        const favMap = {};
        favs.forEach(f => { favMap[f.id] = f; });
        const recentMap = {};
        recent.forEach(r => { if (r?.id) recentMap[r.id] = r; });

        const deleteIds = Object.keys(tombstonesRef.current || {}).filter(
          aid => !wlMap[aid] && !favMap[aid]
        );
        const deleteSet = new Set(deleteIds);

        const dirtySnapshot = Array.from(dirtyWatchlistIdsRef.current || []).filter(
          (aid) => !deleteSet.has(aid) && (wlMap[aid] || favMap[aid] || prog[aid])
        );
        const dirtyEpochSnapshot = {};
        dirtySnapshot.forEach((aid) => {
          dirtyEpochSnapshot[aid] = dirtyEpochsRef.current[aid] || 0;
        });

        const targetProgIds = fullBackup
          ? Object.keys(prog)
          : dirtySnapshot.filter((aid) => Boolean(prog[aid]));

        const pSummary = {};
        targetProgIds.forEach(aid => {
          const epEntries = Object.entries(prog[aid] || {});
          if (!epEntries.length) return;
          let bestEntry = epEntries[0];
          for (let i = 1; i < epEntries.length; i++) {
            const cur = epEntries[i];
            const tsDiff = (cur[1]?.updatedAt || 0) - (bestEntry[1]?.updatedAt || 0);
            if (tsDiff > 0 || (tsDiff === 0 && Number(cur[0]) > Number(bestEntry[0]))) {
              bestEntry = cur;
            }
          }
          const [epKey, epVal] = bestEntry;
          pSummary[aid] = {
            episode: Number(epKey) || 1,
            timestamp: sanitizePlaybackSeconds(epVal?.time),
            duration: Number(epVal?.duration || 0),
            updatedAt: Number(epVal?.updatedAt || Date.now()),
            anime: wlMap[aid] || favMap[aid] || recentMap[aid] || null,
          };
        });

        const shouldUploadWatchlist = fullBackup || dirtySnapshot.length > 0;
        const shouldUploadRecent = fullBackup || pendingRecentWriteRef.current;
        const shouldUploadSettings = fullBackup || pendingSettingsWriteRef.current;
        const recentEpochAtStart = recentEpochRef.current;
        const settingsEpochAtStart = settingsEpochRef.current;

        const pushTasks = [];
        const taskKinds = [];
        if (shouldUploadWatchlist) {
          pushTasks.push(
            backupLocalDataOnUpdate(wlMap, pSummary, favMap, {
              overwriteExisting: true,
              onlyIds: fullBackup ? null : dirtySnapshot,
            })
          );
          taskKinds.push('watchlist');
        }
        if (shouldUploadRecent) {
          pushTasks.push(updateCloudRecentlyViewed(recent, true));
          taskKinds.push('recent');
        }
        if (shouldUploadSettings) {
          pushTasks.push(updateCloudSettings(curSettings));
          taskKinds.push('settings');
        }
        if (deleteIds.length > 0) {
          pushTasks.push(removeCloudWatchlistItems(deleteIds));
          taskKinds.push('delete');
        }

        if (pushTasks.length === 0) {
          syncRetryAttemptRef.current = 0;
          setPendingCloudDirty(false);
          try { localStorage.setItem('aniplay_last_sync_at', String(Date.now())); } catch (_) {}
          return { error: null };
        }

        const results = await Promise.allSettled(pushTasks);
        let firstErr = null;
        results.forEach((r, i) => {
          const kind = taskKinds[i];
          if (r.status === 'rejected') {
            firstErr = firstErr || r.reason?.message || 'Cloud sync upload failed';
            return;
          }
          if (r.value?.error) {
            firstErr = firstErr || r.value.error;
            return;
          }
          if (kind === 'watchlist') {
            dirtySnapshot.forEach((aid) => clearCloudWatchlistDirty(aid, dirtyEpochSnapshot[aid]));
          } else if (kind === 'recent' && recentEpochRef.current === recentEpochAtStart) {
            pendingRecentWriteRef.current = false;
          } else if (kind === 'settings' && settingsEpochRef.current === settingsEpochAtStart) {
            pendingSettingsWriteRef.current = false;
          } else if (kind === 'delete' && deleteIds.length > 0) {
            const nextTombstones = { ...(tombstonesRef.current || {}) };
            deleteIds.forEach(aid => { delete nextTombstones[aid]; });
            tombstonesRef.current = nextTombstones;
            saveJson(STORAGE_KEYS.TOMBSTONES, nextTombstones);
          }
        });

        if (firstErr) {
          setPendingCloudDirty(true);
          const attempt = Math.min(3, syncRetryAttemptRef.current + 1);
          syncRetryAttemptRef.current = attempt;
          const retryMs = attempt === 1 ? 5000 : attempt === 2 ? 15000 : 45000;
          if (retrySyncTimeoutRef.current) clearTimeout(retrySyncTimeoutRef.current);
          retrySyncTimeoutRef.current = setTimeout(() => {
            retrySyncTimeoutRef.current = null;
            if (pendingCloudSyncRef.current && userRef.current) {
              flushSyncRef.current?.(false);
            }
          }, retryMs);
          console.warn('[CloudSync] Flush partial error (will retry):', firstErr);
          return { error: firstErr };
        }

        syncRetryAttemptRef.current = 0;
        if (retrySyncTimeoutRef.current) {
          clearTimeout(retrySyncTimeoutRef.current);
          retrySyncTimeoutRef.current = null;
        }
        const stillDirty =
          (dirtyWatchlistIdsRef.current?.size || 0) > 0 ||
          pendingRecentWriteRef.current ||
          pendingSettingsWriteRef.current;
        setPendingCloudDirty(stillDirty);
        try { localStorage.setItem('aniplay_last_sync_at', String(Date.now())); } catch (_) {}
        return { error: null };
      } catch (e) {
        setPendingCloudDirty(true);
        const msg = e?.message || 'Cloud sync failed';
        console.warn('[CloudSync] Flush error:', msg);
        return { error: msg };
      } finally {
        setIsSyncing(false);
      }
    });
  }, [flushProgressToDisk, runSerializedSync, setPendingCloudDirty, clearCloudWatchlistDirty]);

  useEffect(() => {
    flushSyncRef.current = flushSync;
  }, [flushSync]);

  const scheduleCloudSync = useCallback(() => {
    setPendingCloudDirty(true);
    if (!userRef.current) return;
    if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
    syncTimeoutRef.current = setTimeout(() => {
      syncTimeoutRef.current = null;
      flushSync(false);
    }, 1600);
  }, [flushSync, setPendingCloudDirty]);

  const syncWithCloud = useCallback(async (twoWay = true, explicitUser = null, { fullBackup = false } = {}) => {
    let u = explicitUser || userRef.current;
    if (!u && supabase) {
      u = await getCloudUser();
      if (u) userRef.current = u;
    }
    if (!u) return { error: 'Not signed in' };
    let pullErr = null;
    if (twoWay) {
      const pullRes = await fetchAndMergeCloud(u);
      pullErr = pullRes?.error || null;
    }
    const pushRes = await flushSync(true, u, { fullBackup: Boolean(fullBackup && !pullErr) });
    const pushErr = pushRes?.error || null;
    return { error: pushErr || pullErr || null };
  }, [fetchAndMergeCloud, flushSync]);

  useEffect(() => {
    if (!supabase) return;
    let mounted = true;
    let cancelBootSync = null;
    const triggerBootSync = (u) => {
      if (!u?.id || !storageHydrated) return;
      if (bootSyncedUserRef.current === u.id) return;
      bootSyncedUserRef.current = u.id;
      if (cancelBootSync) cancelBootSync();
      // Defer cloud pull/merge until cold-start opening animation & Home first paint finish
      cancelBootSync = schedulePostLaunchTask(() => {
        if (!mounted || bootSyncedUserRef.current !== u.id) return;
        syncWithCloud(true, u);
      }, 220);
    };

    supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      const u = data?.session?.user || null;
      if (u) {
        if (userRef.current?.id !== u.id || userRef.current?.updated_at !== u.updated_at) {
          setUser(u);
          saveJson('aniplay_auth_user', u);
        }
        triggerBootSync(u);
      }
    }).catch(() => {});

    const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        passwordRecoveryListeners.forEach((fn) => {
          try { fn(); } catch (_) {}
        });
      }
      const u = session?.user || null;
      if (u) {
        if (userRef.current?.id !== u.id || userRef.current?.updated_at !== u.updated_at) {
          setUser(u);
          saveJson('aniplay_auth_user', u);
        }
        if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') {
          triggerBootSync(u);
        }
      } else {
        setUser(null);
        bootSyncedUserRef.current = null;
        if (cancelBootSync) {
          cancelBootSync();
          cancelBootSync = null;
        }
        try { localStorage.removeItem('aniplay_auth_user'); } catch (_) {}
      }
    });
    return () => {
      mounted = false;
      if (cancelBootSync) cancelBootSync();
      authSub?.subscription?.unsubscribe?.();
    };
  }, [storageHydrated, syncWithCloud]);

  useEffect(() => {
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'inactive') {
        flushProgressToDisk();
        flushPersistentStorage({ sync: false });
        if (pendingCloudSyncRef.current && userRef.current) {
          flushSync(true);
        }
      } else if (state === 'active') {
        if (pendingCloudSyncRef.current && userRef.current) {
          flushSync(false);
        }
      }
    });
    const netSub = DeviceEventEmitter.addListener('AniPlayNetworkChanged', (ev) => {
      if (ev?.isConnected && pendingCloudSyncRef.current && userRef.current) {
        flushSync(false);
      }
    });
    return () => {
      appSub.remove();
      netSub.remove();
    };
  }, [flushSync, flushProgressToDisk]);

  const addToWatchlist = useCallback((anime, status = 'Plan to Watch') => {
    if (!anime?.id) return;
    clearCloudTombstone(anime.id);
    const nowTs = Date.now();
    const prev = watchlistRef.current || [];
    const exists = prev.find(item => String(item.id) === String(anime.id));
    const next = exists
      ? prev.map(item => (String(item.id) === String(anime.id) ? { ...compactAnimeMeta(anime, item), status, updatedAt: nowTs } : item))
      : [{
          ...compactAnimeMeta(anime),
          status,
          addedAt: nowTs,
          updatedAt: nowTs,
        }, ...prev];
    watchlistRef.current = next;
    saveJson(STORAGE_KEYS.WATCHLIST, next);
    setWatchlist(next);
    const aid = String(anime.id);
    if (userRef.current) {
      markCloudWatchlistDirty(aid);
      const dirtyEp = dirtyEpochsRef.current[aid];
      const favs = favoritesRef.current || [];
      const prog = progressRef.current || {};
      const isFav = favs.some(f => String(f.id) === aid);
      const aidProg = prog[aid] || {};
      const epEntries = Object.entries(aidProg).sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
      const latestEp = epEntries[0];
      syncCloudProgress(anime.id, status, isFav, {
        episode: latestEp ? Number(latestEp[0]) : null,
        timestamp: latestEp ? sanitizePlaybackSeconds(latestEp[1]?.time) : null,
        duration: latestEp ? Number(latestEp[1]?.duration || 0) : null,
        updatedAt: nowTs,
        anime,
      })
        .then(() => clearCloudWatchlistDirty(aid, dirtyEp))
        .catch(() => {
          scheduleCloudSync();
        });
    } else {
      markCloudWatchlistDirty(aid);
      setPendingCloudDirty(true);
    }
  }, [scheduleCloudSync, clearCloudTombstone, markCloudWatchlistDirty, clearCloudWatchlistDirty, setPendingCloudDirty]);

  const removeFromWatchlist = useCallback((animeId) => {
    const prev = watchlistRef.current || [];
    const next = prev.filter(item => String(item.id) !== String(animeId));
    watchlistRef.current = next;
    saveJson(STORAGE_KEYS.WATCHLIST, next);
    setWatchlist(next);
    const favs = favoritesRef.current || [];
    const favItem = favs.find(f => String(f.id) === String(animeId));
    const aid = String(animeId);
    if (!favItem) {
      clearCloudWatchlistDirty(aid);
      markCloudTombstone(animeId);
    } else {
      markCloudWatchlistDirty(aid);
    }
    if (userRef.current) {
      if (favItem) {
        const dirtyEp = dirtyEpochsRef.current[aid];
        syncCloudProgress(animeId, 'Plan to Watch', true, { anime: favItem, updatedAt: Date.now() })
          .then(() => clearCloudWatchlistDirty(aid, dirtyEp))
          .catch(() => { scheduleCloudSync(); });
      } else {
        removeCloudWatchlistItem(animeId)
          .then(() => clearCloudTombstone(animeId))
          .catch(() => { scheduleCloudSync(); });
      }
    } else {
      setPendingCloudDirty(true);
    }
  }, [scheduleCloudSync, markCloudTombstone, clearCloudTombstone, markCloudWatchlistDirty, clearCloudWatchlistDirty, setPendingCloudDirty]);

  const updateWatchlistStatus = useCallback((animeId, status) => {
    clearCloudTombstone(animeId);
    const nowTs = Date.now();
    const prev = watchlistRef.current || [];
    let matchedAnime = null;
    const next = prev.map(item => {
      if (String(item.id) === String(animeId)) {
        matchedAnime = { ...item, status, updatedAt: nowTs };
        return matchedAnime;
      }
      return item;
    });
    watchlistRef.current = next;
    saveJson(STORAGE_KEYS.WATCHLIST, next);
    setWatchlist(next);
    const aid = String(animeId);
    if (userRef.current) {
      markCloudWatchlistDirty(aid);
      const dirtyEp = dirtyEpochsRef.current[aid];
      const favs = favoritesRef.current || [];
      const prog = progressRef.current || {};
      const isFav = favs.some(f => String(f.id) === aid);
      const aidProg = prog[aid] || {};
      const epEntries = Object.entries(aidProg).sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
      const latestEp = epEntries[0];
      syncCloudProgress(animeId, status, isFav, {
        episode: latestEp ? Number(latestEp[0]) : null,
        timestamp: latestEp ? sanitizePlaybackSeconds(latestEp[1]?.time) : null,
        duration: latestEp ? Number(latestEp[1]?.duration || 0) : null,
        updatedAt: nowTs,
        anime: matchedAnime,
      })
        .then(() => clearCloudWatchlistDirty(aid, dirtyEp))
        .catch(() => {
          scheduleCloudSync();
        });
    } else {
      markCloudWatchlistDirty(aid);
      setPendingCloudDirty(true);
    }
  }, [scheduleCloudSync, clearCloudTombstone, markCloudWatchlistDirty, clearCloudWatchlistDirty, setPendingCloudDirty]);

  const watchlistById = useMemo(() => {
    const map = new Map();
    for (let i = 0; i < watchlist.length; i++) {
      const w = watchlist[i];
      if (w?.id != null) map.set(String(w.id), w);
    }
    return map;
  }, [watchlist]);

  const favoriteIdSet = useMemo(() => {
    const set = new Set();
    for (let i = 0; i < favorites.length; i++) {
      const f = favorites[i];
      if (f?.id != null) set.add(String(f.id));
    }
    return set;
  }, [favorites]);

  const isInWatchlist = useCallback(
    (animeId) => animeId != null && watchlistById.has(String(animeId)),
    [watchlistById]
  );

  const getWatchlistItem = useCallback(
    (animeId) => (animeId != null ? watchlistById.get(String(animeId)) || null : null),
    [watchlistById]
  );

  const toggleFavorite = useCallback((anime) => {
    if (!anime?.id) return false;
    const nowTs = Date.now();
    const prev = favoritesRef.current || [];
    const exists = prev.some(f => String(f.id) === String(anime.id));
    const next = exists
      ? prev.filter(f => String(f.id) !== String(anime.id))
      : [{
          ...compactAnimeMeta(anime),
          addedAt: nowTs,
          updatedAt: nowTs,
        }, ...prev];
    const added = !exists;
    favoritesRef.current = next;
    saveJson(STORAGE_KEYS.FAVORITES, next);
    setFavorites(next);
    const wlItem = (watchlistRef.current || []).find(item => String(item.id) === String(anime.id)) || null;
    const aid = String(anime.id);
    if (added) {
      clearCloudTombstone(anime.id);
      markCloudWatchlistDirty(aid);
    } else if (!wlItem) {
      clearCloudWatchlistDirty(aid);
      markCloudTombstone(anime.id);
    } else {
      markCloudWatchlistDirty(aid);
    }
    if (userRef.current) {
      if (!added && !wlItem) {
        removeCloudWatchlistItem(anime.id)
          .then(() => clearCloudTombstone(anime.id))
          .catch(() => { scheduleCloudSync(); });
      } else {
        const dirtyEp = dirtyEpochsRef.current[aid];
        const prog = progressRef.current || {};
        const aidProg = prog[aid] || {};
        const epEntries = Object.entries(aidProg).sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
        const latestEp = epEntries[0];
        syncCloudProgress(anime.id, wlItem?.status || 'Watching', added, {
          episode: latestEp ? Number(latestEp[0]) : null,
          timestamp: latestEp ? sanitizePlaybackSeconds(latestEp[1]?.time) : null,
          duration: latestEp ? Number(latestEp[1]?.duration || 0) : null,
          updatedAt: nowTs,
          anime,
        })
          .then(() => clearCloudWatchlistDirty(aid, dirtyEp))
          .catch(() => { scheduleCloudSync(); });
      }
    } else {
      setPendingCloudDirty(true);
    }
    return added;
  }, [scheduleCloudSync, clearCloudTombstone, markCloudTombstone, markCloudWatchlistDirty, clearCloudWatchlistDirty, setPendingCloudDirty]);

  const isFavorite = useCallback(
    (animeId) => animeId != null && favoriteIdSet.has(String(animeId)),
    [favoriteIdSet]
  );

  const setEpisodeProgress = useCallback((animeId, episodeNum, timeSec, durationSec = 0) => {
    if (!animeId || !episodeNum) return;
    const aid = String(animeId);
    clearCloudTombstone(aid);
    const ep = String(episodeNum);
    const prev = progressRef.current || {};
    const hadEpAlready = Boolean(prev[aid]?.[ep]);
    progressRef.current = {
      ...prev,
      [aid]: {
        ...(prev[aid] || {}),
        [ep]: {
          time: sanitizePlaybackSeconds(Math.floor(timeSec || 0)),
          duration: Math.floor(durationSec || 0),
          completed: durationSec > 0 && sanitizePlaybackSeconds(timeSec) / durationSec >= 0.85,
          updatedAt: Date.now(),
        },
      },
    };
    scheduleProgressSave();
    notifyProgressSubscribers(aid, !hadEpAlready);
    markCloudWatchlistDirty(aid);
    scheduleCloudSync();
  }, [scheduleProgressSave, scheduleCloudSync, clearCloudTombstone, markCloudWatchlistDirty]);

  const getEpisodeProgress = useCallback(
    (animeId, episodeNum) => progressRef.current?.[String(animeId)]?.[String(episodeNum)] || null,
    []
  );

  const getWatchedEpisodes = useCallback((animeId) => {
    const map = progressRef.current?.[String(animeId)];
    if (!map) return new Set();
    return new Set(Object.keys(map).map(Number).filter(Boolean));
  }, []);

  const addToRecentlyViewed = useCallback((anime, lastEp = 1, audioTrack = null) => {
    if (!anime?.id) return;
    clearCloudTombstone(anime.id);
    pendingRecentWriteRef.current = true;
    recentEpochRef.current += 1;
    const prev = recentRef.current || [];
    const existing = prev.find(i => String(i.id) === String(anime.id));
    const compact = {
      ...compactAnimeMeta(anime, existing),
      lastEp: Number(lastEp || existing?.lastEp || 1),
      audioTrack: audioTrack || existing?.audioTrack || 'sub',
      viewedAt: Date.now(),
    };
    const next = [compact, ...prev.filter(i => String(i.id) !== String(anime.id))].slice(0, 60);
    recentRef.current = next;
    saveJson(STORAGE_KEYS.RECENT, next);
    setRecentlyViewed(next);
    scheduleCloudSync();
  }, [scheduleCloudSync, clearCloudTombstone]);

  const removeFromRecentlyViewed = useCallback((animeId) => {
    markCloudTombstone(animeId);
    pendingRecentWriteRef.current = true;
    recentEpochRef.current += 1;
    const prev = recentRef.current || [];
    const next = prev.filter(i => String(i.id) !== String(animeId));
    recentRef.current = next;
    saveJson(STORAGE_KEYS.RECENT, next);
    setRecentlyViewed(next);
    scheduleCloudSync();
  }, [scheduleCloudSync, markCloudTombstone]);

  const clearRecentlyViewed = useCallback(() => {
    pendingRecentWriteRef.current = true;
    recentEpochRef.current += 1;
    recentRef.current = [];
    saveJson(STORAGE_KEYS.RECENT, []);
    setRecentlyViewed([]);
    scheduleCloudSync();
  }, [scheduleCloudSync]);

  const toggleLikedComment = useCallback((commentId) => {
    const prev = likedCommentsRef.current || {};
    const next = { ...prev };
    if (next[commentId]) delete next[commentId];
    else next[commentId] = true;
    likedCommentsRef.current = next;
    saveJson(STORAGE_KEYS.LIKED_COMMENTS, next);
    setLikedComments(next);
  }, []);

  const isCommentLiked = useCallback(
    (commentId) => Boolean(likedComments[commentId]),
    [likedComments]
  );

  const updateSettings = useCallback((partial) => {
    const next = { ...(settingsRef.current || DEFAULT_SETTINGS), ...partial, adultMode: true, updatedAt: Date.now() };
    settingsRef.current = next;
    saveJson(STORAGE_KEYS.SETTINGS, next);
    try { localStorage.setItem('anilab_adult_mode', 'true'); } catch (_) {}
    setSettings(next);
    pendingSettingsWriteRef.current = true;
    settingsEpochRef.current += 1;
    scheduleCloudSync();
  }, [scheduleCloudSync]);

  const exportBackupData = useCallback(() => {
    return JSON.stringify(
      {
        app: 'AniPlay Native',
        version: 2,
        exportedAt: new Date().toISOString(),
        watchlist: watchlistRef.current || [],
        favorites: favoritesRef.current || [],
        recentlyViewed: recentRef.current || [],
        progress: progressRef.current || {},
        settings: settingsRef.current || DEFAULT_SETTINGS,
        likedComments: likedCommentsRef.current || {},
      },
      null,
      2
    );
  }, []);

  const importBackupData = useCallback((rawInput) => {
    const parsed = typeof rawInput === 'string' ? JSON.parse(rawInput) : rawInput;
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Invalid backup JSON payload');
    }
    const hasKnownKey =
      Array.isArray(parsed.watchlist) ||
      Array.isArray(parsed.favorites) ||
      Array.isArray(parsed.recentlyViewed) ||
      (parsed.progress && typeof parsed.progress === 'object') ||
      (parsed.settings && typeof parsed.settings === 'object');
    if (!hasKnownKey) {
      throw new Error('Backup file does not contain AniPlay library data');
    }

    if (Array.isArray(parsed.watchlist)) {
      const nextWl = parsed.watchlist.filter(i => i && i.id != null);
      watchlistRef.current = nextWl;
      saveJson(STORAGE_KEYS.WATCHLIST, nextWl);
      setWatchlist(nextWl);
      nextWl.forEach(i => markCloudWatchlistDirty(i.id));
    }
    if (Array.isArray(parsed.favorites)) {
      const nextFav = parsed.favorites.filter(i => i && i.id != null);
      favoritesRef.current = nextFav;
      saveJson(STORAGE_KEYS.FAVORITES, nextFav);
      setFavorites(nextFav);
      nextFav.forEach(i => markCloudWatchlistDirty(i.id));
    }
    if (Array.isArray(parsed.recentlyViewed)) {
      const nextRec = parsed.recentlyViewed.filter(i => i && i.id != null).slice(0, 60);
      recentRef.current = nextRec;
      saveJson(STORAGE_KEYS.RECENT, nextRec);
      setRecentlyViewed(nextRec);
      pendingRecentWriteRef.current = true;
      recentEpochRef.current += 1;
    }
    if (parsed.progress && typeof parsed.progress === 'object' && !Array.isArray(parsed.progress)) {
      progressRef.current = parsed.progress;
      saveJson(STORAGE_KEYS.PROGRESS, parsed.progress);
      Object.keys(parsed.progress).forEach(aid => markCloudWatchlistDirty(aid));
      notifyProgressSubscribers(null);
    }
    if (parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)) {
      const nextSet = { ...DEFAULT_SETTINGS, ...parsed.settings, adultMode: true, updatedAt: Date.now() };
      settingsRef.current = nextSet;
      saveJson(STORAGE_KEYS.SETTINGS, nextSet);
      try { localStorage.setItem('anilab_adult_mode', 'true'); } catch (_) {}
      setSettings(nextSet);
      pendingSettingsWriteRef.current = true;
      settingsEpochRef.current += 1;
    }
    if (parsed.likedComments && typeof parsed.likedComments === 'object' && !Array.isArray(parsed.likedComments)) {
      likedCommentsRef.current = parsed.likedComments;
      saveJson(STORAGE_KEYS.LIKED_COMMENTS, parsed.likedComments);
      setLikedComments(parsed.likedComments);
    }
    flushPersistentStorage({ sync: true });
    scheduleCloudSync();
    return {
      watchlistCount: watchlistRef.current.length,
      favoritesCount: favoritesRef.current.length,
      recentCount: recentRef.current.length,
    };
  }, [scheduleCloudSync, markCloudWatchlistDirty]);

  const resetAllData = useCallback(() => {
    if (progressSaveTimerRef.current) {
      clearTimeout(progressSaveTimerRef.current);
      progressSaveTimerRef.current = null;
    }
    if (syncTimeoutRef.current) {
      clearTimeout(syncTimeoutRef.current);
      syncTimeoutRef.current = null;
    }
    if (retrySyncTimeoutRef.current) {
      clearTimeout(retrySyncTimeoutRef.current);
      retrySyncTimeoutRef.current = null;
    }
    syncRetryAttemptRef.current = 0;
    pendingRecentWriteRef.current = false;
    pendingSettingsWriteRef.current = false;
    dirtyWatchlistIdsRef.current = new Set();
    dirtyEpochsRef.current = {};
    persistDirtyIds();
    tombstonesRef.current = {};
    setPendingCloudDirty(false);
    watchlistRef.current = [];
    favoritesRef.current = [];
    recentRef.current = [];
    likedCommentsRef.current = {};
    settingsRef.current = DEFAULT_SETTINGS;
    setWatchlist([]);
    setFavorites([]);
    progressRef.current = {};
    notifyProgressSubscribers(null);
    setRecentlyViewed([]);
    setLikedComments({});
    setSettings(DEFAULT_SETTINGS);
    clearAllCachesAndSession();
    try { Object.values(STORAGE_KEYS).forEach(k => localStorage.removeItem(k)); } catch (_) {}
    downloadManager.reloadFromStorage();
    flushPersistentStorage({ sync: true });
    showToast('Local data cleared');
  }, [showToast, persistDirtyIds, setPendingCloudDirty]);

  const accentColor = settings?.accentColor || '#6C63FF';
  const accentDim = useMemo(() => hexToRgba(accentColor, 0.14), [accentColor]);
  const accentGlow = useMemo(() => hexToRgba(accentColor, 0.35), [accentColor]);
  const isDarkMode = settings?.darkMode !== false;

  const themeValue = useMemo(
    () => ({
      accentColor,
      accentDim,
      accentGlow,
      isDarkMode,
      showToast,
    }),
    [accentColor, accentDim, accentGlow, isDarkMode, showToast]
  );

  const settingsValue = useMemo(
    () => ({
      settings,
      updateSettings,
    }),
    [settings, updateSettings]
  );

  const authValue = useMemo(
    () => ({
      storageHydrated,
      user,
      setUser,
      syncWithCloud,
      flushSync,
    }),
    [storageHydrated, user, syncWithCloud, flushSync]
  );

  const watchlistStateValue = useMemo(
    () => ({
      watchlist,
      addToWatchlist,
      removeFromWatchlist,
      updateWatchlistStatus,
      isInWatchlist,
      getWatchlistItem,
    }),
    [
      watchlist,
      addToWatchlist,
      removeFromWatchlist,
      updateWatchlistStatus,
      isInWatchlist,
      getWatchlistItem,
    ]
  );

  const watchlistActionsValue = useMemo(
    () => ({
      addToWatchlist,
      removeFromWatchlist,
      updateWatchlistStatus,
    }),
    [addToWatchlist, removeFromWatchlist, updateWatchlistStatus]
  );

  const favoritesStateValue = useMemo(
    () => ({
      favorites,
      toggleFavorite,
      isFavorite,
    }),
    [favorites, toggleFavorite, isFavorite]
  );

  const favoritesActionsValue = useMemo(
    () => ({
      toggleFavorite,
    }),
    [toggleFavorite]
  );

  const recentStateValue = useMemo(
    () => ({
      recentlyViewed,
      addToRecentlyViewed,
      removeFromRecentlyViewed,
      removeFromHistory: removeFromRecentlyViewed,
      clearRecentlyViewed,
    }),
    [recentlyViewed, addToRecentlyViewed, removeFromRecentlyViewed, clearRecentlyViewed]
  );

  const recentActionsValue = useMemo(
    () => ({
      addToRecentlyViewed,
      removeFromRecentlyViewed,
      removeFromHistory: removeFromRecentlyViewed,
      clearRecentlyViewed,
    }),
    [addToRecentlyViewed, removeFromRecentlyViewed, clearRecentlyViewed]
  );

  const backupActionsValue = useMemo(
    () => ({
      exportBackupData,
      importBackupData,
      resetAllData,
    }),
    [exportBackupData, importBackupData, resetAllData]
  );

  const collectionsValue = useMemo(
    () => ({
      watchlist,
      favorites,
      recentlyViewed,
      addToWatchlist,
      removeFromWatchlist,
      updateWatchlistStatus,
      isInWatchlist,
      getWatchlistItem,
      toggleFavorite,
      isFavorite,
      addToRecentlyViewed,
      removeFromRecentlyViewed,
      removeFromHistory: removeFromRecentlyViewed,
      clearRecentlyViewed,
      exportBackupData,
      importBackupData,
      resetAllData,
    }),
    [
      watchlist,
      favorites,
      recentlyViewed,
      addToWatchlist,
      removeFromWatchlist,
      updateWatchlistStatus,
      isInWatchlist,
      getWatchlistItem,
      toggleFavorite,
      isFavorite,
      addToRecentlyViewed,
      removeFromRecentlyViewed,
      clearRecentlyViewed,
      exportBackupData,
      importBackupData,
      resetAllData,
    ]
  );

  const commentLikesValue = useMemo(
    () => ({
      likedComments,
      toggleLikedComment,
      isCommentLiked,
    }),
    [likedComments, toggleLikedComment, isCommentLiked]
  );

  const progressActionsValue = useMemo(
    () => ({
      progressRef,
      setEpisodeProgress,
      getEpisodeProgress,
      getWatchedEpisodes,
      flushProgressToDisk,
    }),
    [setEpisodeProgress, getEpisodeProgress, getWatchedEpisodes, flushProgressToDisk]
  );

  const contextValue = useMemo(
    () => ({
      ...themeValue,
      ...settingsValue,
      ...authValue,
      isSyncing,
      unreadCount,
      ...collectionsValue,
      ...commentLikesValue,
      progress: progressRef.current,
      setEpisodeProgress,
      getEpisodeProgress,
      getWatchedEpisodes,
    }),
    [
      themeValue,
      settingsValue,
      authValue,
      isSyncing,
      unreadCount,
      collectionsValue,
      commentLikesValue,
      setEpisodeProgress,
      getEpisodeProgress,
      getWatchedEpisodes,
    ]
  );

  return (
    <ThemeAppContext.Provider value={themeValue}>
      <PlaybackSettingsContext.Provider value={settingsValue}>
        <UnreadNotificationsContext.Provider value={unreadCount}>
          <AuthAppContext.Provider value={authValue}>
            <SyncStatusContext.Provider value={isSyncing}>
              <WatchlistStateContext.Provider value={watchlistStateValue}>
                <WatchlistActionsContext.Provider value={watchlistActionsValue}>
                  <FavoritesStateContext.Provider value={favoritesStateValue}>
                    <FavoritesActionsContext.Provider value={favoritesActionsValue}>
                      <RecentStateContext.Provider value={recentStateValue}>
                        <RecentActionsContext.Provider value={recentActionsValue}>
                          <BackupActionsContext.Provider value={backupActionsValue}>
                            <CollectionsAppContext.Provider value={collectionsValue}>
                              <CommentLikesContext.Provider value={commentLikesValue}>
                                <ProgressActionsContext.Provider value={progressActionsValue}>
                                  <AppContext.Provider value={contextValue}>
                                    {children}
                                    <ToastOverlay accentColor={accentColor} />
                                  </AppContext.Provider>
                                </ProgressActionsContext.Provider>
                              </CommentLikesContext.Provider>
                            </CollectionsAppContext.Provider>
                          </BackupActionsContext.Provider>
                        </RecentActionsContext.Provider>
                      </RecentStateContext.Provider>
                    </FavoritesActionsContext.Provider>
                  </FavoritesStateContext.Provider>
                </WatchlistActionsContext.Provider>
              </WatchlistStateContext.Provider>
            </SyncStatusContext.Provider>
          </AuthAppContext.Provider>
        </UnreadNotificationsContext.Provider>
      </PlaybackSettingsContext.Provider>
    </ThemeAppContext.Provider>
  );
}

export function useThemeApp() {
  const ctx = useContext(ThemeAppContext);
  if (!ctx) throw new Error('useThemeApp must be used inside AppProvider');
  return ctx;
}

export function useSettingsApp() {
  const ctx = useContext(PlaybackSettingsContext);
  if (!ctx) throw new Error('useSettingsApp must be used inside AppProvider');
  return ctx;
}

export function useUnreadNotifications() {
  return useContext(UnreadNotificationsContext);
}

export function useAuthApp() {
  const ctx = useContext(AuthAppContext);
  if (!ctx) throw new Error('useAuthApp must be used inside AppProvider');
  return ctx;
}

export function useSyncStatus() {
  return useContext(SyncStatusContext);
}

export function useWatchlistApp() {
  const ctx = useContext(WatchlistStateContext);
  if (!ctx) throw new Error('useWatchlistApp must be used inside AppProvider');
  return ctx;
}

export function useWatchlistActions() {
  const ctx = useContext(WatchlistActionsContext);
  if (!ctx) throw new Error('useWatchlistActions must be used inside AppProvider');
  return ctx;
}

export function useFavoritesApp() {
  const ctx = useContext(FavoritesStateContext);
  if (!ctx) throw new Error('useFavoritesApp must be used inside AppProvider');
  return ctx;
}

export function useFavoriteActions() {
  const ctx = useContext(FavoritesActionsContext);
  if (!ctx) throw new Error('useFavoriteActions must be used inside AppProvider');
  return ctx;
}

export function useRecentlyViewedApp() {
  const ctx = useContext(RecentStateContext);
  if (!ctx) throw new Error('useRecentlyViewedApp must be used inside AppProvider');
  return ctx;
}

export function useRecentActions() {
  const ctx = useContext(RecentActionsContext);
  if (!ctx) throw new Error('useRecentActions must be used inside AppProvider');
  return ctx;
}

export function useBackupActions() {
  const ctx = useContext(BackupActionsContext);
  if (!ctx) throw new Error('useBackupActions must be used inside AppProvider');
  return ctx;
}

export function useCollectionsApp() {
  const ctx = useContext(CollectionsAppContext);
  if (!ctx) throw new Error('useCollectionsApp must be used inside AppProvider');
  return ctx;
}

export function useCommentLikes() {
  const ctx = useContext(CommentLikesContext);
  if (!ctx) throw new Error('useCommentLikes must be used inside AppProvider');
  return ctx;
}

export function useProgressActions() {
  const ctx = useContext(ProgressActionsContext);
  if (!ctx) throw new Error('useProgressActions must be used inside AppProvider');
  return ctx;
}

// Re-renders ONLY when playback progress changes for this specific animeId
export function useAnimeProgress(animeId) {
  const { progressRef } = useProgressActions();
  const aid = animeId != null ? String(animeId) : '';
  const [, setVersion] = useState(0);

  useEffect(() => {
    if (!aid) return;
    let set = progressListenersById.get(aid);
    if (!set) {
      set = new Set();
      progressListenersById.set(aid, set);
    }
    const cb = () => setVersion(v => (v + 1) & 0x7fffffff);
    set.add(cb);
    return () => {
      const s = progressListenersById.get(aid);
      if (s) {
        s.delete(cb);
        if (s.size === 0) progressListenersById.delete(aid);
      }
    };
  }, [aid]);

  return aid ? progressRef.current?.[aid] || null : null;
}

export function useAnimeWatchedKey(animeId) {
  const { progressRef } = useProgressActions();
  const aid = animeId != null ? String(animeId) : '';
  const computeKey = () => {
    if (!aid) return '';
    const map = progressRef.current?.[aid];
    if (!map) return '';
    return Object.keys(map).filter(Boolean).sort().join(',');
  };
  const [watchedKey, setWatchedKey] = useState(computeKey);

  useEffect(() => {
    setWatchedKey(computeKey());
    if (!aid) return undefined;
    let set = watchedListenersById.get(aid);
    if (!set) {
      set = new Set();
      watchedListenersById.set(aid, set);
    }
    const cb = () => {
      const next = computeKey();
      setWatchedKey((prev) => (prev === next ? prev : next));
    };
    set.add(cb);
    return () => {
      const s = watchedListenersById.get(aid);
      if (s) {
        s.delete(cb);
        if (s.size === 0) watchedListenersById.delete(aid);
      }
    };
  }, [aid, progressRef]);

  return watchedKey;
}

// Re-renders ONLY on aggregate screens (WatchedScreen / HistoryScreen) when any episode progress updates
export function useAllProgress() {
  const { progressRef } = useProgressActions();
  const [, setVersion] = useState(0);

  useEffect(() => {
    const cb = () => setVersion(v => (v + 1) & 0x7fffffff);
    allProgressListeners.add(cb);
    return () => { allProgressListeners.delete(cb); };
  }, []);

  return progressRef.current || {};
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}

const styles = StyleSheet.create({
  toastWrap: { position: 'absolute', left: 28, right: 28, alignItems: 'center', zIndex: 9999, elevation: 9999 },
  toastBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: 'transparent',
    overflow: 'hidden',
    borderWidth: 1,
    borderRadius: 999,
    paddingVertical: 6,
    paddingHorizontal: 11,
    maxWidth: 276,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.36,
    shadowRadius: 9,
    elevation: 6,
  },
  toastDot: { width: 6, height: 6, borderRadius: 3 },
  toastText: { ...TYPE.label, color: '#f2f2f8', fontSize: 11.5, lineHeight: 15, letterSpacing: 0, flexShrink: 1 },
  toastActionBtn: { paddingHorizontal: 8, paddingVertical: 2.5, borderRadius: 999 },
  toastActionText: { ...TYPE.label, fontSize: 10.5 },
});
