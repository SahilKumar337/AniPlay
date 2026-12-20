import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  UIManager,
  View,
  requireNativeComponent,
  useWindowDimensions,
} from 'react-native';
import {
  BottomSheetBackdrop,
  BottomSheetModal,
  BottomSheetView,
} from '@gorhom/bottom-sheet';
import { Portal, PortalHost } from '@gorhom/portal';
import { Gesture, GestureDetector, GestureHandlerRootView, Touchable } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  LinearTransition,
  SlideInRight,
  FadeInRight,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { Film } from 'lucide-react-native';
import { Image as ExpoImage } from 'expo-image';
import {
  COLORS,
  LIGHT_COLORS,
  FONTS,
  TYPE,
  getLuminance,
  getThemePalette,
  hexToRgba,
  shiftHexColor,
} from '../constants/theme.js';
import { haptic, hapticWorklet } from '../utils/haptics.js';
export { GradientFrame, PremiumButton, PremiumPill } from './PremiumUI.jsx';

export function runReanimatedWarmup() { }

if (Platform.OS === 'web' && typeof document !== 'undefined' && !document.getElementById('aniplay-web-fx')) {
  try {
    const st = document.createElement('style');
    st.id = 'aniplay-web-fx';
    st.textContent = `
      @keyframes aniplayShimmer {
        0% { background-position: 200% 0; }
        100% { background-position: -200% 0; }
      }
      html, body, #root {
        height: 100%;
        background-color: #04040a;
        overflow: hidden;
        -webkit-font-smoothing: antialiased;
        user-select: none;
      }
      ::-webkit-scrollbar { width: 8px; height: 8px; }
      ::-webkit-scrollbar-track { background: transparent; }
      ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.14); border-radius: 999px; }
      ::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,0.24); }
    `;
    document.head.appendChild(st);
  } catch (_) { }
}

function hasNativeViewManager(name) {
  if (Platform.OS !== 'android') return false;
  try {
    if (typeof UIManager.hasViewManagerConfig === 'function') {
      if (UIManager.hasViewManagerConfig(name)) return true;
    }
    return Boolean(UIManager.getViewManagerConfig?.(name));
  } catch {
    return false;
  }
}

export const HAS_MOTION_VIEW = false;
const HAS_SHIMMER_VIEW = hasNativeViewManager('AniPlayShimmerView');
export const HAS_GLASS_VIEW = false;

const RawAniPlayShimmerView = HAS_SHIMMER_VIEW ? requireNativeComponent('AniPlayShimmerView') : View;

export const NativeGlassBackdrop = React.memo(function NativeGlassBackdrop({
  cornerRadius = 27,
  tintColor = 'rgba(16,18,30,0.84)',
  highlightAlpha = 0.14,
  style,
}) {
  return (
    <View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        {
          backgroundColor: tintColor,
          borderRadius: cornerRadius,
          overflow: 'hidden',
        },
        style,
      ]}
    >
      {highlightAlpha > 0 ? (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: 0,
            left: Math.min(24, Math.max(8, Math.round(cornerRadius * 0.5))),
            right: Math.min(24, Math.max(8, Math.round(cornerRadius * 0.5))),
            height: 1,
            backgroundColor: `rgba(255,255,255,${Math.min(0.45, highlightAlpha).toFixed(2)})`,
          }}
        />
      ) : null}
    </View>
  );
});

// Smooth, calm, relaxed platform timing & spring tokens (fluid deceleration, 0 abrupt cuts)
export const HERO_SHIFT_EASE = Easing.bezier(0.22, 1.0, 0.36, 1.0);
export const HERO_SHIFT_DURATION = 260;

export const M3_EMPHASIZED_DECEL = HERO_SHIFT_EASE;
export const M3_EMPHASIZED_ACCEL = HERO_SHIFT_EASE;
export const M3_STANDARD = HERO_SHIFT_EASE;
export const M3_SPATIAL_SPRING = { damping: 26, stiffness: 235, mass: 0.92 };

export const COLOROS_EASE_OUT = HERO_SHIFT_EASE;
export const COLOROS_EASE_EXIT = Easing.bezier(0.32, 0.72, 0, 1);
export const SHEET_EXIT_EASE = Easing.bezier(0.32, 0.72, 0, 1);
export const COLOROS_EASE_IN_OUT = HERO_SHIFT_EASE;

export const BOUNCE_SPRING = { damping: 24, stiffness: 225, mass: 0.92 };
export const SNAPPY_SPRING = { damping: 26, stiffness: 245, mass: 0.90 };
export const SLIDE_SPRING = { damping: 26, stiffness: 235, mass: 0.92 };
export const TAB_SLIDE_SPRING = { damping: 26, stiffness: 230, mass: 0.92 };
export const PILL_SPRING = { damping: 26, stiffness: 230, mass: 0.92 };
export const SHEET_ENTER_SPRING = { damping: 30, stiffness: 240, mass: 0.96, overshootClamping: true };
export const POPUP_ENTER_SPRING = { damping: 26, stiffness: 235, mass: 0.94 };
export const MODAL_EXIT_DURATION = 235;

export const M3_FADE_IN = FadeIn.duration(250).easing(HERO_SHIFT_EASE);
export const M3_FADE_OUT = FadeOut.duration(210).easing(SHEET_EXIT_EASE);
export const M3_CONTENT_IN = FadeInRight.duration(250).easing(HERO_SHIFT_EASE);
export const M3_ITEM_IN = SlideInRight.duration(250).easing(HERO_SHIFT_EASE);
export const M3_ITEM_EXIT = FadeOut.duration(210).easing(SHEET_EXIT_EASE);
export const M3_LAYOUT = LinearTransition.duration(250).easing(HERO_SHIFT_EASE);
export const SOFT_LAYOUT = LinearTransition.duration(250).easing(HERO_SHIFT_EASE);
export const FADE_DOWN_ENTERING = FadeInRight.duration(250).easing(HERO_SHIFT_EASE);
export const SLIDE_RIGHT_ENTERING = SlideInRight.duration(250).easing(HERO_SHIFT_EASE);
export const ZOOM_BOUNCE_ENTERING = FadeIn.duration(250).easing(HERO_SHIFT_EASE);

export function triggerSmoothLayout() { }

export const TabTransitionContext = createContext(true);

export function useAfterTransition() {
  return true;
}

export function useAfterTabTransition() {
  return true;
}

export function PageLoadingWheel({ color = '#6C63FF', size = 'large', label = null, style }) {
  return (
    <View style={[{ alignItems: 'center', justifyContent: 'center', flex: 1, paddingVertical: 32, gap: 10 }, style]}>
      <ActivityIndicator size={size} color={color} />
      {label ? <Text style={[TYPE.meta, { color: '#94a3b8' }]}>{label}</Text> : null}
    </View>
  );
}

/**
 * Lightweight compatibility container; screens mount at 100% opacity so native OS navigator
 * handles the slide/fade cleanly without double-fade stalls.
 */
export function NativeMotionView({
  visible = true,
  onMotionExitEnd,
  onMotionEnterEnd,
  style,
  children,
  ...rest
}) {
  const onExitEndRef = useRef(onMotionExitEnd);
  onExitEndRef.current = onMotionExitEnd;
  const onEnterEndRef = useRef(onMotionEnterEnd);
  onEnterEndRef.current = onMotionEnterEnd;

  useEffect(() => {
    if (!visible) {
      onExitEndRef.current?.();
      return undefined;
    }
    onEnterEndRef.current?.();
    return undefined;
  }, [visible]);

  return (
    <View style={style} {...rest}>
      {children}
    </View>
  );
}

const STANDALONE_ANIM_CONFIG = { in: 105, out: 230, longPress: { out: 250 } };
const SCROLL_ACTIVE_OPACITY = 0.97;
const RELAXED_PRESS_IN_EASE = Easing.bezier(0.25, 0.85, 0.3, 1.0);
const RELAXED_RELEASE_EASE = Easing.bezier(0.22, 1.0, 0.36, 1.0);
const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/**
 * Hybrid tactile Pressable:
 * - Standalone controls (`!scrollFriendly`) use RNGH v3 native UI-thread `Touchable`
 *   with zero JS responder latency and crisp scale/opacity feedback.
 * - Scrollable list cards (`scrollFriendly`) use RN Pressable with a 75ms press-down delay
 *   so scrolling never flashes card highlights or allocates native animators on recycled cells.
 */
export function SpringPressable({
  children,
  onPress,
  onPressIn,
  onPressOut,
  onLongPress,
  disabled = false,
  scaleTo = 0.96,
  activeOpacity = null,
  scrollFriendly = false,
  hapticType = null,
  hapticIn = null,
  style,
  hitSlop,
  accessible = true,
  accessibilityRole,
  accessibilityLabel,
  accessibilityState,
  android_disableSound,
  android_ripple,
  touchSoundDisabled,
  unstable_pressDelay,
  delayLongPress = 300,
  pressRetentionOffset,
  cancelable,
  glowColor: _glowColor,
  ...rest
}) {
  const onPressRef = useRef(onPress);
  onPressRef.current = onPress;
  const onPressInRef = useRef(onPressIn);
  onPressInRef.current = onPressIn;
  const onPressOutRef = useRef(onPressOut);
  onPressOutRef.current = onPressOut;
  const onLongPressRef = useRef(onLongPress);
  onLongPressRef.current = onLongPress;
  const hapticTypeRef = useRef(hapticType);
  hapticTypeRef.current = hapticType;
  const hapticInRef = useRef(hapticIn);
  hapticInRef.current = hapticIn;
  const scrollFriendlyRef = useRef(scrollFriendly);
  scrollFriendlyRef.current = scrollFriendly;
  const reducedMotion = useReducedMotion();
  const baseScale = Math.min(1, Math.max(scrollFriendly ? 0.96 : 0.92, Number(scaleTo) || 0.97));
  const pressScale = reducedMotion ? 1 : baseScale;
  const resolvedScrollOpacity = disabled
    ? 1
    : (typeof activeOpacity === 'number' ? activeOpacity : SCROLL_ACTIVE_OPACITY);
  const pressSV = useSharedValue(0);
  const lastPressInAtRef = useRef(0);

  const handlePressIn = useCallback((e) => {
    lastPressInAtRef.current = Date.now();
    if (!disabled && !reducedMotion && scrollFriendlyRef.current) {
      cancelAnimation(pressSV);
      pressSV.value = withTiming(1, { duration: 120, easing: RELAXED_PRESS_IN_EASE });
    }
    const hIn = hapticInRef.current;
    if (!scrollFriendlyRef.current && hIn && typeof haptic[hIn] === 'function') {
      haptic[hIn]();
    }
    onPressInRef.current?.(e);
  }, [disabled, reducedMotion, pressSV]);

  const handlePressOut = useCallback((e) => {
    if (scrollFriendlyRef.current && !reducedMotion) {
      cancelAnimation(pressSV);
      pressSV.value = withTiming(0, { duration: 235, easing: RELAXED_RELEASE_EASE });
    }
    onPressOutRef.current?.(e);
  }, [reducedMotion, pressSV]);

  const handlePress = useCallback((e) => {
    if (scrollFriendlyRef.current && !reducedMotion) {
      const recentPressIn = Date.now() - lastPressInAtRef.current < 450;
      if (!recentPressIn && pressSV.value < 0.2) {
        cancelAnimation(pressSV);
        pressSV.value = withSequence(
          withTiming(1, { duration: 90, easing: RELAXED_PRESS_IN_EASE }),
          withTiming(0, { duration: 235, easing: RELAXED_RELEASE_EASE })
        );
      }
    }
    const hType = hapticTypeRef.current;
    const hIn = hapticInRef.current;
    if (hType && typeof haptic[hType] === 'function' && (scrollFriendlyRef.current || !hIn || hType !== hIn)) {
      haptic[hType]();
    }
    onPressRef.current?.(e);
  }, [reducedMotion, pressSV]);

  const handleLongPress = useCallback((e) => {
    const hType = hapticTypeRef.current;
    if (hType && typeof haptic[hType] === 'function') {
      haptic[hType]();
    } else if (!hType) {
      haptic.selection();
    }
    onLongPressRef.current?.(e);
  }, []);

  const scrollAnimStyle = useAnimatedStyle(() => {
    const p = pressSV.value;
    if (p <= 0.001) {
      return {
        transform: [{ scale: 1 }],
        opacity: 1,
      };
    }
    return {
      transform: [{ scale: interpolate(p, [0, 1], [1, pressScale]) }],
      opacity: resolvedScrollOpacity < 1 ? interpolate(p, [0, 1], [1, resolvedScrollOpacity]) : 1,
    };
  });

  const useCallbackFallback = typeof style === 'function' || typeof children === 'function';

  if (Platform.OS === 'web') {
    const resolvedWebOpacity = disabled
      ? 1
      : (typeof activeOpacity === 'number' ? activeOpacity : (scrollFriendly ? SCROLL_ACTIVE_OPACITY : 0.92));
    return (
      <Pressable
        disabled={disabled}
        onPress={onPress ? handlePress : undefined}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        onLongPress={onLongPress ? handleLongPress : undefined}
        hitSlop={hitSlop}
        delayLongPress={delayLongPress}
        pressRetentionOffset={pressRetentionOffset}
        cancelable={cancelable}
        accessible={accessible}
        accessibilityRole={accessibilityRole}
        accessibilityLabel={accessibilityLabel}
        accessibilityState={accessibilityState}
        style={(state) => {
          const base = typeof style === 'function' ? style(state) : style;
          const interactiveCursor = { cursor: disabled ? 'default' : 'pointer' };
          if (disabled) return [base, interactiveCursor];
          if (state.pressed) {
            return [
              base,
              interactiveCursor,
              !reducedMotion && pressScale < 1 ? { transform: [{ scale: pressScale }] } : null,
              resolvedWebOpacity < 1 ? { opacity: resolvedWebOpacity } : null,
            ];
          }
          if (state.hovered) {
            return [base, interactiveCursor, { opacity: 0.94 }];
          }
          return [base, interactiveCursor];
        }}
        {...rest}
      >
        {children}
      </Pressable>
    );
  }

  if (scrollFriendly && !useCallbackFallback) {
    return (
      <AnimatedPressable
        disabled={disabled}
        onPress={onPress ? handlePress : undefined}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        onLongPress={onLongPress ? handleLongPress : undefined}
        hitSlop={hitSlop}
        delayLongPress={delayLongPress}
        pressRetentionOffset={pressRetentionOffset}
        cancelable={cancelable}
        unstable_pressDelay={typeof unstable_pressDelay === 'number' ? unstable_pressDelay : 75}
        accessible={accessible}
        accessibilityRole={accessibilityRole}
        accessibilityLabel={accessibilityLabel}
        accessibilityState={accessibilityState}
        android_disableSound={Boolean(android_disableSound ?? touchSoundDisabled)}
        android_ripple={android_ripple ?? null}
        style={[style, !disabled && !reducedMotion ? scrollAnimStyle : null]}
        {...rest}
      >
        {children}
      </AnimatedPressable>
    );
  }

  if (scrollFriendly) {
    return (
      <Pressable
        disabled={disabled}
        onPress={onPress ? handlePress : undefined}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        onLongPress={onLongPress ? handleLongPress : undefined}
        hitSlop={hitSlop}
        delayLongPress={delayLongPress}
        pressRetentionOffset={pressRetentionOffset}
        cancelable={cancelable}
        unstable_pressDelay={typeof unstable_pressDelay === 'number' ? unstable_pressDelay : 75}
        accessible={accessible}
        accessibilityRole={accessibilityRole}
        accessibilityLabel={accessibilityLabel}
        accessibilityState={accessibilityState}
        android_disableSound={Boolean(android_disableSound ?? touchSoundDisabled)}
        android_ripple={android_ripple ?? null}
        style={(state) => {
          const base = typeof style === 'function' ? style(state) : style;
          if (disabled || !state.pressed) return base;
          return [
            base,
            pressScale < 1 ? { transform: [{ scale: pressScale }] } : null,
            resolvedScrollOpacity < 1 ? { opacity: resolvedScrollOpacity } : null,
          ];
        }}
        {...rest}
      >
        {children}
      </Pressable>
    );
  }

  if (useCallbackFallback) {
    const resolvedFallbackOpacity = disabled
      ? 1
      : (typeof activeOpacity === 'number' ? activeOpacity : 0.95);
    return (
      <Pressable
        disabled={disabled}
        onPress={onPress ? handlePress : undefined}
        onPressIn={onPressIn || hapticIn ? handlePressIn : undefined}
        onPressOut={onPressOut ? handlePressOut : undefined}
        onLongPress={onLongPress ? handleLongPress : undefined}
        hitSlop={hitSlop}
        delayLongPress={delayLongPress}
        pressRetentionOffset={pressRetentionOffset}
        cancelable={cancelable}
        unstable_pressDelay={typeof unstable_pressDelay === 'number' ? unstable_pressDelay : 0}
        accessible={accessible}
        accessibilityRole={accessibilityRole}
        accessibilityLabel={accessibilityLabel}
        accessibilityState={accessibilityState}
        android_disableSound={Boolean(android_disableSound ?? touchSoundDisabled)}
        android_ripple={android_ripple ?? null}
        style={(state) => {
          const base = typeof style === 'function' ? style(state) : style;
          if (disabled || !state.pressed) return base;
          return [
            base,
            pressScale < 1 ? { transform: [{ scale: pressScale }] } : null,
            resolvedFallbackOpacity < 1 ? { opacity: resolvedFallbackOpacity } : null,
          ];
        }}
        {...rest}
      >
        {children}
      </Pressable>
    );
  }

  let rawOpacity;
  if (style && !Array.isArray(style)) {
    rawOpacity = style.opacity;
  } else if (Array.isArray(style)) {
    for (let i = style.length - 1; i >= 0; i--) {
      const entry = style[i];
      if (entry && typeof entry === 'object' && entry.opacity !== undefined) {
        rawOpacity = entry.opacity;
        break;
      }
    }
  }
  const restingOpacity =
    typeof rawOpacity === 'number' && Number.isFinite(rawOpacity)
      ? Math.max(0, Math.min(1, rawOpacity))
      : 1;
  const targetActiveOpacity = disabled
    ? restingOpacity
    : restingOpacity * (typeof activeOpacity === 'number' ? activeOpacity : 0.95);

  return (
    <Touchable
      disabled={disabled}
      onPress={onPress ? handlePress : undefined}
      onPressIn={onPressIn || hapticIn ? handlePressIn : undefined}
      onPressOut={onPressOut ? handlePressOut : undefined}
      onLongPress={onLongPress ? handleLongPress : undefined}
      hitSlop={hitSlop}
      delayLongPress={delayLongPress}
      cancelOnLeave
      defaultScale={1}
      activeScale={disabled ? 1 : pressScale}
      defaultOpacity={restingOpacity}
      activeOpacity={targetActiveOpacity}
      animationDuration={STANDALONE_ANIM_CONFIG}
      accessible={accessible}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={accessibilityState}
      touchSoundDisabled={Boolean(android_disableSound ?? touchSoundDisabled)}
      style={style}
      {...rest}
    >
      {children}
    </Touchable>
  );
}

export function FadeInSection({ children, style }) {
  return <View style={style}>{children}</View>;
}

export function SlideEntranceView({ children, style }) {
  return <View style={style}>{children}</View>;
}

export function FadeImage({
  source,
  style,
  resizeMode = 'cover',
  blurRadius,
  priority = 'normal',
  transition = 0,
  recyclingKey,
  allowDownscaling = true,
  isDarkMode = true,
  placeholderColor,
  showPlaceholderIcon = true,
}) {
  const contentFit =
    resizeMode === 'stretch' ? 'fill' : resizeMode === 'center' ? 'none' : (resizeMode || 'cover');

  const safeUri = typeof source === 'string'
    ? source
    : (source && typeof source === 'object' ? source.uri : null);
  const safeSource =
    typeof source === 'string'
      ? (source ? { uri: source } : undefined)
      : (source && typeof source === 'object' && 'uri' in source && !safeUri ? undefined : source);

  const [failedUri, setFailedUri] = useState(null);
  const loadFailed = Boolean(safeUri && failedUri === safeUri);

  const bgFallback =
    placeholderColor || (isDarkMode ? COLORS.imagePlaceholder : LIGHT_COLORS.imagePlaceholder);

  if (!safeSource || loadFailed) {
    return (
      <View
        style={[
          style,
          {
            backgroundColor: bgFallback,
            alignItems: 'center',
            justifyContent: 'center',
          },
        ]}
      >
        {showPlaceholderIcon ? (
          <Film
            size={20}
            color={isDarkMode ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.20)'}
          />
        ) : null}
      </View>
    );
  }

  return (
    <ExpoImage
      source={safeSource}
      style={[{ backgroundColor: bgFallback }, style]}
      contentFit={contentFit}
      transition={transition}
      cachePolicy="memory-disk"
      recyclingKey={recyclingKey}
      allowDownscaling={allowDownscaling}
      blurRadius={blurRadius}
      priority={priority}
      onError={() => {
        if (safeUri) setFailedUri(safeUri);
      }}
    />
  );
}

export function FluidSkeletonBox({
  width = '100%',
  height = 16,
  borderRadius = 10,
  isDarkMode = true,
  style,
}) {
  if (!HAS_SHIMMER_VIEW) {
    const webShimmerStyle = Platform.OS === 'web'
      ? {
        backgroundImage: isDarkMode
          ? 'linear-gradient(90deg, rgba(255,255,255,0.06) 25%, rgba(255,255,255,0.14) 50%, rgba(255,255,255,0.06) 75%)'
          : 'linear-gradient(90deg, rgba(15,23,42,0.06) 25%, rgba(15,23,42,0.12) 50%, rgba(15,23,42,0.06) 75%)',
        backgroundSize: '200% 100%',
        animationName: 'aniplayShimmer',
        animationDuration: '1.25s',
        animationTimingFunction: 'linear',
        animationIterationCount: 'infinite',
      }
      : null;
    return (
      <View
        style={[
          {
            width,
            height,
            borderRadius,
            backgroundColor: isDarkMode ? 'rgba(255,255,255,0.085)' : 'rgba(15,23,42,0.085)',
            overflow: 'hidden',
          },
          webShimmerStyle,
          style,
        ]}
      />
    );
  }

  return (
    <RawAniPlayShimmerView
      shimmerDark={Boolean(isDarkMode)}
      shimmerRadius={borderRadius}
      style={[
        {
          width,
          height,
          borderRadius,
          backgroundColor: 'transparent',
          overflow: 'hidden',
        },
        style,
      ]}
    />
  );
}

export function FluidStage({ children, style }) {
  return <View style={style}>{children}</View>;
}

export function FloatingCircleButton({
  children,
  onPress,
  isDarkMode = true,
  size = 40,
  active = false,
  scrollFriendly = false,
  accentColor = '#6C63FF',
  hitSlop = { top: 12, bottom: 12, left: 12, right: 12 },
  hapticIn = null,
  accessibilityLabel,
  accessibilityRole = 'button',
  style,
}) {
  const theme = getThemePalette(isDarkMode, accentColor);
  const bg = active ? theme.accent : theme.circleBtnBg;
  const borderColor = active
    ? shiftHexColor(theme.accent, 0.24)
    : (isDarkMode ? 'rgba(255, 255, 255, 0.16)' : 'rgba(15, 23, 42, 0.10)');

  return (
    <SpringPressable
      onPress={onPress}
      hitSlop={hitSlop}
      scrollFriendly={scrollFriendly}
      scaleTo={0.945}
      activeOpacity={0.95}
      hapticIn={hapticIn}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: bg,
          borderWidth: 1,
          borderColor,
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        },
        style,
      ]}
    >
      {children}
    </SpringPressable>
  );
}

export function SlidingSegmentedPill({
  options = [],
  activeKey,
  selectedIndex,
  onSelect,
  accentColor = '#6C63FF',
  theme,
  isDarkMode,
  style,
}) {
  const reducedMotion = useReducedMotion();
  const [trackWidth, setTrackWidth] = useState(0);
  const usesIndexMode = activeKey === undefined && typeof selectedIndex === 'number';
  const normalizedOptions = useMemo(
    () =>
      options.map((o, idx) => ({
        ...o,
        _resolvedKey: o?.key !== undefined ? o.key : idx,
        _idx: idx,
      })),
    [options]
  );
  const effectiveKey = usesIndexMode ? selectedIndex : activeKey;
  const activeIdx = useMemo(() => {
    if (usesIndexMode) {
      return Math.max(0, Math.min(normalizedOptions.length - 1, selectedIndex));
    }
    const found = normalizedOptions.findIndex(o => o._resolvedKey === effectiveKey);
    return Math.max(0, found);
  }, [usesIndexMode, selectedIndex, normalizedOptions, effectiveKey]);

  const count = Math.max(1, normalizedOptions.length);
  const innerW = Math.max(0, trackWidth - 8);
  const segW = innerW / count;
  const targetX = segW > 0 ? activeIdx * segW : 0;
  const slideX = useSharedValue(targetX);
  const isScrubbingSV = useSharedValue(false);
  const scrubScale = useSharedValue(1);
  const scrubIdxSV = useSharedValue(activeIdx);
  const hasInitRef = useRef(false);

  useEffect(() => {
    scrubIdxSV.value = activeIdx;
    if (segW <= 0 || isScrubbingSV.value) return;
    if (reducedMotion || !hasInitRef.current) {
      hasInitRef.current = true;
      cancelAnimation(slideX);
      slideX.value = targetX;
    } else {
      cancelAnimation(slideX);
      slideX.value = withSpring(targetX, TAB_SLIDE_SPRING);
    }
  }, [activeIdx, targetX, segW, reducedMotion, slideX, scrubIdxSV, isScrubbingSV]);

  const segMetricsSV = useSharedValue({ segW, innerW, activeIdx });
  useEffect(() => {
    segMetricsSV.value = { segW, innerW, activeIdx };
  }, [segW, innerW, activeIdx, segMetricsSV]);

  const handleScrubCommitRef = useRef(null);
  handleScrubCommitRef.current = (idx) => {
    const target = normalizedOptions[idx];
    if (target && target._resolvedKey !== effectiveKey) {
      onSelect?.(usesIndexMode && target.key === undefined ? target._idx : target._resolvedKey);
    }
  };
  const commitFromWorklet = useCallback((idx) => {
    handleScrubCommitRef.current?.(idx);
  }, []);

  const hasSegW = segW > 0;

  const scrubGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!reducedMotion && hasSegW && count > 1)
        .activeOffsetX([-8, 8])
        .failOffsetY([-14, 14])
        .minDistance(8)
        .onStart((e) => {
          'worklet';
          const m = segMetricsSV.value;
          if (m.segW <= 0) return;
          isScrubbingSV.value = true;
          cancelAnimation(slideX);
          scrubScale.value = withTiming(1.03, { duration: 145, easing: HERO_SHIFT_EASE });
          const maxOffset = Math.max(0, m.innerW - m.segW);
          const clamped = Math.max(0, Math.min(maxOffset, e.x - 4 - m.segW * 0.5));
          slideX.value = withTiming(clamped, { duration: 36 });
          hapticWorklet.soft();
        })
        .onUpdate((e) => {
          'worklet';
          const m = segMetricsSV.value;
          if (m.segW <= 0) return;
          const maxOffset = Math.max(0, m.innerW - m.segW);
          const clamped = Math.max(0, Math.min(maxOffset, e.x - 4 - m.segW * 0.5));
          slideX.value = clamped;
          const idx = Math.max(0, Math.min(count - 1, Math.floor((e.x - 4) / m.segW)));
          if (idx !== scrubIdxSV.value) {
            scrubIdxSV.value = idx;
            hapticWorklet.selection();
          }
        })
        .onEnd((e) => {
          'worklet';
          const m = segMetricsSV.value;
          isScrubbingSV.value = false;
          scrubScale.value = withSpring(1, TAB_SLIDE_SPRING);
          if (m.segW <= 0) return;
          const finalIdx = Math.max(0, Math.min(count - 1, Math.floor((e.x - 4) / m.segW)));
          slideX.value = withSpring(finalIdx * m.segW, TAB_SLIDE_SPRING);
          scheduleOnRN(commitFromWorklet, finalIdx);
        })
        .onFinalize((_, success) => {
          'worklet';
          const m = segMetricsSV.value;
          const wasScrub = isScrubbingSV.value;
          isScrubbingSV.value = false;
          scrubScale.value = withSpring(1, TAB_SLIDE_SPRING);
          if (wasScrub && !success && m.segW > 0) {
            slideX.value = withSpring(m.activeIdx * m.segW, TAB_SLIDE_SPRING);
          }
        }),
    [reducedMotion, hasSegW, count, segMetricsSV, slideX, scrubScale, isScrubbingSV, scrubIdxSV, commitFromWorklet]
  );

  const animSlideStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: slideX.value },
      { scale: scrubScale.value },
    ],
  }));

  const isDark = typeof isDarkMode === 'boolean' ? isDarkMode : theme?.bgDeep !== '#F3F4F8';
  const palette = theme?.wellBg ? theme : getThemePalette(isDark, accentColor);
  const activeTextColor = getLuminance(palette.accent) > 0.62 ? '#0B0D14' : '#FFFFFF';

  return (
    <GestureDetector gesture={scrubGesture}>
      <View
        onLayout={(e) => {
          const w = e.nativeEvent.layout.width;
          if (w > 0 && Math.abs(w - trackWidth) > 1) {
            setTrackWidth(w);
          }
        }}
        style={[
          segStyles.track,
          {
            backgroundColor: palette.wellBg,
            borderColor: palette.wellBorder,
          },
          style,
        ]}
      >
        {segW > 0 ? (
          <Animated.View
            pointerEvents="none"
            style={[
              segStyles.indicator,
              {
                width: segW,
                backgroundColor: palette.accent,
                borderColor: shiftHexColor(palette.accent, 0.28),
              },
              animSlideStyle,
            ]}
          />
        ) : null}

        {normalizedOptions.map(opt => {
          const active = opt._resolvedKey === effectiveKey;
          return (
            <SpringPressable
              key={String(opt._resolvedKey)}
              scaleTo={0.96}
              hapticIn={active ? null : 'selection'}
              onPress={() => {
                if (opt._resolvedKey !== effectiveKey) {
                  onSelect?.(usesIndexMode && opt.key === undefined ? opt._idx : opt._resolvedKey);
                }
              }}
              style={segStyles.item}
            >
              <Text
                numberOfLines={1}
                ellipsizeMode="tail"
                style={{
                  ...TYPE.label,
                  color: active ? activeTextColor : palette.textSecondary,
                  fontFamily: active ? FONTS.sansBold : FONTS.sansSemi,
                }}
              >
                {opt.label}
              </Text>
            </SpringPressable>
          );
        })}
      </View>
    </GestureDetector>
  );
}

const segStyles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    borderRadius: 14,
    padding: 4,
    borderWidth: 1,
    position: 'relative',
  },
  indicator: {
    position: 'absolute',
    top: 4,
    bottom: 4,
    left: 4,
    borderRadius: 10,
    borderWidth: 1,
  },
  item: {
    flex: 1,
    paddingVertical: 8.5,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
});

const FastModalContext = createContext(null);
let activeFastModalCloser = null;

export function closeTopFastModal() {
  if (typeof activeFastModalCloser === 'function') {
    return Boolean(activeFastModalCloser());
  }
  return false;
}

export function FastModalProvider({ children }) {
  const openModalsRef = useRef(new Map());

  const closeTopModal = useCallback(() => {
    const list = Array.from(openModalsRef.current.values());
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const onCloseRef = list[i];
      if (typeof onCloseRef?.current === 'function') {
        onCloseRef.current();
        return true;
      }
    }
    return false;
  }, []);

  const api = useMemo(
    () => ({
      registerOpen(id, onCloseRef) {
        openModalsRef.current.delete(id);
        openModalsRef.current.set(id, onCloseRef);
      },
      unregisterOpen(id) {
        openModalsRef.current.delete(id);
      },
      closeTopModal,
    }),
    [closeTopModal]
  );

  useEffect(() => {
    activeFastModalCloser = closeTopModal;
    const sub = typeof BackHandler?.addEventListener === 'function'
      ? BackHandler.addEventListener('hardwareBackPress', closeTopModal)
      : null;
    const onWebKey = (e) => {
      if (e.key === 'Escape') {
        if (closeTopModal()) {
          e.preventDefault();
          e.stopPropagation();
        }
      }
    };
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.addEventListener('keydown', onWebKey, true);
    }
    return () => {
      if (activeFastModalCloser === closeTopModal) {
        activeFastModalCloser = null;
      }
      sub?.remove?.();
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.removeEventListener('keydown', onWebKey, true);
      }
    };
  }, [closeTopModal]);

  return (
    <FastModalContext.Provider value={api}>
      {children}
    </FastModalContext.Provider>
  );
}

export const POPUP_PORTAL_HOST = 'aniplay_popup_host';

export function FastModalViewport() {
  return (
    <View
      collapsable={false}
      pointerEvents="box-none"
      style={fastModalStyles.viewportHost}
    >
      <PortalHost name={POPUP_PORTAL_HOST} />
    </View>
  );
}

export const FrostedModalSurface = React.memo(function FrostedModalSurface({
  variant = 'sheet',
  isDarkMode = true,
  accentColor = COLORS.accent,
  borderRadius,
  style,
  innerStyle,
  children,
}) {
  const isSheet = variant === 'sheet';
  const radius = borderRadius ?? (isSheet ? 28 : 24);
  const bg = isDarkMode ? 'rgba(17, 19, 32, 0.96)' : 'rgba(252, 253, 255, 0.98)';
  const borderColor = isDarkMode
    ? hexToRgba(accentColor || COLORS.accent, 0.20)
    : 'rgba(15, 23, 42, 0.10)';

  const radiusStyle = isSheet
    ? {
      borderTopLeftRadius: radius,
      borderTopRightRadius: radius,
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
      borderWidth: 1,
      borderBottomWidth: 0,
    }
    : {
      borderRadius: radius,
      borderWidth: 1,
    };

  return (
    <View
      style={[
        {
          overflow: 'hidden',
          backgroundColor: bg,
          borderColor,
        },
        radiusStyle,
        style,
        innerStyle,
      ]}
    >
      {children}
    </View>
  );
});

/**
 * Clean native Reanimated GPU Modal sheet/popup without custom Kotlin timing hacks or bridge delays.
 */
export function FastAnimatedModal({
  visible = false,
  onRequestClose,
  variant = 'sheet',
  inline = false,
  backdropColor = 'rgba(0,0,0,0.42)',
  closeOnBackdrop = true,
  statusBarTranslucent = true,
  wrapStyle,
  contentStyle,
  children,
}) {
  const reducedMotion = useReducedMotion();
  const { height: winH } = useWindowDimensions();
  const modalCtx = useContext(FastModalContext);
  const modalId = useId();
  const isOpen = Boolean(visible);

  const [mounted, setMounted] = useState(isOpen);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const onRequestCloseRef = useRef(onRequestClose);
  onRequestCloseRef.current = onRequestClose;

  const progress = useSharedValue(isOpen ? 1 : 0);
  const sheetOffset = Math.min(340, Math.max(180, Math.round(winH * 0.36)));
  const closeSafetyTimerRef = useRef(null);

  const finishClose = useCallback(() => {
    if (closeSafetyTimerRef.current) {
      clearTimeout(closeSafetyTimerRef.current);
      closeSafetyTimerRef.current = null;
    }
    if (!isOpenRef.current) {
      setMounted(false);
    }
  }, []);

  useEffect(() => {
    if (closeSafetyTimerRef.current) {
      clearTimeout(closeSafetyTimerRef.current);
      closeSafetyTimerRef.current = null;
    }
    if (isOpen) {
      if (!mounted) {
        setMounted(true);
        return undefined;
      }
      cancelAnimation(progress);
      if (reducedMotion) {
        progress.value = 1;
      } else if (variant === 'sheet') {
        progress.value = withSpring(1, SHEET_ENTER_SPRING);
      } else {
        progress.value = withSpring(1, POPUP_ENTER_SPRING);
      }
      return undefined;
    }

    if (!mounted) return undefined;
    cancelAnimation(progress);
    if (reducedMotion) {
      progress.value = 0;
      setMounted(false);
      return undefined;
    }
    progress.value = withTiming(
      0,
      { duration: MODAL_EXIT_DURATION, easing: SHEET_EXIT_EASE },
      (done) => {
        'worklet';
        if (done) {
          scheduleOnRN(finishClose);
        }
      }
    );
    // Guarantee unmount even if an exit animation is interrupted during rapid modal switches or video frame churn
    closeSafetyTimerRef.current = setTimeout(() => {
      closeSafetyTimerRef.current = null;
      if (!isOpenRef.current) setMounted(false);
    }, MODAL_EXIT_DURATION + 90);
    return () => {
      if (closeSafetyTimerRef.current) {
        clearTimeout(closeSafetyTimerRef.current);
        closeSafetyTimerRef.current = null;
      }
    };
  }, [isOpen, mounted, reducedMotion, variant, progress, finishClose]);

  useEffect(() => {
    if (!modalCtx) return undefined;
    if (isOpen) {
      modalCtx.registerOpen(modalId, onRequestCloseRef);
      return () => {
        modalCtx.unregisterOpen(modalId);
      };
    }
    modalCtx.unregisterOpen(modalId);
    return undefined;
  }, [isOpen, modalCtx, modalId]);

  const backdropStyle = useAnimatedStyle(() => {
    const p = progress.value;
    return {
      opacity: p < 0 ? 0 : p > 1 ? 1 : p,
    };
  });

  const cardAnimStyle = useAnimatedStyle(() => {
    const p = progress.value;
    const alpha = p < 0 ? 0 : p > 1 ? 1 : p;
    if (variant === 'sheet') {
      const sheetAlpha = alpha >= 0.25 ? 1 : alpha * 4;
      return {
        opacity: sheetAlpha,
        transform: [{ translateY: (1 - p) * sheetOffset }],
      };
    }
    if (variant === 'popup') {
      return {
        opacity: alpha,
        transform: [
          { scale: 0.955 + 0.045 * p },
          { translateY: (1 - p) * 8 },
        ],
      };
    }
    return { opacity: alpha };
  });

  const handleBackdropPress = useCallback(() => {
    if (closeOnBackdrop && isOpenRef.current) {
      onRequestCloseRef.current?.();
    }
  }, [closeOnBackdrop]);

  if (!mounted) {
    return null;
  }

  const wrapModeStyle =
    variant === 'popup'
      ? fastModalStyles.popupWrap
      : variant === 'screen'
        ? fastModalStyles.screenWrap
        : fastModalStyles.sheetWrap;

  const modalBody = (
    <View
      collapsable={false}
      style={[wrapModeStyle, inline && variant === 'popup' && fastModalStyles.inlinePopupPad, wrapStyle]}
      pointerEvents={isOpen ? 'box-none' : 'none'}
    >
      {variant !== 'screen' ? (
        <Animated.View
          pointerEvents={isOpen ? 'auto' : 'none'}
          style={[StyleSheet.absoluteFill, { zIndex: 1 }, backdropStyle]}
        >
          <Pressable
            onPress={handleBackdropPress}
            disabled={!isOpen || !closeOnBackdrop}
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: backdropColor },
              Platform.OS === 'web' && closeOnBackdrop && isOpen ? { cursor: 'default' } : null,
            ]}
          />
        </Animated.View>
      ) : null}

      <Animated.View
        pointerEvents={isOpen ? 'box-none' : 'none'}
        style={[
          { zIndex: 2 },
          variant === 'screen' && fastModalStyles.screenCard,
          variant === 'popup' && fastModalStyles.popupCardWrap,
          variant === 'sheet' && fastModalStyles.sheetCardWrap,
          cardAnimStyle,
          contentStyle,
        ]}
      >
        {children}
      </Animated.View>
    </View>
  );

  if (inline) {
    return (
      <View
        collapsable={false}
        pointerEvents={isOpen ? 'box-none' : 'none'}
        style={fastModalStyles.inlineOverlayRoot}
      >
        {modalBody}
      </View>
    );
  }

  return (
    <Portal hostName={POPUP_PORTAL_HOST}>
      <View
        collapsable={false}
        pointerEvents={isOpen ? 'box-none' : 'none'}
        style={fastModalStyles.portalOverlayRoot}
      >
        {modalBody}
      </View>
    </Portal>
  );
}

const SHEET_DRAG_HANDLE = () => (
  <View pointerEvents="none" style={fastModalStyles.dragHandleWrap}>
    <View style={fastModalStyles.dragHandlePill} />
  </View>
);

function NativeBottomSheetModal({
  visible = false,
  onRequestClose,
  scrollable = false,
  closeOnBackdrop = true,
  wrapStyle,
  contentStyle,
  children,
}) {
  const { height: winH } = useWindowDimensions();
  const modalCtx = useContext(FastModalContext);
  const modalId = useId();
  const sheetRef = useRef(null);
  const isOpen = Boolean(visible);
  const [sheetMounted, setSheetMounted] = useState(isOpen);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const wasOpenRef = useRef(false);
  const onRequestCloseRef = useRef(onRequestClose);
  onRequestCloseRef.current = onRequestClose;

  const sheetAnimConfigs = useMemo(
    () => ({ damping: 30, stiffness: 240, mass: 0.96, overshootClamping: true }),
    []
  );

  useEffect(() => {
    if (isOpen && !sheetMounted) {
      setSheetMounted(true);
    }
  }, [isOpen, sheetMounted]);

  useEffect(() => {
    if (!sheetMounted) return undefined;
    if (isOpen && !wasOpenRef.current) {
      wasOpenRef.current = true;
      sheetRef.current?.present();
      return undefined;
    } else if (!isOpen) {
      wasOpenRef.current = false;
      sheetRef.current?.dismiss();
      const safetyTimer = setTimeout(() => {
        if (!isOpenRef.current) setSheetMounted(false);
      }, 460);
      return () => clearTimeout(safetyTimer);
    }
    return undefined;
  }, [isOpen, sheetMounted]);

  useEffect(() => {
    if (!modalCtx) return undefined;
    if (isOpen) {
      modalCtx.registerOpen(modalId, onRequestCloseRef);
      return () => {
        modalCtx.unregisterOpen(modalId);
      };
    }
    modalCtx.unregisterOpen(modalId);
    return undefined;
  }, [isOpen, modalCtx, modalId]);

  const handleDismiss = useCallback(() => {
    wasOpenRef.current = false;
    setSheetMounted(false);
    if (isOpenRef.current) {
      onRequestCloseRef.current?.();
    }
  }, []);

  const renderBackdrop = useCallback(
    (backdropProps) => (
      <BottomSheetBackdrop
        {...backdropProps}
        appearsOnIndex={0}
        disappearsOnIndex={-1}
        opacity={0.44}
        pressBehavior={closeOnBackdrop ? 'close' : 'none'}
      />
    ),
    [closeOnBackdrop]
  );

  if (!sheetMounted) {
    return null;
  }

  return (
    <BottomSheetModal
      ref={sheetRef}
      enableDynamicSizing
      maxDynamicContentSize={Math.round(winH * 0.88)}
      animationConfigs={sheetAnimConfigs}
      enablePanDownToClose
      enableHandlePanningGesture
      enableContentPanningGesture={!scrollable}
      keyboardBehavior="interactive"
      keyboardBlurBehavior="restore"
      android_keyboardInputMode="adjustResize"
      onDismiss={handleDismiss}
      backdropComponent={renderBackdrop}
      handleComponent={SHEET_DRAG_HANDLE}
      backgroundStyle={fastModalStyles.sheetClearBg}
      style={wrapStyle}
    >
      <BottomSheetView style={[fastModalStyles.sheetCardWrap, contentStyle]}>
        {children}
      </BottomSheetView>
    </BottomSheetModal>
  );
}

export function FastSheetModal(props) {
  if (props?.inline) {
    return (
      <FastAnimatedModal
        variant="sheet"
        inline
        visible={props.visible}
        onRequestClose={props.onRequestClose}
        closeOnBackdrop={props.closeOnBackdrop}
        wrapStyle={props.wrapStyle}
        contentStyle={props.contentStyle}
      >
        {props.children}
      </FastAnimatedModal>
    );
  }
  return <NativeBottomSheetModal {...props} />;
}

export function FastPopupModal(props) {
  return <FastAnimatedModal variant="popup" {...props} />;
}

const fastModalStyles = StyleSheet.create({
  viewportHost: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 5000,
    elevation: 5000,
  },
  portalOverlayRoot: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 5000,
    elevation: 5000,
  },
  sheetClearBg: {
    backgroundColor: 'transparent',
  },
  dragHandleWrap: {
    height: 22,
    marginBottom: -22,
    zIndex: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dragHandlePill: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(148, 163, 184, 0.36)',
  },
  inlineOverlayRoot: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 400,
    elevation: 400,
  },
  inlinePopupPad: {
    paddingHorizontal: 14,
  },
  sheetWrap: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheetCardWrap: {
    width: '100%',
  },
  popupWrap: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  popupCardWrap: {
    width: '100%',
    maxWidth: 420,
    alignItems: 'center',
  },
  screenWrap: {
    flex: 1,
  },
  screenCard: {
    flex: 1,
  },
  surfaceSpecular: {
    position: 'absolute',
    top: 0,
    left: 20,
    right: 20,
    height: 1,
    zIndex: 5,
  },
});
