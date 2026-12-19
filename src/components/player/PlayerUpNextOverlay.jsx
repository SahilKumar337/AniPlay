import React, { useState, useEffect, memo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Animated, { cancelAnimation, useSharedValue, useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { Image as ExpoImage } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { X } from 'lucide-react-native';
import { HERO_SHIFT_EASE, NativeGlassBackdrop, SpringPressable, FloatingCircleButton } from '../MotionPrimitives.jsx';
import PlayerGlassSurface from './PlayerGlassSurface.jsx';
import { FONTS, TYPE } from '../../constants/theme.js';

const PlayerUpNextOverlay = memo(function PlayerUpNextOverlay({
  visible,
  nextEpisodeInfo,
  fullscreen,
  insets,
  stageWidth,
  stageHeight,
  onPlayNow,
  onCancel,
}) {
  const [secondsLeft, setSecondsLeft] = useState(3);
  const opacitySV = useSharedValue(0);

  useEffect(() => {
    cancelAnimation(opacitySV);
    if (!visible || !nextEpisodeInfo) {
      opacitySV.value = 0;
      setSecondsLeft(3);
      return undefined;
    }

    setSecondsLeft(3);
    opacitySV.value = 0.05;
    opacitySV.value = withTiming(1, { duration: 260, easing: HERO_SHIFT_EASE });

    let remaining = 3;
    const iv = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        clearInterval(iv);
        onPlayNow?.();
      } else {
        setSecondsLeft(remaining);
      }
    }, 1000);

    return () => clearInterval(iv);
  }, [visible, nextEpisodeInfo?.episode, onPlayNow, opacitySV]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: opacitySV.value,
  }));

  if (!visible || !nextEpisodeInfo) return null;

  const padH = fullscreen ? Math.max(insets.left, insets.right, 28) : 14;
  const padV = fullscreen ? Math.max(insets.top, insets.bottom, 16) : 10;
  const availW = Math.max(220, stageWidth - padH * 2);
  const availH = Math.max(136, stageHeight - padV * 2);
  const cardMaxW = fullscreen ? Math.min(640, availW) : availW;
  const headerH = fullscreen ? 28 : 22;
  const btnH = fullscreen ? 42 : 34;
  const rowGap = fullscreen ? 16 : 10;
  const maxCardH = Math.max(68, availH - headerH - btnH - rowGap * 2);
  const rawThumbW = Math.round(cardMaxW * (fullscreen ? 0.44 : 0.43));
  const thumbH = Math.min(maxCardH, Math.round(rawThumbW * (9 / 16)), fullscreen ? 168 : 96);
  const thumbW = Math.round(thumbH * (16 / 9));

  return (
    <Animated.View
      style={[
        styles.upNextOverlay,
        animStyle,
        {
          width: stageWidth,
          height: stageHeight,
          paddingTop: padV,
          paddingBottom: padV,
          paddingLeft: padH,
          paddingRight: padH,
        },
      ]}
    >
      <NativeGlassBackdrop
        blurRadius={24}
        cornerRadius={0}
        tintColor="rgba(10, 12, 22, 0.84)"
        highlightAlpha={0.14}
        style={StyleSheet.absoluteFill}
      />
      <View style={[styles.upNextInner, { width: cardMaxW, gap: rowGap }]}>
        <View style={[styles.upNextHeader, { height: headerH }]}>
          <Text style={[styles.upNextCountdownText, fullscreen && { fontSize: 15 }]}>
            Up next in{' '}
            <Text style={styles.upNextCountdownNum}>{secondsLeft}</Text>
          </Text>
          <FloatingCircleButton
            isDarkMode
            size={fullscreen ? 36 : 30}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityLabel="Cancel auto-play next episode"
            onPress={onCancel}
          >
            <X size={fullscreen ? 18 : 15} color="#FFFFFF" />
          </FloatingCircleButton>
        </View>

        <View style={[styles.upNextCardRow, { height: thumbH, gap: fullscreen ? 18 : 12 }]}>
          <View
            style={[
              styles.upNextThumbWrap,
              {
                width: thumbW,
                height: thumbH,
                borderRadius: fullscreen ? 12 : 9,
              },
            ]}
          >
            {nextEpisodeInfo.thumbnail ? (
              <ExpoImage
                source={{ uri: nextEpisodeInfo.thumbnail }}
                style={{ width: thumbW, height: thumbH }}
                contentFit="cover"
                transition={0}
                cachePolicy="memory-disk"
              />
            ) : null}
            <View style={styles.upNextThumbBadge}>
              <Text style={styles.upNextThumbBadgeText}>EP {nextEpisodeInfo.episode}</Text>
            </View>
          </View>

          <View style={[styles.upNextMetaCol, { height: thumbH }]}>
            <Text style={[styles.upNextTitle, fullscreen && styles.upNextTitleFs]} numberOfLines={fullscreen ? 3 : 2}>
              {nextEpisodeInfo.title}
            </Text>
            <Text style={[styles.upNextSeries, fullscreen && styles.upNextSeriesFs]} numberOfLines={1}>
              {nextEpisodeInfo.seriesTitle}
            </Text>
          </View>
        </View>

        <View style={[styles.upNextBtnRow, { height: btnH, gap: fullscreen ? 14 : 10 }]}>
          <View style={{ flex: 1, height: btnH }}>
            <SpringPressable
              scaleTo={0.955}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              onPress={onCancel}
              style={{ flex: 1, borderRadius: 999 }}
            >
              <PlayerGlassSurface
                fill
                borderRadius={999}
                blurRadius={16}
                tintColor="rgba(18, 20, 34, 0.38)"
                highlightAlpha={0.22}
                specularInset={16}
                innerStyle={styles.upNextCancelBtn}
              >
                <Text style={[styles.upNextCancelText, fullscreen && { fontSize: 14.5 }]}>Cancel</Text>
              </PlayerGlassSurface>
            </SpringPressable>
          </View>

          <View style={{ flex: 1, height: btnH }}>
            <SpringPressable
              scaleTo={0.955}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              glowColor="rgba(15,23,42,0.12)"
              onPress={onPlayNow}
              style={{ flex: 1, borderRadius: 999 }}
            >
              <LinearGradient
                colors={['rgba(255,255,255,0.95)', 'rgba(226,232,240,0.65)']}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={{ flex: 1, borderRadius: 999, padding: 1, overflow: 'hidden' }}
              >
                <View style={[styles.upNextPlayBtn, { flex: 1 }]}>
                  <LinearGradient
                    colors={['#FFFFFF', '#E5E7EB']}
                    start={{ x: 0.5, y: 0 }}
                    end={{ x: 0.5, y: 1 }}
                    style={StyleSheet.absoluteFill}
                    pointerEvents="none"
                  />
                  <Text style={[styles.upNextPlayText, fullscreen && { fontSize: 14.5 }]}>Play now</Text>
                </View>
              </LinearGradient>
            </SpringPressable>
          </View>
        </View>
      </View>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  upNextOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    backgroundColor: 'transparent',
    zIndex: 20,
    elevation: 20,
    justifyContent: 'center',
    alignItems: 'center',
  },
  upNextInner: { flexDirection: 'column' },
  upNextHeader: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  upNextCountdownText: {
    ...TYPE.label,
    fontFamily: FONTS.sansMedium,
    color: 'rgba(255,255,255,0.74)',
    fontSize: 13,
  },
  upNextCountdownNum: {
    ...TYPE.numericBold,
    fontFamily: FONTS.displaySemi,
    color: '#FFFFFF',
  },
  upNextCloseBtn: {
    width: 32,
    height: 28,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  upNextCardRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
  },
  upNextThumbWrap: {
    overflow: 'hidden',
    backgroundColor: '#14141e',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    position: 'relative',
  },
  upNextThumbBadge: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: 'rgba(0,0,0,0.82)',
  },
  upNextThumbBadgeText: {
    ...TYPE.numericBold,
    fontSize: 10,
    color: '#FFFFFF',
  },
  upNextMetaCol: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
    gap: 5,
  },
  upNextTitle: {
    ...TYPE.rowTitle,
    fontFamily: FONTS.displaySemi,
    color: '#FFFFFF',
    fontSize: 13.5,
    lineHeight: 18,
  },
  upNextTitleFs: { fontSize: 17, lineHeight: 23 },
  upNextSeries: {
    ...TYPE.meta,
    fontFamily: FONTS.sansMedium,
    color: 'rgba(255,255,255,0.68)',
    fontSize: 11.5,
  },
  upNextSeriesFs: { fontSize: 13.5 },
  upNextBtnRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
  },
  upNextCancelBtn: {
    borderRadius: 999,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  upNextPlayBtn: {
    borderRadius: 999,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  upNextCancelText: {
    ...TYPE.button,
    fontFamily: FONTS.sansSemi,
    color: '#FFFFFF',
    fontSize: 13,
  },
  upNextPlayText: {
    ...TYPE.button,
    fontFamily: FONTS.sansBold,
    color: '#0B0B10',
    fontSize: 13,
  },
});

export default PlayerUpNextOverlay;
