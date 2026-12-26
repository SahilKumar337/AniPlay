import React, { memo, useCallback, useMemo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { Image as ExpoImage } from 'expo-image';
import Svg, { Defs, LinearGradient as SvgGradient, Stop, Text as SvgText } from 'react-native-svg';
import { Play } from 'lucide-react-native';
import { getTitle, getCover } from '../api/anilist.js';
import { checkAnimeDubFromCache } from '../utils/animeStreamUtils.js';
import { prefetchStaticAnime } from '../utils/staticCatalog.js';
import { SpringPressable } from './MotionPrimitives.jsx';
import { COLORS, LIGHT_COLORS, TYPE } from '../constants/theme.js';

function formatShortLabel(fmt) {
  if (!fmt) return null;
  const map = {
    MOVIE: 'Movie',
    OVA: 'OVA',
    ONA: 'ONA',
    SPECIAL: 'Special',
    TV_SHORT: 'Short',
  };
  return map[fmt] || null;
}

function AnimeCard({
  anime,
  width = 104,
  height = 148,
  rank = null,
  epLabel = null,
  isDarkMode = true,
  onPress,
  style,
}) {
  const theme = isDarkMode ? COLORS : LIGHT_COLORS;

  const title = getTitle(anime);
  const cover = getCover(anime, 'card', width);
  const formatBadge = formatShortLabel(anime?.format);

  const hasDub = useMemo(() => {
    if (typeof anime?._hasDub === 'boolean') return anime._hasDub;
    try {
      return checkAnimeDubFromCache(anime, 1) === true;
    } catch {
      return false;
    }
  }, [anime]);

  const isDoubleDigitRank = rank != null && rank >= 10;
  const cardShift = rank != null ? (isDoubleDigitRank ? 34 : 22) : 0;
  const glazeSV = useSharedValue(0);
  const handlePressIn = useCallback(() => {
    cancelAnimation(glazeSV);
    glazeSV.value = withTiming(1, { duration: 120, easing: Easing.bezier(0.25, 0.85, 0.3, 1.0) });
    if (anime?.id) prefetchStaticAnime(anime.id, anime?.status || null);
  }, [glazeSV, anime?.id]);
  const handlePressOut = useCallback(() => {
    cancelAnimation(glazeSV);
    glazeSV.value = withTiming(0, { duration: 235, easing: Easing.bezier(0.22, 1.0, 0.36, 1.0) });
  }, [glazeSV]);
  const handlePress = useCallback(() => {
    if (glazeSV.value < 0.2) {
      cancelAnimation(glazeSV);
      glazeSV.value = withSequence(
        withTiming(1, { duration: 90, easing: Easing.bezier(0.25, 0.85, 0.3, 1.0) }),
        withTiming(0, { duration: 235, easing: Easing.bezier(0.22, 1.0, 0.36, 1.0) })
      );
    }
    onPress?.(anime);
  }, [glazeSV, onPress, anime]);
  const glazeAnimStyle = useAnimatedStyle(() => ({
    opacity: interpolate(glazeSV.value, [0, 1], [0, isDarkMode ? 0.08 : 0.055]),
  }));

  const wrapStyle = useMemo(
    () => (style ? [styles.wrap, { width: width + cardShift }, style] : [styles.wrap, { width: width + cardShift }]),
    [width, cardShift, style]
  );
  const posterAreaStyle = useMemo(
    () => [styles.posterArea, { width: width + cardShift, height }],
    [width, cardShift, height]
  );
  const cardStyle = useMemo(
    () => [
      styles.card,
      {
        width,
        height,
        marginLeft: cardShift,
        backgroundColor: theme.imagePlaceholder,
        borderColor: theme.border,
      },
    ],
    [width, height, cardShift, theme.imagePlaceholder, theme.border]
  );
  const titleStyle = useMemo(
    () => [styles.title, { color: theme.textPrimary, marginLeft: cardShift, width }],
    [theme.textPrimary, cardShift, width]
  );
  const rankGradId = rank != null ? `rk_${rank}_${isDarkMode ? 'd' : 'l'}` : null;
  const rankSvgW = isDoubleDigitRank ? 68 : 48;
  const rankSvgH = 58;
  const rankFontSize = isDoubleDigitRank ? 47 : 52;
  const rankHaloColor = isDarkMode ? '#04040C' : '#F3F4F8';

  return (
    <SpringPressable
      scrollFriendly
      scaleTo={0.974}
      activeOpacity={1}
      accessibilityRole="button"
      accessibilityLabel={title}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      onPress={handlePress}
      style={wrapStyle}
    >
      <View style={posterAreaStyle}>
        <View style={cardStyle}>
          {cover ? (
            <ExpoImage
              source={{ uri: cover }}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              cachePolicy="memory-disk"
              recyclingKey={`card_${anime?.id || title}`}
              transition={0}
            />
          ) : null}

          <Animated.View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFillObject,
              { backgroundColor: isDarkMode ? '#FFFFFF' : '#0F172A' },
              glazeAnimStyle,
            ]}
          />

          {epLabel ? (
            <View style={[styles.epBadge, rank != null && styles.epBadgeRanked]}>
              <Play size={8} color="#fff" fill="#fff" />
              <Text style={styles.epText}>{epLabel}</Text>
            </View>
          ) : null}

          {(hasDub || formatBadge) ? (
            <View style={styles.cornerBadges}>
              {hasDub ? (
                <View style={styles.dubBadge}>
                  <Text style={styles.badgeText}>DUB</Text>
                </View>
              ) : null}
              {formatBadge ? (
                <View style={styles.formatBadge}>
                  <Text style={styles.badgeText}>{formatBadge}</Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </View>

        {rank != null ? (
          <View pointerEvents="none" style={[styles.rankWrap, isDoubleDigitRank && styles.rankWrapWide]}>
            <Svg width={rankSvgW} height={rankSvgH} viewBox={`0 0 ${rankSvgW} ${rankSvgH}`}>
              <Defs>
                <SvgGradient id={rankGradId} x1="0" y1="0" x2="0" y2="1">
                  <Stop
                    offset="0%"
                    stopColor={isDarkMode ? '#FFFFFF' : '#1D2038'}
                    stopOpacity="1"
                  />
                  <Stop
                    offset="60%"
                    stopColor={isDarkMode ? '#EFF0FA' : '#0E101E'}
                    stopOpacity="1"
                  />
                  <Stop
                    offset="100%"
                    stopColor={isDarkMode ? '#B8BCE8' : '#353463'}
                    stopOpacity={isDarkMode ? '0.98' : '1'}
                  />
                </SvgGradient>
              </Defs>
              <SvgText
                x={isDoubleDigitRank ? 3 : 4}
                y={49}
                fontFamily="Outfit_800ExtraBold"
                fontWeight="800"
                fontSize={rankFontSize}
                letterSpacing={isDoubleDigitRank ? -2.2 : -0.5}
                fill="none"
                stroke={rankHaloColor}
                strokeWidth={7}
                strokeOpacity={isDarkMode ? 0.94 : 0.98}
                strokeLinejoin="round"
                strokeLinecap="round"
              >
                {String(rank)}
              </SvgText>
              <SvgText
                x={isDoubleDigitRank ? 3 : 4}
                y={49}
                fontFamily="Outfit_800ExtraBold"
                fontWeight="800"
                fontSize={rankFontSize}
                letterSpacing={isDoubleDigitRank ? -2.2 : -0.5}
                fill={`url(#${rankGradId})`}
              >
                {String(rank)}
              </SvgText>
            </Svg>
          </View>
        ) : null}
      </View>

      <Text numberOfLines={2} style={titleStyle}>
        {title}
      </Text>
    </SpringPressable>
  );
}

export default memo(AnimeCard);

const styles = StyleSheet.create({
  wrap: { position: 'relative' },
  posterArea: { position: 'relative' },
  rankWrap: {
    position: 'absolute',
    left: -1,
    bottom: -4,
    zIndex: 12,
    elevation: 8,
  },
  rankWrapWide: {
    left: -3,
  },
  card: {
    borderRadius: 12,
    overflow: 'hidden',
    position: 'relative',
    borderWidth: 1,
  },
  epBadge: {
    position: 'absolute',
    bottom: 6,
    left: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2.5,
    borderRadius: 6,
    backgroundColor: 'rgba(10,10,18,0.86)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  epBadgeRanked: {
    left: 24,
  },
  epText: { ...TYPE.badge, ...TYPE.numeric, color: '#fff', fontSize: 9.5, letterSpacing: 0.2 },
  cornerBadges: {
    position: 'absolute',
    top: 6,
    right: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  dubBadge: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
    backgroundColor: 'rgba(10,10,18,0.84)',
    borderWidth: 1,
    borderColor: 'rgba(34,197,94,0.65)',
  },
  formatBadge: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
    backgroundColor: 'rgba(10,10,18,0.82)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  badgeText: { ...TYPE.badge, color: '#fff', fontSize: 8.5, letterSpacing: 0.3 },
  title: {
    ...TYPE.cardTitle,
    marginTop: 7,
    fontSize: 12,
    lineHeight: 16,
  },
});
