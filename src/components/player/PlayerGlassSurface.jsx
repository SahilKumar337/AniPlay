import React, { memo } from 'react';
import { View, StyleSheet } from 'react-native';
import { hexToRgba, shiftHexColor } from '../../constants/theme.js';

const DEFAULT_RIM = [
  'rgba(255, 255, 255, 0.32)',
  'rgba(255, 255, 255, 0.14)',
  'rgba(255, 255, 255, 0.06)',
];

const ACTIVE_RIM_NEUTRAL = [
  'rgba(255, 255, 255, 0.48)',
  'rgba(255, 255, 255, 0.22)',
  'rgba(255, 255, 255, 0.10)',
];

/**
 * Shared frosted glass HUD container used across AniPlayer controls,
 * settings panels, skip buttons, and brightness/volume capsules.
 * Supports `useNativeBlur` for consolidated navbar-style HUD bars while
 * keeping standalone circular buttons/toasts ultra-lightweight pure GPU gradients.
 */
const PlayerGlassSurface = memo(function PlayerGlassSurface({
  borderRadius = 16,
  blurRadius = 16,
  tintColor = 'rgba(14, 16, 28, 0.40)',
  highlightAlpha = 0.20,
  useNativeBlur = false,
  active = false,
  accentColor = null,
  fill = false,
  rimColors = null,
  fillColors = null,
  specularInset = 12,
  style,
  innerStyle,
  children,
}) {
  const bg = active && accentColor
    ? hexToRgba(accentColor, 0.34)
    : (useNativeBlur ? tintColor : 'rgba(18, 22, 36, 0.72)');
  const borderColor = active && accentColor
    ? shiftHexColor(accentColor, 0.36)
    : (active ? 'rgba(255, 255, 255, 0.44)' : 'rgba(255, 255, 255, 0.20)');

  return (
    <View
      style={[
        styles.inner,
        {
          borderRadius,
          borderWidth: 1,
          borderColor,
          backgroundColor: bg,
        },
        fill && styles.fillFlex,
        style,
        innerStyle,
      ]}
    >
      {children}
    </View>
  );
});

const styles = StyleSheet.create({
  fillFlex: {
    flex: 1,
  },
  inner: {
    position: 'relative',
    overflow: 'hidden',
  },
  specularLine: {
    position: 'absolute',
    top: 0,
    height: 1,
    zIndex: 2,
  },
});

export default PlayerGlassSurface;
