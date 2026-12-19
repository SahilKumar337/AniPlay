import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { ArrowLeft } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FloatingCircleButton } from './MotionPrimitives.jsx';
import { RADIUS, TYPE, getThemePalette, hexToRgba } from '../constants/theme.js';
import { haptic } from '../utils/haptics.js';

/**
 * Unified sticky top header bar across primary tab screens and stack detail screens.
 * Eliminates mismatched heights, notch insets, and Light-Mode contrast inconsistencies.
 */
function AppTopBar({
  title,
  titleBadge = null,
  subtitle = null,
  onBack = null,
  backAccessibilityLabel = 'Go back',
  leftIcon = null,
  rightContent = null,
  bottomContent = null,
  isDarkMode = true,
  accentColor = '#6C63FF',
  padH = 16,
  borderBottom = false,
  solid = false,
  overlay = false,
}) {
  const insets = useSafeAreaInsets();
  const theme = getThemePalette(isDarkMode, accentColor);
  const topPad = Math.max(insets.top, 20) + 8;

  return (
    <View
      style={[
        styles.root,
        overlay && styles.rootOverlay,
        {
          paddingTop: topPad,
          paddingHorizontal: padH,
          backgroundColor: solid ? theme.bgDeep : 'transparent',
          borderBottomWidth: borderBottom ? 1 : 0,
          borderBottomColor: theme.headerBorder,
        },
      ]}
    >
      {!solid ? (
        <LinearGradient
          pointerEvents="none"
          colors={[theme.headerGradTop, theme.headerGradMid, 'transparent']}
          locations={[0, 0.78, 1]}
          style={StyleSheet.absoluteFill}
        />
      ) : null}

      <View style={styles.row}>
        <View style={styles.leftCluster}>
          {typeof onBack === 'function' ? (
            <FloatingCircleButton
              isDarkMode={isDarkMode}
              size={38}
              accessibilityLabel={backAccessibilityLabel}
              onPress={() => {
                haptic.light();
                onBack();
              }}
            >
              <ArrowLeft size={18} color={theme.textPrimary} strokeWidth={2.3} />
            </FloatingCircleButton>
          ) : leftIcon ? (
            <View
              style={[
                styles.iconBadge,
                {
                  backgroundColor: hexToRgba(accentColor, isDarkMode ? 0.16 : 0.12),
                  borderColor: hexToRgba(accentColor, isDarkMode ? 0.30 : 0.24),
                },
              ]}
            >
              {leftIcon}
            </View>
          ) : null}

          <View style={styles.titleBlock}>
            <View style={styles.titleRow}>
              <Text style={[styles.title, { color: theme.textPrimary, flexShrink: 1 }]} numberOfLines={1}>
                {title}
              </Text>
              {titleBadge}
            </View>
            {subtitle ? (
              <Text style={[styles.subtitle, { color: theme.textMuted }]} numberOfLines={1}>
                {subtitle}
              </Text>
            ) : null}
          </View>
        </View>

        {rightContent ? <View style={styles.rightCluster}>{rightContent}</View> : null}
      </View>

      {bottomContent ? <View style={styles.bottomWrap}>{bottomContent}</View> : null}
    </View>
  );
}

export default React.memo(AppTopBar);

const styles = StyleSheet.create({
  root: {
    zIndex: 40,
    paddingBottom: 12,
  },
  rootOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  row: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  leftCluster: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  iconBadge: {
    width: 38,
    height: 38,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleBlock: {
    flex: 1,
    gap: 1,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  title: {
    ...TYPE.screenTitleCompact,
  },
  subtitle: {
    ...TYPE.meta,
    fontSize: 11.5,
  },
  rightCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  bottomWrap: {
    marginTop: 10,
  },
});
