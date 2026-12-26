import React, { useState, useMemo, useRef, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { LinearGradient } from 'expo-linear-gradient';
import {
  Bookmark,
  Heart,
  Search,
  X,
  CheckCircle2,
  Trash2,
  ChevronDown,
  ArrowUpDown,
} from 'lucide-react-native';
import { useNavigation } from '@react-navigation/native';
import {
  useThemeApp,
  useAuthApp,
  useWatchlistApp,
  useFavoritesApp,
  useAnimeProgress,
} from '../context/AppContext.jsx';
import { useResponsiveLayout } from '../utils/responsive.js';
import { getTitle, getCover } from '../api/anilist.js';
import { getVerifiedDisplayEpisodeCount } from '../utils/animeStreamUtils.js';
import AppTopBar from '../components/AppTopBar.jsx';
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

const STATUS_META = {
  All: { label: 'All', short: 'All', color: null },
  Favorites: { label: 'Favorites', short: 'Favorites', color: '#f43f5e' },
  Watching: { label: 'Watching', short: 'Watching', color: '#22c55e' },
  'Plan to Watch': { label: 'Plan to Watch', short: 'Plan', color: '#a78bfa' },
  Completed: { label: 'Completed', short: 'Done', color: '#38bdf8' },
  Dropped: { label: 'Dropped', short: 'Dropped', color: '#94a3b8' },
};

const TABS = ['All', 'Favorites', 'Watching', 'Plan to Watch', 'Completed', 'Dropped'];
const STATUS_OPTIONS = ['Watching', 'Plan to Watch', 'Completed', 'Dropped'];
const SORT_MODES = [
  { key: 'recent', label: 'Recent' },
  { key: 'title', label: 'A-Z' },
  { key: 'progress', label: 'Progress' },
];

function normalizeStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'watching' || s === 'current') return 'Watching';
  if (s === 'completed') return 'Completed';
  if (s === 'dropped') return 'Dropped';
  if (s === 'favorite') return 'Plan to Watch';
  return 'Plan to Watch';
}

const MyListPosterCard = React.memo(function MyListPosterCard({
  item,
  posterCardW,
  posterCardH,
  theme,
  accentColor,
  isFav,
  isInList,
  onOpenDetail,
  onRemove,
  onOpenSheet,
}) {
  const cover = getCover(item, 'card', posterCardW);
  const title = getTitle(item);
  const status = normalizeStatus(item.status);
  const stMeta = isInList ? STATUS_META[status] : { short: 'Favorite', color: '#f43f5e' };
  const pMap = useAnimeProgress(item.id) || {};
  const watchedCount = Object.values(pMap).filter((p) => p?.completed || (p?.time && p?.time > 30)).length;
  const totalEps = getVerifiedDisplayEpisodeCount(item) || 0;
  const pct = totalEps > 0 ? Math.min(100, Math.round((watchedCount / totalEps) * 100)) : 0;

  return (
    <View style={{ flex: 1, alignItems: 'center', marginBottom: 16 }}>
      <View style={{ width: posterCardW, gap: 6, position: 'relative' }}>
        <SpringPressable
          scrollFriendly
          scaleTo={0.96}
          accessibilityRole="button"
          accessibilityLabel={`Open ${title}`}
          onPress={() => onOpenDetail(item)}
          style={[
            styles.posterCard,
            {
              width: posterCardW,
              height: posterCardH,
              backgroundColor: theme.imagePlaceholder,
              borderColor: theme.border,
            },
          ]}
        >
          {cover ? (
            <FadeImage
              source={{ uri: cover }}
              style={StyleSheet.absoluteFill}
              resizeMode="cover"
              isDarkMode={theme.bgDeep === '#04040a'}
              placeholderColor={theme.imagePlaceholder}
              recyclingKey={`ml_${item.id}`}
              transition={0}
            />
          ) : null}
          <LinearGradient
            pointerEvents="none"
            colors={['rgba(0,0,0,0.22)', 'transparent', 'rgba(0,0,0,0.72)']}
            locations={[0, 0.45, 1]}
            style={StyleSheet.absoluteFill}
          />

          {isFav ? (
            <View pointerEvents="none" style={styles.favDot}>
              <Heart size={10} color="#f43f5e" fill="#f43f5e" />
            </View>
          ) : null}

          {pct > 0 ? (
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${pct}%`, backgroundColor: stMeta.color || accentColor }]} />
            </View>
          ) : null}
        </SpringPressable>

        <SpringPressable
          scaleTo={0.88}
          glowColor="rgba(255,255,255,0.20)"
          hitSlop={{ top: 12, right: 12, bottom: 12, left: 12 }}
          accessibilityRole="button"
          accessibilityLabel={`Remove ${title}`}
          onPress={() => onRemove(item)}
          style={[styles.removeBadge, { zIndex: 4, borderWidth: 1, borderColor: 'rgba(255,255,255,0.22)' }]}
        >
          <X size={11.5} color="#fff" strokeWidth={2.3} />
        </SpringPressable>

        <Text numberOfLines={2} style={[styles.cardTitleBelow, { color: theme.textPrimary }]}>
          {title}
        </Text>

        <PremiumPill
          label={stMeta.short.toUpperCase()}
          active
          variant="soft"
          size="sm"
          tintColor={stMeta.color || accentColor}
          dotColor={stMeta.color || accentColor}
          isDarkMode={theme.isDark !== false}
          accentColor={accentColor}
          rightIcon={<ChevronDown size={10} color={stMeta.color || accentColor} />}
          accessibilityLabel={`Change list status for ${title}`}
          onPress={() => onOpenSheet(item)}
          style={{ alignSelf: 'flex-start' }}
        />
      </View>
    </View>
  );
});

export default function MyListScreen() {
  const navigation = useNavigation();
  const {
    insets,
    padH,
    gridCols,
    posterCardW,
    posterCardH,
    posterGridGap,
    tabBottomPad,
  } = useResponsiveLayout();

  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const { storageHydrated } = useAuthApp();
  const {
    watchlist,
    addToWatchlist,
    updateWatchlistStatus,
    removeFromWatchlist,
    isInWatchlist,
  } = useWatchlistApp();
  const { favorites, toggleFavorite, isFavorite } = useFavoritesApp();
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);

  const [activeTab, setActiveTab] = useState('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortIdx, setSortIdx] = useState(0);
  const [selectedItem, setSelectedItem] = useState(null);
  const lastSelectedItemRef = useRef(null);
  if (selectedItem) lastSelectedItemRef.current = selectedItem;
  const activeSheetItem = selectedItem || lastSelectedItemRef.current;

  const sortMode = SORT_MODES[sortIdx % SORT_MODES.length];

  const mergedFavoritesList = useMemo(() => {
    const map = new Map();
    (favorites || []).forEach((f) => {
      if (f?.id != null) map.set(String(f.id), f);
    });
    (watchlist || []).forEach((w) => {
      if (w?.id != null && isFavorite(w.id)) {
        map.set(String(w.id), w);
      }
    });
    return Array.from(map.values());
  }, [favorites, watchlist, isFavorite]);

  const counts = useMemo(() => {
    const c = {
      All: watchlist.length,
      Favorites: mergedFavoritesList.length,
      Watching: 0,
      'Plan to Watch': 0,
      Completed: 0,
      Dropped: 0,
    };
    watchlist.forEach((item) => {
      const s = normalizeStatus(item.status);
      c[s] = (c[s] || 0) + 1;
    });
    return c;
  }, [watchlist, mergedFavoritesList]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const baseSource = activeTab === 'Favorites' ? mergedFavoritesList : watchlist;
    const list = baseSource.filter((item) => {
      if (activeTab !== 'All' && activeTab !== 'Favorites') {
        if (normalizeStatus(item.status) !== activeTab) return false;
      }
      if (q && !getTitle(item).toLowerCase().includes(q)) return false;
      return true;
    });

    if (sortMode.key === 'title') {
      return [...list].sort((a, b) => getTitle(a).localeCompare(getTitle(b)));
    }
    if (sortMode.key === 'progress') {
      return [...list].sort((a, b) => (b.episodes || 0) - (a.episodes || 0));
    }
    return [...list].sort((a, b) => Number(b.addedAt || 0) - Number(a.addedAt || 0));
  }, [watchlist, mergedFavoritesList, activeTab, searchQuery, sortMode]);

  const handleOpenDetail = useCallback(
    (item) => {
      haptic.light();
      navigation.navigate('Detail', { id: item.id, anime: item });
    },
    [navigation]
  );

  const handleRemoveItem = useCallback(
    (item) => {
      haptic.medium();
      const wasInWatchlist = isInWatchlist(item.id);
      if (activeTab === 'Favorites' && !wasInWatchlist) {
        toggleFavorite(item);
        showToast('Removed from Favorites', {
          label: 'Undo',
          onPress: () => toggleFavorite(item),
        });
        return;
      }
      const prevStatus = normalizeStatus(item.status);
      removeFromWatchlist(item.id);
      showToast('Removed from My List', {
        label: 'Undo',
        onPress: () => addToWatchlist(item, prevStatus),
      });
    },
    [activeTab, isInWatchlist, toggleFavorite, removeFromWatchlist, addToWatchlist, showToast]
  );

  const handleOpenSheet = useCallback((item) => {
    haptic.selection();
    setSelectedItem(item);
  }, []);

  const renderCard = useCallback(
    ({ item }) => (
      <MyListPosterCard
        item={item}
        posterCardW={posterCardW}
        posterCardH={posterCardH}
        theme={theme}
        accentColor={accentColor}
        isFav={isFavorite(item.id)}
        isInList={isInWatchlist(item.id)}
        onOpenDetail={handleOpenDetail}
        onRemove={handleRemoveItem}
        onOpenSheet={handleOpenSheet}
      />
    ),
    [
      posterCardW,
      posterCardH,
      theme,
      accentColor,
      isFavorite,
      isInWatchlist,
      handleOpenDetail,
      handleRemoveItem,
      handleOpenSheet,
    ]
  );

  const totalBase = activeTab === 'Favorites' ? mergedFavoritesList.length : watchlist.length;

  return (
    <View style={[styles.container, { backgroundColor: theme.bgDeep }]}>
      <AppTopBar
        title="My List"
        subtitle="Your personal anime collection"
        isDarkMode={isDarkMode}
        accentColor={accentColor}
        padH={padH}
        leftIcon={
          <View style={[styles.headerBadge, { backgroundColor: accentColor }]}>
            <Bookmark size={18} color="#fff" fill="#fff" />
          </View>
        }
        rightContent={
          <View style={[styles.countPill, { backgroundColor: hexToRgba(accentColor, 0.14), borderColor: theme.borderActive }]}>
            <View style={[styles.countDot, { backgroundColor: accentColor }]} />
            <Text style={[TYPE.numericBold, { color: accentColor, fontSize: 12.5 }]}>
              {filtered.length}
            </Text>
            <Text style={[styles.countText, { color: theme.textMuted }]}>
              {filtered.length !== totalBase ? `/ ${totalBase}` : 'anime'}
            </Text>
          </View>
        }
        bottomContent={
          <View style={{ gap: 9 }}>
            <View style={styles.filterToolbar}>
              <View style={[styles.searchRow, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
                <Search size={15} color={theme.textMuted} />
                <TextInput
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  placeholder="Filter your list..."
                  placeholderTextColor={theme.textMuted}
                  returnKeyType="search"
                  style={[styles.searchInput, { color: theme.textPrimary }]}
                />
                {searchQuery ? (
                  <SpringPressable
                    scaleTo={0.85}
                    accessibilityRole="button"
                    accessibilityLabel="Clear list filter"
                    onPress={() => setSearchQuery('')}
                  >
                    <X size={15} color={theme.textSecondary} />
                  </SpringPressable>
                ) : null}
              </View>

              <PremiumPill
                label={sortMode.label}
                active
                variant="soft"
                size="md"
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                accessibilityLabel={`Sort list by ${sortMode.label}`}
                leftIcon={<ArrowUpDown size={13} color={isDarkMode ? theme.accentLight : theme.accentDeep} />}
                onPress={() => {
                  setSortIdx((i) => (i + 1) % SORT_MODES.length);
                }}
              />
            </View>

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabRow}>
              {TABS.map((tab) => {
                const active = activeTab === tab;
                const meta = STATUS_META[tab];
                const pillColor = meta.color || accentColor;
                return (
                  <PremiumPill
                    key={tab}
                    label={meta.short}
                    active={active}
                    variant="soft"
                    size="md"
                    tintColor={pillColor}
                    badge={(counts[tab] || 0) > 0 ? counts[tab] : null}
                    isDarkMode={isDarkMode}
                    accentColor={accentColor}
                    leftIcon={
                      tab === 'Favorites' ? (
                        <Heart
                          size={12}
                          color={active ? pillColor : theme.textSecondary}
                          fill={active ? pillColor : 'transparent'}
                        />
                      ) : null
                    }
                    onPress={() => setActiveTab(tab)}
                  />
                );
              })}
            </ScrollView>
          </View>
        }
      />

      <View style={styles.container}>
        {!storageHydrated ? (
          <View style={{ paddingHorizontal: padH, paddingTop: 14, flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {[1, 2, 3, 4, 5, 6].map((k) => (
              <View key={k} style={{ width: '31%', flexGrow: 1 }}>
                <FluidSkeletonBox width="100%" height={170} borderRadius={14} isDarkMode={isDarkMode} />
              </View>
            ))}
          </View>
        ) : filtered.length === 0 ? (
          <View style={[styles.emptyState, { paddingTop: 36 }]}>
            <View style={[styles.emptyIcon, { backgroundColor: hexToRgba(accentColor, 0.14) }]}>
              {activeTab === 'Favorites' ? (
                <Heart size={30} color="#f43f5e" />
              ) : (
                <Bookmark size={30} color={accentColor} />
              )}
            </View>
            <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>
              {totalBase === 0 ? 'Nothing saved yet' : 'No matching anime'}
            </Text>
            <Text style={[styles.emptySub, { color: theme.textSecondary }]}>
              {totalBase === 0
                ? 'Tap Bookmark or Heart on any anime page to build your personal library.'
                : 'Try switching status tabs or clearing your filter search.'}
            </Text>
          </View>
        ) : (
          <View style={{ flex: 1 }}>
            <FlashList
              key={`mylist_${gridCols}`}
              data={filtered}
              numColumns={gridCols}
              drawDistance={480}
              keyboardDismissMode="on-drag"
              keyExtractor={(item) => String(item.id)}
              contentContainerStyle={{
                paddingHorizontal: Math.max(4, padH - posterGridGap / 2),
                paddingTop: 14,
                paddingBottom: tabBottomPad,
              }}
              showsVerticalScrollIndicator={false}
              renderItem={renderCard}
            />
          </View>
        )}
      </View>

      <FastSheetModal
        visible={Boolean(selectedItem)}
        onRequestClose={() => setSelectedItem(null)}
      >
        <FrostedModalSurface
          variant="sheet"
          isDarkMode={isDarkMode}
          accentColor={accentColor}
          borderRadius={26}
          blurRadius={24}
          innerStyle={[
            styles.sheet,
            {
              paddingBottom: Math.max(insets.bottom, 28) + 12,
            },
          ]}
        >
          <View style={styles.sheetTop}>
            <Text numberOfLines={1} style={[styles.sheetTitle, { color: theme.textPrimary }]}>
              {activeSheetItem ? getTitle(activeSheetItem) : ''}
            </Text>
            <FloatingCircleButton
              isDarkMode={isDarkMode}
              size={34}
              accentColor={accentColor}
              accessibilityLabel="Close status sheet"
              onPress={() => setSelectedItem(null)}
            >
              <X size={16} color={theme.textSecondary} />
            </FloatingCircleButton>
          </View>

          <Text style={[styles.sheetSub, { color: theme.textMuted }]}>Select List Status</Text>

          {STATUS_OPTIONS.map((status) => {
            const current =
              activeSheetItem && isInWatchlist(activeSheetItem.id)
                ? normalizeStatus(activeSheetItem?.status) === status
                : false;
            const stColor = STATUS_META[status]?.color || accentColor;
            return (
              <PremiumButton
                key={status}
                variant={current ? 'subtle' : 'secondary'}
                size="md"
                isDarkMode={isDarkMode}
                accentColor={current ? stColor : accentColor}
                hapticType="selection"
                innerStyle={{ width: '100%', justifyContent: 'space-between', paddingHorizontal: 16 }}
                onPress={() => {
                  if (!activeSheetItem) return;
                  if (isInWatchlist(activeSheetItem.id)) {
                    updateWatchlistStatus(activeSheetItem.id, status);
                  } else {
                    addToWatchlist(activeSheetItem, status);
                  }
                  showToast(`Moved to ${status}`);
                  setSelectedItem(null);
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <View style={[styles.statusDot, { backgroundColor: stColor, width: 9, height: 9, borderRadius: 4.5 }]} />
                  <Text style={[TYPE.rowTitle, { color: current ? stColor : theme.textPrimary, fontSize: 14.5 }]}>
                    {status}
                  </Text>
                </View>
                {current ? <CheckCircle2 size={18} color={stColor} /> : null}
              </PremiumButton>
            );
          })}

          {activeSheetItem && isInWatchlist(activeSheetItem.id) ? (
            <PremiumButton
              title="Remove from My List"
              variant="danger"
              size="md"
              fullWidth
              hapticType="medium"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              rightIcon={<Trash2 size={16} color="#FFFFFF" />}
              onPress={() => {
                const target = activeSheetItem;
                const prevStatus = normalizeStatus(target.status);
                removeFromWatchlist(target.id);
                setSelectedItem(null);
                showToast('Removed from My List', {
                  label: 'Undo',
                  onPress: () => addToWatchlist(target, prevStatus),
                });
              }}
              style={{ marginTop: 4 }}
            />
          ) : null}
        </FrostedModalSurface>
      </FastSheetModal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerBadge: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  countPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    flexShrink: 0,
  },
  countDot: { width: 6, height: 6, borderRadius: 3 },
  countText: { ...TYPE.meta, fontSize: 11 },
  filterToolbar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    height: 39,
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
  },
  searchInput: { ...TYPE.body, flex: 1, fontSize: 13.5, height: 39 },
  sortBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 39,
    paddingHorizontal: 11,
    borderRadius: 12,
    borderWidth: 1,
  },
  tabRow: { gap: 6, paddingTop: 1 },
  tabPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 22,
    borderWidth: 1,
  },
  tabCountBadge: { paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 9 },
  posterCard: {
    borderRadius: 13,
    overflow: 'hidden',
    position: 'relative',
    borderWidth: 1,
  },
  favDot: {
    position: 'absolute',
    top: 6,
    left: 6,
    width: 21,
    height: 21,
    borderRadius: 10.5,
    backgroundColor: 'rgba(0,0,0,0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 23,
    height: 23,
    borderRadius: 11.5,
    backgroundColor: 'rgba(0,0,0,0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  progressTrack: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 3,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  progressFill: { height: '100%' },
  cardTitleBelow: { ...TYPE.cardTitle, fontSize: 11.5, lineHeight: 15 },
  statusPillBelow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3.5,
    borderRadius: 6,
    borderWidth: 1,
    alignSelf: 'flex-start',
  },
  statusDot: { width: 5, height: 5, borderRadius: 2.5 },
  statusPillText: { ...TYPE.badge, fontSize: 9.5, letterSpacing: 0.3 },
  emptyState: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10 },
  emptyIcon: { width: 68, height: 68, borderRadius: 22, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  emptyTitle: { ...TYPE.sectionTitle, fontSize: 18 },
  emptySub: { ...TYPE.body, textAlign: 'center', lineHeight: 20 },
  sheet: {
    paddingHorizontal: 18,
    paddingTop: 18,
    gap: 10,
  },
  sheetTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  sheetTitle: { ...TYPE.modalTitle, flex: 1, fontSize: 16.5 },
  sheetSub: { ...TYPE.label, fontSize: 12.5, marginBottom: 2 },
  statusOption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1,
  },
});
