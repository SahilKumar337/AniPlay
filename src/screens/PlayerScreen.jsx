import React, { useState, useEffect, useMemo, useCallback, useRef, memo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
  ScrollView,
  Dimensions,
  BackHandler,
  Platform,
  StatusBar,
} from 'react-native';
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { FlashList } from '@shopify/flash-list';
import {
  ArrowLeft,
  RefreshCw,
  AlertCircle,
  Clock,
  Play,
  ChevronLeft,
  ChevronRight,
  Flag,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  useThemeApp,
  useSettingsApp,
  useRecentActions,
  useProgressActions,
  useAnimeWatchedKey,
} from '../context/AppContext.jsx';
import { getAniPlayNative } from '../utils/nativeHttp.js';
import { getTitle } from '../api/anilist.js';
import { fetchEpisodeMetadata } from '../api/episodeMeta.js';
import { useAnimeDetail } from '../hooks/useAnimeDetail.js';
import { useAnimeStream } from '../hooks/useAnimeStream.js';
import {
  getAiredEpisodeCount,
  shouldVerifyScraperEpisodes,
  shouldHoldUntilVerified,
  readCachedVerifiedEpCount,
  computeEffectiveEpisodeCount,
  checkAnimeDubFromCache,
  getEpisodeDubAvailability,
  getServerFamily,
} from '../utils/animeStreamUtils.js';
import { getVerifiedEpisodeCount } from '../utils/slugMapClient.js';
import {
  setSessionPreferredTrack,
  clearServerSelectionHistory,
} from '../utils/serverSessionManager.js';
import { downloadManager } from '../utils/DownloadManager.js';
import { reportAppEvent } from '../api/adminService.js';
import AniNativePlayer from '../components/AniNativePlayer.jsx';
import { LinearGradient } from 'expo-linear-gradient';
import {
  SpringPressable,
  FloatingCircleButton,
  closeTopFastModal,
  COLOROS_EASE_OUT,
} from '../components/MotionPrimitives.jsx';
import { PremiumButton, PremiumPill } from '../components/PremiumUI.jsx';
import { COLORS, RADIUS, FONTS, TYPE, hexToRgba, shiftHexColor } from '../constants/theme.js';
import { haptic } from '../utils/haptics.js';
import { useTransitionSettled } from '../utils/transitionGate.js';
import { enterUpdaterPlaybackSession } from '../utils/appUpdater.js';
import { enterHeartbeatWatchingSession } from '../utils/deviceHeartbeat.js';

const EP_PAGE_SIZE = 100;
const EP_ROW_SEPARATOR = () => <View style={{ height: 7 }} />;

const PlayerEpisodeRow = memo(function PlayerEpisodeRow({
  epNum,
  isCurrent,
  isWatched,
  isDownloaded,
  epTitle,
  accentColor,
  onSelect,
}) {
  return (
    <SpringPressable
      scrollFriendly
      scaleTo={0.985}
      glowColor={isCurrent ? accentColor : undefined}
      onPress={() => onSelect(epNum)}
      style={[
        styles.epRowCard,
        isCurrent && { backgroundColor: hexToRgba(accentColor, 0.14), borderColor: accentColor },
      ]}
    >
      <View style={[styles.epBadgeBox, isCurrent && { backgroundColor: accentColor }]}>
        {isCurrent ? (
          <Play size={12} color="#fff" fill="#fff" />
        ) : (
          <Text style={styles.epBadgeNum}>{epNum}</Text>
        )}
      </View>

      <View style={{ flex: 1, minWidth: 0 }}>
        <Text
          style={[
            styles.epRowTitle,
            isCurrent && { color: '#fff', fontFamily: FONTS.sansBold },
          ]}
          numberOfLines={1}
        >
          {epTitle || `Episode ${epNum}`}
        </Text>
        <Text style={styles.epRowSub} numberOfLines={1}>
          {epTitle
            ? `Episode ${epNum}${isWatched && !isCurrent ? ' · Watched' : ''}`
            : (isWatched && !isCurrent ? 'Watched' : 'Tap to play')}
        </Text>
      </View>

      {isDownloaded ? (
        <Text style={styles.downloadedTag}>✓ Downloaded</Text>
      ) : null}
    </SpringPressable>
  );
});

function computeStreamHeaders(url, srv) {
  let ref = srv?.referer || '';
  if (url) {
    const low = url.toLowerCase();
    if (low.includes('vidtube') || low.includes('crystaldrift') || low.includes('mistyhorizon')) {
      ref = 'https://vidtube.site/';
    } else if (!ref) {
      if (
        low.includes('megaplay') || low.includes('megacloud') || low.includes('rabbitstream') ||
        low.includes('nexabloom') || low.includes('nekotube') || low.includes('imgnex') ||
        low.includes('veloxcdn') || low.includes('shiora') || low.includes('midnightvale') ||
        low.includes('wanderingworlds') || low.includes('midnightvoyage') ||
        low.includes('goldenanchor') || low.includes('twilightharbor')
      ) {
        ref = 'https://megaplay.buzz/';
      } else if (low.includes('vidmoly')) {
        ref = 'https://vidmoly.to/';
      } else if (low.includes('bibiemb')) {
        ref = 'https://bibiemb.xyz/';
      }
    }
  }
  if (!ref) return {};
  let origin = '';
  try { origin = new URL(ref).origin; } catch (_) { }
  return {
    Referer: ref,
    ...(origin ? { Origin: origin } : {}),
    'User-Agent':
      'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36',
  };
}

export default function PlayerScreen({ route, navigation }) {
  const insets = useSafeAreaInsets();
  const {
    anime: routeAnime,
    animeId: paramAnimeId,
    episode,
    episodeNum,
    subOrDub: initialAudio = 'sub',
    localFileUri = null,
    localSubtitlePath = null,
    subtitles: offlineSubtitles = [],
    startFullscreen = false,
  } = route.params || {};

  const resolvedAnimeId = routeAnime?.id || paramAnimeId;
  const startEp = Number(episode ?? episodeNum ?? 1);
  const isOffline = Boolean(localFileUri);

  // Defer all scraping, ExoPlayer/VideoView initialization, metadata fetches, and heavy
  // episode-list mounting until the screen opening transition finishes (transitionEnd).
  const surfaceReady = useTransitionSettled(navigation, 480);
  const playerReady = surfaceReady;
  const [metaDelayDone, setMetaDelayDone] = useState(false);

  useEffect(() => {
    if (!playerReady) return undefined;
    const t = setTimeout(() => setMetaDelayDone(true), 180);
    return () => clearTimeout(t);
  }, [playerReady]);

  const deferredMetaReady = playerReady && metaDelayDone;

  const { anime: hydratedAnime } = useAnimeDetail(isOffline ? null : resolvedAnimeId, routeAnime, {
    deferFetch: !deferredMetaReady,
  });
  const anime = isOffline ? routeAnime : (hydratedAnime || routeAnime);

  const { accentColor, showToast } = useThemeApp();
  const { settings, updateSettings } = useSettingsApp();
  const { addToRecentlyViewed } = useRecentActions();
  const { getEpisodeProgress, setEpisodeProgress, flushProgressToDisk } = useProgressActions();
  const watchedKey = useAnimeWatchedKey(resolvedAnimeId);

  const [closingPlayer, setClosingPlayer] = useState(false);
  const isClosingRef = useRef(false);
  const closeTimerRef = useRef(null);
  const closeRafRef = useRef(null);
  const [dims, setDims] = useState(() => Dimensions.get('window'));
  const [fsActive, setFsActive] = useState(Boolean(startFullscreen || isOffline));
  const fsActiveRef = useRef(fsActive);
  fsActiveRef.current = fsActive;
  const [exitingFs, setExitingFs] = useState(false);
  const [inPip, setInPip] = useState(false);
  const portraitTopInsetRef = useRef(
    Platform.OS === 'android' ? (StatusBar.currentHeight || 28) : (Platform.OS === 'web' ? 0 : 44)
  );
  const [currentEp, setCurrentEp] = useState(startEp);
  const [episodeMeta, setEpisodeMeta] = useState(null);
  const [discoveredEpCount, setDiscoveredEpCount] = useState(() => {
    if (!resolvedAnimeId) return 0;
    try { return Number(localStorage.getItem(`discovered_ep_count_${resolvedAnimeId}`)) || 0; } catch (_) { return 0; }
  });
  const [verifiedEpState, setVerifiedEpState] = useState(() => {
    const cached = readCachedVerifiedEpCount(resolvedAnimeId);
    return cached || { animeId: resolvedAnimeId || null, count: null, episodes: null, confident: false };
  });
  const [verifyResolved, setVerifyResolved] = useState(() => Boolean(readCachedVerifiedEpCount(resolvedAnimeId)?.confident));
  const [offlineDownloads, setOfflineDownloads] = useState(() => {
    const list = [];
    downloadManager.getDownloadsList().forEach((d) => {
      if (d.status === 'completed' && String(d.animeId) === String(resolvedAnimeId) && d.filePath) {
        const uri = downloadManager.resolvePlayableUri(d.filePath);
        list.push({
          episode: Number(d.episode),
          track: String(d.track || 'sub').toLowerCase(),
          fileUri: uri,
          subtitlePath: d.subtitlePath || null,
          subtitles: Array.isArray(d.subtitles) ? d.subtitles : [],
        });
      }
    });
    return list.sort((a, b) => a.episode - b.episode);
  });

  useEffect(() => {
    const syncDownloads = () => {
      const next = [];
      downloadManager.getDownloadsList().forEach((d) => {
        if (d.status === 'completed' && String(d.animeId) === String(resolvedAnimeId) && d.filePath) {
          const uri = downloadManager.resolvePlayableUri(d.filePath);
          next.push({
            episode: Number(d.episode),
            track: String(d.track || 'sub').toLowerCase(),
            fileUri: uri,
            subtitlePath: d.subtitlePath || null,
            subtitles: Array.isArray(d.subtitles) ? d.subtitles : [],
          });
        }
      });
      next.sort((a, b) => a.episode - b.episode);
      setOfflineDownloads((prev) => {
        if (prev.length === next.length && prev.every((p, i) => p.episode === next[i].episode && p.track === next[i].track && p.fileUri === next[i].fileUri)) {
          return prev;
        }
        return next;
      });
    };
    syncDownloads();
    return downloadManager.subscribe(syncDownloads);
  }, [resolvedAnimeId]);

  const downloadedSet = useMemo(() => {
    const s = new Set();
    offlineDownloads.forEach((d) => s.add(`${d.episode}_${d.track}`));
    return s;
  }, [offlineDownloads]);

  const offlineEpNums = useMemo(() => {
    if (!isOffline) return [];
    const nums = new Set(offlineDownloads.map((d) => Number(d.episode)).filter(Boolean));
    if (startEp > 0) nums.add(startEp);
    return Array.from(nums).sort((a, b) => a - b);
  }, [isOffline, offlineDownloads, startEp]);
  const [optimisticServer, setOptimisticServer] = useState(null);
  const [segTrackWidth, setSegTrackWidth] = useState(0);
  const [switchResumeTime, setSwitchResumeTime] = useState(null);
  const livePlaybackRef = useRef({ ep: startEp, time: 0, dur: 0 });
  const epListRef = useRef(null);
  const fsTimerRef = useRef(null);
  const fsExitStartedAtRef = useRef(0);
  const nowPlayOpacity = useSharedValue(1);
  const nowPlayY = useSharedValue(0);
  const portalOpacity = useSharedValue(Boolean(startFullscreen || isOffline) ? 0 : 1);
  const portalTranslateY = useSharedValue(0);

  const portalAnimStyle = useAnimatedStyle(() => ({
    opacity: portalOpacity.value,
    transform: [{ translateY: portalTranslateY.value }],
  }));

  useEffect(() => {
    if (!fsActive && !exitingFs && insets.top > 0) {
      portraitTopInsetRef.current = insets.top;
    }
  }, [fsActive, exitingFs, insets.top]);

  const resolvedTopInset = !fsActive
    ? (insets.top > 0 ? insets.top : portraitTopInsetRef.current)
    : 0;

  const finishPortraitRestore = useCallback(() => {
    cancelAnimation(portalOpacity);
    cancelAnimation(portalTranslateY);
    portalOpacity.value = 0.08;
    portalTranslateY.value = 6;
    setExitingFs(false);
    setFsActive(false);
    portalOpacity.value = withTiming(1, { duration: 250, easing: COLOROS_EASE_OUT });
    portalTranslateY.value = withTiming(0, { duration: 250, easing: COLOROS_EASE_OUT });
  }, [portalOpacity, portalTranslateY]);

  const handleFullscreenChange = useCallback((nextFs) => {
    const target = Boolean(nextFs);
    if (fsTimerRef.current) {
      clearTimeout(fsTimerRef.current);
      fsTimerRef.current = null;
    }
    if (target) {
      setExitingFs(false);
      if (fsActive) return;
      portalOpacity.value = 0;
      portalTranslateY.value = 10;
      setFsActive(true);
    } else {
      if (!fsActive) {
        setExitingFs(false);
        return;
      }
      fsExitStartedAtRef.current = Date.now();
      setExitingFs(true);
    }
  }, [fsActive, portalOpacity, portalTranslateY]);

  useEffect(() => {
    if (!exitingFs) return undefined;
    const isPortraitNow = Platform.OS === 'web' ? true : dims.height >= dims.width;
    if (isPortraitNow) {
      const raf = requestAnimationFrame(finishPortraitRestore);
      return () => cancelAnimationFrame(raf);
    }
    const elapsed = Date.now() - fsExitStartedAtRef.current;
    const timer = setTimeout(finishPortraitRestore, Math.max(16, 220 - elapsed));
    return () => clearTimeout(timer);
  }, [exitingFs, dims.width, dims.height, finishPortraitRestore]);

  useEffect(() => {
    return () => {
      if (fsTimerRef.current) clearTimeout(fsTimerRef.current);
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      if (closeRafRef.current != null) cancelAnimationFrame(closeRafRef.current);
      try { flushProgressToDisk?.(); } catch (_) { }
      if (!isClosingRef.current && (fsActiveRef.current || isOffline)) {
        try {
          const Native = getAniPlayNative();
          Native?.setPlayerWindowMode?.(false)?.catch?.(() => { });
          Native?.setOrientation?.('portrait')?.catch?.(() => { });
        } catch (_) { }
      }
    };
  }, [flushProgressToDisk, isOffline]);

  const beginClosePlayer = useCallback(() => {
    if (isClosingRef.current) return;
    isClosingRef.current = true;
    setClosingPlayer(true);
    try { flushProgressToDisk?.(); } catch (_) { }
    const needsWindowReset = Platform.OS === 'web'
      ? Boolean(fsActiveRef.current)
      : Boolean(fsActiveRef.current || dims.width > dims.height);
    if (needsWindowReset) {
      try {
        const Native = getAniPlayNative();
        Native?.setPlayerWindowMode?.(false)?.catch?.(() => { });
        Native?.setOrientation?.('portrait')?.catch?.(() => { });
      } catch (_) { }
    }
    const performPop = () => {
      try { getAniPlayNative()?.prepareScreenTransition?.(true); } catch (_) { }
      if (navigation.canGoBack()) {
        navigation.goBack();
      } else {
        navigation.navigate('MainTabs');
      }
    };
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (closeRafRef.current != null) {
      cancelAnimationFrame(closeRafRef.current);
      closeRafRef.current = null;
    }
    if (needsWindowReset) {
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        performPop();
      }, 150);
    } else {
      // Wait for React commit + 1 frame so SurfaceView detaches before Screen promotes to hardware layer
      closeRafRef.current = requestAnimationFrame(() => {
        closeRafRef.current = null;
        closeTimerRef.current = setTimeout(() => {
          closeTimerRef.current = null;
          performPop();
        }, 16);
      });
    }
  }, [dims.width, dims.height, flushProgressToDisk, navigation]);

  const metaMaxEp = useMemo(() => {
    if (!episodeMeta) return 0;
    const keys = typeof episodeMeta.keys === 'function' ? Array.from(episodeMeta.keys()) : Object.keys(episodeMeta);
    let maxK = 0;
    for (const k of keys) {
      const n = parseInt(k, 10);
      if (!Number.isNaN(n) && n > maxK) maxK = n;
    }
    return maxK;
  }, [episodeMeta]);

  const initialAiredEps = useMemo(() => {
    const aired = getAiredEpisodeCount(anime);
    const activeVerified = (verifiedEpState?.animeId === (anime?.id || resolvedAnimeId) && verifiedEpState?.confident)
      ? verifiedEpState
      : null;
    if (activeVerified) {
      const eff = computeEffectiveEpisodeCount({
        anime: anime || { id: resolvedAnimeId },
        officialAired: aired || anime?.episodes || 0,
        verifiedState: activeVerified,
      });
      return Math.max(1, eff);
    }
    if (!verifyResolved && !isOffline && shouldHoldUntilVerified(anime)) {
      const safeCap = aired || anime?.episodes || currentEp;
      return Math.max(1, Math.min(safeCap, Math.max(currentEp, discoveredEpCount || currentEp)));
    }
    const fb = discoveredEpCount > 0 ? discoveredEpCount : (aired > 0 ? 0 : metaMaxEp);
    return Math.max(1, aired || 0, fb || 0, anime?.episodes || 0, currentEp);
  }, [anime, resolvedAnimeId, verifiedEpState, verifyResolved, isOffline, discoveredEpCount, metaMaxEp, currentEp]);

  const routeAudioTrack =
    !isOffline && (route.params?.subOrDub === 'dub' || route.params?.subOrDub === 'sub')
      ? route.params.subOrDub
      : null;

  const {
    servers,
    subServers,
    dubServers,
    englishDubServers,
    allSubtitleTracks,
    activeUrl,
    activeName,
    activeType,
    audioTrack,
    setAudioTrack,
    selectServer,
    retryStream,
    failoverActiveServer,
    refreshActiveServerToken,
    reportActiveStreamQoE,
    standbyStream,
    prefetchUpcomingEpisode,
    isScraping,
    extracting,
    streamErr,
    streamErrCode,
    activeServer,
  } = useAnimeStream({
    anime: isOffline ? null : anime,
    epParam: currentEp,
    playParam: !isOffline,
    settings,
    showToast,
    totalEps: initialAiredEps,
    initialAudioTrack: routeAudioTrack,
  });

  useEffect(() => {
    if (!resolvedAnimeId) return;
    try {
      const c = Number(localStorage.getItem(`discovered_ep_count_${resolvedAnimeId}`)) || 0;
      if (c > 0) setDiscoveredEpCount(prev => (c > prev ? c : prev));
    } catch (_) { }

    let cancelled = false;
    let safetyTimer = null;
    const cachedVerified = readCachedVerifiedEpCount(resolvedAnimeId);
    if (cachedVerified) {
      setVerifiedEpState(cachedVerified);
      setVerifyResolved(true);
    } else if (!isOffline && shouldVerifyScraperEpisodes(anime)) {
      if (shouldHoldUntilVerified(anime)) {
        safetyTimer = setTimeout(() => {
          if (!cancelled) setVerifyResolved(true);
        }, 4500);
      }
      getVerifiedEpisodeCount(anime, { airedHint: getAiredEpisodeCount(anime) })
        .then((res) => {
          if (cancelled) return;
          if (safetyTimer) clearTimeout(safetyTimer);
          setVerifyResolved(true);
          if (res?.confident && typeof res.verifiedEpisodes === 'number') {
            setVerifiedEpState({
              animeId: resolvedAnimeId,
              count: res.verifiedEpisodes,
              episodes: Array.isArray(res.episodes) ? res.episodes : null,
              confident: true,
            });
          }
        })
        .catch(() => {
          if (cancelled) return;
          if (safetyTimer) clearTimeout(safetyTimer);
          setVerifyResolved(true);
        });
    } else {
      setVerifyResolved(true);
    }

    const onDiscovered = (e) => {
      const d = e?.detail;
      if (d && String(d.animeId) === String(resolvedAnimeId) && Number(d.count) > 0) {
        setDiscoveredEpCount(prev => (Number(d.count) > prev ? Number(d.count) : prev));
      }
    };
    const onVerified = (e) => {
      const d = e?.detail;
      if (d && String(d.animeId) === String(resolvedAnimeId) && d.confident && typeof d.count === 'number') {
        setVerifiedEpState(d);
        setVerifyResolved(true);
      }
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('anime:discovered_eps', onDiscovered);
      window.addEventListener('anime:verified_eps', onVerified);
      return () => {
        cancelled = true;
        if (safetyTimer) clearTimeout(safetyTimer);
        if (typeof window.removeEventListener === 'function') {
          window.removeEventListener('anime:discovered_eps', onDiscovered);
          window.removeEventListener('anime:verified_eps', onVerified);
        }
      };
    }
    return () => {
      cancelled = true;
      if (safetyTimer) clearTimeout(safetyTimer);
    };
  }, [resolvedAnimeId, servers.length, isOffline, anime]);

  const totalEpisodes = useMemo(() => {
    if (isOffline) return Math.max(1, offlineEpNums.length);
    const aired = getAiredEpisodeCount(anime);
    const activeVerified = (verifiedEpState?.animeId === (anime?.id || resolvedAnimeId) && verifiedEpState?.confident)
      ? verifiedEpState
      : null;
    if (activeVerified) {
      const eff = computeEffectiveEpisodeCount({
        anime: anime || { id: resolvedAnimeId },
        officialAired: aired || anime?.episodes || 0,
        verifiedState: activeVerified,
      });
      return Math.max(1, eff);
    }
    if (!verifyResolved && shouldHoldUntilVerified(anime)) {
      const safeCap = aired || anime?.episodes || currentEp;
      return Math.max(1, Math.min(safeCap, Math.max(currentEp, discoveredEpCount || currentEp)));
    }
    const fb = discoveredEpCount > 0 ? discoveredEpCount : (aired > 0 ? 0 : metaMaxEp);
    return Math.max(1, aired || 0, fb || 0, (!anime?.status && anime?.episodes) ? anime.episodes : 0, currentEp);
  }, [isOffline, offlineEpNums.length, anime, resolvedAnimeId, verifiedEpState, verifyResolved, discoveredEpCount, metaMaxEp, currentEp]);

  const allEps = useMemo(() => {
    if (isOffline) return offlineEpNums.length > 0 ? offlineEpNums : [currentEp];
    const activeVerified = (verifiedEpState?.animeId === (anime?.id || resolvedAnimeId) && verifiedEpState?.confident)
      ? verifiedEpState
      : null;
    if (activeVerified && Array.isArray(activeVerified.episodes) && activeVerified.episodes.length > 0) {
      const list = activeVerified.episodes
        .map(Number)
        .filter(n => Number.isInteger(n) && n >= 1 && n <= totalEpisodes)
        .sort((a, b) => a - b);
      if (list.length > 0) return Array.from(new Set(list));
    }
    return Array.from({ length: totalEpisodes }, (_, i) => i + 1);
  }, [isOffline, offlineEpNums, currentEp, totalEpisodes, verifiedEpState, anime?.id, resolvedAnimeId]);
  const [visiblePage, setVisiblePage] = useState(() => {
    const initIdx = isOffline ? Math.max(0, offlineEpNums.indexOf(startEp)) : Math.max(0, startEp - 1);
    return Math.floor(initIdx / EP_PAGE_SIZE);
  });
  const totalPages = Math.ceil(allEps.length / EP_PAGE_SIZE);
  const visibleEps = useMemo(() => {
    if (allEps.length <= EP_PAGE_SIZE) return allEps;
    const start = visiblePage * EP_PAGE_SIZE;
    return allEps.slice(start, start + EP_PAGE_SIZE);
  }, [allEps, visiblePage]);

  useEffect(() => {
    const sub = Dimensions.addEventListener('change', ({ window }) => setDims(window));
    return () => sub.remove();
  }, []);

  // Intercept Android hardware back button: close open modal first, exit fullscreen cleanly, or cover SurfaceView before popping
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (typeof navigation?.isFocused === 'function' && !navigation.isFocused()) return false;
      if (closeTopFastModal()) return true;
      if (isClosingRef.current || exitingFs) return true;
      if (fsActive && !isOffline) {
        handleFullscreenChange(false);
        return true;
      }
      beginClosePlayer();
      return true;
    });
    return () => sub.remove();
  }, [navigation, fsActive, exitingFs, isOffline, handleFullscreenChange, beginClosePlayer]);

  // Defer automatic update modals while watching; trigger on player exit so playback isn't interrupted
  useEffect(() => enterUpdaterPlaybackSession(), []);
  useEffect(() => enterHeartbeatWatchingSession(), []);

  useEffect(() => {
    if (!anime?.id || !deferredMetaReady) return undefined;
    let mounted = true;
    fetchEpisodeMetadata(anime.id, anime.idMal || null)
      .then(meta => { if (mounted && meta) setEpisodeMeta(meta); })
      .catch(() => { });
    return () => { mounted = false; };
  }, [anime?.id, anime?.idMal, deferredMetaReady]);

  useEffect(() => {
    if (!anime?.id || !deferredMetaReady) return undefined;
    const timer = setTimeout(() => {
      addToRecentlyViewed(anime, currentEp, audioTrack);
    }, 150);
    return () => clearTimeout(timer);
  }, [anime, currentEp, audioTrack, deferredMetaReady, addToRecentlyViewed]);

  const prevNowPlayEpRef = useRef(currentEp);
  useEffect(() => {
    if (prevNowPlayEpRef.current === currentEp) return;
    prevNowPlayEpRef.current = currentEp;
    nowPlayOpacity.value = 0.25;
    nowPlayY.value = 10;
    nowPlayOpacity.value = withTiming(1, { duration: 280, easing: COLOROS_EASE_OUT });
    nowPlayY.value = withTiming(0, { duration: 280, easing: COLOROS_EASE_OUT });
  }, [currentEp, nowPlayOpacity, nowPlayY]);

  const nowPlayingAnimStyle = useAnimatedStyle(() => ({
    opacity: nowPlayOpacity.value,
    transform: [{ translateY: nowPlayY.value }],
  }));

  const switchToEpisode = useCallback((nextEp) => {
    const targetEp = Number(nextEp);
    if (!targetEp || targetEp === Number(currentEp)) return;
    haptic.selection();
    setCurrentEp(targetEp);
    const listPos = isOffline ? Math.max(0, offlineEpNums.indexOf(targetEp)) : Math.max(0, targetEp - 1);
    const nextPage = Math.floor(listPos / EP_PAGE_SIZE);
    setVisiblePage((p) => (p === nextPage ? p : nextPage));
    const idxInPage = listPos % EP_PAGE_SIZE;
    setTimeout(() => {
      try {
        epListRef.current?.scrollToIndex({
          index: Math.max(0, idxInPage),
          animated: true,
          viewPosition: 0.25,
        });
      } catch (_) { }
    }, 80);
  }, [currentEp, isOffline, offlineEpNums]);

  useEffect(() => {
    setOptimisticServer(null);
  }, [activeName, activeType, currentEp, audioTrack, streamErr]);

  const savedResumeTime = useMemo(() => {
    if (typeof switchResumeTime === 'number' && switchResumeTime > 2) return switchResumeTime;
    const p = getEpisodeProgress(resolvedAnimeId, currentEp);
    return p?.time && p.time > 10 && !p.completed ? p.time : 0;
  }, [switchResumeTime, resolvedAnimeId, currentEp, getEpisodeProgress]);

  const handleProgress = useCallback((time, dur) => {
    livePlaybackRef.current = { ep: currentEp, time: time || 0, dur: dur || 0 };
    if (resolvedAnimeId && time > 1) {
      setEpisodeProgress(resolvedAnimeId, currentEp, time, dur);
    }
    if (resolvedAnimeId && time > 12) {
      const titleStr = anime ? getTitle(anime) : `Anime #${resolvedAnimeId}`;
      reportAppEvent({
        eventType: 'playback',
        severity: 'activity',
        title: `Watching ${titleStr}`,
        body: `Episode ${currentEp} (${isOffline ? 'Offline' : (activeName || audioTrack?.toUpperCase() || 'SUB')})`,
        animeId: String(resolvedAnimeId),
        animeTitle: titleStr,
        episode: Number(currentEp) || null,
        dedupKey: `play:${resolvedAnimeId}:${currentEp}`,
        dedupWindowMs: 15 * 60 * 1000,
      }).catch(() => {});
    }
  }, [resolvedAnimeId, currentEp, setEpisodeProgress, anime, isOffline, activeName, audioTrack]);

  const handlePlayerPlaybackIssue = useCallback((info) => {
    if (isOffline) return;
    const t = typeof info?.time === 'number' && info.time > 2 ? info.time : (livePlaybackRef.current?.time || 0);
    if (t > 2) {
      setSwitchResumeTime(t);
      if (resolvedAnimeId) {
        setEpisodeProgress(resolvedAnimeId, currentEp, t, livePlaybackRef.current?.dur || 0);
      }
    }
    const switched = failoverActiveServer?.({ reason: info?.reason || 'stall', time: t });
    if (!switched) {
      const titleStr = anime ? getTitle(anime) : `Anime #${resolvedAnimeId}`;
      reportAppEvent({
        eventType: 'stream_error',
        severity: 'high',
        title: `Playback Failed · ${titleStr}`,
        body: `Ep ${currentEp} (${activeName || 'Server'}) stalled/errored: ${info?.reason || 'playback_error'}`,
        animeId: resolvedAnimeId ? String(resolvedAnimeId) : null,
        animeTitle: titleStr,
        episode: Number(currentEp) || null,
      }).catch(() => {});
    }
  }, [isOffline, resolvedAnimeId, currentEp, setEpisodeProgress, failoverActiveServer, anime, activeName]);

  const handleTokenExpired = useCallback(async (info) => {
    if (isOffline) return;
    const t = typeof info?.time === 'number' && info.time > 2 ? info.time : (livePlaybackRef.current?.time || 0);
    if (t > 2) {
      setSwitchResumeTime(t);
      if (resolvedAnimeId) {
        setEpisodeProgress(resolvedAnimeId, currentEp, t, livePlaybackRef.current?.dur || 0);
      }
    }
    const ok = await refreshActiveServerToken?.({ reason: info?.reason || 'token_expired', time: t });
    if (!ok) {
      failoverActiveServer?.({ reason: info?.reason || 'token_expired', time: t });
    }
  }, [isOffline, resolvedAnimeId, currentEp, setEpisodeProgress, refreshActiveServerToken, failoverActiveServer]);

  const animeTitle = anime ? getTitle(anime) : 'Anime';
  const currentEpMeta = episodeMeta?.get
    ? (episodeMeta.get(currentEp) || episodeMeta.get(String(currentEp)))
    : (episodeMeta?.[currentEp] || episodeMeta?.[String(currentEp)]);
  const currentEpTitle = currentEpMeta?.title || null;

  const offlineCurPos = isOffline ? offlineEpNums.indexOf(Number(currentEp)) : -1;
  const hasPrevOfflineEp = isOffline && offlineCurPos > 0;
  const hasNextOfflineEp = isOffline && offlineCurPos >= 0 && offlineCurPos < offlineEpNums.length - 1;
  const nextEpisodeNum = isOffline
    ? (hasNextOfflineEp ? offlineEpNums[offlineCurPos + 1] : Number(currentEp) + 1)
    : Number(currentEp) + 1;
  const hasNextEp = isOffline ? hasNextOfflineEp : currentEp < totalEpisodes;
  const nextEpMeta = hasNextEp
    ? (episodeMeta?.get
      ? (episodeMeta.get(nextEpisodeNum) || episodeMeta.get(String(nextEpisodeNum)))
      : (episodeMeta?.[nextEpisodeNum] || episodeMeta?.[String(nextEpisodeNum)]))
    : null;
  const nextEpisodeInfo = useMemo(() => {
    if (!hasNextEp) return null;
    const rawThumb =
      nextEpMeta?.thumbnail ||
      anime?.bannerImage ||
      anime?.coverImage?.extraLarge ||
      anime?.coverImage?.large ||
      null;
    const rawTitle = nextEpMeta?.title;
    const displayTitle = rawTitle
      ? (String(rawTitle).toLowerCase().startsWith('episode')
        ? rawTitle
        : `Episode ${nextEpisodeNum}: ${rawTitle}`)
      : `Episode ${nextEpisodeNum}`;
    return {
      episode: nextEpisodeNum,
      title: displayTitle,
      seriesTitle: animeTitle,
      thumbnail: rawThumb,
      runtime: nextEpMeta?.runtime || null,
    };
  }, [hasNextEp, nextEpisodeNum, nextEpMeta, anime, animeTitle]);

  const isEpDubAvailable = getEpisodeDubAvailability(anime?.id, currentEp);
  const actualDubServers = useMemo(() => {
    if (isEpDubAvailable === false) return [];
    const src = englishDubServers?.length ? englishDubServers : (dubServers?.length ? dubServers : servers.filter(s => s.type === 'dub'));
    return src.filter(s => !s.isPlaceholder && (s.embedUrl || s.videoUrl));
  }, [englishDubServers, dubServers, servers, isEpDubAvailable]);

  const actualSubServers = useMemo(() => {
    const src = subServers?.length ? subServers : servers.filter(s => (s.type || 'sub') === 'sub');
    return src.filter(s => !s.isPlaceholder && (s.embedUrl || s.videoUrl));
  }, [subServers, servers]);

  const hasActiveReadySub = Boolean(
    activeServer &&
    (activeServer.type || 'sub') === 'sub' &&
    (activeUrl || (!activeServer.isPlaceholder && (activeServer.videoUrl || activeServer.embedUrl)))
  );
  const hasActiveReadyDub = Boolean(
    isEpDubAvailable !== false &&
    activeServer &&
    activeServer.type === 'dub' &&
    (activeUrl || (!activeServer.isPlaceholder && (activeServer.videoUrl || activeServer.embedUrl)))
  );

  const hasSubTrack = actualSubServers.length > 0 || hasActiveReadySub;
  const hasEnglishDub = actualDubServers.length > 0 || hasActiveReadyDub || (
    isEpDubAvailable === true &&
    checkAnimeDubFromCache(anime, currentEp) !== false &&
    (actualSubServers.length > 0 || hasActiveReadySub)
  );

  const hasTrackServers = hasSubTrack || hasEnglishDub;
  const canSwitchAudio = hasSubTrack && hasEnglishDub;

  const trackServerList = useMemo(() => {
    const raw = audioTrack === 'dub' ? (actualDubServers.length ? actualDubServers : dubServers) : subServers;
    const list = raw?.length ? raw : servers.filter(s => (s.type || 'sub') === audioTrack);
    if (list.length > 0) return list;
    if (activeServer) return [activeServer];
    return [];
  }, [audioTrack, actualDubServers, dubServers, subServers, servers, activeServer]);

  // Clean horizontal slide for Subtitled (SUB) / Dubbed (DUB) toggle on UI thread
  const pillHalfW = segTrackWidth > 10 ? (segTrackWidth - 6) * 0.5 : (dims.width - 38) * 0.5;
  const initialAudioX = canSwitchAudio && audioTrack === 'dub' ? Math.max(0, pillHalfW) : 0;
  const audioPillX = useSharedValue(initialAudioX);
  const hasAudioPillInitRef = useRef(false);

  useEffect(() => {
    const targetX = canSwitchAudio && audioTrack === 'dub' ? Math.max(0, pillHalfW) : 0;
    cancelAnimation(audioPillX);
    if (!hasAudioPillInitRef.current) {
      audioPillX.value = targetX;
      if (segTrackWidth > 10) {
        hasAudioPillInitRef.current = true;
      }
      return;
    }
    audioPillX.value = withTiming(targetX, { duration: 250, easing: COLOROS_EASE_OUT });
  }, [audioTrack, canSwitchAudio, pillHalfW, segTrackWidth, audioPillX]);

  const audioIndicatorStyle = useAnimatedStyle(() => ({
    transform: canSwitchAudio ? [{ translateX: audioPillX.value }] : [],
  }));

  const activeOfflineDownload = useMemo(() => {
    if (!isOffline) return null;
    const prefTrack = String(initialAudio || 'sub').toLowerCase();
    return (
      offlineDownloads.find((d) => d.episode === Number(currentEp) && d.track === prefTrack) ||
      offlineDownloads.find((d) => d.episode === Number(currentEp)) ||
      null
    );
  }, [isOffline, offlineDownloads, currentEp, initialAudio]);

  const activeServerReferer = activeServer?.referer || '';
  const finalStreamUrl = isOffline ? (activeOfflineDownload?.fileUri || localFileUri) : activeUrl;
  const headers = useMemo(
    () => (isOffline ? {} : computeStreamHeaders(finalStreamUrl, activeServerReferer ? { referer: activeServerReferer } : null)),
    [isOffline, finalStreamUrl, activeServerReferer]
  );

  const handleAudioTrackChange = useCallback((nextTrack) => {
    const trk = nextTrack === 'dub' ? 'dub' : 'sub';
    const currentPlayingTrack = (activeType || activeServer?.type || 'sub').toLowerCase();
    if (audioTrack === trk && currentPlayingTrack === trk && activeUrl) return;

    haptic.selection();
    setSessionPreferredTrack(trk, true);

    const live = livePlaybackRef.current;
    if (live.ep === currentEp && live.time > 2) {
      setSwitchResumeTime(live.time);
      if (resolvedAnimeId) {
        setEpisodeProgress(resolvedAnimeId, currentEp, live.time, live.dur);
      }
    }

    if (trk === 'dub') {
      const dubAvail = getEpisodeDubAvailability(anime?.id, currentEp);
      if (dubAvail === false && actualDubServers.length === 0) {
        showToast?.(`English Dub is not available for Episode ${currentEp}`);
        return;
      }
      setAudioTrack('dub');
      const targetList = actualDubServers.length > 0
        ? actualDubServers
        : (dubServers.length > 0 ? dubServers : servers.filter(s => s.type === 'dub' && (s.embedUrl || s.videoUrl)));
      if (targetList.length > 0) {
        const curFam = (activeServer?.family || getServerFamily(activeServer) || '').toLowerCase();
        const curNameLow = (activeServer?.name || activeName || '').toLowerCase();
        const chosen =
          targetList.find(s => curFam && curFam !== 'other' && (s.family || getServerFamily(s) || '').toLowerCase() === curFam) ||
          targetList.find(s => curNameLow && (s.name || '').toLowerCase() === curNameLow) ||
          targetList[0];
        setOptimisticServer({ name: chosen.name, type: 'dub' });
        selectServer(chosen, servers, true);
        return;
      }
      if (!isScraping) {
        showToast?.('Finding English Dub servers...');
        retryStream();
      }
      return;
    }

    setAudioTrack('sub');
    const subList = subServers.length > 0
      ? subServers
      : servers.filter(s => (s.type || 'sub') === 'sub' && (s.embedUrl || s.videoUrl));
    if (subList.length === 0 && !isScraping) {
      showToast?.(`Subtitled stream is not available for Episode ${currentEp}`);
      return;
    }
    if (subList.length > 0) {
      const curFam = (activeServer?.family || getServerFamily(activeServer) || '').toLowerCase();
      const curNameLow = (activeServer?.name || activeName || '').toLowerCase();
      const chosen =
        subList.find(s => curFam && curFam !== 'other' && (s.family || getServerFamily(s) || '').toLowerCase() === curFam) ||
        subList.find(s => curNameLow && (s.name || '').toLowerCase() === curNameLow) ||
        subList[0];
      setOptimisticServer({ name: chosen.name, type: 'sub' });
      selectServer(chosen, servers, true);
    } else if (!isScraping) {
      retryStream();
    }
  }, [
    audioTrack,
    activeType,
    activeServer,
    activeName,
    activeUrl,
    anime?.id,
    currentEp,
    resolvedAnimeId,
    actualDubServers,
    dubServers,
    subServers,
    servers,
    isScraping,
    setAudioTrack,
    selectServer,
    retryStream,
    setEpisodeProgress,
    showToast,
  ]);

  const resolvedLocalSubPath = useMemo(() => {
    if (!isOffline) return null;
    if (activeOfflineDownload?.subtitlePath) return activeOfflineDownload.subtitlePath;
    if (Array.isArray(activeOfflineDownload?.subtitles)) {
      const localFound = activeOfflineDownload.subtitles.find((s) => s?.localPath);
      if (localFound?.localPath) return localFound.localPath;
    }
    return Number(currentEp) === startEp ? localSubtitlePath : null;
  }, [isOffline, activeOfflineDownload, currentEp, startEp, localSubtitlePath]);

  const subtitles = useMemo(() => {
    if (isOffline) {
      if (activeOfflineDownload?.subtitles?.length) return activeOfflineDownload.subtitles;
      const paramSubs = Number(currentEp) === startEp ? (offlineSubtitles || []) : [];
      if (paramSubs.length > 0) return paramSubs;
      if (resolvedLocalSubPath) {
        return [{ id: 0, label: 'English', lang: 'English', file: resolvedLocalSubPath, localPath: resolvedLocalSubPath }];
      }
      return [];
    }
    return activeServer?.subtitles?.length ? activeServer.subtitles : (allSubtitleTracks || []);
  }, [isOffline, activeOfflineDownload, currentEp, startEp, offlineSubtitles, resolvedLocalSubPath, activeServer, allSubtitleTracks]);

  const watchedEps = useMemo(() => {
    if (!watchedKey) return new Set();
    return new Set(watchedKey.split(',').map(Number).filter(Boolean));
  }, [watchedKey]);

  // Cleanup active session track/server state ONLY when exiting player screen
  useEffect(() => {
    return () => clearServerSelectionHistory();
  }, []);

  useEffect(() => {
    livePlaybackRef.current = { ep: currentEp, time: 0, dur: 0 };
    setSwitchResumeTime(null);
  }, [currentEp]);

  const flashExtraData = useMemo(
    () => ({ currentEp, watchedEps, downloadedSet, episodeMeta, accentColor }),
    [currentEp, watchedEps, downloadedSet, episodeMeta, accentColor]
  );

  const renderEpisodeRow = useCallback(
    ({ item: epNum }) => {
      const isCurrent = Number(epNum) === Number(currentEp);
      const isWatched = watchedEps.has(Number(epNum));
      const isDownloaded = isOffline
        ? (downloadedSet.has(`${epNum}_sub`) || downloadedSet.has(`${epNum}_dub`))
        : downloadedSet.has(`${epNum}_${audioTrack || 'sub'}`);
      const meta = episodeMeta?.get
        ? (episodeMeta.get(epNum) || episodeMeta.get(String(epNum)))
        : (episodeMeta?.[epNum] || episodeMeta?.[String(epNum)]);

      return (
        <PlayerEpisodeRow
          epNum={epNum}
          isCurrent={isCurrent}
          isWatched={isWatched}
          isDownloaded={isDownloaded}
          epTitle={meta?.title || null}
          accentColor={accentColor}
          onSelect={switchToEpisode}
        />
      );
    },
    [currentEp, watchedEps, downloadedSet, audioTrack, episodeMeta, accentColor, switchToEpisode]
  );

  const errorServerList = useMemo(() => {
    return trackServerList.length > 0 ? trackServerList : servers.filter((s) => s.embedUrl || s.videoUrl);
  }, [trackServerList, servers]);

  const handlePlayerBack = useCallback(() => {
    if (isClosingRef.current || exitingFs) return;
    if (fsActive && !isOffline) handleFullscreenChange(false);
    else beginClosePlayer();
  }, [fsActive, exitingFs, isOffline, handleFullscreenChange, beginClosePlayer]);

  const handleNextEpisode = useCallback(() => {
    if (isOffline) {
      if (hasNextOfflineEp) switchToEpisode(offlineEpNums[offlineCurPos + 1]);
      return;
    }
    if (currentEp < totalEpisodes) switchToEpisode(Number(currentEp) + 1);
  }, [isOffline, hasNextOfflineEp, offlineEpNums, offlineCurPos, currentEp, totalEpisodes, switchToEpisode]);

  const handlePrevEpisode = useCallback(() => {
    if (isOffline) {
      if (hasPrevOfflineEp) switchToEpisode(offlineEpNums[offlineCurPos - 1]);
      return;
    }
    if (currentEp > 1) switchToEpisode(Number(currentEp) - 1);
  }, [isOffline, hasPrevOfflineEp, offlineEpNums, offlineCurPos, currentEp, switchToEpisode]);

  const portraitVideoHeight = Platform.OS === 'web' && dims.width >= 768
    ? Math.min(Math.round(dims.height * 0.52), 520)
    : Math.min(
      Math.round(dims.width * (9 / 16) * 1.16),
      Math.round(dims.height * 0.34)
    );
  const isLandscapeDims = Platform.OS === 'web' ? true : dims.width > dims.height;
  const playerBoxStyle = inPip
    ? { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#000' }
    : fsActive
      ? (isLandscapeDims
        ? { width: dims.width, height: dims.height, backgroundColor: '#000' }
        : { flex: 1, width: '100%', backgroundColor: '#000' })
      : { width: dims.width, height: portraitVideoHeight, backgroundColor: '#000' };

  const isPlayerLoading = !isOffline && (!playerReady || extracting || (!finalStreamUrl && !streamErr));
  const isLoading = !isOffline && (!playerReady || isScraping || extracting || (!finalStreamUrl && !streamErr));

  return (
    <View style={[styles.root, (fsActive || inPip) && { backgroundColor: '#000' }]}>
      {/* Portrait Safe-Area Status Bar Spacer (seeded from portraitTopInsetRef to prevent 0->insets.top drop) */}
      {!fsActive && !inPip ? <View style={{ height: resolvedTopInset, backgroundColor: '#000' }} /> : null}

      {/* 1. Video Player Box (16:9 Portrait Top OR Fullscreen Landscape) */}
      <View style={playerBoxStyle}>
        {!playerReady ? (
          <View style={styles.openingStageShell}>
            <View
              style={[
                styles.openingStageTopRow,
                fsActive && {
                  paddingLeft: Math.max(insets.left, 14),
                  paddingRight: Math.max(insets.right, 14),
                  paddingTop: Math.max(insets.top, 6),
                },
              ]}
            >
              <SpringPressable
                scaleTo={0.95}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                accessibilityLabel={fsActive && !isOffline ? 'Exit fullscreen' : 'Go back'}
                onPress={handlePlayerBack}
                style={[
                  styles.openingBackCircle,
                  fsActive && { width: 36, height: 36, borderRadius: 18 },
                ]}
              >
                <ArrowLeft size={fsActive ? 19 : 17} color="#fff" />
              </SpringPressable>
              <Text style={styles.openingStageTitle} numberOfLines={1}>
                {currentEpTitle ? `Ep ${currentEp}: ${currentEpTitle}` : `${animeTitle} - Episode ${currentEp}`}
              </Text>
            </View>
            <View pointerEvents="none" style={styles.openingSpinnerWrap}>
              <View style={styles.openingSpinnerBackdrop}>
                <ActivityIndicator size="large" color="#ffffff" />
              </View>
            </View>
          </View>
        ) : streamErr && !finalStreamUrl && !isOffline ? (
          <View style={styles.errorBox}>
            <FloatingCircleButton
              isDarkMode
              size={38}
              accentColor={accentColor}
              accessibilityLabel={fsActive && !isOffline ? 'Exit fullscreen' : 'Go back'}
              style={{
                position: 'absolute',
                top: fsActive ? Math.max(insets.top, 14) : 12,
                left: fsActive ? Math.max(insets.left, 14) : 12,
              }}
              onPress={() => (fsActive && !isOffline ? handleFullscreenChange(false) : beginClosePlayer())}
            >
              <ArrowLeft size={18} color="#fff" />
            </FloatingCircleButton>
            {streamErrCode === 'NO_STREAM_RELEASED' ? (
              <>
                <View style={[styles.noStreamBadge, { backgroundColor: hexToRgba(accentColor, 0.16), borderColor: hexToRgba(accentColor, 0.36) }]}>
                  <Clock size={24} color={accentColor} />
                </View>
                <Text style={styles.errHeadline}>Not Available to Stream Yet</Text>
              </>
            ) : (
              <AlertCircle size={30} color="#ef4444" />
            )}
            <Text style={styles.errSub} numberOfLines={3}>{streamErr}</Text>
            <View style={styles.errActionRow}>
              <PremiumButton
                title={streamErrCode === 'NO_STREAM_RELEASED' ? 'Check Again' : 'Retry'}
                variant="primary"
                pill
                size="sm"
                isDarkMode
                accentColor={accentColor}
                leftIcon={<RefreshCw size={14} color="#fff" />}
                onPress={retryStream}
              />
              {streamErrCode === 'NO_STREAM_RELEASED' ? (
                <PremiumButton
                  title="Go Back"
                  variant="glass"
                  pill
                  size="sm"
                  isDarkMode
                  accentColor={accentColor}
                  onPress={beginClosePlayer}
                />
              ) : null}
              {hasEnglishDub && audioTrack !== 'dub' ? (
                <PremiumButton
                  title="Try DUB"
                  variant="glass"
                  pill
                  size="sm"
                  isDarkMode
                  accentColor={accentColor}
                  onPress={() => handleAudioTrackChange('dub')}
                />
              ) : hasSubTrack && actualSubServers.length > 0 && audioTrack === 'dub' ? (
                <PremiumButton
                  title="Try SUB"
                  variant="glass"
                  pill
                  size="sm"
                  isDarkMode
                  accentColor={accentColor}
                  onPress={() => handleAudioTrackChange('sub')}
                />
              ) : null}
              <PremiumButton
                title="Report"
                variant="subtle"
                pill
                size="sm"
                isDarkMode
                accentColor="#f43f5e"
                leftIcon={<Flag size={13} color="#fb7185" />}
                onPress={() => {
                  if (fsActive) handleFullscreenChange(false);
                  navigation.navigate('HelpFeedback', {
                    initialCategory: 'broken_stream',
                    initialTab: 'send',
                    animeId: resolvedAnimeId,
                    animeTitle,
                    episode: currentEp,
                    serverName: activeName || '',
                    initialSubject: `${animeTitle} · Ep ${currentEp} Broken`,
                  });
                }}
              />
            </View>
            {errorServerList.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={{ maxHeight: 42, flexGrow: 0, marginTop: 4 }}
                contentContainerStyle={{ gap: 8, paddingHorizontal: 16, alignItems: 'center' }}
              >
                {errorServerList.map((srv, idx) => {
                  const active = (activeName || '').toLowerCase() === (srv.name || '').toLowerCase();
                  return (
                    <PremiumPill
                      key={`err_${srv.name}_${idx}`}
                      label={srv.displayName || srv.name}
                      active={active}
                      size="sm"
                      isDarkMode
                      accentColor={accentColor}
                      onPress={() => {
                        setOptimisticServer({ name: srv.name, type: srv.type || audioTrack });
                        selectServer(srv, servers, true);
                      }}
                    />
                  );
                })}
              </ScrollView>
            ) : null}
          </View>
        ) : (
          <AniNativePlayer
            streamUrl={finalStreamUrl}
            headers={headers}
            audioTrack={isOffline ? (activeOfflineDownload?.track || initialAudio || 'sub') : (activeType || activeServer?.type || audioTrack || 'sub')}
            loading={Boolean(isPlayerLoading || !playerReady)}
            isOffline={isOffline}
            fullscreen={fsActive}
            orientationTarget={exitingFs ? 'portrait' : (fsActive ? 'landscape' : 'portrait')}
            transitioningOut={exitingFs || closingPlayer}
            surfaceReady={!closingPlayer && surfaceReady}
            closing={closingPlayer}
            viewportWidth={dims.width}
            viewportHeight={dims.height}
            onFullscreenChange={handleFullscreenChange}
            onPictureInPictureChange={(nextInPip) => {
              const entering = Boolean(nextInPip);
              setInPip(entering);
              cancelAnimation(portalOpacity);
              cancelAnimation(portalTranslateY);
              if (entering) {
                portalOpacity.value = 0;
                portalTranslateY.value = 8;
              } else {
                portalOpacity.value = 0;
                portalTranslateY.value = 8;
                portalOpacity.value = withTiming(1, { duration: 240, easing: COLOROS_EASE_OUT });
                portalTranslateY.value = withTiming(0, { duration: 240, easing: COLOROS_EASE_OUT });
              }
            }}
            title={currentEpTitle ? `Ep ${currentEp}: ${currentEpTitle}` : `${animeTitle} - Episode ${currentEp}`}
            savedResumeTime={savedResumeTime}
            onProgress={handleProgress}
            onBack={handlePlayerBack}
            onNextEpisode={handleNextEpisode}
            onPrevEpisode={handlePrevEpisode}
            hasNextEpisode={hasNextEp}
            hasPrevEpisode={isOffline ? hasPrevOfflineEp : currentEp > 1}
            nextEpisodeInfo={nextEpisodeInfo}
            onPrepareNextEpisode={isOffline ? null : prefetchUpcomingEpisode}
            subtitles={subtitles}
            localSubtitlePath={resolvedLocalSubPath}
            animeInfo={anime}
            episode={currentEp}
            introInterval={isOffline ? null : (activeServer?.introInterval || null)}
            outroInterval={isOffline ? null : (activeServer?.outroInterval || null)}
            onShowToast={showToast}
            onStreamError={isOffline ? null : handlePlayerPlaybackIssue}
            onStreamStall={isOffline ? null : handlePlayerPlaybackIssue}
            onTokenExpired={isOffline ? null : handleTokenExpired}
            onStreamQoE={isOffline ? null : reportActiveStreamQoE}
            standbyStream={isOffline ? null : standbyStream}
            onUpdateSubtitleSetting={updateSettings}
            settings={settings}
            accentColor={accentColor}
          />
        )}
      </View>

      {/* 2. Below-Video Portal UI — kept mounted across Fullscreen toggles so FlashList never rebuilds on return */}
      <Animated.View style={[styles.portalBody, (fsActive || inPip) && styles.portalHidden, portalAnimStyle]}>
        {/* Now Playing Toolbar */}
        <Animated.View style={[styles.nowPlayingBar, nowPlayingAnimStyle]}>
          <View
            style={[
              styles.epBadgeBox,
              {
                backgroundColor: hexToRgba(accentColor, 0.16),
                borderWidth: 1,
                borderColor: hexToRgba(accentColor, 0.35),
              },
            ]}
          >
            <Play size={13} color={accentColor} fill={accentColor} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.nowPlayingLabel, { color: accentColor }]}>NOW PLAYING</Text>
            <Text style={styles.nowPlayingTitle} numberOfLines={1}>
              Episode {currentEp}
              {currentEpTitle && !new RegExp(`^episode\\s*${currentEp}$`, 'i').test(String(currentEpTitle).trim()) ? ` · ${currentEpTitle}` : ''}
              {' · '}{animeTitle}
            </Text>
          </View>
        </Animated.View>

        {/* Sub / Dub Segmented Switch + Server Pills */}
        {!isOffline ? (
          <View style={styles.serverSection}>
            {hasTrackServers ? (
            <View
              style={styles.audioSegmentTrack}
              onLayout={(e) => setSegTrackWidth(e.nativeEvent.layout.width)}
            >
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.audioSegmentIndicator,
                  {
                    backgroundColor: accentColor,
                    borderColor: shiftHexColor(accentColor, 0.36),
                    width: segTrackWidth > 10
                      ? (canSwitchAudio ? (segTrackWidth - 6) * 0.5 : (segTrackWidth - 6))
                      : (canSwitchAudio ? '49%' : '98%'),
                  },
                  audioIndicatorStyle,
                ]}
              >
                <LinearGradient
                  colors={[shiftHexColor(accentColor, 0.16), accentColor, shiftHexColor(accentColor, -0.18)]}
                  start={{ x: 0.5, y: 0 }}
                  end={{ x: 0.5, y: 1 }}
                  style={StyleSheet.absoluteFill}
                />
                <LinearGradient
                  colors={['rgba(255,255,255,0)', 'rgba(255,255,255,0.32)', 'rgba(255,255,255,0)']}
                  start={{ x: 0, y: 0.5 }}
                  end={{ x: 1, y: 0.5 }}
                  pointerEvents="none"
                  style={styles.audioSegmentSpecular}
                />
              </Animated.View>
              {hasSubTrack ? (
                <SpringPressable
                  scaleTo={canSwitchAudio ? 0.96 : 1}
                  disabled={!canSwitchAudio}
                  style={styles.audioSegmentBtn}
                  onPress={() => canSwitchAudio && handleAudioTrackChange('sub')}
                >
                  <Text style={[styles.audioSegmentText, (audioTrack === 'sub' || !canSwitchAudio) && { color: '#fff' }]}>
                    Subtitled (SUB)
                  </Text>
                </SpringPressable>
              ) : null}
              {hasEnglishDub ? (
                <SpringPressable
                  scaleTo={canSwitchAudio ? 0.96 : 1}
                  disabled={!canSwitchAudio}
                  style={styles.audioSegmentBtn}
                  onPress={() => canSwitchAudio && handleAudioTrackChange('dub')}
                >
                  <Text style={[styles.audioSegmentText, (audioTrack === 'dub' || !canSwitchAudio) && { color: '#fff' }]}>
                    Dubbed (DUB)
                  </Text>
                </SpringPressable>
              ) : null}
            </View>
            ) : null}

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.serverScroll}
            >
              {trackServerList.length === 0 ? (
                isLoading ? (
                  <View style={styles.searchingServers}>
                    <ActivityIndicator size="small" color={accentColor} />
                    <Text style={styles.searchingText}>Searching servers...</Text>
                  </View>
                ) : (
                  <Text style={styles.noServersText}>No servers available</Text>
                )
              ) : (
                trackServerList.map((srv, idx) => {
                  const targetName = (optimisticServer?.name || activeName || activeServer?.name || '').toLowerCase();
                  const activeTrackType = (optimisticServer?.type || activeType || activeServer?.type || '').toLowerCase();
                  const srvName = (srv.name || '').toLowerCase();
                  const srvOrigName = (srv.originalName || '').toLowerCase();
                  const srvTrackType = (srv.type || 'sub').toLowerCase();
                  const sameId = Boolean(!optimisticServer && activeServer?.id && srv.id && activeServer.id === srv.id);
                  const sameName = targetName
                    ? (srvName === targetName || (srvOrigName && srvOrigName === targetName))
                    : idx === 0;
                  const active = activeTrackType === audioTrack && srvTrackType === audioTrack && (sameId || sameName);
                  const resolvingThis = active && (extracting || !finalStreamUrl);
                  return (
                    <PremiumPill
                      key={`${srv.name}_${idx}`}
                      label={srv.displayName || srv.name}
                      active={active}
                      size="sm"
                      isDarkMode
                      accentColor={accentColor}
                      leftIcon={resolvingThis ? <View style={styles.resolvingDot} /> : null}
                      onPress={() => {
                        if (active) return;
                        const live = livePlaybackRef.current;
                        if (live.ep === currentEp && live.time > 2) {
                          setSwitchResumeTime(live.time);
                          if (resolvedAnimeId) {
                            setEpisodeProgress(resolvedAnimeId, currentEp, live.time, live.dur);
                          }
                        }
                        setSessionPreferredTrack(srvTrackType, true);
                        setOptimisticServer({ name: srv.name, type: srvTrackType });
                        selectServer(srv, servers, true);
                      }}
                    />
                  );
                })
              )}
            </ScrollView>
          </View>
        ) : null}

        {/* Scrollable Episodes List Header & Pagination */}
        <View style={styles.epHeaderRow}>
          <Text style={styles.epCountHeading}>
            {isOffline ? `DOWNLOADED (${allEps.length})` : `EPISODES (${totalEpisodes})`}
          </Text>
          {totalPages > 1 ? (
            <View style={styles.pageControls}>
              <SpringPressable
                scaleTo={0.94}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                disabled={visiblePage === 0}
                onPress={() => setVisiblePage(p => Math.max(0, p - 1))}
                style={styles.pageArrowBtn}
              >
                <ChevronLeft size={14} color={visiblePage === 0 ? 'rgba(255,255,255,0.2)' : '#fff'} />
              </SpringPressable>
              <Text style={styles.pageRangeText}>
                {visiblePage * EP_PAGE_SIZE + 1}–{Math.min((visiblePage + 1) * EP_PAGE_SIZE, totalEpisodes)}
              </Text>
              <SpringPressable
                scaleTo={0.94}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                disabled={visiblePage >= totalPages - 1}
                onPress={() => setVisiblePage(p => Math.min(totalPages - 1, p + 1))}
                style={styles.pageArrowBtn}
              >
                <ChevronRight size={14} color={visiblePage >= totalPages - 1 ? 'rgba(255,255,255,0.2)' : '#fff'} />
              </SpringPressable>
            </View>
          ) : null}
        </View>

        {playerReady ? (
          <FlashList
            ref={epListRef}
            data={visibleEps}
            keyExtractor={ep => `ep_${ep}`}
            extraData={flashExtraData}
            drawDistance={450}
            ItemSeparatorComponent={EP_ROW_SEPARATOR}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: Math.max(insets.bottom, 44) + 24 }}
            renderItem={renderEpisodeRow}
          />
        ) : (
          <View style={styles.epSkeletonWrap}>
            {[0, 1, 2, 3, 4].map((idx) => (
              <View key={idx} style={styles.epRowCard}>
                <View style={styles.epBadgeBox} />
                <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
                  <View style={[styles.epSkelTitle, { width: idx % 2 === 0 ? '62%' : '48%' }]} />
                  <View style={styles.epSkelSub} />
                </View>
              </View>
            ))}
          </View>
        )}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#04040a' },
  openingStageShell: {
    flex: 1,
    width: '100%',
    height: '100%',
    backgroundColor: '#000',
    position: 'relative',
  },
  openingStageTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 10,
    zIndex: 2,
  },
  openingBackCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(18, 22, 36, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.20)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  openingStageTitle: {
    ...TYPE.titleCompact,
    fontFamily: FONTS.displaySemi,
    color: '#fff',
    fontSize: 12.5,
    flex: 1,
  },
  openingSpinnerWrap: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  openingSpinnerBackdrop: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: 'rgba(14, 16, 28, 0.56)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.20)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    padding: 20,
    backgroundColor: '#000',
  },
  fsBackBtn: {
    position: 'absolute',
    top: 12,
    left: 12,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(0,0,0,0.65)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  errSub: {
    ...TYPE.bodyCompact,
    color: 'rgba(242,242,248,0.7)',
    textAlign: 'center',
    maxWidth: 280,
  },
  errHeadline: {
    ...TYPE.sectionTitle,
    fontSize: 15,
    color: '#ffffff',
    textAlign: 'center',
  },
  noStreamBadge: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  errAltTrackBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: RADIUS.pill,
    backgroundColor: 'rgba(255,255,255,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.25)',
  },
  retryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: RADIUS.pill,
  },
  retryText: {
    ...TYPE.buttonCompact,
    color: '#fff',
    fontSize: 12.5,
  },
  portalBody: { flex: 1, backgroundColor: '#04040a' },
  portalHidden: { position: 'absolute', left: 0, bottom: 0, width: 0, height: 0, opacity: 0, overflow: 'hidden', pointerEvents: 'none' },
  nowPlayingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.07)',
    backgroundColor: 'rgba(255,255,255,0.015)',
  },
  nowPlayingLabel: {
    ...TYPE.overline,
    letterSpacing: 0.7,
  },
  nowPlayingTitle: {
    ...TYPE.rowTitle,
    fontFamily: FONTS.displayBold,
    color: '#fff',
    marginTop: 1,
  },
  serverSection: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.07)',
    gap: 9,
  },
  audioSegmentTrack: {
    flexDirection: 'row',
    position: 'relative',
    backgroundColor: 'rgba(7,8,15,0.86)',
    borderRadius: 24,
    padding: 3,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.09)',
  },
  audioSegmentIndicator: {
    position: 'absolute',
    top: 3,
    bottom: 3,
    left: 3,
    borderRadius: 20,
    borderWidth: 1,
    overflow: 'hidden',
  },
  audioSegmentSpecular: {
    position: 'absolute',
    top: 0,
    left: 16,
    right: 16,
    height: 1,
  },
  audioSegmentBtn: {
    flex: 1,
    paddingVertical: 6,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  audioSegmentText: {
    ...TYPE.label,
    fontFamily: FONTS.sansBold,
    color: 'rgba(242,242,248,0.65)',
    fontSize: 11,
  },
  serverScroll: { gap: 8, alignItems: 'center', minHeight: 30 },
  searchingServers: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 },
  searchingText: {
    ...TYPE.meta,
    color: 'rgba(242,242,248,0.55)',
  },
  noServersText: {
    ...TYPE.meta,
    color: 'rgba(242,242,248,0.45)',
    fontStyle: 'italic',
  },
  serverPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 13,
    paddingVertical: 6,
    borderRadius: RADIUS.pill,
    backgroundColor: '#12121c',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  resolvingDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#fff' },
  serverPillText: {
    ...TYPE.label,
    fontFamily: FONTS.sansBold,
    color: 'rgba(242,242,248,0.72)',
    fontSize: 11.5,
  },
  epHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 10,
  },
  epCountHeading: {
    ...TYPE.overline,
    ...TYPE.numericBold,
    fontSize: 11.5,
    color: 'rgba(242,242,248,0.52)',
    letterSpacing: 0.7,
  },
  pageControls: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pageArrowBtn: {
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  pageRangeText: {
    ...TYPE.numeric,
    fontFamily: FONTS.sansBold,
    color: 'rgba(242,242,248,0.68)',
    fontSize: 10.5,
    minWidth: 54,
    textAlign: 'center',
  },
  epRowCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: 'rgba(255,255,255,0.03)',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.07)',
  },
  epBadgeBox: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.07)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  epBadgeNum: {
    ...TYPE.numeric,
    fontFamily: FONTS.sansBold,
    color: 'rgba(242,242,248,0.75)',
    fontSize: 12,
  },
  epRowTitle: {
    ...TYPE.rowTitle,
    fontFamily: FONTS.sansSemi,
    color: '#f2f2f8',
    fontSize: 13,
  },
  epRowSub: {
    ...TYPE.meta,
    color: 'rgba(242,242,248,0.45)',
    fontSize: 10.5,
    lineHeight: 14,
    marginTop: 2,
  },
  downloadedTag: {
    ...TYPE.badge,
    color: '#22c55e',
    fontSize: 10.5,
  },
  epSkeletonWrap: {
    paddingHorizontal: 16,
    gap: 7,
  },
  epSkelTitle: {
    height: 13,
    borderRadius: 6,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  epSkelSub: {
    width: '32%',
    height: 10,
    borderRadius: 5,
    backgroundColor: 'rgba(255,255,255,0.05)',
  },
});
