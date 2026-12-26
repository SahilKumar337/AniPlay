import React, { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import { View, Text, StyleSheet, FlatList } from 'react-native';
import Animated, {
  Easing,
  Extrapolation,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { ChevronRight } from 'lucide-react-native';
import AnimeCard from './AnimeCard.jsx';
import { FluidSkeletonBox } from './MotionPrimitives.jsx';
import { PremiumPill } from './PremiumUI.jsx';
import { useThemeApp } from '../context/AppContext.jsx';
import { useResponsiveLayout } from '../utils/responsive.js';
import { prefetchAnimeCovers } from '../utils/imagePrefetch.js';
import { isAnimeUnreleased, readCachedVerifiedEpCount } from '../utils/animeStreamUtils.js';
import { COLORS, LIGHT_COLORS, getThemePalette, TYPE } from '../constants/theme.js';

const keyExtractorRow = (item, idx) => String(item?.id || `row_${idx}`);
const SKELETON_ITEMS = [1, 2, 3, 4];
const ROW_VIEWABILITY_CONFIG = { itemVisiblePercentThreshold: 10 };
const ROW_REVEAL_EASE = Easing.bezier(0.22, 1, 0.36, 1);

function AnimeRow({
  title,
  items = [],
  onPressItem,
  onSeeAll,
  sectionMode,
  sectionRoute,
  showRank = false,
  showEpBadge = false,
  loading = false,
  cardWidth = 104,
  cardHeight = 148,
  entranceDelayMs = null,
}) {
  const { isDarkMode, accentColor } = useThemeApp();
  const { padH } = useResponsiveLayout();
  const reducedMotion = useReducedMotion();
  const theme = isDarkMode ? COLORS : LIGHT_COLORS;
  const palette = getThemePalette(isDarkMode, accentColor);
  const itemGap = showRank ? 12 : 10;
  const contentStyle = useMemo(() => ({ paddingHorizontal: padH }), [padH]);
  const hasItems = Boolean(items && items.length > 0);
  const wasSkeletonRef = useRef(!hasItems && Boolean(loading));
  const rowRevealSV = useSharedValue(1);

  useEffect(() => {
    if (!hasItems && loading) {
      wasSkeletonRef.current = true;
      return undefined;
    }
    if (!hasItems) return undefined;

    if (wasSkeletonRef.current) {
      wasSkeletonRef.current = false;
      if (reducedMotion) {
        rowRevealSV.value = 1;
        return undefined;
      }
      cancelAnimation(rowRevealSV);
      rowRevealSV.value = 0.01;
      rowRevealSV.value = withTiming(1, { duration: 270, easing: ROW_REVEAL_EASE });
      return undefined;
    }

    if (rowRevealSV.value < 1) {
      rowRevealSV.value = 1;
    }
    return undefined;
  }, [hasItems, loading, reducedMotion, rowRevealSV]);

  useEffect(() => {
    return () => {
      cancelAnimation(rowRevealSV);
    };
  }, [rowRevealSV]);

  const rowRevealStyle = useAnimatedStyle(() => {
    const p = rowRevealSV.value;
    if (p >= 0.999) {
      return {
        opacity: 1,
        transform: [{ translateY: 0 }],
      };
    }
    return {
      opacity: p,
      transform: [
        { translateY: interpolate(p, [0, 1], [5, 0], Extrapolation.CLAMP) },
      ],
    };
  });

  const renderItem = useCallback(
    ({ item, index }) => {
      const unreleased = isAnimeUnreleased(item);
      const rawEpVal = unreleased ? 0 : (item._latestEp ?? item.latestEpisode ?? item.nextAiringEpisode?.episode - 1);
      const verified = !unreleased ? readCachedVerifiedEpCount(item?.id, 6 * 3600_000) : null;
      const epVal = (verified?.confident && typeof verified.count === 'number')
        ? (rawEpVal > 0 ? Math.min(rawEpVal, verified.count) : verified.count)
        : rawEpVal;
      const badgeText = showEpBadge && !unreleased && epVal && epVal > 0 ? `EP ${epVal}` : null;
      return (
        <AnimeCard
          anime={item}
          width={cardWidth}
          height={cardHeight}
          rank={showRank ? index + 1 : null}
          epLabel={badgeText}
          isDarkMode={isDarkMode}
          onPress={onPressItem}
        />
      );
    },
    [cardWidth, cardHeight, showRank, showEpBadge, isDarkMode, onPressItem]
  );

  const renderSeparator = useCallback(
    () => <View style={{ width: itemGap }} />,
    [itemGap]
  );

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const listRef = useRef(null);
  const prevTitleRef = useRef(title);
  const lastPrefetchedColRef = useRef(-1);
  useEffect(() => {
    lastPrefetchedColRef.current = -1;
  }, [items]);
  useEffect(() => {
    if (prevTitleRef.current !== title) {
      prevTitleRef.current = title;
      listRef.current?.scrollToOffset?.({ offset: 0, animated: false });
    }
  }, [title]);

  const handlePressSeeAll = useCallback(() => {
    onSeeAll?.(sectionRoute, sectionMode, title);
  }, [onSeeAll, sectionRoute, sectionMode, title]);

  const getRowItemLayout = useCallback(
    (dataList, index) => {
      const count = Array.isArray(dataList) ? dataList.length : 0;
      const isLast = count > 0 && index >= count - 1;
      const gap = isLast ? 0 : itemGap;
      if (!showRank) {
        return {
          length: cardWidth + gap,
          offset: padH + (cardWidth + itemGap) * index,
          index,
        };
      }
      const singleShiftW = cardWidth + 22;
      const doubleShiftW = cardWidth + 32;
      if (index < 9) {
        return {
          length: singleShiftW + gap,
          offset: padH + (singleShiftW + itemGap) * index,
          index,
        };
      }
      return {
        length: doubleShiftW + gap,
        offset: padH + 9 * (singleShiftW + itemGap) + (index - 9) * (doubleShiftW + itemGap),
        index,
      };
    },
    [cardWidth, itemGap, padH, showRank]
  );

  const onRowViewableItemsChanged = useCallback(({ viewableItems }) => {
    const list = itemsRef.current;
    if (!Array.isArray(list) || list.length === 0 || !viewableItems || viewableItems.length === 0) return;
    let maxIdx = -1;
    for (let i = 0; i < viewableItems.length; i++) {
      const idx = viewableItems[i]?.index;
      if (typeof idx === 'number' && idx > maxIdx) maxIdx = idx;
    }
    if (maxIdx < 0) return;
    const lookAheadEnd = Math.min(list.length - 1, maxIdx + 6);
    if (lookAheadEnd <= lastPrefetchedColRef.current) return;
    const startIdx = Math.max(maxIdx + 1, lastPrefetchedColRef.current + 1);
    if (startIdx <= lookAheadEnd) {
      prefetchAnimeCovers(list.slice(startIdx, lookAheadEnd + 1), 6, 'card');
    }
    lastPrefetchedColRef.current = lookAheadEnd;
  }, []);

  if ((!items || items.length === 0) && !loading) return null;

  return (
    <View style={styles.section}>
      <View style={[styles.header, { paddingHorizontal: padH }]}>
        <View style={styles.titleWrap}>
          <View style={[styles.accentBar, { backgroundColor: accentColor }]} />
          <Text style={[styles.title, { color: theme.textPrimary }]}>{title}</Text>
        </View>
        {onSeeAll ? (
          <PremiumPill
            label="See all"
            active
            variant="soft"
            size="sm"
            isDarkMode={isDarkMode}
            accentColor={accentColor}
            scrollFriendly
            accessibilityLabel={`See all ${title}`}
            rightIcon={<ChevronRight size={13} color={isDarkMode ? palette.accentLight : palette.accentDeep} />}
            onPress={handlePressSeeAll}
          />
        ) : null}
      </View>

      {(!items || items.length === 0) && loading ? (
        <View style={[styles.skeletonRow, { minHeight: cardHeight + 44, paddingHorizontal: padH, gap: itemGap }]}>
          {SKELETON_ITEMS.map((k) => (
            <View key={k} style={{ width: cardWidth, gap: 7 }}>
              <FluidSkeletonBox width={cardWidth} height={cardHeight} borderRadius={12} isDarkMode={isDarkMode} />
              <FluidSkeletonBox width={cardWidth * 0.78} height={11} borderRadius={5} isDarkMode={isDarkMode} />
            </View>
          ))}
        </View>
      ) : (
        <Animated.View style={[{ minHeight: cardHeight + 44 }, rowRevealStyle]}>
          <FlatList
            ref={listRef}
            horizontal
            data={items}
            showsHorizontalScrollIndicator={false}
            initialNumToRender={5}
            maxToRenderPerBatch={5}
            windowSize={5}
            getItemLayout={getRowItemLayout}
            viewabilityConfig={ROW_VIEWABILITY_CONFIG}
            onViewableItemsChanged={onRowViewableItemsChanged}
            keyExtractor={keyExtractorRow}
            ItemSeparatorComponent={renderSeparator}
            contentContainerStyle={contentStyle}
            renderItem={renderItem}
          />
        </Animated.View>
      )}
    </View>
  );
}

export default memo(AnimeRow);

const styles = StyleSheet.create({
  section: { marginBottom: 22 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 11,
  },
  titleWrap: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 },
  accentBar: { width: 3.5, height: 16, borderRadius: 2 },
  title: { ...TYPE.sectionTitle },
  skeletonRow: { flexDirection: 'row' },
});
