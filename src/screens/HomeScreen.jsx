import React, { useState, useEffect, useRef, useMemo, useCallback, memo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  FlatList,
  RefreshControl,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import Animated, {
  Easing,
  Extrapolation,
  cancelAnimation,
  interpolate,
  useAnimatedRef,
  useAnimatedStyle,
  useReducedMotion,
  useScrollOffset,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { X, ChevronRight, WifiOff, RefreshCw } from 'lucide-react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import {
  getHomeFeedWave1,
  getHomeFeedWave2,
  getTitle,
  getCover,
} from '../api/anilist.js';
import { getCachedData, setCachedData, hasRealCachedData, getCacheAgeLabel } from '../utils/cache.js';
import {
  getSessionValue,
  hasSessionFetched,
  setSessionValue,
} from '../utils/sessionMemory.js';
import { rankAnimeByKnn } from '../utils/knn.js';
import { isAnimeUnreleased, stampAnimeDubFlags, getVerifiedDisplayEpisodeCount } from '../utils/animeStreamUtils.js';
import { prefetchAnimeCovers } from '../utils/imagePrefetch.js';
import { fetchStaticHome, getCachedStaticHomeSync } from '../utils/staticCatalog.js';
import { useThemeApp, useRecentlyViewedApp, useAnimeProgress } from '../context/AppContext.jsx';
import { useResponsiveLayout } from '../utils/responsive.js';
import Header from '../components/Header.jsx';
import HeroCarousel from '../components/HeroCarousel.jsx';
import AnimeRow from '../components/AnimeRow.jsx';
import {
  SpringPressable,
  FadeImage,
  FluidSkeletonBox,
} from '../components/MotionPrimitives.jsx';
import { PremiumButton, PremiumPill } from '../components/PremiumUI.jsx';
import { getThemePalette, TYPE, RADIUS } from '../constants/theme.js';
import { haptic } from '../utils/haptics.js';
import {
  isHomeFirstLayoutCommitted,
  markHomeFirstLayout,
  schedulePostLaunchTask,
} from '../utils/transitionGate.js';

const getSectionItemType = (s) => s.itemType || s.type;
const keyExtractorCw = (i) => `cw_${i.id}`;
const HOME_VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 10 };
const HOME_ENTRANCE_EASE = Easing.bezier(0.22, 1, 0.36, 1);
let hasHomeColdEntranceRun = false;

const ContinueWatchingCard = memo(function ContinueWatchingCard({ item, onPress, onRemove, accentColor, theme, cardW, cardH }) {
  const title = getTitle(item);
  const cover = getCover(item, 'card', cardW);
  const ep = item.lastEp || 1;
  const totalEps = getVerifiedDisplayEpisodeCount(item);
  const animeProgress = useAnimeProgress(item?.id);
  const progressEntry = animeProgress?.[String(ep)] || null;
  const duration = progressEntry?.duration || 0;
  const elapsed = progressEntry?.time || 0;
  const hasSeekData = duration > 0 && elapsed > 2;
  const pct = hasSeekData ? Math.min(1, elapsed / duration) : 0;
  const minsLeft = hasSeekData ? Math.max(1, Math.round((duration - elapsed) / 60)) : null;

  return (
    <View style={[styles.cwWrap, { width: cardW, position: 'relative' }]}>
      <SpringPressable
        scrollFriendly
        scaleTo={0.96}
        accessibilityRole="button"
        accessibilityLabel={`Resume ${title} Episode ${ep}`}
        style={[
          styles.cwCard,
          {
            width: cardW,
            height: cardH,
            backgroundColor: theme.imagePlaceholder,
            borderColor: theme.border,
          },
        ]}
        onPress={() => onPress(item, ep)}
      >
        <FadeImage
          source={cover ? { uri: cover } : undefined}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
          isDarkMode={theme.bgDeep === '#04040a'}
          placeholderColor={theme.imagePlaceholder}
          recyclingKey={`cw_${item.id}`}
          transition={0}
        />
        <LinearGradient
          pointerEvents="none"
          colors={['transparent', 'rgba(6,6,12,0.72)']}
          locations={[0, 1]}
          style={styles.cwScrim}
        />

        <View style={styles.cwBottom}>
          <Text style={styles.cwEpText} numberOfLines={1}>
            EP {ep}{totalEps && totalEps > 1 ? ` / ${totalEps}` : ''}
            {minsLeft ? ` · ${minsLeft}m` : ''}
          </Text>
          {hasSeekData ? (
            <View style={styles.cwTrack}>
              <View style={[styles.cwFill, { width: `${Math.round(pct * 100)}%`, backgroundColor: accentColor }]} />
            </View>
          ) : null}
        </View>
      </SpringPressable>

      <SpringPressable
        scaleTo={0.88}
        glowColor="rgba(255,255,255,0.20)"
        style={styles.cwRemove}
        hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        accessibilityRole="button"
        accessibilityLabel={`Remove ${title} from Continue Watching`}
        onPress={() => onRemove(item)}
      >
        <X size={11.5} color="#fff" strokeWidth={2.4} />
      </SpringPressable>

      <Text style={[styles.cwTitleBelow, { width: cardW, color: theme.textPrimary }]} numberOfLines={1}>
        {title}
      </Text>
    </View>
  );
});

function HomeScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const { isNarrow, isTablet, tabBottomPad, padH } = useResponsiveLayout();
  const coldEntranceRef = useRef(!hasHomeColdEntranceRun && !reducedMotion);
  const heroEnterSV = useSharedValue(coldEntranceRef.current ? 0 : 1);
  const cardW = isNarrow ? 96 : isTablet ? 124 : 104;
  const cardH = Math.round(cardW * 1.42);
  const cwW = isNarrow ? 104 : isTablet ? 132 : 112;
  const cwH = Math.round(cwW * 1.38);
  const rankCardW = isNarrow ? 104 : isTablet ? 132 : 112;
  const rankCardH = Math.round(rankCardW * 1.41);
  const scrollRef = useRef(null);
  const scrollAnimRef = useAnimatedRef();
  const scrollY = useScrollOffset(scrollAnimRef);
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
  const mountedRef = useRef(true);
  const focusedRef = useRef(navigation.isFocused ? navigation.isFocused() : true);
  const firstLayoutFiredRef = useRef(isHomeFirstLayoutCommitted());
  const firstLayoutRafRef = useRef(null);
  const firstLayoutTimerRef = useRef(null);
  const loadAllRef = useRef(null);
  const fetchAbortRef = useRef(null);

  const handleHomeFirstLayout = useCallback(() => {
    if (firstLayoutFiredRef.current) return;
    firstLayoutFiredRef.current = true;
    firstLayoutRafRef.current = requestAnimationFrame(() => {
      firstLayoutRafRef.current = requestAnimationFrame(() => {
        firstLayoutTimerRef.current = setTimeout(() => {
          markHomeFirstLayout();
        }, 110);
      });
    });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    hasHomeColdEntranceRun = true;

    let cancelLaunchEntrance = null;
    let safetyEntranceTimer = null;
    if (coldEntranceRef.current) {
      let started = false;
      const runColdEntrance = () => {
        if (started) return;
        started = true;
        cancelAnimation(heroEnterSV);
        heroEnterSV.value = withTiming(1, { duration: 420, easing: HOME_ENTRANCE_EASE });
      };
      cancelLaunchEntrance = schedulePostLaunchTask(runColdEntrance, 0);
      safetyEntranceTimer = setTimeout(runColdEntrance, 1650);
    } else {
      heroEnterSV.value = 1;
    }

    const unsubFocus = navigation.addListener?.('focus', () => {
      focusedRef.current = true;
      const w1Ready = hasSessionFetched('home_feed_session') || (hasRealCachedData('trending') && hasRealCachedData('airing'));
      const w2Ready = hasSessionFetched('home_feed_session') || (hasRealCachedData('popularSeason') && hasRealCachedData('mostPopular'));
      if (!w1Ready || !w2Ready) {
        loadAllRef.current?.(false);
      }
    });
    const unsubBlur = navigation.addListener?.('blur', () => {
      focusedRef.current = false;
      fetchAbortRef.current?.abort();
      fetchAbortRef.current = null;
    });
    return () => {
      mountedRef.current = false;
      if (cancelLaunchEntrance) cancelLaunchEntrance();
      if (safetyEntranceTimer) clearTimeout(safetyEntranceTimer);
      if (firstLayoutRafRef.current != null) cancelAnimationFrame(firstLayoutRafRef.current);
      if (firstLayoutTimerRef.current) clearTimeout(firstLayoutTimerRef.current);
      cancelAnimation(heroEnterSV);
      fetchAbortRef.current?.abort();
      fetchAbortRef.current = null;
      if (typeof unsubFocus === 'function') unsubFocus();
      if (typeof unsubBlur === 'function') unsubBlur();
    };
  }, [navigation, heroEnterSV]);

  const heroEnterStyle = useAnimatedStyle(() => {
    const p = heroEnterSV.value;
    if (p >= 0.999) {
      return {
        opacity: 1,
        transform: [{ scale: 1 }, { translateY: 0 }],
      };
    }
    return {
      opacity: interpolate(p, [0, 1], [0.85, 1], Extrapolation.CLAMP),
      transform: [
        { scale: interpolate(p, [0, 1], [0.97, 1], Extrapolation.CLAMP) },
        { translateY: interpolate(p, [0, 1], [8, 0], Extrapolation.CLAMP) },
      ],
    };
  });

  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const { recentlyViewed, addToRecentlyViewed, removeFromRecentlyViewed } = useRecentlyViewedApp();
  const theme = getThemePalette(isDarkMode, accentColor);

  // Cache-first state: read RAM session or persisted user cache; if empty, show shimmer skeletons
  const [feed, setFeed] = useState(() => {
    const ramFeed = getSessionValue('home_feed_session');
    if (ramFeed) return ramFeed;
    const staticSync = getCachedStaticHomeSync();
    const initial = {
      trending: stampAnimeDubFlags(getCachedData('trending', { allowOfflineFallback: false }) || staticSync?.trending || []),
      airing: stampAnimeDubFlags(getCachedData('airing', { allowOfflineFallback: false }) || staticSync?.airing || []),
      newReleases: stampAnimeDubFlags(getCachedData('newReleases', { allowOfflineFallback: false }) || staticSync?.newReleases || []),
      seasonal: stampAnimeDubFlags(getCachedData('popularSeason', { allowOfflineFallback: false }) || staticSync?.seasonal || []),
      popular: stampAnimeDubFlags(getCachedData('mostPopular', { allowOfflineFallback: false }) || staticSync?.popular || getCachedData('topRated', { allowOfflineFallback: false }) || []),
      movies: stampAnimeDubFlags(getCachedData('movies', { allowOfflineFallback: false }) || staticSync?.movies || []),
      topRated: stampAnimeDubFlags(getCachedData('topRated', { allowOfflineFallback: false }) || staticSync?.topRated || []),
      airingWeek: stampAnimeDubFlags(getCachedData('homeAiringWeek', { allowOfflineFallback: false }) || []),
    };
    const wave1Cached = (hasRealCachedData('trending') && hasRealCachedData('airing')) || Boolean(staticSync?.trending?.length);
    const wave2Cached = (hasRealCachedData('popularSeason') && hasRealCachedData('mostPopular')) || Boolean(staticSync?.popular?.length);
    if (wave1Cached && wave2Cached) {
      setSessionValue('home_feed_session', initial, true);
    }
    return initial;
  });
  const [sessionFetching, setSessionFetching] = useState(() => {
    if (hasSessionFetched('home_feed_session')) return false;
    const staticSync = getCachedStaticHomeSync();
    const wave1Ready = (hasRealCachedData('trending') && hasRealCachedData('airing')) || Boolean(staticSync?.trending?.length);
    const wave2Ready = (hasRealCachedData('popularSeason') && hasRealCachedData('mostPopular')) || Boolean(staticSync?.popular?.length);
    return !(wave1Ready && wave2Ready);
  });
  const [refreshing, setRefreshing] = useState(false);
  const [cacheAgeLabel, setCacheAgeLabel] = useState(() => getCacheAgeLabel(['trending', 'popularSeason']));

  const applyFeedPatch = useCallback((resObj, forceApply = false, markFetched = false) => {
    if (!mountedRef.current || !resObj) return;
    setFeed(prev => {
      const patch = {};
      let changed = false;
      for (const k of Object.keys(resObj)) {
        const val = resObj[k];
        if (!Array.isArray(val) || val.length === 0) continue;
        const cur = prev[k];
        if (
          !forceApply &&
          cur &&
          cur.length === val.length &&
          cur[0]?.id === val[0]?.id &&
          cur[1]?.id === val[1]?.id &&
          cur[cur.length - 1]?.id === val[val.length - 1]?.id
        ) {
          continue;
        }
        patch[k] = stampAnimeDubFlags(val);
        changed = true;
      }
      if (!changed) {
        if (markFetched) {
          setSessionValue('home_feed_session', prev, true);
        }
        return prev;
      }
      const next = { ...prev, ...patch };
      setSessionValue('home_feed_session', next, markFetched);
      return next;
    });
  }, []);

  const loadAll = useCallback(async (force = false) => {
    const wave1Ready = hasRealCachedData('trending') && hasRealCachedData('airing');
    const wave2Ready = hasRealCachedData('popularSeason') && hasRealCachedData('mostPopular');

    if (!force && (hasSessionFetched('home_feed_session') || (wave1Ready && wave2Ready))) {
      setSessionFetching(false);
      return true;
    }
    // Single-task foreground discipline: only fetch if Home is currently the active screen
    if (!force && !focusedRef.current) return false;

    fetchAbortRef.current?.abort();
    const ctrl = new AbortController();
    fetchAbortRef.current = ctrl;

    try {
      setSessionFetching(true);
      if (force) {
        const [w1, w2] = await Promise.all([
          getHomeFeedWave1(true, ctrl.signal).catch(() => ({})),
          getHomeFeedWave2(true, ctrl.signal).catch(() => ({})),
        ]);
        if (ctrl.signal.aborted) return false;
        const gotLiveData = Boolean(
          (w1 && Object.keys(w1).length > 0) ||
          (w2 && Object.keys(w2).length > 0)
        );
        if (gotLiveData) {
          applyFeedPatch({ ...w1, ...w2 }, true, true);
          setCacheAgeLabel(getCacheAgeLabel(['trending', 'popularSeason']) || 'Just now');
          return true;
        }
        return false;
      }

      let staticHomeApplied = false;
      let staticWave2Applied = false;
      if (!wave1Ready) {
        const staticHome = await fetchStaticHome(ctrl.signal).catch(() => null);
        if (ctrl.signal.aborted) return false;
        if (staticHome && Array.isArray(staticHome.trending) && staticHome.trending.length > 0) {
          const patch = {
            trending: staticHome.trending,
            airing: staticHome.airing,
            ...(Array.isArray(staticHome.newReleases) && staticHome.newReleases.length ? { newReleases: staticHome.newReleases } : {}),
            ...(Array.isArray(staticHome.seasonal) && staticHome.seasonal.length ? { seasonal: staticHome.seasonal } : {}),
            popular: staticHome.popular,
            topRated: staticHome.topRated,
            movies: staticHome.movies,
          };
          // Persist CDN shelves straight into the Home disk cache for 0ms next-launch paint
          if (staticHome.trending?.length) setCachedData('trending', staticHome.trending);
          if (staticHome.airing?.length) setCachedData('airing', staticHome.airing);
          if (staticHome.newReleases?.length) setCachedData('newReleases', staticHome.newReleases);
          if (staticHome.seasonal?.length) setCachedData('popularSeason', staticHome.seasonal);
          if (staticHome.popular?.length) setCachedData('mostPopular', staticHome.popular);
          if (staticHome.topRated?.length) setCachedData('topRated', staticHome.topRated);
          if (staticHome.movies?.length) setCachedData('movies', staticHome.movies);
          staticHomeApplied = true;
          staticWave2Applied = Boolean(
            (staticHome.seasonal?.length || staticHome.popular?.length) &&
            (staticHome.topRated?.length || staticHome.movies?.length)
          );
          applyFeedPatch(patch, false, staticWave2Applied);
          if (staticWave2Applied && mountedRef.current) {
            setCacheAgeLabel(getCacheAgeLabel(['trending', 'popularSeason']) || 'Just now');
            return true;
          }
        }
      }

      let w1 = wave1Ready ? {} : (staticHomeApplied ? { trending: [1] } : await getHomeFeedWave1(false, ctrl.signal).catch(() => ({})));
      if (ctrl.signal.aborted) return false;
      if (!staticHomeApplied && w1 && Object.keys(w1).length > 0) {
        applyFeedPatch(w1);
      } else if (!wave1Ready && !staticHomeApplied) {
        // Offline cold-install resilience fallback ONLY after live request fails
        const offlineW1 = {
          trending: getCachedData('trending', { allowOfflineFallback: true }) || [],
          airing: getCachedData('airing', { allowOfflineFallback: true }) || [],
          newReleases: getCachedData('newReleases', { allowOfflineFallback: true }) || [],
        };
        applyFeedPatch(offlineW1);
        w1 = offlineW1;
      }

      if (!mountedRef.current || !focusedRef.current || ctrl.signal.aborted) return false;

      const w2 = wave2Ready ? {} : await getHomeFeedWave2(false, ctrl.signal).catch(() => ({}));
      if (ctrl.signal.aborted) return false;
      const bothReady = Boolean(
        (wave1Ready || w1?.trending?.length) &&
        (wave2Ready || w2?.seasonal?.length || w2?.popular?.length)
      );
      if (mountedRef.current && w2 && Object.keys(w2).length > 0) {
        applyFeedPatch(w2, false, bothReady);
      } else if (bothReady) {
        applyFeedPatch({}, false, true);
      }
      if (mountedRef.current) {
        setCacheAgeLabel(getCacheAgeLabel(['trending', 'popularSeason']));
      }
      return true;
    } catch (_) {
      return false;
    } finally {
      if (fetchAbortRef.current === ctrl) fetchAbortRef.current = null;
      if (mountedRef.current) setSessionFetching(false);
    }
  }, [applyFeedPatch]);

  loadAllRef.current = loadAll;

  useEffect(() => {
    const wave1Ready = hasRealCachedData('trending') && hasRealCachedData('airing');
    const wave2Ready = hasRealCachedData('popularSeason') && hasRealCachedData('mostPopular');
    if (hasSessionFetched('home_feed_session') || (wave1Ready && wave2Ready)) {
      setSessionFetching(false);
      return undefined;
    }
    // Defer initial network feed fetch until the cold-start launch animation settles so UI/RenderThread stays 100% jitter-free
    return schedulePostLaunchTask(() => {
      if (focusedRef.current && mountedRef.current) {
        loadAll(false);
      }
    }, 0);
  }, [loadAll]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const ok = await loadAll(true);
      if (mountedRef.current) {
        showToast(ok ? 'Catalog refreshed' : 'Could not reach server — showing saved catalog');
      }
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  }, [loadAll, showToast]);

  const heroItems = useMemo(() => {
    const map = new Map();
    [...feed.trending.slice(0, 4), ...feed.airing.slice(0, 3)].forEach(item => {
      if (item?.id && !map.has(item.id)) map.set(item.id, item);
    });
    return Array.from(map.values()).slice(0, 6);
  }, [feed.trending, feed.airing]);

  const recommended = useMemo(() => {
    if (!recentlyViewed.length) return [];
    const poolMap = new Map();
    [...feed.trending, ...feed.seasonal, ...feed.popular, ...feed.topRated].forEach(a => {
      if (a?.id && !poolMap.has(a.id)) poolMap.set(a.id, a);
    });
    const watchedIds = new Set(recentlyViewed.map(r => r.id));
    const candidates = Array.from(poolMap.values()).filter(a => !watchedIds.has(a.id));
    return rankAnimeByKnn(candidates, recentlyViewed).slice(0, 15);
  }, [recentlyViewed, feed.trending, feed.seasonal, feed.popular, feed.topRated]);

  const openDetail = useCallback((anime) => {
    haptic.light();
    navigation.navigate('Detail', { id: anime.id, anime });
  }, [navigation]);

  const openHeroPlay = useCallback((anime) => {
    if (isAnimeUnreleased(anime)) {
      openDetail(anime);
      return;
    }
    haptic.medium();
    const recent = recentlyViewed.find((r) => String(r.id) === String(anime.id));
    navigation.navigate('Player', {
      anime,
      episode: recent?.lastEp || 1,
      subOrDub: recent?.audioTrack || 'sub',
    });
  }, [openDetail, navigation, recentlyViewed]);

  const openBrowse = useCallback((mode, title) => {
    haptic.light();
    navigation.navigate('Browse', { mode, title });
  }, [navigation]);

  // Virtualized Home feed sections: never leave 0-height empty rows inside FlashList,
  // and keep distinct card heights separated by getItemType for exact layout estimation.
  const sections = useMemo(() => {
    const list = [];
    if (recentlyViewed.length > 0) {
      list.push({ key: 'continue_watching', type: 'cw', itemType: 'cw' });
    }
    if (recommended.length > 0) {
      list.push({
        key: 'recommended',
        type: 'row',
        itemType: 'row',
        title: 'Recommended For You',
        items: recommended,
        cardWidth: cardW,
        cardHeight: cardH,
        mode: 'recommended',
      });
    }
    if (feed.newReleases.length > 0 || sessionFetching) {
      list.push({
        key: 'new_releases',
        type: 'row',
        itemType: 'row',
        title: 'New Episode Releases',
        items: feed.newReleases,
        showEpBadge: true,
        cardWidth: cardW,
        cardHeight: cardH,
        mode: 'new-releases',
      });
    }
    if (feed.airing.length > 0 || sessionFetching) {
      list.push({
        key: 'airing',
        type: 'row',
        itemType: 'row',
        title: 'Top Airing',
        items: feed.airing,
        cardWidth: cardW,
        cardHeight: cardH,
        mode: 'airing',
      });
    }
    if (feed.airingWeek.length > 0) {
      const wkW = Math.max(88, cardW - 10);
      list.push({
        key: 'airing_week',
        type: 'row',
        itemType: 'row_compact',
        title: 'Airing This Week',
        items: feed.airingWeek,
        showEpBadge: true,
        cardWidth: wkW,
        cardHeight: Math.round(wkW * 1.42),
        route: 'Schedule',
      });
    }
    if (feed.seasonal.length > 0 || sessionFetching) {
      list.push({
        key: 'seasonal',
        type: 'row',
        itemType: 'row',
        title: 'Popular This Season',
        items: feed.seasonal,
        cardWidth: cardW,
        cardHeight: cardH,
        mode: 'seasonal',
      });
    }
    if (feed.trending.length > 0 || sessionFetching) {
      list.push({
        key: 'trending',
        type: 'row',
        itemType: 'row_rank',
        title: 'Top Trending',
        items: feed.trending.slice(0, 10),
        showRank: true,
        cardWidth: rankCardW,
        cardHeight: rankCardH,
        mode: 'trending',
      });
    }
    if (feed.popular.length > 0 || sessionFetching) {
      list.push({
        key: 'popular',
        type: 'row',
        itemType: 'row',
        title: 'Top TV Series',
        items: feed.popular,
        cardWidth: cardW,
        cardHeight: cardH,
        mode: 'popular',
      });
    }
    if (feed.movies.length > 0 || sessionFetching) {
      list.push({
        key: 'movies',
        type: 'row',
        itemType: 'row',
        title: 'Top Movies',
        items: feed.movies,
        cardWidth: cardW,
        cardHeight: cardH,
        mode: 'movies',
      });
    }
    if (feed.topRated.length > 0 || sessionFetching) {
      list.push({
        key: 'top_rated',
        type: 'row',
        itemType: 'row',
        title: 'All-Time Top Rated',
        items: feed.topRated,
        cardWidth: cardW,
        cardHeight: cardH,
        mode: 'top-rated',
      });
    }
    return list;
  }, [recentlyViewed.length, recommended, feed, sessionFetching, cardW, cardH, rankCardW, rankCardH]);

  const openContinuePlay = useCallback(
    (a, ep) => {
      haptic.medium();
      navigation.navigate('Player', { anime: a, episode: ep, subOrDub: a?.audioTrack || 'sub' });
    },
    [navigation]
  );

  const handleRemoveContinue = useCallback(
    (item) => {
      haptic.light();
      removeFromRecentlyViewed(item.id);
      showToast(`Removed from Continue Watching`, {
        label: 'Undo',
        onPress: () => addToRecentlyViewed(item, item.lastEp || 1, item.audioTrack),
      });
    },
    [removeFromRecentlyViewed, addToRecentlyViewed, showToast]
  );

  const renderContinueItem = useCallback(
    ({ item }) => (
      <ContinueWatchingCard
        item={item}
        accentColor={accentColor}
        theme={theme}
        cardW={cwW}
        cardH={cwH}
        onPress={openContinuePlay}
        onRemove={handleRemoveContinue}
      />
    ),
    [accentColor, theme, cwW, cwH, openContinuePlay, handleRemoveContinue]
  );

  const renderContinueSeparator = useCallback(() => <View style={{ width: 10 }} />, []);
  const cwContentStyle = useMemo(() => ({ paddingHorizontal: padH }), [padH]);
  const recentCards = useMemo(
    () => stampAnimeDubFlags(recentlyViewed.slice(0, 12)),
    [recentlyViewed]
  );
  const getCwItemLayout = useCallback(
    (dataList, index) => {
      const count = Array.isArray(dataList) ? dataList.length : 0;
      const isLast = count > 0 && index >= count - 1;
      return {
        length: cwW + (isLast ? 0 : 10),
        offset: padH + (cwW + 10) * index,
        index,
      };
    },
    [cwW, padH]
  );
  const handleSeeAllSection = useCallback(
    (route, mode, title) => {
      if (route) {
        haptic.light();
        navigation.navigate(route);
      } else {
        openBrowse(mode, title);
      }
    },
    [navigation, openBrowse]
  );

  // Pre-warm initial hero banners & first 2 row strips once feed data arrives
  useEffect(() => {
    if (heroItems.length > 0) {
      prefetchAnimeCovers(heroItems, 4, 'hero');
    }
    if (feed.airing?.length > 0) {
      prefetchAnimeCovers(feed.airing, 6, 'card');
    }
    if (feed.newReleases?.length > 0) {
      prefetchAnimeCovers(feed.newReleases, 6, 'card');
    }
  }, [heroItems, feed.airing, feed.newReleases]);

  const sectionsRef = useRef([]);
  sectionsRef.current = sections;
  const lastPrefetchedRowRef = useRef(-1);
  useEffect(() => {
    lastPrefetchedRowRef.current = -1;
  }, [sections]);

  const onHomeViewableItemsChanged = useCallback(({ viewableItems }) => {
    if (!viewableItems || viewableItems.length === 0) return;
    let maxIdx = -1;
    for (let i = 0; i < viewableItems.length; i++) {
      const idx = viewableItems[i]?.index;
      if (typeof idx === 'number' && idx > maxIdx) maxIdx = idx;
    }
    if (maxIdx < 0) return;
    const targetEnd = Math.min(sectionsRef.current.length - 1, maxIdx + 2);
    if (targetEnd <= lastPrefetchedRowRef.current) return;
    const startIdx = Math.max(0, lastPrefetchedRowRef.current + 1);
    for (let i = startIdx; i <= targetEnd; i++) {
      const sec = sectionsRef.current[i];
      if (sec?.items?.length) {
        prefetchAnimeCovers(sec.items, 6, 'card');
      }
    }
    lastPrefetchedRowRef.current = targetEnd;
  }, []);

  const renderSection = useCallback(
    ({ item: sec, index }) => {
      if (sec.type === 'cw') {
        return (
          <View style={styles.cwSection}>
            <View style={[styles.cwHeader, { paddingHorizontal: padH }]}>
              <View style={styles.cwTitleWrap}>
                <View style={[styles.cwBar, { backgroundColor: accentColor }]} />
                <Text style={[styles.cwSectionTitle, { color: theme.textPrimary }]}>Continue Watching</Text>
              </View>
              <PremiumPill
                label="History"
                active
                variant="soft"
                size="sm"
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                scrollFriendly
                rightIcon={<ChevronRight size={13} color={isDarkMode ? theme.accentLight : theme.accentDeep} />}
                onPress={() => navigation.navigate('History')}
              />
            </View>
            <View style={{ minHeight: cwH + 34 }}>
              <FlatList
                horizontal
                showsHorizontalScrollIndicator={false}
                initialNumToRender={5}
                maxToRenderPerBatch={4}
                windowSize={5}
                data={recentCards}
                keyExtractor={keyExtractorCw}
                getItemLayout={getCwItemLayout}
                ItemSeparatorComponent={renderContinueSeparator}
                contentContainerStyle={cwContentStyle}
                renderItem={renderContinueItem}
              />
            </View>
          </View>
        );
      }

      return (
        <AnimeRow
          title={sec.title}
          items={sec.items}
          showRank={sec.showRank}
          showEpBadge={sec.showEpBadge}
          loading={sessionFetching}
          cardWidth={sec.cardWidth}
          cardHeight={sec.cardHeight}
          entranceDelayMs={coldEntranceRef.current && index < 3 ? (index + 1) * 45 : null}
          sectionMode={sec.mode}
          sectionRoute={sec.route}
          onPressItem={openDetail}
          onSeeAll={handleSeeAllSection}
        />
      );
    },
    [padH, accentColor, theme, isDarkMode, navigation, recentCards, cwH, cwContentStyle, getCwItemLayout, renderContinueItem, renderContinueSeparator, sessionFetching, openDetail, handleSeeAllSection]
  );

  const hasCatalogRows = useMemo(
    () => sections.some(s => s.type !== 'cw' && s.items && s.items.length > 0),
    [sections]
  );

  const listHeader = useMemo(
    () => (
      <Animated.View collapsable={false} style={[{ backgroundColor: theme.bgDeep, overflow: 'hidden' }, heroEnterStyle]}>
        <HeroCarousel items={heroItems} onPressItem={openDetail} onPlayItem={openHeroPlay} />
        {hasCatalogRows && !sessionFetching && cacheAgeLabel ? (
          <View
            style={{
              paddingHorizontal: padH,
              paddingTop: 4,
              paddingBottom: 8,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <Text style={{ fontSize: 11, color: theme.textMuted }}>
              {`Synced ${cacheAgeLabel}`}
            </Text>
            <Text style={{ fontSize: 11, color: theme.textMuted }}>
              Pull down to refresh
            </Text>
          </View>
        ) : null}
      </Animated.View>
    ),
    [heroItems, openDetail, openHeroPlay, theme.bgDeep, theme.textMuted, hasCatalogRows, sessionFetching, cacheAgeLabel, padH, heroEnterStyle]
  );

  const listFooter = useMemo(() => {
    if (hasCatalogRows) return null;
    if (sessionFetching) {
      return (
        <View style={{ paddingHorizontal: padH, gap: 18, marginTop: 8 }}>
          {[1, 2, 3].map((r) => (
            <View key={r} style={{ gap: 10 }}>
              <FluidSkeletonBox width={150} height={18} borderRadius={6} isDarkMode={isDarkMode} />
              <View style={{ flexDirection: 'row', gap: 10 }}>
                {[1, 2, 3].map((c) => (
                  <FluidSkeletonBox key={c} width={cardW} height={cardH} borderRadius={12} isDarkMode={isDarkMode} />
                ))}
              </View>
            </View>
          ))}
        </View>
      );
    }
    return (
      <View style={[styles.emptyCard, { marginHorizontal: padH, backgroundColor: theme.bgCard, borderColor: theme.border }]}>
        <WifiOff size={26} color={theme.textMuted} />
        <Text style={[TYPE.modalTitle, { color: theme.textPrimary, marginTop: 8 }]}>Unable to load catalog</Text>
        <Text style={[TYPE.bodyCompact, { color: theme.textMuted, textAlign: 'center', marginTop: 4 }]}>
          Check your internet connection and tap retry to refresh anime feeds.
        </Text>
        <PremiumButton
          title="Retry"
          variant="primary"
          pill
          size="md"
          isDarkMode={isDarkMode}
          accentColor={accentColor}
          leftIcon={<RefreshCw size={15} color={theme.onAccent} />}
          onPress={() => loadAll(true)}
          style={{ marginTop: 16 }}
        />
      </View>
    );
  }, [hasCatalogRows, sessionFetching, padH, isDarkMode, cardW, cardH, theme, accentColor, loadAll]);

  return (
    <View style={[styles.container, { backgroundColor: theme.bgDeep }]}>
      <FlashList
        ref={scrollRef}
        onLayout={handleHomeFirstLayout}
        data={sections}
        keyExtractor={s => s.key}
        getItemType={getSectionItemType}
        renderItem={renderSection}
        renderScrollComponent={renderScroll}
        ListHeaderComponent={listHeader}
        ListFooterComponent={listFooter}
        drawDistance={450}
        viewabilityConfig={HOME_VIEWABILITY_CONFIG}
        onViewableItemsChanged={onHomeViewableItemsChanged}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={accentColor}
            colors={[accentColor]}
            progressViewOffset={Math.max(insets.top, 20) + 64}
          />
        }
        contentContainerStyle={{ paddingBottom: tabBottomPad }}
      />

      <Header
        scrollY={scrollY}
        onLogoPress={() => scrollRef.current?.scrollToOffset?.({ offset: 0, animated: true })}
      />
    </View>
  );
}

export default memo(HomeScreen);

const styles = StyleSheet.create({
  container: { flex: 1 },
  cwSection: { marginBottom: 22 },
  cwHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 11,
  },
  cwTitleWrap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cwHistoryBtn: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingVertical: 4 },
  cwBar: { width: 3.5, height: 16, borderRadius: 2 },
  cwSectionTitle: { ...TYPE.sectionTitle },
  cwWrap: {},
  cwCard: {
    borderRadius: 12,
    overflow: 'hidden',
    position: 'relative',
    borderWidth: 1,
  },
  cwScrim: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 44,
  },
  cwTitleBelow: {
    ...TYPE.cardTitle,
    marginTop: 7,
    fontSize: 12,
    lineHeight: 16,
  },
  cwRemove: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(12,13,22,0.82)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 4,
  },
  cwBottom: { position: 'absolute', left: 7, right: 7, bottom: 7, gap: 4 },
  cwEpText: {
    ...TYPE.badge,
    ...TYPE.numeric,
    color: '#fff',
    fontSize: 10,
    letterSpacing: 0.2,
  },
  cwTrack: { height: 3, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.24)', overflow: 'hidden' },
  cwFill: { height: '100%', borderRadius: 2 },
  emptyCard: {
    marginTop: 12,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    padding: 24,
    alignItems: 'center',
  },
});
