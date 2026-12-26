import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { LinearGradient } from 'expo-linear-gradient';
import { ArrowLeft, Search, SlidersHorizontal, X, Star, Check, Tag, RotateCcw, WifiOff, RefreshCw } from 'lucide-react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import {
  searchAnime,
  getTrending,
  getAiring,
  getNewReleases,
  getPopularThisSeason,
  getMostPopular,
  getMovies,
  getTopRated,
  getTitle,
  getCover,
  getDisplayGenresOrTags,
} from '../api/anilist.js';
import { searchAndRankAnime } from '../utils/searchEngine.js';
import { rankAnimeByKnn } from '../utils/knn.js';
import { getCachedData, getCacheAgeLabel } from '../utils/cache.js';
import {
  makeBrowseCacheKey,
  getSessionBrowse,
  setSessionBrowse,
} from '../utils/sessionMemory.js';

const MODE_CACHE_KEY = {
  trending: 'trending',
  airing: 'airing',
  'new-releases': 'newReleases',
  seasonal: 'popularSeason',
  movies: 'movies',
  'top-rated': 'topRated',
  popular: 'mostPopular',
  recommended: 'trending',
};
import { useThemeApp, useRecentlyViewedApp } from '../context/AppContext.jsx';
import { useResponsiveLayout } from '../utils/responsive.js';
import {
  SpringPressable,
  FadeImage,
  FloatingCircleButton,
  FastSheetModal,
  FrostedModalSurface,
  FluidSkeletonBox,
} from '../components/MotionPrimitives.jsx';
import { PremiumButton, PremiumPill } from '../components/PremiumUI.jsx';
import { getThemePalette, RADIUS, hexToRgba, FONTS, TYPE } from '../constants/theme.js';
import { haptic } from '../utils/haptics.js';
import { useTransitionSettled } from '../utils/transitionGate.js';

const BROWSE_ITEM_SEPARATOR = () => <View style={{ height: 10 }} />;
const keyExtractorBrowse = (item) => String(item.id);

const GENRES = [
  'Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy', 'Harem', 'Horror',
  'Isekai', 'Mahou Shoujo', 'Mecha', 'Music', 'Mystery', 'Psychological',
  'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller',
];

const FORMATS = [
  { key: null, label: 'All' },
  { key: 'TV', label: 'TV Series' },
  { key: 'MOVIE', label: 'Movies' },
  { key: 'OVA', label: 'OVA' },
  { key: 'ONA', label: 'ONA' },
];

const STATUSES = [
  { key: null, label: 'All' },
  { key: 'RELEASING', label: 'Airing' },
  { key: 'FINISHED', label: 'Finished' },
  { key: 'NOT_YET_RELEASED', label: 'Upcoming' },
];

const SORTS = [
  { key: 'POPULARITY_DESC', label: 'Popular' },
  { key: 'TRENDING_DESC', label: 'Trending' },
  { key: 'SCORE_DESC', label: 'Top Score' },
  { key: 'START_DATE_DESC', label: 'Newest' },
];

const MODE_CONSTRAINTS = {
  movies: { format: 'MOVIE', sort: 'POPULARITY_DESC' },
  airing: { status: 'RELEASING', sort: 'TRENDING_DESC' },
  trending: { sort: 'TRENDING_DESC' },
  'top-rated': { sort: 'SCORE_DESC' },
  popular: { sort: 'POPULARITY_DESC' },
};

function extractRows(res, perPage = 24) {
  if (Array.isArray(res)) {
    return { rows: res, hasNextPage: res.length >= perPage };
  }
  const rows = Array.isArray(res?.rows) ? res.rows : [];
  return {
    rows,
    hasNextPage: typeof res?.hasNextPage === 'boolean' ? res.hasNextPage : rows.length >= perPage,
  };
}

export default function BrowseScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const listReady = useTransitionSettled(navigation, 480);
  const { insets, padH, isNarrow, stackBottomPad } = useResponsiveLayout();
  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const adultMode = true;
  const availableGenres = useMemo(() => [...GENRES, 'Hentai'], []);
  const { recentlyViewed } = useRecentlyViewedApp();
  const recentRef = useRef(recentlyViewed);
  recentRef.current = recentlyViewed;
  const theme = getThemePalette(isDarkMode, accentColor);

  const mode = route.params?.mode || null;
  const pageTitle = route.params?.title || 'Browse Anime';
  const autoFocusSearch = Boolean(route.params?.autoFocusSearch);

  const [query, setQuery] = useState('');
  const [selectedGenres, setSelectedGenres] = useState([]);
  const [selectedFormat, setSelectedFormat] = useState(null);
  const [selectedStatus, setSelectedStatus] = useState(null);
  const [selectedSort, setSelectedSort] = useState('POPULARITY_DESC');

  const [filterOpen, setFilterOpen] = useState(false);
  const [draftGenres, setDraftGenres] = useState([]);
  const [draftFormat, setDraftFormat] = useState(null);
  const [draftStatus, setDraftStatus] = useState(null);
  const [draftSort, setDraftSort] = useState('POPULARITY_DESC');

  const initialCacheKey = makeBrowseCacheKey({ mode, sort: 'POPULARITY_DESC', adult: adultMode });
  const initialBrowseMem = useMemo(() => {
    const hit = getSessionBrowse(initialCacheKey);
    if (hit) return hit;
    const diskKey = mode && MODE_CACHE_KEY[mode];
    if (diskKey) {
      const diskRows = getCachedData(diskKey, { allowOfflineFallback: false });
      if (Array.isArray(diskRows) && diskRows.length > 0) {
        const seedRows = mode === 'recommended' ? rankAnimeByKnn(diskRows, []) : diskRows;
        setSessionBrowse(initialCacheKey, seedRows, true, 1);
        return { rows: seedRows, hasNextPage: true, page: 1 };
      }
    }
    return null;
  }, [initialCacheKey, mode]);

  const [items, setItems] = useState(() => initialBrowseMem?.rows || []);
  const [page, setPage] = useState(() => initialBrowseMem?.page || 1);
  const [loading, setLoading] = useState(() => !initialBrowseMem);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState(false);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(() => Boolean(initialBrowseMem));
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(() => initialBrowseMem?.hasNextPage ?? true);
  const searchInputRef = useRef(null);
  const debounceRef = useRef(null);
  const fetchAbortRef = useRef(null);
  const categoryAgeLabel = useMemo(
    () => (mode && MODE_CACHE_KEY[mode] ? getCacheAgeLabel(MODE_CACHE_KEY[mode]) : null),
    [mode, items.length, refreshing]
  );

  useEffect(() => {
    const unsubBlur = navigation.addListener?.('blur', () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      fetchAbortRef.current?.abort();
      fetchAbortRef.current = null;
    });
    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
      fetchAbortRef.current?.abort();
      fetchAbortRef.current = null;
      if (typeof unsubBlur === 'function') unsubBlur();
    };
  }, [navigation]);

  useEffect(() => {
    if (!autoFocusSearch || !listReady) return undefined;
    const raf = requestAnimationFrame(() => {
      searchInputRef.current?.focus?.();
    });
    return () => cancelAnimationFrame(raf);
  }, [autoFocusSearch, listReady]);

  const openFilterSheet = useCallback(() => {
    haptic.light();
    setDraftGenres(selectedGenres);
    setDraftFormat(selectedFormat);
    setDraftStatus(selectedStatus);
    setDraftSort(selectedSort);
    setFilterOpen(true);
  }, [selectedGenres, selectedFormat, selectedStatus, selectedSort]);

  const applyFilterSheet = useCallback(() => {
    haptic.selection();
    setSelectedGenres(draftGenres);
    setSelectedFormat(draftFormat);
    setSelectedStatus(draftStatus);
    setSelectedSort(draftSort);
    setFilterOpen(false);
  }, [draftGenres, draftFormat, draftStatus, draftSort]);

  const toggleDraftGenre = (g) => {
    haptic.selection();
    setDraftGenres(prev => (prev.includes(g) ? prev.filter(x => x !== g) : [...prev, g]));
  };

  const resetDraftFilters = () => {
    haptic.selection();
    setDraftGenres([]);
    setDraftFormat(null);
    setDraftStatus(null);
    setDraftSort('POPULARITY_DESC');
  };

  const activeFilterCount =
    selectedGenres.length +
    (selectedFormat ? 1 : 0) +
    (selectedStatus ? 1 : 0) +
    (selectedSort !== 'POPULARITY_DESC' ? 1 : 0);

  const draftFilterCount =
    draftGenres.length +
    (draftFormat ? 1 : 0) +
    (draftStatus ? 1 : 0) +
    (draftSort !== 'POPULARITY_DESC' ? 1 : 0);

  const fetchPage = useCallback(async (pageNum, append = false, targetCacheKey = null, force = false) => {
    const cacheKey = targetCacheKey || makeBrowseCacheKey({
      mode,
      query,
      genres: selectedGenres,
      format: selectedFormat,
      status: selectedStatus,
      sort: selectedSort,
      adult: adultMode,
    });

    if (pageNum === 1 && !append && !force) {
      const memHit = getSessionBrowse(cacheKey);
      if (memHit) {
        setItems(memHit.rows);
        setHasMore(memHit.hasNextPage);
        setPage(memHit.page || 1);
        setHasLoadedOnce(true);
        setFetchError(false);
        setLoading(false);
        return;
      }
      const qCheck = query.trim();
      const noCustomFilters = !qCheck && !selectedGenres.length && !selectedFormat && !selectedStatus && selectedSort === 'POPULARITY_DESC';
      const diskKey = noCustomFilters && mode ? MODE_CACHE_KEY[mode] : null;
      if (diskKey) {
        const diskRows = getCachedData(diskKey, { allowOfflineFallback: false });
        if (Array.isArray(diskRows) && diskRows.length > 0) {
          const finalRows = mode === 'recommended' ? rankAnimeByKnn(diskRows, recentRef.current) : diskRows;
          setSessionBrowse(cacheKey, finalRows, true, 1);
          setItems(finalRows);
          setHasMore(true);
          setPage(1);
          setHasLoadedOnce(true);
          setFetchError(false);
          setLoading(false);
          return;
        }
      }
      setLoading(true);
    } else if (pageNum > 1) {
      setLoadingMore(true);
    }
    setFetchError(false);

    fetchAbortRef.current?.abort();
    const ctrl = new AbortController();
    fetchAbortRef.current = ctrl;

    try {
      const q = query.trim();
      let list = [];
      let nextFlag = false;
      const hasCustomFilters = Boolean(q || selectedGenres.length || selectedFormat || selectedStatus || selectedSort !== 'POPULARITY_DESC');
      const modeSpec = MODE_CONSTRAINTS[mode] || {};

      if (!hasCustomFilters && mode) {
        if (mode === 'trending') list = await getTrending(pageNum, 24, ctrl.signal, force);
        else if (mode === 'airing') list = await getAiring(pageNum, 24, ctrl.signal, force);
        else if (mode === 'new-releases') list = await getNewReleases(pageNum, 24, ctrl.signal, force);
        else if (mode === 'seasonal') list = await getPopularThisSeason(pageNum, 24, ctrl.signal, force);
        else if (mode === 'movies') list = await getMovies(pageNum, 24, ctrl.signal, force);
        else if (mode === 'top-rated') list = await getTopRated(pageNum, 24, ctrl.signal, force);
        else if (mode === 'popular') list = await getMostPopular(pageNum, 24, ctrl.signal, force);
        else if (mode === 'recommended') {
          const base = await getTrending(pageNum, 24, ctrl.signal, force);
          list = rankAnimeByKnn(base, recentRef.current);
        } else {
          const res = await searchAnime(null, pageNum, 24, null, null, null, 'POPULARITY_DESC', ctrl.signal, force, adultMode);
          const extracted = extractRows(res, 24);
          list = extracted.rows;
          nextFlag = extracted.hasNextPage;
        }
        if (!Array.isArray(list)) list = extractRows(list, 24).rows;
        nextFlag = nextFlag || (Array.isArray(list) && list.length >= 16);
      } else {
        const effFormat = selectedFormat || modeSpec.format || null;
        const effStatus = selectedStatus || modeSpec.status || null;
        const effSort = selectedSort !== 'POPULARITY_DESC' ? selectedSort : (modeSpec.sort || 'POPULARITY_DESC');
        const res = await searchAnime(
          q || null,
          pageNum,
          24,
          selectedGenres.length ? selectedGenres : null,
          effFormat,
          effStatus,
          effSort,
          ctrl.signal,
          force,
          adultMode
        );
        const extracted = extractRows(res, 24);
        list = extracted.rows;
        nextFlag = extracted.hasNextPage;
        if (q && list.length > 0 && pageNum === 1) {
          list = searchAndRankAnime(q, list);
        } else if (!q && !mode && list.length > 0 && recentRef.current?.length > 0 && pageNum === 1) {
          try { list = rankAnimeByKnn(list, recentRef.current); } catch (_) { }
        }
      }

      if (ctrl.signal.aborted) return;
      const finalMore = Boolean(nextFlag);
      setHasMore(finalMore);
      if (force && (!list || list.length === 0)) {
        showToast('Could not refresh — check connection');
        return;
      }
      setItems(prev => {
        const nextList = !append
          ? (list || [])
          : (() => {
            const seen = new Set(prev.map(x => String(x.id)));
            const merged = [...prev];
            (list || []).forEach(x => {
              if (x && !seen.has(String(x.id))) {
                seen.add(String(x.id));
                merged.push(x);
              }
            });
            return merged;
          })();
        setSessionBrowse(cacheKey, nextList, finalMore, pageNum);
        return nextList;
      });
      if (force) showToast('Catalog refreshed');
    } catch (err) {
      if (ctrl.signal.aborted || err?.name === 'AbortError') return;
      if (force) {
        showToast('Could not refresh — check connection');
      } else {
        setFetchError(true);
      }
    } finally {
      if (fetchAbortRef.current === ctrl) fetchAbortRef.current = null;
      if (!ctrl.signal.aborted) {
        setHasLoadedOnce(true);
        setLoading(false);
        setLoadingMore(false);
        setRefreshing(false);
      }
    }
  }, [query, selectedGenres, selectedFormat, selectedStatus, selectedSort, mode, showToast]);

  useEffect(() => {
    const cacheKey = makeBrowseCacheKey({
      mode,
      query,
      genres: selectedGenres,
      format: selectedFormat,
      status: selectedStatus,
      sort: selectedSort,
      adult: adultMode,
    });
    const memHit = getSessionBrowse(cacheKey);
    if (memHit) {
      setItems(memHit.rows);
      setHasMore(memHit.hasNextPage);
      setPage(memHit.page || 1);
      setHasLoadedOnce(true);
      setFetchError(false);
      setLoading(false);
      return undefined;
    }
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const delay = query.trim().length > 0 ? 220 : 0;
    debounceRef.current = setTimeout(() => {
      setPage(1);
      fetchPage(1, false, cacheKey);
    }, delay);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [fetchPage, mode, query, selectedGenres, selectedFormat, selectedStatus, selectedSort]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    setPage(1);
    fetchPage(1, false, null, true);
  }, [fetchPage]);

  const toggleActiveGenre = useCallback((g) => {
    haptic.selection();
    setSelectedGenres(prev => prev.filter(x => x !== g));
  }, []);

  const renderResultCard = useCallback(({ item }) => {
    const score = item.averageScore ? (item.averageScore / 10).toFixed(1) : null;
    const isAiring = item.status === 'RELEASING';
    const isUpcoming = item.status === 'NOT_YET_RELEASED';
    const tags = getDisplayGenresOrTags(item, selectedGenres, 3);

    return (
      <SpringPressable
        scrollFriendly
        scaleTo={0.98}
        accessibilityRole="button"
        accessibilityLabel={getTitle(item)}
        onPress={() => {
          haptic.light();
          navigation.navigate('Detail', { id: item.id, anime: item });
        }}
        style={[styles.resultCard, { backgroundColor: theme.bgCard, borderColor: theme.border }]}
      >
        <FadeImage
          source={{ uri: getCover(item, 'thumb', isNarrow ? 56 : 70) }}
          style={[styles.resultThumb, isNarrow && { width: 56, height: 78 }]}
          resizeMode="cover"
          isDarkMode={isDarkMode}
          placeholderColor={theme.imagePlaceholder}
          recyclingKey={`br_${item.id}`}
          transition={0}
        />

        <View style={styles.resultBody}>
          <Text numberOfLines={2} style={[styles.resultTitle, { color: theme.textPrimary }]}>
            {getTitle(item)}
          </Text>

          <View style={styles.resultMetaRow}>
            {score ? (
              <View style={styles.scoreChip}>
                <Star size={11} color={theme.star} fill={theme.star} />
                <Text style={[styles.scoreVal, { color: theme.star }]}>{score}</Text>
              </View>
            ) : null}
            <Text style={[styles.metaMuted, { color: theme.textSecondary }]}>
              {[
                item.format ? item.format.replace('_', ' ') : 'TV',
                item.seasonYear || item.startDate?.year || null,
                item.episodes ? `${item.episodes} eps` : null,
                isAiring ? 'Airing' : isUpcoming ? 'Upcoming' : null,
              ].filter(Boolean).join(' · ')}
            </Text>
          </View>

          {tags.length > 0 ? (
            <View style={styles.tagRow}>
              {tags.slice(0, 3).map(t => (
                <View key={t} style={[styles.tagPill, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
                  <Text style={[styles.tagText, { color: theme.textSecondary }]}>{t}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      </SpringPressable>
    );
  }, [selectedGenres, theme, isNarrow, isDarkMode, navigation]);

  return (
    <View style={[styles.container, { backgroundColor: theme.bgDeep }]}>
      <View
        style={[
          styles.stickyHeader,
          {
            paddingTop: Math.max(insets.top, 20) + 8,
            paddingHorizontal: padH,
            borderBottomColor: theme.headerBorder,
          },
        ]}
      >
        <LinearGradient
          colors={[theme.headerGradTop, theme.headerGradMid]}
          style={StyleSheet.absoluteFill}
        />

        <View style={styles.searchBarRow}>
          <FloatingCircleButton
            isDarkMode={isDarkMode}
            size={40}
            accessibilityLabel="Go back"
            onPress={() => {
              haptic.light();
              navigation.goBack();
            }}
          >
            <ArrowLeft size={19} color={theme.textPrimary} />
          </FloatingCircleButton>

          <View style={[styles.searchBox, { backgroundColor: theme.bgCard, borderColor: theme.borderActive }]}>
            <Search size={15} color={theme.textMuted} />
            <TextInput
              ref={searchInputRef}
              value={query}
              onChangeText={setQuery}
              returnKeyType="search"
              placeholder={pageTitle !== 'Browse Anime' ? `Search in ${pageTitle}...` : 'Search anime...'}
              placeholderTextColor={theme.textMuted}
              style={[styles.searchInput, { color: theme.textPrimary }]}
            />
            {query ? (
              <SpringPressable
                scaleTo={0.85}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                accessibilityLabel="Clear search"
                onPress={() => setQuery('')}
              >
                <X size={15} color={theme.textSecondary} />
              </SpringPressable>
            ) : null}
          </View>

          <View style={{ position: 'relative' }}>
            <FloatingCircleButton
              isDarkMode={isDarkMode}
              size={42}
              active={activeFilterCount > 0}
              accentColor={accentColor}
              accessibilityLabel="Open filters"
              onPress={openFilterSheet}
            >
              <SlidersHorizontal size={17} color={activeFilterCount > 0 ? theme.onAccent : theme.textPrimary} />
            </FloatingCircleButton>
            {activeFilterCount > 0 ? (
              <View pointerEvents="none" style={[styles.filterBadge, { borderWidth: 1.5, borderColor: theme.bgDeep }]}>
                <Text style={[styles.filterBadgeText, { color: accentColor }]}>{activeFilterCount}</Text>
              </View>
            ) : null}
          </View>
        </View>

        {selectedGenres.length > 0 ? (
          <View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsScroll}>
              {selectedGenres.map(g => (
                <PremiumPill
                  key={g}
                  label={g}
                  active
                  size="sm"
                  isDarkMode={isDarkMode}
                  accentColor={accentColor}
                  rightIcon={<X size={11} color={theme.onAccent} />}
                  onPress={() => toggleActiveGenre(g)}
                />
              ))}
              <PremiumPill
                label="Clear"
                active={false}
                size="sm"
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                onPress={() => setSelectedGenres([])}
              />
            </ScrollView>
          </View>
        ) : null}

        {mode ? (
          <View
            style={[styles.categoryBanner, { backgroundColor: hexToRgba(accentColor, 0.10), borderColor: hexToRgba(accentColor, 0.28) }]}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <View style={styles.catKickerRow}>
                <Tag size={10} color={accentColor} />
                <Text style={[styles.catKicker, { color: accentColor }]}>
                  {categoryAgeLabel ? `CATEGORY · UPDATED ${categoryAgeLabel.toUpperCase()}` : 'CATEGORY'}
                </Text>
              </View>
              <Text numberOfLines={1} style={[styles.catTitle, { color: theme.textPrimary }]}>
                {pageTitle}
              </Text>
            </View>
            <PremiumPill
              label="All Anime"
              active
              variant="soft"
              size="sm"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              onPress={() => navigation.setParams({ mode: null, title: 'Browse Anime' })}
            />
          </View>
        ) : null}
      </View>

      <View style={styles.container}>
        {(loading && items.length === 0) ? (
          <View style={{ paddingHorizontal: padH, paddingTop: 12, gap: 10 }}>
            {[1, 2, 3, 4, 5, 6].map((k) => (
              <FluidSkeletonBox key={k} width="100%" height={98} borderRadius={14} isDarkMode={isDarkMode} />
            ))}
          </View>
        ) : (
          <View style={{ flex: 1 }}>
            <FlashList
              data={items}
              keyExtractor={keyExtractorBrowse}
              drawDistance={520}
              keyboardDismissMode="on-drag"
              ItemSeparatorComponent={BROWSE_ITEM_SEPARATOR}
              contentContainerStyle={{
                paddingHorizontal: padH,
                paddingTop: 12,
                paddingBottom: stackBottomPad,
              }}
              showsVerticalScrollIndicator={false}
              renderItem={renderResultCard}
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={onRefresh}
                  tintColor={accentColor}
                  colors={[accentColor]}
                />
              }
              onEndReachedThreshold={0.5}
              onEndReached={() => {
                if (!loadingMore && hasMore && items.length > 0) {
                  const next = page + 1;
                  setPage(next);
                  fetchPage(next, true);
                }
              }}
              ListFooterComponent={
                loadingMore ? <ActivityIndicator style={{ paddingVertical: 18 }} color={accentColor} /> : null
              }
              ListEmptyComponent={
                hasLoadedOnce && !loading ? (
                  <View style={styles.empty}>
                    {fetchError ? (
                      <>
                        <WifiOff size={38} color={theme.textMuted} />
                        <Text style={[TYPE.sectionTitle, { color: theme.textPrimary, fontSize: 15.5 }]}>Couldn't load results</Text>
                        <Text style={[TYPE.bodyCompact, { color: theme.textMuted, textAlign: 'center' }]}>
                          Check your connection and try again
                        </Text>
                        <PremiumButton
                          title="Retry"
                          variant="primary"
                          pill
                          size="md"
                          isDarkMode={isDarkMode}
                          accentColor={accentColor}
                          leftIcon={<RefreshCw size={14} color={theme.onAccent} />}
                          onPress={() => fetchPage(1, false, null, true)}
                          style={{ marginTop: 8 }}
                        />
                      </>
                    ) : (
                      <>
                        <Search size={42} color={theme.textMuted} />
                        <Text style={[TYPE.sectionTitle, { color: theme.textPrimary, fontSize: 15.5 }]}>No results found</Text>
                        <Text style={[TYPE.bodyCompact, { color: theme.textMuted, textAlign: 'center' }]}>
                          Try a different search term or adjust your filters
                        </Text>
                      </>
                    )}
                  </View>
                ) : null
              }
            />
          </View>
        )}
      </View>

      <FastSheetModal visible={filterOpen} scrollable onRequestClose={() => setFilterOpen(false)}>
        <FrostedModalSurface
          variant="sheet"
          isDarkMode={isDarkMode}
          accentColor={accentColor}
          borderRadius={26}
          blurRadius={24}
          innerStyle={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 26) }]}
        >
          <View style={styles.sheetHeader}>
            <View>
              <Text style={[styles.sheetTitle, { color: theme.textPrimary }]}>Filters</Text>
              <Text style={[TYPE.meta, { color: theme.textMuted, fontSize: 12 }]}>
                {draftFilterCount > 0 ? `${draftFilterCount} selected` : 'Filter anime by format, status, genre'}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              {draftFilterCount > 0 ? (
                <PremiumPill
                  label="Reset"
                  active={false}
                  size="sm"
                  isDarkMode={isDarkMode}
                  accentColor={accentColor}
                  leftIcon={<RotateCcw size={12} color={theme.textSecondary} />}
                  onPress={resetDraftFilters}
                />
              ) : null}
              <FloatingCircleButton
                isDarkMode={isDarkMode}
                size={34}
                accentColor={accentColor}
                accessibilityLabel="Close filters"
                onPress={() => setFilterOpen(false)}
              >
                <X size={16} color={theme.textSecondary} />
              </FloatingCircleButton>
            </View>
          </View>

          <ScrollView style={{ maxHeight: 460 }} showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 14, paddingBottom: 10 }}>
            <View style={{ gap: 7 }}>
              <Text style={[styles.groupLabel, { color: theme.textSecondary }]}>SORT BY</Text>
              <View style={styles.chipsWrap}>
                {SORTS.map(s => (
                  <PremiumPill
                    key={s.key}
                    label={s.label}
                    active={draftSort === s.key}
                    size="md"
                    isDarkMode={isDarkMode}
                    accentColor={accentColor}
                    onPress={() => setDraftSort(s.key)}
                  />
                ))}
              </View>
            </View>

            <View style={{ gap: 7 }}>
              <Text style={[styles.groupLabel, { color: theme.textSecondary }]}>FORMAT</Text>
              <View style={styles.chipsWrap}>
                {FORMATS.map(f => (
                  <PremiumPill
                    key={String(f.key)}
                    label={f.label}
                    active={draftFormat === f.key}
                    size="md"
                    isDarkMode={isDarkMode}
                    accentColor={accentColor}
                    onPress={() => setDraftFormat(f.key)}
                  />
                ))}
              </View>
            </View>

            <View style={{ gap: 7 }}>
              <Text style={[styles.groupLabel, { color: theme.textSecondary }]}>STATUS</Text>
              <View style={styles.chipsWrap}>
                {STATUSES.map(st => (
                  <PremiumPill
                    key={String(st.key)}
                    label={st.label}
                    active={draftStatus === st.key}
                    size="md"
                    isDarkMode={isDarkMode}
                    accentColor={accentColor}
                    onPress={() => setDraftStatus(st.key)}
                  />
                ))}
              </View>
            </View>

            <View style={{ gap: 8 }}>
              <Text style={[styles.groupLabel, { color: theme.textSecondary }]}>GENRE</Text>
              <View style={styles.genreGrid2Col}>
                {availableGenres.map(g => {
                  const active = draftGenres.includes(g);
                  return (
                    <SpringPressable
                      key={g}
                      scaleTo={0.97}
                      onPress={() => toggleDraftGenre(g)}
                      style={[
                        styles.genreCell,
                        {
                          backgroundColor: active
                            ? hexToRgba(accentColor, 0.22)
                            : isDarkMode
                              ? 'rgba(255,255,255,0.07)'
                              : 'rgba(255,255,255,0.60)',
                          borderColor: active ? accentColor : isDarkMode ? 'rgba(255,255,255,0.14)' : theme.border,
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.checkSq,
                          {
                            backgroundColor: active ? accentColor : 'transparent',
                            borderColor: active ? accentColor : theme.textMuted,
                          },
                        ]}
                      >
                        {active ? <Check size={10} color="#fff" strokeWidth={3} /> : null}
                      </View>
                      <Text numberOfLines={1} style={[TYPE.label, { color: active ? theme.textPrimary : theme.textSecondary, flex: 1 }]}>
                        {g}
                      </Text>
                    </SpringPressable>
                  );
                })}
              </View>
            </View>
          </ScrollView>

          <PremiumButton
            title="Apply Filters"
            variant="primary"
            size="lg"
            fullWidth
            isDarkMode={isDarkMode}
            accentColor={accentColor}
            onPress={applyFilterSheet}
            style={{ marginTop: 4 }}
          />
        </FrostedModalSurface>
      </FastSheetModal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  stickyHeader: {
    position: 'relative',
    zIndex: 20,
    paddingBottom: 10,
    gap: 8,
    borderBottomWidth: 1,
    overflow: 'hidden',
  },
  searchBarRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  searchBox: {
    flex: 1,
    height: 42,
    borderRadius: 21,
    borderWidth: 1,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchInput: { ...TYPE.body, flex: 1, fontSize: 14, height: 42 },
  filterBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  filterBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  filterBadgeText: { ...TYPE.numeric, fontFamily: FONTS.displayBold, fontSize: 10 },
  chipsScroll: { gap: 6, alignItems: 'center', paddingVertical: 2 },
  activeGenrePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: RADIUS.pill,
  },
  activeGenreText: { ...TYPE.label, color: '#fff', fontSize: 11 },
  clearGenrePill: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: RADIUS.pill, borderWidth: 1 },
  categoryBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    gap: 10,
  },
  catKickerRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 1 },
  catKicker: { ...TYPE.overline, fontSize: 9.5, letterSpacing: 0.7 },
  catTitle: { ...TYPE.sectionTitle, fontSize: 15 },
  clearCatBtn: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: RADIUS.pill },
  resultCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    gap: 12,
  },
  resultThumb: { width: 62, height: 84, borderRadius: 10, flexShrink: 0 },
  resultBody: { flex: 1, minWidth: 0, gap: 5 },
  resultTitle: { ...TYPE.rowTitle, fontSize: 14, lineHeight: 19 },
  resultMetaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  scoreChip: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  scoreVal: { ...TYPE.numericBold, fontSize: 11.5 },
  metaMuted: { ...TYPE.meta, ...TYPE.numeric, fontSize: 11.5 },
  tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 1 },
  tagPill: { paddingHorizontal: 7, paddingVertical: 2.5, borderRadius: 6, borderWidth: 1 },
  tagText: { ...TYPE.badge, fontSize: 10, letterSpacing: 0.2 },
  empty: { paddingTop: 64, paddingHorizontal: 24, alignItems: 'center', gap: 8 },
  retryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
    paddingHorizontal: 18,
    height: 40,
    borderRadius: 20,
  },
  sheet: {
    paddingHorizontal: 18,
    paddingTop: 18,
    gap: 12,
  },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sheetTitle: { ...TYPE.modalTitle, fontSize: 18 },
  resetPill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999, borderWidth: 1 },
  groupLabel: { ...TYPE.overline, fontSize: 10.5, letterSpacing: 0.8 },
  chipsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: RADIUS.pill, borderWidth: 1 },
  genreGrid2Col: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 },
  genreCell: {
    width: '48.6%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 11,
    borderWidth: 1,
  },
  checkSq: { width: 16, height: 16, borderRadius: 5, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  applyCta: { height: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  applyCtaText: { ...TYPE.button, color: '#fff', fontSize: 14.5 },
});
