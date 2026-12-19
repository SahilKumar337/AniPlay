import React, { useState, useEffect, useRef, memo } from 'react';
import { Text, View, StyleSheet } from 'react-native';
import Animated, { cancelAnimation, useSharedValue, useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { HERO_SHIFT_EASE, SpringPressable } from '../MotionPrimitives.jsx';
import PlayerGlassSurface from './PlayerGlassSurface.jsx';
import { TYPE } from '../../constants/theme.js';

const PlayerSkipOverlay = memo(function PlayerSkipOverlay({
  clockStore,
  loading,
  streamUrl,
  duration,
  skipTimes,
  fullscreen,
  controlsVisible,
  insets,
  onSkipSegment,
}) {
  const [activeSeg, setActiveSeg] = useState(null);
  const lastActiveRef = useRef(null);
  if (activeSeg) lastActiveRef.current = activeSeg;
  const displayedSkipSegment = activeSeg || lastActiveRef.current;

  const skipSV = useSharedValue(0);

  useEffect(() => {
    const compute = (t) => {
      if (loading || !streamUrl || duration <= 60) return null;
      const intro = skipTimes?.intro;
      if (intro && t >= intro.start && t < Math.max(intro.start + 0.5, intro.end - 0.8)) {
        return { kind: 'intro', label: 'Skip Intro', ...intro };
      }
      const outro = skipTimes?.outro;
      if (outro && t >= outro.start && t < Math.max(outro.start + 0.5, outro.end - 0.8)) {
        return { kind: 'outro', label: 'Skip Outro', ...outro };
      }
      return null;
    };
    const updateSeg = (st) => {
      const next = compute(st.currentTime);
      setActiveSeg((prev) => {
        if (prev?.kind === next?.kind && prev?.start === next?.start && prev?.end === next?.end) {
          return prev;
        }
        return next;
      });
    };
    updateSeg(clockStore.get());
    return clockStore.subscribe(updateSeg);
  }, [clockStore, loading, streamUrl, duration, skipTimes?.intro, skipTimes?.outro]);

  useEffect(() => {
    if (loading || !streamUrl) {
      lastActiveRef.current = null;
      setActiveSeg(null);
    }
  }, [loading, streamUrl]);

  useEffect(() => {
    cancelAnimation(skipSV);
    skipSV.value = withTiming(activeSeg ? 1 : 0, {
      duration: 250,
      easing: HERO_SHIFT_EASE,
    });
  }, [Boolean(activeSeg), skipSV]);

  const skipAnimStyle = useAnimatedStyle(() => {
    const p = skipSV.value;
    return {
      opacity: p,
      transform: [
        { translateY: (1 - p) * 8 },
        { scale: 0.95 + p * 0.05 },
      ],
    };
  });

  if (!displayedSkipSegment) return null;

  return (
    <Animated.View
      pointerEvents={activeSeg ? 'auto' : 'none'}
      style={[
        styles.skipBtnWrap,
        {
          right: fullscreen ? Math.max(insets.right, 14) + 6 : 12,
          bottom: controlsVisible
            ? (fullscreen ? Math.max(insets.bottom, 8) + 66 : 62)
            : (fullscreen ? Math.max(insets.bottom, 12) + 8 : 14),
        },
        skipAnimStyle,
      ]}
    >
      <SpringPressable
        scaleTo={0.955}
        hapticType="selection"
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        style={styles.skipBtnRim}
        onPress={() => onSkipSegment(displayedSkipSegment)}
      >
        <PlayerGlassSurface
          borderRadius={999}
          blurRadius={16}
          tintColor="rgba(14, 16, 28, 0.36)"
          highlightAlpha={0.22}
          specularInset={14}
          innerStyle={[styles.skipBtn, fullscreen && styles.skipBtnFs]}
        >
          <Text style={[styles.skipBtnText, fullscreen && styles.skipBtnTextFs]}>
            {displayedSkipSegment.label}
          </Text>
        </PlayerGlassSurface>
      </SpringPressable>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  skipBtnWrap: {
    position: 'absolute',
    zIndex: 9,
  },
  skipBtnRim: {
    borderRadius: 999,
  },
  skipBtn: {
    paddingHorizontal: 15,
    paddingVertical: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skipBtnFs: {
    paddingHorizontal: 20,
    paddingVertical: 9,
  },
  skipBtnText: {
    ...TYPE.buttonCompact,
    color: '#ffffff',
    fontSize: 12.5,
    letterSpacing: 0.2,
  },
  skipBtnTextFs: {
    fontSize: 14,
  },
});

export default PlayerSkipOverlay;
