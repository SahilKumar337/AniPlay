import React, { useEffect, useMemo, useRef } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Touchable } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { haptic } from '../utils/haptics.js';
import {
  getLuminance,
  getThemePalette,
  hexToRgba,
  RADIUS,
  shiftHexColor,
  TYPE,
} from '../constants/theme';

const TACTILE_EASE = Easing.bezier(0.25, 0.85, 0.3, 1.0);
const RELAXED_RELEASE_EASE = Easing.bezier(0.22, 1.0, 0.36, 1.0);
const PRESS_IN_MS = 110;
const RELEASE_OUT_MS = 235;

function fireHaptic(type) {
  if (!type || type === 'none') return;
  try {
    if (typeof haptic[type] === 'function') haptic[type]();
    else haptic.light?.();
  } catch {}
}

/**
 * Horizontal center-weighted specular gleam that fades cleanly to 0% alpha before
 * curved corners so rounded pills and cards never show sharp white corner ticks.
 */
function EdgeGleam({ color = 'rgba(255,255,255,0.28)', inset = 14, style }) {
  return (
    <LinearGradient
      colors={['rgba(255,255,255,0)', color, 'rgba(255,255,255,0)']}
      start={{ x: 0, y: 0.5 }}
      end={{ x: 1, y: 0.5 }}
      pointerEvents="none"
      style={[
        styles.topSpecularLine,
        { left: inset, right: inset },
        style,
      ]}
    />
  );
}

/**
 * GradientFrame — reusable 1px reflective gradient border container with optional
 * top inner specular highlight and molded vertical glass/ceramic surface fill.
 */
export function GradientFrame({
  children,
  isDarkMode = true,
  accentColor = '#6C63FF',
  borderRadius = RADIUS.lg,
  borderWidth = 1,
  rimColors = null,
  fillColors = null,
  specular = true,
  accentRim = false,
  style,
  innerStyle,
}) {
  const theme = getThemePalette(isDarkMode, accentColor);
  const resolvedRim = rimColors || (
    accentRim
      ? [theme.rimAccentTop, theme.rimMid, theme.rimAccentBottom]
      : [theme.rimTop, theme.rimMid, theme.rimBottom]
  );
  const innerRadius = Math.max(0, borderRadius - borderWidth);

  return (
    <LinearGradient
      colors={resolvedRim}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[
        {
          borderRadius,
          padding: borderWidth,
          overflow: 'hidden',
        },
        style,
      ]}
    >
      <View
        style={[
          styles.frameInner,
          {
            borderRadius: innerRadius,
            backgroundColor: theme.bgCard,
          },
          innerStyle,
        ]}
      >
        {fillColors ? (
          <LinearGradient
            colors={fillColors}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
        ) : null}
        {specular ? (
          <EdgeGleam
            color={theme.specularLine}
            inset={Math.min(24, Math.max(10, Math.round(innerRadius * 0.65)))}
          />
        ) : null}
        {children}
      </View>
    </LinearGradient>
  );
}

const BTN_SIZES = {
  xs: { minHeight: 32, paddingHorizontal: 12, gap: 6, radius: RADIUS.pill, fontSize: 11.5, hitSlop: 8 },
  sm: { minHeight: 38, paddingHorizontal: 14, gap: 7, radius: RADIUS.sm, fontSize: 12.5, hitSlop: 6 },
  md: { minHeight: 46, paddingHorizontal: 18, gap: 8, radius: RADIUS.md, fontSize: 14, hitSlop: 4 },
  lg: { minHeight: 52, paddingHorizontal: 22, gap: 9, radius: RADIUS.lg, fontSize: 15, hitSlop: 2 },
};

/**
 * PremiumButton — molded skeuomorphic + glass CTA button with a 1px reflective gradient
 * rim, vertical top-bright surface fill, inner specular highlight edge, and smooth GPU
 * press depth transition (`115ms` settle / `190ms` release, `HERO_SHIFT_EASE`).
 */
export function PremiumButton({
  title,
  children,
  leftIcon = null,
  rightIcon = null,
  variant = 'primary', // 'primary' | 'secondary' | 'glass' | 'subtle' | 'danger' | 'ghost'
  size = 'md', // 'xs' | 'sm' | 'md' | 'lg'
  pill = false,
  accentColor = '#6C63FF',
  isDarkMode = true,
  loading = false,
  disabled = false,
  fullWidth = false,
  scrollFriendly = false,
  hapticType = 'light',
  onPress,
  onLongPress,
  accessible = true,
  accessibilityLabel,
  hitSlop: hitSlopProp,
  style,
  innerStyle,
  textStyle,
  testID,
}) {
  const reducedMotion = useReducedMotion();
  const pressProg = useSharedValue(0);
  const lastPressInAtRef = useRef(0);
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);
  const spec = BTN_SIZES[size] || BTN_SIZES.md;
  const radius = pill ? RADIUS.pill : spec.radius;
  const innerRadius = variant === 'ghost' ? radius : Math.max(0, radius - 1);
  const effectiveDisabled = Boolean(disabled || loading);

  const tokens = useMemo(() => {
    const accent = theme.accent;
    if (variant === 'primary') {
      const topHi = shiftHexColor(accent, 0.11);
      const mid = accent;
      const botDeep = shiftHexColor(accent, -0.15);
      return {
        rim: [shiftHexColor(accent, 0.28), hexToRgba(accent, 0.78), shiftHexColor(accent, -0.26)],
        fill: [topHi, mid, botDeep],
        text: theme.onAccent,
        specular: 'rgba(255, 255, 255, 0.30)',
        bevelBottom: 'rgba(0, 0, 0, 0.20)',
        pressWash: 'rgba(255, 255, 255, 0.16)',
        shadowColor: accent,
        shadowOpacity: isDarkMode ? 0.36 : 0.24,
        elevation: 4,
      };
    }
    if (variant === 'danger') {
      return {
        rim: ['rgba(254, 202, 202, 0.42)', 'rgba(239, 68, 68, 0.52)', 'rgba(153, 27, 27, 0.32)'],
        fill: ['#f87171', '#ef4444', '#dc2626'],
        text: '#FFFFFF',
        specular: 'rgba(255, 255, 255, 0.28)',
        bevelBottom: 'rgba(0, 0, 0, 0.22)',
        pressWash: 'rgba(255, 255, 255, 0.16)',
        shadowColor: '#ef4444',
        shadowOpacity: 0.28,
        elevation: 4,
      };
    }
    if (variant === 'subtle') {
      const tintText = isDarkMode ? shiftHexColor(accent, 0.42) : shiftHexColor(accent, -0.24);
      return {
        rim: [hexToRgba(accent, 0.36), hexToRgba(accent, 0.18), hexToRgba(accent, 0.08)],
        fill: isDarkMode
          ? [hexToRgba(accent, 0.18), hexToRgba(accent, 0.10)]
          : [hexToRgba(accent, 0.13), hexToRgba(accent, 0.07)],
        text: tintText,
        specular: isDarkMode ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.85)',
        bevelBottom: isDarkMode ? 'rgba(0, 0, 0, 0.14)' : 'rgba(15, 23, 42, 0.05)',
        pressWash: isDarkMode ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 23, 42, 0.06)',
        shadowColor: '#000',
        shadowOpacity: isDarkMode ? 0.16 : 0.06,
        elevation: 1,
      };
    }
    if (variant === 'glass') {
      return {
        rim: ['rgba(255, 255, 255, 0.22)', 'rgba(255, 255, 255, 0.10)', 'rgba(255, 255, 255, 0.05)'],
        fill: ['rgba(22, 24, 38, 0.84)', 'rgba(11, 12, 22, 0.92)'],
        text: '#FFFFFF',
        specular: 'rgba(255, 255, 255, 0.24)',
        bevelBottom: 'rgba(0, 0, 0, 0.28)',
        pressWash: 'rgba(255, 255, 255, 0.14)',
        shadowColor: '#000',
        shadowOpacity: 0.30,
        elevation: 3,
      };
    }
    if (variant === 'ghost') {
      return {
        rim: null,
        fill: null,
        text: theme.textPrimary,
        specular: null,
        bevelBottom: null,
        pressWash: isDarkMode ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.06)',
        shadowColor: '#000',
        shadowOpacity: 0,
        elevation: 0,
      };
    }
    return {
      rim: [
        isDarkMode ? 'rgba(255,255,255,0.18)' : theme.rimTop,
        theme.rimMid,
        theme.rimBottom,
      ],
      fill: [theme.glassTop, theme.glassBottom],
      text: theme.textPrimary,
      specular: isDarkMode ? 'rgba(255,255,255,0.18)' : theme.specularLine,
      bevelBottom: isDarkMode ? 'rgba(0, 0, 0, 0.28)' : 'rgba(15, 23, 42, 0.07)',
      pressWash: isDarkMode ? 'rgba(255, 255, 255, 0.11)' : 'rgba(15, 23, 42, 0.07)',
      shadowColor: '#000',
      shadowOpacity: isDarkMode ? 0.24 : 0.08,
      elevation: 2,
    };
  }, [variant, theme, isDarkMode]);

  const animWrapStyle = useAnimatedStyle(() => {
    if (reducedMotion) return {};
    const p = pressProg.value;
    return {
      transform: [
        { scale: interpolate(p, [0, 1], [1, 0.972]) },
      ],
    };
  });

  const resolvedHitSlop = hitSlopProp ?? {
    top: spec.hitSlop,
    bottom: spec.hitSlop,
    left: spec.hitSlop,
    right: spec.hitSlop,
  };

  const isDanger = variant === 'danger';

  const handlePressIn = () => {
    if (effectiveDisabled) return;
    lastPressInAtRef.current = Date.now();
    if (!reducedMotion) {
      pressProg.value = withTiming(1, { duration: PRESS_IN_MS, easing: TACTILE_EASE });
    }
  };

  const handlePressOut = () => {
    if (!reducedMotion) {
      pressProg.value = withTiming(0, { duration: RELEASE_OUT_MS, easing: RELAXED_RELEASE_EASE });
    }
  };

  const handlePress = (e) => {
    if (effectiveDisabled) return;
    const recentPressIn = Date.now() - lastPressInAtRef.current < 450;
    if (!reducedMotion && !recentPressIn && pressProg.value < 0.2) {
      pressProg.value = withSequence(
        withTiming(1, { duration: 85, easing: TACTILE_EASE }),
        withTiming(0, { duration: RELEASE_OUT_MS, easing: RELAXED_RELEASE_EASE })
      );
    }
    if (isDanger) {
      fireHaptic(hapticType || 'rigid');
    } else if (hapticType && hapticType !== 'none') {
      fireHaptic(hapticType);
    }
    onPress?.(e);
  };

  const body = (
    <View
      style={[
        styles.btnContentRow,
        {
          minHeight: Math.max(20, spec.minHeight - (variant === 'ghost' ? 0 : 2)),
          paddingHorizontal: spec.paddingHorizontal,
          gap: spec.gap,
        },
        innerStyle,
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={tokens.text} />
      ) : (
        leftIcon
      )}
      {children ? (
        children
      ) : title != null ? (
        <Text
          numberOfLines={1}
          style={[
            TYPE.button,
            {
              fontSize: spec.fontSize,
              color: tokens.text,
            },
            textStyle,
          ]}
        >
          {title}
        </Text>
      ) : null}
      {!loading ? rightIcon : null}
    </View>
  );

  if (scrollFriendly) {
    return (
      <View
        style={[
          fullWidth && styles.fullWidth,
          variant !== 'ghost' && {
            borderRadius: radius,
            ...(Platform.OS === 'ios'
              ? {
                  shadowColor: tokens.shadowColor,
                  shadowOffset: { width: 0, height: variant === 'primary' ? 5 : 3 },
                  shadowOpacity: tokens.shadowOpacity,
                  shadowRadius: variant === 'primary' ? 12 : 8,
                }
              : {
                  elevation: 0,
                }),
          },
          effectiveDisabled && styles.disabledWrap,
          style,
        ]}
      >
        <Pressable
          testID={testID}
          onPress={handlePress}
          onLongPress={onLongPress}
          onPressIn={handlePressIn}
          onPressOut={handlePressOut}
          disabled={effectiveDisabled}
          hitSlop={resolvedHitSlop}
          unstable_pressDelay={75}
          accessible={accessible}
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel || (typeof title === 'string' ? title : undefined)}
          accessibilityState={{ disabled: effectiveDisabled, busy: loading }}
          android_ripple={null}
          style={{ borderRadius: radius }}
        >
          <Animated.View style={animWrapStyle}>
          {tokens.rim ? (
            <View
              style={{
                borderRadius: radius,
                borderWidth: 1,
                borderColor: tokens.rim[0],
                overflow: 'hidden',
                backgroundColor: tokens.fill?.[0] || theme.bgElevated,
              }}
            >
              {variant === 'primary' || variant === 'danger' ? (
                <LinearGradient
                  colors={tokens.fill}
                  start={{ x: 0.5, y: 0 }}
                  end={{ x: 0.5, y: 1 }}
                  style={StyleSheet.absoluteFill}
                  pointerEvents="none"
                />
              ) : null}
              {body}
            </View>
          ) : (
            <View style={{ borderRadius: radius, overflow: 'hidden' }}>
              {body}
            </View>
          )}
          </Animated.View>
        </Pressable>
      </View>
    );
  }

  return (
    <Animated.View
      style={[
        fullWidth && styles.fullWidth,
        variant !== 'ghost' && {
          borderRadius: radius,
          ...(Platform.OS === 'ios'
            ? {
                shadowColor: tokens.shadowColor,
                shadowOffset: { width: 0, height: variant === 'primary' ? 5 : 3 },
                shadowOpacity: tokens.shadowOpacity,
                shadowRadius: variant === 'primary' ? 12 : 8,
              }
            : {
                elevation: 0,
              }),
        },
        effectiveDisabled && styles.disabledWrap,
        animWrapStyle,
        style,
      ]}
    >
      <Touchable
        testID={testID}
        onPress={handlePress}
        onLongPress={onLongPress}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        disabled={effectiveDisabled}
        hitSlop={resolvedHitSlop}
        cancelOnLeave
        activeScale={1}
        activeOpacity={1}
        animationDuration={0}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel || (typeof title === 'string' ? title : undefined)}
        accessibilityState={{ disabled: effectiveDisabled, busy: loading }}
        style={{ borderRadius: radius }}
      >
        {tokens.rim ? (
          <View
            style={{
              borderRadius: radius,
              borderWidth: 1,
              borderColor: tokens.rim[0],
              overflow: 'hidden',
              backgroundColor: tokens.fill?.[0] || theme.bgElevated,
            }}
          >
            {variant === 'primary' || variant === 'danger' ? (
              <LinearGradient
                colors={tokens.fill}
                start={{ x: 0.5, y: 0 }}
                end={{ x: 0.5, y: 1 }}
                style={StyleSheet.absoluteFill}
                pointerEvents="none"
              />
            ) : null}
            {body}
          </View>
        ) : (
          <View style={{ borderRadius: radius, overflow: 'hidden' }}>
            {body}
          </View>
        )}
      </Touchable>
    </Animated.View>
  );
}

const PILL_SIZES = {
  sm: { minHeight: 30, paddingHorizontal: 11, fontSize: 11.5, gap: 5, hitSlop: 9 },
  md: { minHeight: 36, paddingHorizontal: 14, fontSize: 12.5, gap: 6, hitSlop: 6 },
  lg: { minHeight: 42, paddingHorizontal: 16, fontSize: 13.5, gap: 7, hitSlop: 4 },
};

const PILL_ANIM_DURATION = { in: 105, out: 225 };
const PILL_SCROLL_PRESSED = { opacity: 0.96, transform: [{ scale: 0.972 }] };

/**
 * PremiumPill — ultra-light capsule chip/filter/tab pill with zero Reanimated SharedValue overhead
 * (`Pressable` delayed press in scroll rows; native UI `Touchable` standalone).
 */
export function PremiumPill({
  label,
  children,
  leftIcon = null,
  rightIcon = null,
  badge = null,
  dotColor = null,
  active = false,
  variant = 'filled', // 'filled' | 'soft'
  size = 'md', // 'sm' | 'md' | 'lg'
  accentColor = '#6C63FF',
  tintColor = null,
  isDarkMode = true,
  scrollFriendly = true,
  disabled = false,
  hapticType = 'selection',
  onPress,
  accessibilityLabel,
  hitSlop: hitSlopProp,
  style,
  textStyle,
}) {
  const reducedMotion = useReducedMotion();
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);
  const pillColor = tintColor || theme.accent;
  const spec = PILL_SIZES[size] || PILL_SIZES.md;

  const activeBgColor = useMemo(() => {
    if (variant === 'soft') {
      return isDarkMode ? hexToRgba(pillColor, 0.16) : hexToRgba(pillColor, 0.13);
    }
    return pillColor;
  }, [variant, pillColor, isDarkMode]);

  const activeTextColor = useMemo(() => {
    if (variant === 'soft') {
      return isDarkMode ? shiftHexColor(pillColor, 0.42) : shiftHexColor(pillColor, -0.26);
    }
    return getLuminance(pillColor) > 0.62 ? '#0B0D14' : '#FFFFFF';
  }, [variant, pillColor, isDarkMode]);

  const activeBorderColor = useMemo(() => {
    return variant === 'soft'
      ? hexToRgba(pillColor, isDarkMode ? 0.38 : 0.34)
      : hexToRgba(shiftHexColor(pillColor, 0.28), isDarkMode ? 0.72 : 0.52);
  }, [variant, pillColor, isDarkMode]);

  const resolvedHitSlop = hitSlopProp ?? {
    top: spec.hitSlop,
    bottom: spec.hitSlop,
    left: spec.hitSlop,
    right: spec.hitSlop,
  };

  const pillContent = (
    <View style={[styles.pillInnerRow, { gap: spec.gap }]}>
      {dotColor ? (
        <View style={[styles.statusDot, { backgroundColor: active && variant === 'filled' ? activeTextColor : dotColor }]} />
      ) : null}
      {leftIcon}
      {children ? (
        children
      ) : label != null ? (
        <Text
          numberOfLines={1}
          style={[
            TYPE.buttonCompact,
            {
              fontSize: spec.fontSize,
              color: active ? activeTextColor : theme.textSecondary,
            },
            textStyle,
          ]}
        >
          {label}
        </Text>
      ) : null}
      {badge !== null && badge !== undefined ? (
        <View
          style={[
            styles.pillBadge,
            {
              backgroundColor: active
                ? (variant === 'filled' ? 'rgba(0,0,0,0.22)' : hexToRgba(pillColor, 0.22))
                : (isDarkMode ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.07)'),
            },
          ]}
        >
          <Text
            style={[
              TYPE.badge,
              {
                color: active ? activeTextColor : theme.textMuted,
                fontSize: 10,
              },
            ]}
          >
            {badge}
          </Text>
        </View>
      ) : null}
      {rightIcon}
    </View>
  );

  const shellStyle = [
    styles.pillShell,
    {
      minHeight: spec.minHeight,
      paddingHorizontal: spec.paddingHorizontal,
      borderRadius: RADIUS.pill,
      backgroundColor: active
        ? activeBgColor
        : (isDarkMode ? 'rgba(20, 22, 36, 0.92)' : 'rgba(255, 255, 255, 0.96)'),
      borderColor: active ? activeBorderColor : theme.rimMid,
    },
    disabled && styles.disabledWrap,
    style,
  ];

  if (scrollFriendly) {
    return (
      <Pressable
        onPress={(e) => {
          if (disabled) return;
          fireHaptic(hapticType);
          onPress?.(e);
        }}
        disabled={disabled}
        hitSlop={resolvedHitSlop}
        unstable_pressDelay={65}
        android_ripple={null}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel || (typeof label === 'string' ? label : undefined)}
        accessibilityState={{ selected: Boolean(active), disabled: Boolean(disabled) }}
        style={({ pressed }) => (!disabled && pressed ? [...shellStyle, reducedMotion ? { opacity: 0.96 } : PILL_SCROLL_PRESSED] : shellStyle)}
      >
        {pillContent}
      </Pressable>
    );
  }

  return (
    <Touchable
      onPress={(e) => {
        if (disabled) return;
        fireHaptic(hapticType);
        onPress?.(e);
      }}
      disabled={disabled}
      hitSlop={resolvedHitSlop}
      cancelOnLeave
      defaultScale={1}
      activeScale={disabled || reducedMotion ? 1 : 0.968}
      defaultOpacity={1}
      activeOpacity={disabled ? 1 : 0.96}
      animationDuration={PILL_ANIM_DURATION}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || (typeof label === 'string' ? label : undefined)}
      accessibilityState={{ selected: Boolean(active), disabled: Boolean(disabled) }}
      style={shellStyle}
    >
      {pillContent}
    </Touchable>
  );
}

const styles = StyleSheet.create({
  fullWidth: {
    width: '100%',
  },
  disabledWrap: {
    opacity: 0.5,
  },
  frameInner: {
    overflow: 'hidden',
  },
  specularWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 2,
  },
  topSpecularLine: {
    position: 'absolute',
    top: 0,
    left: 14,
    right: 14,
    height: Platform.OS === 'android' ? 1 : StyleSheet.hairlineWidth,
    zIndex: 2,
  },
  bottomBevelLine: {
    position: 'absolute',
    bottom: 0,
    left: 14,
    right: 14,
    height: 1,
    zIndex: 2,
  },
  btnContentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillShell: {
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    overflow: 'hidden',
  },
  pillInnerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 3,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  pillBadge: {
    minWidth: 18,
    height: 17,
    paddingHorizontal: 5,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
