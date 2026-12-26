import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  RefreshControl,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedRef,
  useAnimatedStyle,
  useScrollOffset,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import {
  ArrowLeft,
  Bookmark,
  Check,
  Share2,
  Play,
  Download,
  Heart,
  Star,
  ChevronDown,
  ChevronUp,
  Bell,
  BellRing,
  Clock,
  X,
} from 'lucide-react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { getTitle, getCover, getDisplayGenresOrTags } from '../api/anilist.js';
import {
  fetchEpisodeMetadata,
  getCachedEpisodeMetadata,
  hasSessionEpisodeMeta,
} from '../api/episodeMeta.js';
import { getReminders, subscribeReminders, toggleReminder } from '../api/notifications.js';
import {
  getAiredEpisodeCount,
  isAnimeUnreleased,
  shouldCheckPrePlayAvailability,
  shouldVerifyScraperEpisodes,
  shouldHoldUntilVerified,
  readCachedVerifiedEpCount,
  computeEffectiveEpisodeCount,
  checkAnimeDubFromCache,
} from '../utils/animeStreamUtils.js';
import {
  checkAnimeStreamAvailability,
  evictLocalCache,
  getSlugMapping,
  getVerifiedEpisodeCount,
} from '../utils/slugMapClient.js';
import { downloadManager } from '../utils/DownloadManager.js';
import { prewarmEpisodeForPlayback } from '../api/stream.js';
import { shareAnimeEntry } from '../utils/shareAniPlay.js';
import { useTransitionSettled } from '../utils/transitionGate.js';
import { useAnimeDetail } from '../hooks/useAnimeDetail.js';
import { useAnimeDownload } from '../hooks/useAnimeDownload.js';
import {
  useThemeApp,
  useWatchlistApp,
  useFavoritesApp,
  useRecentlyViewedApp,
  useAnimeProgress,
} from '../context/AppContext.jsx';
import { useResponsiveLayout } from '../utils/responsive.js';
import {
  EPISODES_PER_PAGE,
  EpisodeToolbarHeader,
  EpisodeListRow,
  EpisodeCompactGrid,
  getEpisodeMetaEntry,
  getEpisodeProgressPct,
} from '../components/anime/EpisodeGrid.jsx';
import CommentSection from '../components/anime/CommentSection.jsx';
import {
  DownloadListModal,
  DownloadServerSheet,
  DownloadQualityModal,
} from '../components/anime/DownloadModals.jsx';
import AnimeCard from '../components/AnimeCard.jsx';
import {
  SpringPressable,
  FadeImage,
  FloatingCircleButton,
  FastSheetModal,
  FrostedModalSurface,
  FluidSkeletonBox,
} from '../components/MotionPrimitives.jsx';
import { PremiumButton, PremiumPill } from '../components/PremiumUI.jsx';
import { haptic } from '../utils/haptics.js';
import { getThemePalette, RADIUS, hexToRgba, FONTS, TYPE } from '../constants/theme.js';

const GRID_GAP = 8;
const getDetailItemType = (item) => item.kind;

const DetailListHeader = React.memo(function DetailListHeader({
  heroEl,
  showToolbar,
  padH,
  allEpsLength,
  totalPages,
  page,
  onPageChange,
  epJump,
  onEpJumpChange,
  viewMode,
  onViewModeChange,
  accentColor,
  theme,
}) {
  return (
    <View>
      {heroEl}
      {showToolbar ? (
        <View style={{ paddingHorizontal: padH, paddingTop: 14 }}>
          <EpisodeToolbarHeader
            allEpsLength={allEpsLength}
            totalPages={totalPages}
            page={page}
            onPageChange={onPageChange}
            epJump={epJump}
            onEpJumpChange={onEpJumpChange}
            viewMode={viewMode}
            onViewModeChange={onViewModeChange}
            accentColor={accentColor}
            theme={theme}
          />
        </View>
      ) : null}
    </View>
  );
});

function cleanSynopsis(desc) {
  if (!desc || typeof desc !== 'string') return 'No synopsis available.';
  return desc
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#039;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function formatAiringLabel(nextEp) {
  if (!nextEp) return '';
  if (nextEp.airingAt) {
    try {
      return new Date(nextEp.airingAt * 1000).toLocaleString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch (_) { }
  }
  const sec = nextEp.timeUntilAiring;
  if (sec && sec > 0) {
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return `In ${d}d ${h}h ${m}m`;
    if (h > 0) return `In ${h}h ${m}m`;
    return `In ${Math.max(1, m)}m`;
  }
  return 'Airing weekly';
}

export default function DetailScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const contentReady = useTransitionSettled(navigation, 280);
  const { id, anime: routeAnime } = route.params || {};
  const {
    width,
    height,
    insets,
    padH,
    posterCardW,
    posterCardH,
    posterGridGap,
    stackBottomPad,
    epGridCols,
    isNarrow,
  } = useResponsiveLayout();

  const { anime, loading, refreshing, error, cacheAgeLabel, refresh, cancelPending } = useAnimeDetail(id, routeAnime, { deferFetch: false });
  const epMetaAbortRef = useRef(null);
  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const {
    isInWatchlist,
    getWatchlistItem,
    addToWatchlist,
    updateWatchlistStatus,
    removeFromWatchlist,
  } = useWatchlistApp();
  const { isFavorite, toggleFavorite } = useFavoritesApp();
  const { recentlyViewed } = useRecentlyViewedApp();
  const animeProgress = useAnimeProgress(anime?.id || id);
  const theme = getThemePalette(isDarkMode, accentColor);
  const [statusSheetOpen, setStatusSheetOpen] = useState(false);

  const [activeTab, setActiveTab] = useState('Episodes');
  const [descExpanded, setDescExpanded] = useState(false);
  const [episodeMeta, setEpisodeMeta] = useState(() =>
    getCachedEpisodeMetadata(id || routeAnime?.id, routeAnime?.idMal || null) || new Map()
  );
  const [epMetaLoading, setEpMetaLoading] = useState(false);
  const [remindersMap, setRemindersMap] = useState(() => getReminders());
  const reminded = Boolean(remindersMap[String(anime?.id || id || '')]);
  const [epViewMode, setEpViewMode] = useState(null);
  const [epJump, setEpJump] = useState('');
  const [epPage, setEpPage] = useState(0);
  const [streamCheck, setStreamCheck] = useState({ animeId: null, status: null });
  const [checkingRefresh, setCheckingRefresh] = useState(false);
  const [verifiedEpState, setVerifiedEpState] = useState({
    animeId: null,
    count: null,
    episodes: null,
    subEpisodes: null,
    dubEpisodes: null,
    confident: false,
    lagging: false,
    checkedAt: 0,
    loading: false,
  });
  const [verifyWaitTimeoutId, setVerifyWaitTimeoutId] = useState(null);
  const availAbortRef = useRef(0);
  const verifyAbortRef = useRef(0);
  const animeObjRef = useRef(anime);
  animeObjRef.current = anime;

  const scrollAnimRef = useAnimatedRef();
  const scrollY = useScrollOffset(scrollAnimRef);
  const autoPlayedRef = useRef(false);
  const renderScroll = useCallback(
    (scrollProps) => (
      <ScrollView
        {...scrollProps}
        scrollEventThrottle={16}
        ref={(node) => {
          scrollAnimRef(node);
          const fwd = scrollProps?.ref;
          if (typeof fwd === 'function') fwd(node);
          else if (fwd && typeof fwd === 'object') fwd.current = node;
        }}
      />
    ),
    [scrollAnimRef]
  );

  const heroPosterStyle = useAnimatedStyle(() => {
    const parallaxY = interpolate(scrollY.value, [-120, 0, 240], [-16, 0, 26], Extrapolation.CLAMP);
    const pullScale = interpolate(scrollY.value, [-140, 0, 180], [1.06, 1, 0.94], Extrapolation.CLAMP);
    return {
      transform: [
        { translateY: parallaxY },
        { scale: pullScale },
      ],
    };
  });

  const topBarBgStyle = useAnimatedStyle(() => ({
    opacity: interpolate(scrollY.value, [80, 185], [0, 1], Extrapolation.CLAMP),
  }));

  const topTitleStyle = useAnimatedStyle(() => ({
    opacity: interpolate(scrollY.value, [145, 225], [0, 1], Extrapolation.CLAMP),
    transform: [{ translateY: interpolate(scrollY.value, [145, 225], [8, 0], Extrapolation.CLAMP) }],
  }));

  const {
    downloadModalOpen,
    setDownloadModalOpen,
    downloadProgress,
    downloadAudioTrack,
    setDownloadAudioTrack,
    downloadedSet,
    failedSet,
    serverPickerData,
    setServerPickerData,
    qualityPickerData,
    handleDownloadClick,
    startDownload,
  } = useAnimeDownload(anime, showToast);

  useEffect(() => subscribeReminders((map) => setRemindersMap({ ...map })), []);

  useEffect(() => {
    const unsubBlur = navigation.addListener?.('blur', () => {
      cancelPending();
      epMetaAbortRef.current?.abort();
      epMetaAbortRef.current = null;
    });
    return () => {
      epMetaAbortRef.current?.abort();
      epMetaAbortRef.current = null;
      if (typeof unsubBlur === 'function') unsubBlur();
    };
  }, [navigation, cancelPending]);

  useEffect(() => {
    if (!anime?.id) return undefined;
    const cachedMeta = getCachedEpisodeMetadata(anime.id, anime.idMal || null);
    if (hasSessionEpisodeMeta(anime.id, anime.idMal || null) && cachedMeta) {
      setEpisodeMeta(cachedMeta);
      setEpMetaLoading(false);
      return undefined;
    }
    let mounted = true;
    epMetaAbortRef.current?.abort();
    const ctrl = new AbortController();
    epMetaAbortRef.current = ctrl;
    setEpMetaLoading(true);
    fetchEpisodeMetadata(anime.id, anime.idMal || null, false, ctrl.signal)
      .then(meta => { if (mounted && !ctrl.signal.aborted && meta) setEpisodeMeta(meta); })
      .catch(() => { })
      .finally(() => {
        if (epMetaAbortRef.current === ctrl) epMetaAbortRef.current = null;
        if (mounted) setEpMetaLoading(false);
      });
    return () => {
      mounted = false;
      ctrl.abort();
    };
  }, [anime?.id, anime?.idMal]);

  const needsAvailabilityCheck = useMemo(() => shouldCheckPrePlayAvailability(anime), [anime]);
  const needsScraperEpVerify = useMemo(() => shouldVerifyScraperEpisodes(anime), [anime]);
  const needsHoldUntilVerified = useMemo(() => shouldHoldUntilVerified(anime), [anime]);
  const officialAiredEps = useMemo(() => getAiredEpisodeCount(anime), [anime]);
  const savedEpInfo = useMemo(() => {
    if (!anime?.id) return { count: 0, maxEp: 0, eps: [] };
    const list = (downloadManager.getDownloadsList?.() || []).filter(
      d => String(d.animeId) === String(anime.id) && d.status === 'completed'
    );
    let maxEp = 0;
    const epsSet = new Set();
    for (const d of list) {
      const n = Number(d.episode) || 0;
      if (n > 0) epsSet.add(n);
      if (n > maxEp) maxEp = n;
    }
    return { count: list.length, maxEp, eps: Array.from(epsSet) };
  }, [anime?.id, downloadedSet]);
  const savedEpCount = savedEpInfo.count;

  const runVerifiedEpisodeCheck = useCallback(async (forceFresh = false) => {
    const curAnime = animeObjRef.current;
    if (!curAnime?.id || !needsScraperEpVerify) return;
    const targetId = curAnime.id;
    const reqId = ++verifyAbortRef.current;
    if (!forceFresh) {
      const cachedSync = readCachedVerifiedEpCount(targetId);
      if (cachedSync && cachedSync.confident && typeof cachedSync.count === 'number') {
        const hint = Number(cachedSync.airedHint || 0);
        const cacheAge = Date.now() - Number(cachedSync.checkedAt || 0);
        const hintMatches = officialAiredEps === 0
          || cachedSync.count >= officialAiredEps
          || hint >= officialAiredEps
          || (hint === 0 && cacheAge <= 2 * 60 * 1000);
        if (hintMatches) {
          setVerifiedEpState({
            animeId: targetId,
            count: cachedSync.count,
            episodes: Array.isArray(cachedSync.episodes) ? cachedSync.episodes : null,
            subEpisodes: Array.isArray(cachedSync.subEpisodes) ? cachedSync.subEpisodes : null,
            dubEpisodes: Array.isArray(cachedSync.dubEpisodes) ? cachedSync.dubEpisodes : null,
            confident: true,
            lagging: Boolean(officialAiredEps > 0 && cachedSync.count < officialAiredEps),
            checkedAt: cachedSync.checkedAt || Date.now(),
            loading: false,
          });
          return;
        }
      }
    }
    if (forceFresh) {
      setVerifyWaitTimeoutId(null);
      setVerifiedEpState(prev => ({
        animeId: targetId,
        count: prev.animeId === targetId ? prev.count : null,
        episodes: prev.animeId === targetId ? prev.episodes : null,
        subEpisodes: prev.animeId === targetId ? prev.subEpisodes : null,
        dubEpisodes: prev.animeId === targetId ? prev.dubEpisodes : null,
        confident: prev.animeId === targetId ? prev.confident : false,
        lagging: prev.animeId === targetId ? prev.lagging : false,
        checkedAt: prev.animeId === targetId ? prev.checkedAt : 0,
        loading: true,
      }));
    }
    try {
      const res = await getVerifiedEpisodeCount(curAnime, { airedHint: officialAiredEps, forceFresh });
      if (verifyAbortRef.current !== reqId) return;
      if (res?.confident && typeof res.verifiedEpisodes === 'number') {
        setVerifiedEpState({
          animeId: targetId,
          count: res.verifiedEpisodes,
          episodes: Array.isArray(res.episodes) ? res.episodes : null,
          subEpisodes: Array.isArray(res.subEpisodes) ? res.subEpisodes : null,
          dubEpisodes: Array.isArray(res.dubEpisodes) ? res.dubEpisodes : null,
          confident: true,
          lagging: Boolean(officialAiredEps > 0 && res.verifiedEpisodes < officialAiredEps),
          checkedAt: res.checkedAt || Date.now(),
          loading: false,
        });
      } else {
        setVerifiedEpState(prev => ({ ...prev, animeId: targetId, loading: false }));
      }
    } catch {
      if (verifyAbortRef.current === reqId) {
        setVerifiedEpState(prev => ({ ...prev, animeId: targetId, loading: false }));
      }
    }
  }, [needsScraperEpVerify, officialAiredEps]);

  useEffect(() => {
    const curAnime = animeObjRef.current;
    const targetId = curAnime?.id;
    if (!targetId || !needsScraperEpVerify) return undefined;
    const reqId = ++verifyAbortRef.current;
    const safetyTimer = setTimeout(() => {
      if (verifyAbortRef.current === reqId) {
        setVerifyWaitTimeoutId(targetId);
      }
    }, 2600);

    getVerifiedEpisodeCount(curAnime, { airedHint: officialAiredEps, forceFresh: false })
      .then((res) => {
        if (verifyAbortRef.current !== reqId) return;
        clearTimeout(safetyTimer);
        if (res?.confident && typeof res.verifiedEpisodes === 'number') {
          setVerifiedEpState({
            animeId: targetId,
            count: res.verifiedEpisodes,
            episodes: Array.isArray(res.episodes) ? res.episodes : null,
            subEpisodes: Array.isArray(res.subEpisodes) ? res.subEpisodes : null,
            dubEpisodes: Array.isArray(res.dubEpisodes) ? res.dubEpisodes : null,
            confident: true,
            lagging: Boolean(officialAiredEps > 0 && res.verifiedEpisodes < officialAiredEps),
            checkedAt: res.checkedAt || Date.now(),
            loading: false,
          });
        } else {
          setVerifiedEpState(prev => ({ ...prev, animeId: targetId, loading: false }));
        }
      })
      .catch(() => {
        if (verifyAbortRef.current === reqId) {
          clearTimeout(safetyTimer);
          setVerifiedEpState(prev => ({ ...prev, animeId: targetId, loading: false }));
        }
      });

    const onVerifiedEvt = (e) => {
      const d = e?.detail;
      if (d && String(d.animeId) === String(targetId) && d.confident && typeof d.count === 'number') {
        clearTimeout(safetyTimer);
        setVerifiedEpState({
          animeId: targetId,
          count: d.count,
          episodes: Array.isArray(d.episodes) ? d.episodes : null,
          subEpisodes: Array.isArray(d.subEpisodes) ? d.subEpisodes : null,
          dubEpisodes: Array.isArray(d.dubEpisodes) ? d.dubEpisodes : null,
          confident: true,
          lagging: Boolean(officialAiredEps > 0 && d.count < officialAiredEps),
          checkedAt: d.checkedAt || Date.now(),
          loading: false,
        });
      }
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('anime:verified_eps', onVerifiedEvt);
    }
    return () => {
      clearTimeout(safetyTimer);
      verifyAbortRef.current += 1;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('anime:verified_eps', onVerifiedEvt);
      }
    };
  }, [anime?.id, anime?.status, needsScraperEpVerify, officialAiredEps]);

  const runAvailabilityCheck = useCallback(async (forceFresh = false) => {
    if (!anime?.id || !needsAvailabilityCheck) return;
    const reqId = ++availAbortRef.current;
    if (forceFresh) {
      setCheckingRefresh(true);
    }
    try {
      const res = await checkAnimeStreamAvailability(anime, { forceFresh });
      if (availAbortRef.current !== reqId) return;
      setStreamCheck({
        animeId: anime.id,
        status: res?.available === false ? 'unavailable' : 'available',
      });
    } catch {
      if (availAbortRef.current === reqId) {
        setStreamCheck({ animeId: anime.id, status: 'available' });
      }
    } finally {
      if (availAbortRef.current === reqId && forceFresh) {
        setCheckingRefresh(false);
      }
    }
  }, [anime, needsAvailabilityCheck]);

  useEffect(() => {
    if (!anime?.id || !needsAvailabilityCheck || savedEpCount > 0) return undefined;
    const reqId = ++availAbortRef.current;
    checkAnimeStreamAvailability(anime, { forceFresh: false })
      .then((res) => {
        if (availAbortRef.current !== reqId) return;
        setStreamCheck({
          animeId: anime.id,
          status: res?.available === false ? 'unavailable' : 'available',
        });
      })
      .catch(() => {
        if (availAbortRef.current === reqId) {
          setStreamCheck({ animeId: anime.id, status: 'available' });
        }
      });
    return () => { availAbortRef.current += 1; };
  }, [anime, needsAvailabilityCheck, savedEpCount]);

  const isUnavailableStream = Boolean(
    anime?.id &&
    needsAvailabilityCheck &&
    streamCheck.animeId === anime.id &&
    streamCheck.status === 'unavailable' &&
    savedEpCount === 0
  );
  const animeIdForVerify = anime?.id || null;
  const cachedVerifiedSync = useMemo(() => {
    if (!animeIdForVerify || !needsScraperEpVerify) return null;
    const c = readCachedVerifiedEpCount(animeIdForVerify);
    if (!c || !c.confident || typeof c.count !== 'number') return null;
    return c;
  }, [animeIdForVerify, needsScraperEpVerify]);

  const activeVerifiedEpState = (anime?.id && verifiedEpState.animeId === anime.id)
    ? verifiedEpState
    : cachedVerifiedSync;
  const verifyWaitExpired = Boolean(anime?.id && verifyWaitTimeoutId === anime.id);
  // Never block Play or flash "Episodes (0)" / "Checking Streams..." when aired episodes are already known;
  // verify/clamp silently from Pages CDN in the background, holding only when officialAiredEps === 0.
  const isAwaitingEpisodeVerify = Boolean(
    anime?.id &&
    needsHoldUntilVerified &&
    officialAiredEps === 0 &&
    savedEpCount === 0 &&
    !verifyWaitExpired &&
    !activeVerifiedEpState?.confident &&
    (!activeVerifiedEpState || activeVerifiedEpState.loading !== false)
  );
  const isCheckingAvailability = Boolean(
    (anime?.id &&
      needsAvailabilityCheck &&
      savedEpCount === 0 &&
      (checkingRefresh || streamCheck.animeId !== anime.id)) ||
    isAwaitingEpisodeVerify
  );
  const isAwaitingInitialAvailScan = Boolean(
    (isCheckingAvailability && streamCheck.status !== 'available') ||
    isAwaitingEpisodeVerify
  );
  const isAwaitingScraperLagZero = Boolean(
    anime?.id &&
    needsScraperEpVerify &&
    savedEpCount === 0 &&
    officialAiredEps > 0 &&
    activeVerifiedEpState?.confident &&
    activeVerifiedEpState.count === 0
  );

  const totalEps = useMemo(() => {
    if (!anime) return 1;
    if (isAnimeUnreleased(anime) || isUnavailableStream || isAwaitingInitialAvailScan) {
      return 0;
    }
    const baseOfficial = officialAiredEps || anime.episodes || 1;
    return computeEffectiveEpisodeCount({
      anime,
      officialAired: baseOfficial,
      verifiedState: activeVerifiedEpState,
      downloadedMaxEp: savedEpInfo.maxEp,
    });
  }, [anime, isUnavailableStream, isAwaitingInitialAvailScan, officialAiredEps, activeVerifiedEpState, savedEpInfo.maxEp]);

  const scraperPendingNotice = useMemo(() => {
    if (!anime?.id || !needsScraperEpVerify || !activeVerifiedEpState?.confident) return null;
    if (typeof activeVerifiedEpState.count !== 'number') return null;
    const baseOfficial = officialAiredEps || anime.episodes || 0;
    if (baseOfficial <= activeVerifiedEpState.count || activeVerifiedEpState.count <= 0) return null;
    const nextUnuploaded = activeVerifiedEpState.count + 1;
    const rangeStr = baseOfficial > nextUnuploaded
      ? `Episodes ${nextUnuploaded}–${baseOfficial}`
      : `Episode ${nextUnuploaded}`;
    const hasReliableOfficialCount = Boolean(
      (anime.status === 'RELEASING' && Number(anime.nextAiringEpisode?.episode) > 1) ||
      (anime.status === 'RELEASING' &&
        anime.nextAiringEpisode?.episode === 1 &&
        Number(anime.nextAiringEpisode?.airingAt) > 0 &&
        Number(anime.nextAiringEpisode.airingAt) * 1000 <= Date.now()) ||
      anime.status === 'FINISHED'
    );
    return hasReliableOfficialCount
      ? `${rangeStr} released officially — awaiting upload on streaming servers.`
      : `${rangeStr} not available on streaming servers yet — showing ${activeVerifiedEpState.count} playable.`;
  }, [anime?.id, anime?.status, anime?.nextAiringEpisode, anime?.episodes, needsScraperEpVerify, activeVerifiedEpState, officialAiredEps]);

  const allEps = useMemo(() => {
    if (totalEps <= 0) return [];
    const verifiedList = (
      activeVerifiedEpState?.confident &&
      Array.isArray(activeVerifiedEpState.episodes) &&
      activeVerifiedEpState.episodes.length > 0 &&
      !isAwaitingInitialAvailScan
    ) ? activeVerifiedEpState.episodes : null;
    if (!verifiedList) {
      return Array.from({ length: totalEps }, (_, i) => i + 1);
    }
    const set = new Set();
    for (let i = 0; i < verifiedList.length; i++) {
      const n = Number(verifiedList[i]);
      if (Number.isInteger(n) && n >= 1 && n <= totalEps) set.add(n);
    }
    for (let i = 0; i < (savedEpInfo.eps?.length || 0); i++) {
      const n = Number(savedEpInfo.eps[i]);
      if (Number.isInteger(n) && n >= 1 && n <= totalEps) set.add(n);
    }
    if (set.size === 0) {
      return Array.from({ length: totalEps }, (_, i) => i + 1);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [totalEps, activeVerifiedEpState, isAwaitingInitialAvailScan, savedEpInfo.eps]);
  const watchedEps = useMemo(() => {
    const keys = Object.keys(animeProgress || {});
    return new Set(keys.map(Number).filter(Boolean));
  }, [animeProgress]);
  const recentItem = useMemo(() => recentlyViewed.find(r => String(r.id) === String(anime?.id)), [recentlyViewed, anime?.id]);
  const rawResumeEp = recentItem?.lastEp || 1;
  const resumeEp = totalEps > 0 ? Math.min(rawResumeEp, totalEps) : rawResumeEp;
  const resolvedViewMode = epViewMode || (allEps.length <= 24 ? 'list' : 'grid');
  const totalEpPages = Math.max(1, Math.ceil(allEps.length / EPISODES_PER_PAGE));

  useEffect(() => {
    const idx = allEps.indexOf(Number(resumeEp));
    if (idx >= 0) {
      setEpPage(Math.floor(idx / EPISODES_PER_PAGE));
    }
  }, [resumeEp, allEps]);

  const filteredEps = useMemo(() => {
    const q = epJump.trim();
    if (q) {
      return allEps.filter(ep => String(ep).includes(q));
    }
    if (allEps.length <= EPISODES_PER_PAGE) return allEps;
    return allEps.slice(epPage * EPISODES_PER_PAGE, (epPage + 1) * EPISODES_PER_PAGE);
  }, [allEps, epJump, epPage]);

  const hasDub = useMemo(() => Boolean(anime?.id && checkAnimeDubFromCache(anime, 1) === true), [anime]);

  const prewarmedDetailKeyRef = useRef('');
  useEffect(() => {
    if (!contentReady || !anime?.id || !resumeEp || resumeEp <= 0) return;
    if (isAnimeUnreleased(anime) || isUnavailableStream || isAwaitingInitialAvailScan) return;
    const key = `${anime.id}_${resumeEp}`;
    if (prewarmedDetailKeyRef.current === key) return;
    prewarmedDetailKeyRef.current = key;
    prewarmEpisodeForPlayback(anime, resumeEp);
  }, [contentReady, anime, resumeEp, isUnavailableStream, isAwaitingInitialAvailScan]);

  const playEpisode = useCallback((epNum) => {
    if (!anime) return;
    haptic.medium();
    const offlineEp = downloadManager.getDownloadedEpisode(anime.id, epNum);
    if (offlineEp?.filePath) {
      navigation.navigate('Player', {
        anime,
        episode: epNum,
        subOrDub: offlineEp.track || 'sub',
        localFileUri: downloadManager.resolvePlayableUri(offlineEp.filePath),
        localSubtitlePath: offlineEp.subtitlePath || null,
        subtitles: offlineEp.subtitles || [],
      });
      return;
    }
    prewarmEpisodeForPlayback(anime, epNum);
    navigation.navigate('Player', { anime, episode: epNum });
  }, [anime, navigation]);

  const openRecommendation = useCallback((recAnime) => {
    navigation.push('Detail', { id: recAnime.id, anime: recAnime });
  }, [navigation]);

  useEffect(() => {
    if (anime && route.params?.autoPlayEp && !autoPlayedRef.current) {
      autoPlayedRef.current = true;
      playEpisode(route.params.autoPlayEp);
    }
  }, [anime, route.params?.autoPlayEp, playEpisode]);

  const recommendations = useMemo(
    () => (anime?.recommendations?.nodes || []).map(n => n.mediaRecommendation).filter(Boolean),
    [anime?.recommendations?.nodes]
  );
  const characters = useMemo(() => anime?.characters?.edges || [], [anime?.characters?.edges]);

  const gridItemW = Math.floor((width - padH * 2 - GRID_GAP * (epGridCols - 1)) / epGridCols);
  const thumbW = isNarrow ? 94 : Math.min(112, Math.round(width * 0.28));
  const thumbH = Math.round((thumbW * 9) / 16);
  const epProgressMap = animeProgress || {};

  const listData = useMemo(() => {
    if (!contentReady) return [];
    if (activeTab === 'Episodes') {
      if (resolvedViewMode === 'list') {
        return filteredEps.map(ep => ({ kind: 'ep', ep }));
      }
      if (filteredEps.length === 0) return [];
      const cols = Math.max(1, epGridCols || 5);
      const rows = [];
      for (let i = 0; i < filteredEps.length; i += cols) {
        rows.push({
          kind: 'grid',
          rowIdx: rows.length,
          eps: filteredEps.slice(i, i + cols),
        });
      }
      return rows;
    }
    if (activeTab === 'Characters') {
      return characters.map((edge, idx) => ({ kind: 'char', edge, idx }));
    }
    return [];
  }, [contentReady, activeTab, resolvedViewMode, filteredEps, epGridCols, characters]);

  const renderVirtualItem = useCallback(
    ({ item }) => {
      if (item.kind === 'ep') {
        const ep = item.ep;
        const key = `${ep}_${downloadAudioTrack}`;
        return (
          <View style={{ paddingHorizontal: padH, marginBottom: 8 }}>
            <EpisodeListRow
              ep={ep}
              currentEp={resumeEp}
              isWatched={watchedEps?.has?.(Number(ep)) || watchedEps?.has?.(String(ep))}
              isDl={downloadedSet?.has?.(key) || downloadedSet?.has?.(`${ep}_sub`)}
              dlPct={downloadProgress?.[key]}
              pct={getEpisodeProgressPct(epProgressMap, ep)}
              meta={getEpisodeMetaEntry(episodeMeta, ep)}
              animeCover={getCover(anime, 'thumb', thumbW)}
              thumbW={thumbW}
              thumbH={thumbH}
              accentColor={accentColor}
              theme={theme}
              onSelectEpisode={playEpisode}
              onDownloadEpisode={handleDownloadClick}
            />
          </View>
        );
      }

      if (item.kind === 'grid') {
        return (
          <View style={{ paddingHorizontal: padH, marginBottom: GRID_GAP }}>
            <EpisodeCompactGrid
              filteredEps={item.eps}
              currentEp={resumeEp}
              watchedEps={watchedEps}
              downloadedSet={downloadedSet}
              downloadProgress={downloadProgress}
              downloadAudioTrack={downloadAudioTrack}
              progressMap={epProgressMap}
              gridItemW={gridItemW}
              accentColor={accentColor}
              theme={theme}
              onSelectEpisode={playEpisode}
            />
          </View>
        );
      }

      const { edge } = item;
      const ch = edge.node;
      const va = edge.voiceActors?.[0];
      return (
        <View style={{ paddingHorizontal: padH, marginBottom: 10 }}>
          <View style={[styles.charRowCard, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
            <View style={styles.charSideLeft}>
              <FadeImage
                source={{ uri: ch?.image?.large || ch?.image?.medium }}
                style={styles.charAvatar}
                resizeMode="cover"
                isDarkMode={isDarkMode}
                placeholderColor={theme.imagePlaceholder}
                recyclingKey={`ch_${ch?.id}`}
                transition={0}
              />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={[styles.charName, { color: theme.textPrimary }]} numberOfLines={2}>
                  {ch?.name?.full || 'Character'}
                </Text>
                <Text style={[styles.charRole, { color: theme.textMuted }]}>
                  {edge.role || 'Supporting'}
                </Text>
              </View>
            </View>

            {va ? (
              <View style={styles.charSideRight}>
                <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-end', gap: 2 }}>
                  <Text style={[styles.charName, { color: theme.textPrimary, textAlign: 'right' }]} numberOfLines={2}>
                    {va.name?.full}
                  </Text>
                  <Text style={[styles.charRole, { color: theme.textMuted }]}>
                    {va.languageV2 || 'Japanese'}
                  </Text>
                </View>
                <FadeImage
                  source={{ uri: va.image?.large || va.image?.medium }}
                  style={styles.charAvatar}
                  resizeMode="cover"
                  isDarkMode={isDarkMode}
                  placeholderColor={theme.imagePlaceholder}
                  recyclingKey={`va_${va.id || va.name?.full}`}
                  transition={0}
                />
              </View>
            ) : null}
          </View>
        </View>
      );
    },
    [
      padH,
      gridItemW,
      downloadAudioTrack,
      resumeEp,
      watchedEps,
      downloadedSet,
      downloadProgress,
      epProgressMap,
      episodeMeta,
      anime,
      thumbW,
      thumbH,
      accentColor,
      theme,
      playEpisode,
      handleDownloadClick,
    ]
  );

  const title = anime ? getTitle(anime) : '';
  const altTitle = anime
    ? (anime.title?.english && anime.title.english !== title
      ? anime.title.english
      : (anime.title?.romaji && anime.title.romaji !== title
        ? anime.title.romaji
        : (anime.title?.native && anime.title.native !== title ? anime.title.native : null)))
    : null;
  const isWideDetail = width >= 760;
  const heroBoxHeight = isWideDetail
    ? Math.min(Math.max(Math.round(height * 0.29), 220), 265) + insets.top
    : Math.min(Math.max(Math.round(height * 0.28), 220), 270) + insets.top;
  const mobilePosterH = Math.round((heroBoxHeight - insets.top - 38) * 0.88);
  const heroPosterW = isWideDetail
    ? Math.min(232, Math.max(182, Math.round(width * 0.175)))
    : Math.min(Math.round(mobilePosterH * 0.69), Math.round(width * 0.36));
  const heroPosterH = isWideDetail ? Math.round(heroPosterW * 1.44) : mobilePosterH;
  const desktopOverlap = isWideDetail
    ? Math.max(96, Math.min(Math.round(heroPosterH * 0.48), heroBoxHeight - (insets.top + 68)))
    : 0;
  const cover = anime ? getCover(anime, 'detail', heroPosterW) : null;
  const heroBg = anime ? (anime.bannerImage || getCover(anime, 'hero', width)) : null;
  const score = anime?.averageScore ? (anime.averageScore / 10).toFixed(1) : null;
  const genres = useMemo(() => (anime ? getDisplayGenresOrTags(anime, [], 4) : []), [anime]);
  const studio = anime?.studios?.nodes?.find(s => s.isAnimationStudio)?.name || anime?.studios?.nodes?.[0]?.name || null;
  const synopsis = anime ? cleanSynopsis(anime.description) : '';
  const watchlistItem = anime ? getWatchlistItem(anime.id) : null;
  const inList = anime ? isInWatchlist(anime.id) : false;
  const faved = anime ? isFavorite(anime.id) : false;

  const handleToggleReminder = () => {
    if (!anime) return;
    haptic.selection();
    const nextState = toggleReminder(
      anime,
      anime.nextAiringEpisode?.episode,
      anime.nextAiringEpisode?.airingAt
    );
    showToast(nextState ? `Reminder set for Episode ${anime.nextAiringEpisode?.episode || 1}!` : 'Reminder cancelled');
  };

  const renderHeader = () => {
    const posterCardNode = (
      <Animated.View
        style={[
          styles.posterCardWrap,
          isWideDetail && styles.posterCardShadow,
          {
            width: heroPosterW,
            height: heroPosterH,
            backgroundColor: theme.imagePlaceholder,
            borderColor: theme.borderActive,
            flexShrink: 0,
          },
          heroPosterStyle,
        ]}
      >
        <FadeImage
          source={cover ? { uri: cover } : undefined}
          style={styles.posterImg}
          resizeMode="cover"
          isDarkMode={isDarkMode}
          placeholderColor={theme.imagePlaceholder}
          recyclingKey={`detail_poster_${anime.id}_${heroPosterW}`}
          priority="high"
          transition={0}
        />
      </Animated.View>
    );

    const actionRowNode = (
      <View style={[styles.actionRow, isWideDetail && styles.actionRowDesktop]}>
        <PremiumButton
          title={
            isCheckingAvailability
              ? 'Checking Streams...'
              : totalEps > 0
                ? (resumeEp > 1 ? `Resume Ep ${resumeEp}` : 'Play')
                : isAwaitingScraperLagZero
                  ? (reminded ? 'Awaiting Upload · Alert Set' : 'Awaiting Server Upload')
                  : isUnavailableStream
                    ? (reminded ? 'Awaiting Release · Alert Set' : 'Not Streaming Yet · Notify')
                    : (reminded ? 'Coming Soon · Alert Set' : 'Coming Soon · Notify')
          }
          variant="primary"
          pill
          size="md"
          disabled={isCheckingAvailability}
          isDarkMode={isDarkMode}
          accentColor={accentColor}
          leftIcon={
            isCheckingAvailability ? (
              <Clock size={16} color={theme.onAccent} />
            ) : totalEps > 0 ? (
              <Play size={16} color={theme.onAccent} fill={theme.onAccent} />
            ) : (
              <Bell size={16} color={theme.onAccent} />
            )
          }
          onPress={() => {
            if (isCheckingAvailability) return;
            if (totalEps > 0) playEpisode(resumeEp);
            else handleToggleReminder();
          }}
          style={isWideDetail ? styles.desktopPlayBtn : { flex: 1 }}
        />

        {totalEps > 0 ? (
          <View style={{ position: 'relative' }}>
            <FloatingCircleButton
              isDarkMode={isDarkMode}
              size={46}
              accentColor={accentColor}
              accessibilityLabel={savedEpCount > 0 ? `Downloads, ${savedEpCount} saved` : 'Download episodes'}
              onPress={() => { haptic.light(); setDownloadModalOpen(true); }}
            >
              <Download size={18} color={accentColor} />
            </FloatingCircleButton>
            {savedEpCount > 0 ? (
              <View pointerEvents="none" style={[styles.actionCountDot, { backgroundColor: accentColor, borderWidth: 1.5, borderColor: theme.bgDeep }]}>
                <Text style={styles.actionCountDotText}>{savedEpCount}</Text>
              </View>
            ) : null}
          </View>
        ) : null}

        <FloatingCircleButton
          isDarkMode={isDarkMode}
          size={46}
          active={inList}
          accentColor={accentColor}
          accessibilityLabel={inList ? `Watchlist status: ${watchlistItem?.status || 'Plan to Watch'}` : 'Add to My List'}
          onPress={() => {
            haptic.light();
            setStatusSheetOpen(true);
          }}
        >
          {inList ? <Check size={18} color={theme.onAccent} strokeWidth={2.5} /> : <Bookmark size={18} color={theme.textPrimary} />}
        </FloatingCircleButton>

        <FloatingCircleButton
          isDarkMode={isDarkMode}
          size={46}
          active={faved}
          accentColor={faved ? theme.danger : accentColor}
          accessibilityLabel={faved ? 'Remove from Favorites' : 'Add to Favorites'}
          onPress={() => {
            haptic.medium();
            const nextFav = toggleFavorite(anime);
            showToast(nextFav ? 'Added to Favorites' : 'Removed from Favorites');
          }}
        >
          <Heart
            size={18}
            color={faved ? '#FFFFFF' : theme.textPrimary}
            fill={faved ? '#FFFFFF' : 'transparent'}
          />
        </FloatingCircleButton>
      </View>
    );

    const detailsInfoContent = (
      <>
        <Text style={[styles.title, { color: theme.textPrimary, fontSize: isWideDetail ? 26 : (isNarrow ? 19 : 22), lineHeight: isWideDetail ? 32 : 27 }]}>
          {title}
        </Text>
        {altTitle ? (
          <Text style={[styles.altTitle, { color: theme.textSecondary }]} numberOfLines={1}>
            {altTitle}
          </Text>
        ) : null}

        <View style={styles.metaRow}>
          {score ? (
            <View style={styles.scoreWrap}>
              <Star size={14} color={theme.star} fill={theme.star} />
              <Text style={[styles.scoreText, { color: theme.star }]}>{score}</Text>
            </View>
          ) : null}

          <Text style={[styles.metaItem, { color: theme.textSecondary }]}>
            {[
              anime.format ? anime.format.replace('_', ' ') : 'TV',
              anime.seasonYear || anime.startDate?.year || null,
              totalEps > 0
                ? `${totalEps} ${totalEps === 1 ? 'ep' : 'eps'} ready${anime.episodes && anime.episodes > totalEps ? ` / ${anime.episodes}` : ''}`
                : ((isUnavailableStream || isAwaitingScraperLagZero) ? 'Awaiting online upload' : (isCheckingAvailability ? 'Checking availability...' : 'Upcoming')),
            ].filter(Boolean).join(' · ')}
          </Text>
        </View>
        {cacheAgeLabel && !loading ? (
          <Text style={{ fontSize: 11, color: theme.textMuted, marginTop: -2 }}>
            {`Synced ${cacheAgeLabel} · Pull down to refresh`}
          </Text>
        ) : null}

        {anime.nextAiringEpisode ? (
          <View
            style={[
              styles.airingCard,
              isWideDetail && { maxWidth: 560 },
              { backgroundColor: hexToRgba(accentColor, isDarkMode ? 0.11 : 0.08), borderColor: hexToRgba(accentColor, 0.28) },
            ]}
          >
            <View style={styles.airingLeft}>
              <View style={[styles.airingIcon, { backgroundColor: hexToRgba(accentColor, 0.18) }]}>
                <Clock size={15} color={accentColor} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[styles.airingHeading, { color: theme.textPrimary }]} numberOfLines={1}>
                  Episode {anime.nextAiringEpisode.episode} Airing Soon
                </Text>
                <Text style={[styles.airingSub, { color: theme.textSecondary }]} numberOfLines={1}>
                  {formatAiringLabel(anime.nextAiringEpisode)}
                </Text>
              </View>
            </View>

            <PremiumPill
              label={reminded ? 'Alert Set' : 'Remind'}
              active={reminded}
              variant={reminded ? 'filled' : 'soft'}
              size="sm"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              hapticType="medium"
              leftIcon={
                reminded
                  ? <BellRing size={12} color={theme.onAccent} />
                  : <Bell size={12} color={isDarkMode ? theme.accentLight : theme.accentDeep} />
              }
              onPress={handleToggleReminder}
            />
          </View>
        ) : null}

        {actionRowNode}

        <View style={{ gap: 6 }}>
          <Text style={[styles.genreStudio, { color: theme.textSecondary }]}>
            <Text style={{ fontFamily: FONTS.sansBold, color: theme.textPrimary }}>Genre: </Text>
            {genres.length > 0 ? genres.join(', ') : 'Anime'}
            {studio ? ` · Studio: ${studio}` : ''}
          </Text>

          {loading && !anime.description ? (
            <View style={{ gap: 8, marginTop: 4 }}>
              <FluidSkeletonBox width="100%" height={14} borderRadius={6} isDarkMode={isDarkMode} />
              <FluidSkeletonBox width="92%" height={14} borderRadius={6} isDarkMode={isDarkMode} />
              <FluidSkeletonBox width="68%" height={14} borderRadius={6} isDarkMode={isDarkMode} />
            </View>
          ) : (
            <Text
              numberOfLines={descExpanded ? undefined : (isWideDetail ? 5 : 4)}
              style={[styles.synopsis, { color: theme.textSecondary }]}
            >
              {synopsis}
            </Text>
          )}

          {synopsis.length > 140 ? (
            <PremiumPill
              label={descExpanded ? 'View Less' : 'View More'}
              active
              variant="soft"
              size="sm"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              rightIcon={
                descExpanded ? (
                  <ChevronUp size={13} color={isDarkMode ? theme.accentLight : theme.accentDeep} />
                ) : (
                  <ChevronDown size={13} color={isDarkMode ? theme.accentLight : theme.accentDeep} />
                )
              }
              onPress={() => setDescExpanded(e => !e)}
              style={{ alignSelf: 'flex-start', marginTop: 2 }}
            />
          ) : null}
        </View>
      </>
    );

    return (
      <View>
        <View style={[styles.heroWrap, { height: heroBoxHeight, paddingTop: Math.max(insets.top, 20) + 42, paddingHorizontal: padH }]}>
          {heroBg ? (
            <FadeImage
              source={{ uri: heroBg }}
              style={[StyleSheet.absoluteFill, { opacity: anime.bannerImage ? 0.45 : 0.24 }]}
              resizeMode="cover"
              isDarkMode={isDarkMode}
              placeholderColor={theme.imagePlaceholder}
              showPlaceholderIcon={false}
              priority="high"
              transition={0}
            />
          ) : null}

          <LinearGradient
            colors={[theme.headerGradTop, 'transparent']}
            locations={[0, 1]}
            style={styles.heroTopVignette}
          />

          <LinearGradient
            colors={[
              'transparent',
              isDarkMode ? 'rgba(4,4,10,0.82)' : 'rgba(243,244,248,0.86)',
              theme.bgDeep,
            ]}
            locations={[0.25, 0.72, 1]}
            style={StyleSheet.absoluteFill}
          />

          {!isWideDetail ? posterCardNode : null}
        </View>

        {isWideDetail ? (
          <View style={[styles.desktopHeroRow, { paddingHorizontal: padH, marginTop: -desktopOverlap }]}>
            {posterCardNode}
            <View style={[styles.desktopInfoCol, { paddingTop: Math.max(8, Math.round(desktopOverlap * 0.28)) }]}>
              {detailsInfoContent}
            </View>
          </View>
        ) : (
          <View style={[styles.infoBlock, { paddingHorizontal: padH }]}>
            {detailsInfoContent}
          </View>
        )}

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ marginTop: isWideDetail ? 18 : 14 }}
          contentContainerStyle={[styles.tabBarPillInner, { paddingHorizontal: padH }]}
        >
          {[
            { id: 'Episodes', label: `Episodes (${allEps.length})` },
            { id: 'More like this', label: 'More like this' },
            { id: 'Comments', label: 'Comments' },
            { id: 'Characters', label: 'Characters' },
          ].map(tab => {
            const active = activeTab === tab.id;
            return (
              <PremiumPill
                key={tab.id}
                label={tab.label}
                active={active}
                variant={active ? 'filled' : 'soft'}
                size="md"
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                onPress={() => setActiveTab(tab.id)}
              />
            );
          })}
        </ScrollView>

        {activeTab === 'Episodes' && scraperPendingNotice ? (
          <View
            style={{
              marginHorizontal: padH,
              marginTop: 10,
              paddingHorizontal: 12,
              paddingVertical: 10,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: theme.border,
              backgroundColor: theme.cardBg,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Clock size={15} color={accentColor} />
              <Text style={[TYPE.bodyCompact, { color: theme.textSecondary, flex: 1, fontSize: 12 }]}>
                {scraperPendingNotice}
              </Text>
            </View>
            <PremiumPill
              label={activeVerifiedEpState?.loading ? 'Checking...' : 'Check'}
              active
              variant="soft"
              size="sm"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              onPress={() => runVerifiedEpisodeCheck(true)}
            />
          </View>
        ) : null}
      </View>
    );
  };

  const renderFooter = () => {
    if (activeTab === 'Episodes') {
      if (!contentReady) {
        return (
          <View style={{ paddingHorizontal: padH, paddingTop: 14, gap: 10 }}>
            {[1, 2, 3].map((k) => (
              <FluidSkeletonBox key={k} width="100%" height={68} borderRadius={14} isDarkMode={isDarkMode} />
            ))}
          </View>
        );
      }
      if (allEps.length === 0) {
        if (loading && !anime?.characters) {
          return (
            <View style={{ paddingHorizontal: padH, paddingTop: 14, gap: 10 }}>
              {[1, 2, 3].map((k) => (
                <FluidSkeletonBox key={k} width="100%" height={68} borderRadius={14} isDarkMode={isDarkMode} />
              ))}
            </View>
          );
        }
        if (isCheckingAvailability) {
          return (
            <View style={{ paddingHorizontal: padH, paddingVertical: 24, minHeight: 224, alignItems: 'center', justifyContent: 'center', gap: 10 }}>
              <Clock size={26} color={theme.textMuted} />
              <Text style={[TYPE.bodyCompact, { color: theme.textPrimary, textAlign: 'center', fontFamily: FONTS.sansBold }]}>
                Scanning Streaming Servers...
              </Text>
              <Text style={[TYPE.bodyCompact, { color: theme.textMuted, textAlign: 'center', maxWidth: 320 }]}>
                Checking available servers and episodes before loading playback.
              </Text>
            </View>
          );
        }
        if (isUnavailableStream || isAwaitingScraperLagZero) {
          return (
            <View style={{ paddingHorizontal: padH, paddingVertical: 24, minHeight: 224, alignItems: 'center', justifyContent: 'center', gap: 10 }}>
              <Clock size={26} color={theme.textMuted} />
              <Text style={[TYPE.bodyCompact, { color: theme.textPrimary, textAlign: 'center', fontFamily: FONTS.sansBold }]}>
                {isAwaitingScraperLagZero
                  ? 'Awaiting Streaming Server Upload'
                  : (anime?.format === 'MOVIE' ? 'Awaiting Streaming Release' : 'No Streaming Servers Available Yet')}
              </Text>
              <Text style={[TYPE.bodyCompact, { color: theme.textMuted, textAlign: 'center', maxWidth: 320 }]}>
                {isAwaitingScraperLagZero
                  ? 'This episode aired officially, but scraping servers have not uploaded a copy yet. Check back soon or refresh below.'
                  : `No online source has uploaded this ${anime?.format === 'MOVIE' ? 'movie' : 'title'} yet (common for recent theater releases & new announcements).`}
              </Text>
              <PremiumPill
                label={(checkingRefresh || activeVerifiedEpState?.loading) ? 'Checking...' : 'Check Again'}
                active
                variant="soft"
                size="sm"
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                onPress={() => {
                  if (needsAvailabilityCheck) runAvailabilityCheck(true);
                  if (needsScraperEpVerify) runVerifiedEpisodeCheck(true);
                }}
              />
            </View>
          );
        }
        return (
          <View style={{ paddingHorizontal: padH, paddingVertical: 28, minHeight: 224, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={[TYPE.bodyCompact, { color: theme.textMuted }]}>
              No episodes aired yet. Enable Remind above to get notified when Episode 1 releases.
            </Text>
          </View>
        );
      }
      if (filteredEps.length === 0) {
        return (
          <View style={{ paddingHorizontal: padH, paddingVertical: 28, minHeight: 224, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={[TYPE.bodyCompact, { color: theme.textMuted }]}>No matching episode found</Text>
          </View>
        );
      }
      return null;
    }

    if (activeTab === 'More like this') {
      return (
        <View key="tab_rec" style={[styles.tabBody, { paddingHorizontal: padH }]}>
          <View style={[styles.recGrid, { gap: posterGridGap }]}>
            {recommendations.map(rec => (
              <AnimeCard
                key={rec.id}
                anime={rec}
                width={posterCardW}
                height={posterCardH}
                isDarkMode={isDarkMode}
                onPress={openRecommendation}
              />
            ))}
            {recommendations.length === 0 ? (
              <Text style={[TYPE.bodyCompact, { color: theme.textSecondary }]}>No related titles available.</Text>
            ) : null}
          </View>
        </View>
      );
    }

    if (activeTab === 'Comments') {
      return (
        <View key="tab_comments" style={[styles.tabBody, { paddingHorizontal: padH }]}>
          <CommentSection animeId={anime.id} episode={resumeEp} />
        </View>
      );
    }

    if (activeTab === 'Characters' && characters.length === 0) {
      return (
        <View key="tab_chars_empty" style={[styles.tabBody, { paddingHorizontal: padH }]}>
          <Text style={[TYPE.bodyCompact, { color: theme.textSecondary }]}>No character information available.</Text>
        </View>
      );
    }

    return null;
  };

  const listHeaderEl = useMemo(
    () => (anime ? renderHeader() : null),
    [
      anime,
      heroBoxHeight,
      insets.top,
      heroBg,
      isDarkMode,
      theme,
      heroPosterW,
      heroPosterH,
      isWideDetail,
      desktopOverlap,
      heroPosterStyle,
      cover,
      padH,
      title,
      isNarrow,
      altTitle,
      score,
      cacheAgeLabel,
      totalEps,
      reminded,
      accentColor,
      resumeEp,
      savedEpCount,
      genres,
      studio,
      descExpanded,
      synopsis,
      inList,
      watchlistItem?.status,
      faved,
      activeTab,
      allEps.length,
      loading,
      isUnavailableStream,
      isCheckingAvailability,
      isAwaitingScraperLagZero,
      scraperPendingNotice,
      activeVerifiedEpState?.loading,
      runVerifiedEpisodeCheck,
    ]
  );

  const listFooterEl = useMemo(
    () => (anime ? renderFooter() : null),
    [
      anime,
      contentReady,
      loading,
      activeTab,
      resolvedViewMode,
      filteredEps,
      padH,
      theme,
      resumeEp,
      watchedEps,
      downloadedSet,
      downloadProgress,
      downloadAudioTrack,
      epProgressMap,
      gridItemW,
      accentColor,
      playEpisode,
      recommendations,
      posterGridGap,
      posterCardW,
      posterCardH,
      isDarkMode,
      navigation,
      characters.length,
      isUnavailableStream,
      isCheckingAvailability,
      isAwaitingScraperLagZero,
      checkingRefresh,
      activeVerifiedEpState?.loading,
      runAvailabilityCheck,
      runVerifiedEpisodeCheck,
    ]
  );

  if (!anime && loading) {
    return (
      <View style={[styles.container, { backgroundColor: theme.bgDeep, paddingHorizontal: padH, paddingTop: Math.max(insets.top, 20) + 56, gap: 16 }]}>
        <View style={{ alignItems: 'center', marginBottom: 4 }}>
          <FluidSkeletonBox width={144} height={206} borderRadius={16} isDarkMode={isDarkMode} />
        </View>
        <FluidSkeletonBox width="78%" height={24} borderRadius={8} isDarkMode={isDarkMode} />
        <FluidSkeletonBox width="52%" height={14} borderRadius={6} isDarkMode={isDarkMode} />
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <FluidSkeletonBox width="58%" height={46} borderRadius={23} isDarkMode={isDarkMode} />
          <FluidSkeletonBox width={46} height={46} borderRadius={23} isDarkMode={isDarkMode} />
          <FluidSkeletonBox width={46} height={46} borderRadius={23} isDarkMode={isDarkMode} />
        </View>
        <FluidSkeletonBox width="100%" height={70} borderRadius={12} isDarkMode={isDarkMode} />
        <View style={{ gap: 10 }}>
          {[1, 2, 3].map((k) => (
            <FluidSkeletonBox key={k} width="100%" height={68} borderRadius={14} isDarkMode={isDarkMode} />
          ))}
        </View>
      </View>
    );
  }

  if (!anime) {
    return (
      <View style={[styles.centerLoad, { backgroundColor: theme.bgDeep, padding: 24, gap: 14 }]}>
        <Text style={[TYPE.rowTitle, { color: theme.textPrimary, fontSize: 16 }]}>
          {error || 'Anime not found'}
        </Text>
        <SpringPressable
          onPress={() => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('MainTabs'))}
          style={[styles.playHalfBtn, { backgroundColor: accentColor, paddingHorizontal: 24, flex: 0 }]}
        >
          <Text style={styles.playHalfText}>Go Back</Text>
        </SpringPressable>
      </View>
    );
  }

  const RootContainer = Platform.OS === 'ios' ? KeyboardAvoidingView : View;
  const rootContainerProps = Platform.OS === 'ios' ? { behavior: 'padding' } : {};

  return (
    <RootContainer
      {...rootContainerProps}
      style={[styles.container, { backgroundColor: theme.bgDeep }]}
    >
      <FlashList
        data={listData}
        keyExtractor={(item) => (
          item.kind === 'ep'
            ? `ep_${item.ep}`
            : item.kind === 'grid'
              ? `gr_${item.rowIdx}`
              : `ch_${item.edge?.node?.id}_${item.idx}`
        )}
        getItemType={getDetailItemType}
        renderItem={renderVirtualItem}
        renderScrollComponent={renderScroll}
        ListHeaderComponent={
          <DetailListHeader
            heroEl={listHeaderEl}
            showToolbar={Boolean(anime && activeTab === 'Episodes' && allEps.length > 0)}
            padH={padH}
            allEpsLength={allEps.length}
            totalPages={totalEpPages}
            page={epPage}
            onPageChange={setEpPage}
            epJump={epJump}
            onEpJumpChange={setEpJump}
            viewMode={resolvedViewMode}
            onViewModeChange={setEpViewMode}
            accentColor={accentColor}
            theme={theme}
          />
        }
        ListFooterComponent={listFooterEl}
        drawDistance={450}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              if (anime?.id) {
                evictLocalCache(anime.id);
              }
              const tasks = [refresh()];
              if (anime?.id) {
                if (needsAvailabilityCheck) {
                  tasks.push(runAvailabilityCheck(true));
                } else {
                  tasks.push(
                    getSlugMapping(anime.id, {
                      title: anime?.title?.english || anime?.title?.romaji,
                      english: anime?.title?.english,
                      romaji: anime?.title?.romaji,
                      format: anime?.format,
                      isMovie: anime?.format === 'MOVIE',
                    }).catch(() => null)
                  );
                }
                if (needsScraperEpVerify) {
                  tasks.push(runVerifiedEpisodeCheck(true));
                }
                tasks.push(
                  fetchEpisodeMetadata(anime.id, anime.idMal || null, true)
                    .then((meta) => { if (meta) setEpisodeMeta(meta); })
                    .catch(() => {})
                );
              }
              const [updated] = await Promise.all(tasks);
              showToast(updated ? 'Anime info refreshed' : 'Could not refresh — check connection');
            }}
            tintColor={accentColor}
            colors={[accentColor]}
            progressViewOffset={Math.max(insets.top, 20) + 56}
          />
        }
        contentContainerStyle={{ paddingBottom: stackBottomPad }}
      />

      <View style={[styles.topBarFixed, { paddingTop: Math.max(insets.top, 20) + 8, paddingHorizontal: padH }]}>
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: theme.headerGradTop,
              borderBottomWidth: 1,
              borderBottomColor: theme.headerBorder,
            },
            topBarBgStyle,
          ]}
        />

        <FloatingCircleButton
          isDarkMode={isDarkMode}
          size={38}
          accessibilityLabel="Go back"
          onPress={() => {
            haptic.light();
            if (navigation.canGoBack()) navigation.goBack();
            else navigation.navigate('MainTabs');
          }}
        >
          <ArrowLeft size={19} color={theme.textPrimary} />
        </FloatingCircleButton>

        <Animated.Text
          numberOfLines={1}
          style={[
            styles.stickyTitle,
            { color: theme.textPrimary },
            topTitleStyle,
          ]}
        >
          {title}
        </Animated.Text>

        <View style={{ flexDirection: 'row', gap: 10 }}>
          <FloatingCircleButton
            isDarkMode={isDarkMode}
            size={38}
            active={inList}
            accentColor={accentColor}
            accessibilityLabel="Manage My List status"
            onPress={() => {
              haptic.light();
              setStatusSheetOpen(true);
            }}
          >
            <Bookmark size={17} color={inList ? '#fff' : theme.textPrimary} fill={inList ? '#fff' : 'transparent'} />
          </FloatingCircleButton>

          <FloatingCircleButton
            isDarkMode={isDarkMode}
            size={38}
            accessibilityLabel={`Share ${title}`}
            onPress={() => {
              haptic.light();
              shareAnimeEntry(anime, title).catch(() => {});
            }}
          >
            <Share2 size={17} color={theme.textPrimary} />
          </FloatingCircleButton>
        </View>
      </View>

      <FastSheetModal visible={statusSheetOpen} onRequestClose={() => setStatusSheetOpen(false)}>
        <FrostedModalSurface
          variant="sheet"
          isDarkMode={isDarkMode}
          accentColor={accentColor}
          borderRadius={26}
          blurRadius={24}
          innerStyle={[styles.statusSheet, { paddingBottom: Math.max(insets.bottom, 24) }]}
        >
          <View style={styles.sheetHeader}>
            <Text style={[TYPE.modalTitle, { color: theme.textPrimary }]} numberOfLines={1}>Save to My List</Text>
            <FloatingCircleButton
              isDarkMode={isDarkMode}
              size={34}
              accentColor={accentColor}
              accessibilityLabel="Close watchlist sheet"
              onPress={() => setStatusSheetOpen(false)}
            >
              <X size={16} color={theme.textSecondary} />
            </FloatingCircleButton>
          </View>
          {['Watching', 'Plan to Watch', 'Completed', 'Dropped'].map((st) => {
            const active = inList && (watchlistItem?.status || 'Plan to Watch') === st;
            return (
              <PremiumButton
                key={st}
                variant={active ? 'subtle' : 'secondary'}
                size="md"
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                hapticType="selection"
                innerStyle={styles.sheetOptionInner}
                onPress={() => {
                  if (inList) updateWatchlistStatus(anime.id, st);
                  else addToWatchlist(anime, st);
                  setStatusSheetOpen(false);
                  showToast(`Saved as ${st}`);
                }}
              >
                <Text style={[TYPE.label, { color: active ? (isDarkMode ? theme.accentLight : theme.accentDeep) : theme.textPrimary, fontSize: 14 }]}>
                  {st}
                </Text>
                {active ? <Check size={16} color={isDarkMode ? theme.accentLight : theme.accentDeep} /> : null}
              </PremiumButton>
            );
          })}
          {inList ? (
            <PremiumButton
              title="Remove from My List"
              variant="danger"
              size="md"
              hapticType="medium"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              onPress={() => {
                const prevStatus = watchlistItem?.status || 'Plan to Watch';
                removeFromWatchlist(anime.id);
                setStatusSheetOpen(false);
                showToast('Removed from My List', {
                  label: 'Undo',
                  onPress: () => addToWatchlist(anime, prevStatus),
                });
              }}
              style={{ marginTop: 4 }}
            />
          ) : null}
        </FrostedModalSurface>
      </FastSheetModal>

      <DownloadListModal
        open={downloadModalOpen}
        onOpenChange={setDownloadModalOpen}
        anime={anime}
        allEps={allEps}
        downloadAudioTrack={downloadAudioTrack}
        onAudioTrackChange={setDownloadAudioTrack}
        downloadedSet={downloadedSet}
        downloadProgress={downloadProgress}
        failedSet={failedSet}
        onDownloadEpisode={handleDownloadClick}
        hasDub={hasDub}
      />

      <DownloadServerSheet
        data={serverPickerData}
        onClose={() => setServerPickerData(null)}
        onSelectServer={(srv, all, ep) => {
          const targetEp = ep ?? serverPickerData?.episode;
          if (!targetEp || !srv) return;
          startDownload(targetEp, srv, all);
        }}
      />

      <DownloadQualityModal data={qualityPickerData} />
    </RootContainer>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  centerLoad: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  heroWrap: {
    width: '100%',
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingBottom: 14,
    overflow: 'hidden',
  },
  heroTopVignette: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: '38%',
  },
  posterCardWrap: {
    borderRadius: 18,
    overflow: 'hidden',
    backgroundColor: '#12121e',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  posterCardShadow: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.45,
    shadowRadius: 22,
    elevation: 12,
  },
  desktopHeroRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 26,
    zIndex: 2,
  },
  desktopInfoCol: {
    flex: 1,
    minWidth: 0,
    gap: 11,
  },
  posterImg: { width: '100%', height: '100%' },
  infoBlock: { paddingTop: 4, gap: 11 },
  title: { ...TYPE.heroDisplay, fontSize: 22, lineHeight: 27 },
  altTitle: { ...TYPE.bodyCompact, marginTop: -5, opacity: 0.72 },
  metaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 7 },
  scoreWrap: { flexDirection: 'row', alignItems: 'center', gap: 3.5 },
  scoreText: { ...TYPE.numericBold, color: '#f5c518', fontSize: 13.5 },
  metaItem: { ...TYPE.meta, ...TYPE.numeric, fontSize: 12 },
  ratingBox: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: 1,
  },
  ratingBoxText: { ...TYPE.badge, fontSize: 10 },
  hdPill: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5 },
  hdPillText: { ...TYPE.badge, fontSize: 10 },
  airingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 13,
    backgroundColor: 'rgba(99,102,241,0.10)',
    borderWidth: 1,
    borderColor: 'rgba(99,102,241,0.28)',
    gap: 10,
  },
  airingLeft: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
  airingIcon: {
    width: 28,
    height: 28,
    borderRadius: 9,
    backgroundColor: 'rgba(99,102,241,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  airingHeading: { ...TYPE.rowTitle, fontSize: 12.5 },
  airingSub: { ...TYPE.meta, ...TYPE.numeric, fontSize: 11, marginTop: 1 },
  remindBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    flexShrink: 0,
  },
  remindBtnText: { ...TYPE.buttonCompact, color: '#fff', fontSize: 11 },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  actionRowDesktop: { gap: 10, marginTop: 2, flexWrap: 'wrap' },
  desktopPlayBtn: { minWidth: 196, maxWidth: 260, paddingHorizontal: 28 },
  playHalfBtn: {
    flex: 1,
    height: 46,
    borderRadius: 23,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  playHalfText: { ...TYPE.button, color: '#fff', fontSize: 14.5 },
  actionIconBtn: {
    width: 46,
    height: 46,
    borderRadius: 23,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  actionCountDot: {
    position: 'absolute',
    top: -3,
    right: -3,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  actionCountDotText: { ...TYPE.numericBold, color: '#fff', fontSize: 9.5 },
  statusSheet: {
    paddingHorizontal: 18,
    paddingTop: 18,
    gap: 8,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  genreStudio: { ...TYPE.meta, fontSize: 12, lineHeight: 18 },
  synopsis: { ...TYPE.body, fontSize: 13.5, lineHeight: 21 },
  sheetOptionInner: {
    width: '100%',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  tabBarPillInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  tabBody: { paddingTop: 14 },
  recGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  charRowCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 10,
    borderRadius: 14,
    borderWidth: 1,
    gap: 10,
  },
  charSideLeft: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 9 },
  charSideRight: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 9 },
  charAvatar: { width: 42, height: 56, borderRadius: 10, backgroundColor: '#1a1a28', flexShrink: 0 },
  charName: { ...TYPE.rowTitle, fontSize: 12.5 },
  charRole: { ...TYPE.meta, fontSize: 11 },
  topBarFixed: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 30,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 10,
  },
  stickyTitle: {
    ...TYPE.sectionTitle,
    flex: 1,
    fontSize: 15.5,
    textAlign: 'center',
    marginHorizontal: 12,
  },
});
