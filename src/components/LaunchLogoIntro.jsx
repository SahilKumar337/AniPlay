import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import Animated, {
  Easing,
  Extrapolation,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Defs, Path, RadialGradient, Rect, Stop } from 'react-native-svg';
import { FONTS } from '../constants/theme.js';

// Apple fluid deceleration & smooth sine curves (zero overshoot jitter, zero brick-wall stops)
const APPLE_FLUID_OUT = Easing.bezier(0.22, 1.0, 0.36, 1.0);
const APPLE_SINE_OUT = Easing.bezier(0.25, 0.46, 0.45, 0.94);

/**
 * Apple-inspired single-pace AniPlay launch opening for Desktop & Web:
 * 1) Centered Play squircle glides smoothly left while resolving `AniPlay` beside it with
 *    a soft diagonal specular highlight and calm ambient radial violet light.
 * 2) In one continuous breath (~1060ms), the unified lockup drifts gently forward in depth
 *    (`1.0 -> 1.10`) and dissolves effortlessly into the emerging Home screen.
 */
export default function LaunchLogoIntro({ start = false, onRevealStart, onComplete }) {
  const { width, height } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const [allowTapSkip, setAllowTapSkip] = useState(true);

  const isCompact = Math.min(width || 390, height || 844) < 520;
  const squircleSize = isCompact ? 76 : 86;
  const radius = Math.round(squircleSize * 0.31);
  const iconSize = Math.round(squircleSize * 0.52);
  const auraSize = isCompact ? 340 : 440;

  const gap = isCompact ? 14 : 16;
  const wordSize = isCompact ? 34 : 38;
  const approxWordWidth = isCompact ? 124 : 138;
  const lockupSquircleScale = 0.86;
  const startScale = 1.16;
  const squircleShiftX = -((gap + approxWordWidth) * 0.5);
  const wordTargetX = (squircleSize * lockupSquircleScale + gap) * 0.5;
  const wordStartOffset = 16;

  // Strictly transform + opacity shared values (UI-thread composited)
  const veilOpacitySV = useSharedValue(1);
  const lockupScaleSV = useSharedValue(1);
  const lockupOpacitySV = useSharedValue(1);
  const markScaleSV = useSharedValue(startScale);
  const markXSV = useSharedValue(0);
  const sheenSV = useSharedValue(-1.15);
  const glowScaleSV = useSharedValue(0.86);
  const glowOpacitySV = useSharedValue(0.22);
  const wordOpacitySV = useSharedValue(0);
  const wordXSV = useSharedValue(wordTargetX + wordStartOffset);
  const wordScaleSV = useSharedValue(0.96);

  const onRevealStartRef = useRef(onRevealStart);
  const onCompleteRef = useRef(onComplete);
  useEffect(() => {
    onRevealStartRef.current = onRevealStart;
    onCompleteRef.current = onComplete;
  }, [onRevealStart, onComplete]);

  const startedRef = useRef(false);
  const revealFiredRef = useRef(false);
  const completeFiredRef = useRef(false);
  const timersRef = useRef([]);

  const clearScheduledTimers = useCallback(() => {
    for (let i = 0; i < timersRef.current.length; i++) {
      clearTimeout(timersRef.current[i]);
    }
    timersRef.current = [];
  }, []);

  const fireRevealOnce = useCallback(() => {
    if (revealFiredRef.current) return;
    revealFiredRef.current = true;
    setAllowTapSkip(false);
    try {
      onRevealStartRef.current?.();
    } catch (_) {}
  }, []);

  const fireCompleteOnce = useCallback(() => {
    if (completeFiredRef.current) return;
    completeFiredRef.current = true;
    clearScheduledTimers();
    try {
      onCompleteRef.current?.();
    } catch (_) {}
  }, [clearScheduledTimers]);

  const stopAllAnimations = useCallback(() => {
    cancelAnimation(veilOpacitySV);
    cancelAnimation(lockupScaleSV);
    cancelAnimation(lockupOpacitySV);
    cancelAnimation(markScaleSV);
    cancelAnimation(markXSV);
    cancelAnimation(sheenSV);
    cancelAnimation(glowScaleSV);
    cancelAnimation(glowOpacitySV);
    cancelAnimation(wordOpacitySV);
    cancelAnimation(wordXSV);
    cancelAnimation(wordScaleSV);
  }, [
    veilOpacitySV,
    lockupScaleSV,
    lockupOpacitySV,
    markScaleSV,
    markXSV,
    sheenSV,
    glowScaleSV,
    glowOpacitySV,
    wordOpacitySV,
    wordXSV,
    wordScaleSV,
  ]);

  const handleSkipPress = useCallback(() => {
    if (!startedRef.current || revealFiredRef.current || completeFiredRef.current) return;
    clearScheduledTimers();
    stopAllAnimations();
    fireRevealOnce();

    if (reducedMotion) {
      veilOpacitySV.set(withTiming(0, { duration: 150, easing: APPLE_FLUID_OUT }));
      lockupOpacitySV.set(withTiming(0, { duration: 120, easing: APPLE_FLUID_OUT }));
      glowOpacitySV.set(withTiming(0, { duration: 120, easing: APPLE_FLUID_OUT }));
      timersRef.current.push(setTimeout(fireCompleteOnce, 165));
      return;
    }

    lockupScaleSV.set(withTiming(1.08, { duration: 220, easing: APPLE_FLUID_OUT }));
    lockupOpacitySV.set(withTiming(0, { duration: 200, easing: APPLE_SINE_OUT }));
    glowOpacitySV.set(withTiming(0, { duration: 180, easing: APPLE_SINE_OUT }));
    veilOpacitySV.set(withTiming(0, { duration: 220, easing: APPLE_FLUID_OUT }));
    timersRef.current.push(setTimeout(fireCompleteOnce, 235));
  }, [
    clearScheduledTimers,
    fireCompleteOnce,
    fireRevealOnce,
    glowOpacitySV,
    lockupOpacitySV,
    lockupScaleSV,
    reducedMotion,
    stopAllAnimations,
    veilOpacitySV,
  ]);

  useEffect(() => {
    if (!start || startedRef.current) return undefined;
    startedRef.current = true;

    if (reducedMotion) {
      fireRevealOnce();
      glowOpacitySV.set(withTiming(0, { duration: 200, easing: APPLE_SINE_OUT }));
      lockupOpacitySV.set(withTiming(0, { duration: 220, easing: APPLE_SINE_OUT }));
      veilOpacitySV.set(withTiming(0, { duration: 240, easing: APPLE_FLUID_OUT }));
      timersRef.current.push(setTimeout(fireCompleteOnce, 255));
      return undefined;
    }

    // Stage A (0 -> 620ms): Continuous horizontal Fluid Unfold
    markXSV.set(withTiming(squircleShiftX, { duration: 580, easing: APPLE_FLUID_OUT }));
    markScaleSV.set(withTiming(lockupSquircleScale, { duration: 580, easing: APPLE_FLUID_OUT }));
    sheenSV.set(withDelay(120, withTiming(1.15, { duration: 500, easing: APPLE_SINE_OUT })));

    glowOpacitySV.set(withSequence(
      withTiming(0.58, { duration: 480, easing: APPLE_SINE_OUT }),
      withDelay(120, withTiming(0, { duration: 420, easing: APPLE_SINE_OUT })),
    ));
    glowScaleSV.set(withTiming(1.14, { duration: 960, easing: APPLE_FLUID_OUT }));

    wordOpacitySV.set(withDelay(110, withTiming(1, { duration: 450, easing: APPLE_FLUID_OUT })));
    wordXSV.set(withDelay(110, withTiming(wordTargetX, { duration: 510, easing: APPLE_FLUID_OUT })));
    wordScaleSV.set(withDelay(110, withTiming(1, { duration: 480, easing: APPLE_FLUID_OUT })));

    // Stage B (560 -> 1080ms): Overlapping Spatial Depth Dissolve (lockup clears ahead of curtain so zero ghost shows)
    lockupScaleSV.set(withDelay(560, withTiming(1.09, { duration: 400, easing: APPLE_FLUID_OUT })));
    lockupOpacitySV.set(withDelay(560, withTiming(0, { duration: 300, easing: APPLE_FLUID_OUT })));
    veilOpacitySV.set(withDelay(680, withTiming(0, { duration: 400, easing: APPLE_SINE_OUT })));

    timersRef.current.push(setTimeout(fireRevealOnce, 660));
    timersRef.current.push(setTimeout(fireCompleteOnce, 1095));

    return undefined;
  }, [
    fireCompleteOnce,
    fireRevealOnce,
    glowOpacitySV,
    glowScaleSV,
    lockupOpacitySV,
    lockupScaleSV,
    markScaleSV,
    markXSV,
    reducedMotion,
    sheenSV,
    squircleShiftX,
    start,
    veilOpacitySV,
    wordOpacitySV,
    wordScaleSV,
    wordTargetX,
    wordXSV,
  ]);

  useEffect(() => () => {
    clearScheduledTimers();
    stopAllAnimations();
  }, [clearScheduledTimers, stopAllAnimations]);

  const veilStyle = useAnimatedStyle(() => ({
    opacity: veilOpacitySV.value,
  }));

  const glowStyle = useAnimatedStyle(() => ({
    opacity: glowOpacitySV.value,
    transform: [{ scale: glowScaleSV.value }],
  }));

  const lockupStyle = useAnimatedStyle(() => ({
    opacity: lockupOpacitySV.value,
    transform: [{ scale: lockupScaleSV.value }],
  }));

  const markStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: markXSV.value },
      { scale: markScaleSV.value },
    ],
  }));

  const sheenStyle = useAnimatedStyle(() => {
    const p = sheenSV.value;
    return {
      opacity: interpolate(p, [-1.15, -0.35, 0.35, 1.15], [0, 0.85, 0.85, 0], Extrapolation.CLAMP),
      transform: [
        { translateX: p * squircleSize },
        { rotate: '-26deg' },
      ],
    };
  });

  const wordStyle = useAnimatedStyle(() => ({
    opacity: wordOpacitySV.value,
    transform: [
      { translateX: wordXSV.value },
      { scale: wordScaleSV.value },
    ],
  }));

  const wordFontStyle = useMemo(
    () => ({
      fontFamily: FONTS.displayExtraBold,
      fontSize: wordSize,
      lineHeight: Math.round(wordSize * 1.24),
      letterSpacing: -0.8,
      color: '#F2F2F8',
      ...(Platform.OS === 'web'
        ? { userSelect: 'none' }
        : null),
    }),
    [wordSize],
  );

  return (
    <Animated.View
      pointerEvents={allowTapSkip ? 'auto' : 'none'}
      style={[styles.overlay, veilStyle]}
    >
      <Pressable
        style={styles.stagePress}
        onPress={allowTapSkip ? handleSkipPress : undefined}
        accessibilityLabel="AniPlay opening animation"
        accessibilityRole="none"
      >
        <Animated.View
          pointerEvents="none"
          style={[
            styles.auraContainer,
            {
              width: auraSize,
              height: auraSize,
              marginLeft: -auraSize / 2,
              marginTop: -auraSize / 2,
            },
            glowStyle,
          ]}
        >
          <Svg width={auraSize} height={auraSize} viewBox="0 0 200 200">
            <Defs>
              <RadialGradient id="appleGlowIndigo" cx="50%" cy="50%" r="50%">
                <Stop offset="0%" stopColor="#6C63FF" stopOpacity="0.40" />
                <Stop offset="44%" stopColor="#9B44F0" stopOpacity="0.16" />
                <Stop offset="100%" stopColor="#04040a" stopOpacity="0" />
              </RadialGradient>
            </Defs>
            <Rect x="0" y="0" width="200" height="200" fill="url(#appleGlowIndigo)" />
          </Svg>
        </Animated.View>

        <Animated.View pointerEvents="none" style={[styles.lockupGroup, lockupStyle]}>
          <Animated.View style={[styles.centerAnchor, wordStyle]}>
            <Text allowFontScaling={false} style={wordFontStyle}>
              AniPlay
            </Text>
          </Animated.View>

          <Animated.View
            style={[
              styles.markWrap,
              {
                width: squircleSize,
                height: squircleSize,
                marginLeft: -squircleSize / 2,
                marginTop: -squircleSize / 2,
              },
              markStyle,
            ]}
          >
            <LinearGradient
              colors={['#6C63FF', '#9B44F0', '#FF25C5']}
              locations={[0, 0.48, 1]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={[
                styles.squircle,
                {
                  width: squircleSize,
                  height: squircleSize,
                  borderRadius: radius,
                },
              ]}
            >
              <View
                pointerEvents="none"
                style={[
                  StyleSheet.absoluteFill,
                  {
                    borderRadius: radius,
                    borderWidth: StyleSheet.hairlineWidth * 2,
                    borderColor: 'rgba(255,255,255,0.20)',
                  },
                ]}
              />

              <Animated.View
                pointerEvents="none"
                style={[
                  styles.sheenBeam,
                  {
                    width: Math.round(squircleSize * 0.46),
                    height: Math.round(squircleSize * 1.9),
                    top: -Math.round(squircleSize * 0.45),
                  },
                  sheenStyle,
                ]}
              >
                <LinearGradient
                  colors={['rgba(255,255,255,0)', 'rgba(255,255,255,0.28)', 'rgba(255,255,255,0)']}
                  start={{ x: 0, y: 0.5 }}
                  end={{ x: 1, y: 0.5 }}
                  style={StyleSheet.absoluteFill}
                />
              </Animated.View>

              <Svg width={iconSize} height={iconSize} viewBox="0 0 24 24">
                <Path
                  d="M7.8 4.45C6.8 3.87 5.5 4.59 5.5 5.75V18.25C5.5 19.41 6.8 20.13 7.8 19.55L18.75 13.3C19.75 12.73 19.75 11.27 18.75 10.7L7.8 4.45Z"
                  fill="#FFFFFF"
                />
              </Svg>
            </LinearGradient>
          </Animated.View>
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#04040a',
    zIndex: 9999,
    overflow: 'hidden',
  },
  stagePress: {
    flex: 1,
    position: 'relative',
  },
  auraContainer: {
    position: 'absolute',
    left: '50%',
    top: '50%',
  },
  lockupGroup: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerAnchor: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  markWrap: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  squircle: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  sheenBeam: {
    position: 'absolute',
  },
});
