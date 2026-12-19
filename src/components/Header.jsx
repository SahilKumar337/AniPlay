import React from 'react';
import { View, Text, StyleSheet, Platform } from 'react-native';
import Animated, { useAnimatedStyle, interpolate, Extrapolation } from 'react-native-reanimated';
import { Search, Bell, ShieldCheck } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { useThemeApp, useUnreadNotifications } from '../context/AppContext.jsx';
import AniPlayLogo from './AniPlayLogo.jsx';
import OfficialDevBadge from './OfficialDevBadge.jsx';
import { FloatingCircleButton, SpringPressable } from './MotionPrimitives.jsx';
import { getThemePalette, COLORS, LIGHT_COLORS, TYPE } from '../constants/theme.js';
import { haptic } from '../utils/haptics.js';
import { isAdminEdition } from '../api/adminService.js';

function Header({ scrollY, onLogoPress }) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { accentColor, isDarkMode } = useThemeApp();
  const unreadCount = useUnreadNotifications();
  const theme = getThemePalette(isDarkMode, accentColor);

  const headerBgAnimStyle = useAnimatedStyle(() => {
    if (!scrollY) return { opacity: 0 };
    const y = typeof scrollY.value === 'number' ? scrollY.value : 0;
    return {
      opacity: interpolate(y, [12, 72], [0, 1], Extrapolation.CLAMP),
    };
  });

  return (
    <View style={[styles.wrapper, { paddingTop: Math.max(insets.top, 20) + 8 }]}>
      {/* Scrolled Translucent Header Bar running 100% on UI thread (zero blur GPU pass) */}
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          headerBgAnimStyle,
        ]}
      >
        <View
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: theme.headerGradTop,
              borderBottomWidth: 1,
              borderBottomColor: theme.headerBorder,
            },
          ]}
        />
      </Animated.View>

      <View style={styles.row}>
        <SpringPressable
          scaleTo={0.95}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Scroll to top"
          style={styles.brand}
          onPress={() => {
            haptic.light();
            onLogoPress?.();
          }}
        >
          <View style={[styles.logoShadow, { shadowColor: accentColor }]}>
            <AniPlayLogo size={29} />
          </View>
          <Text
            style={[
              styles.brandText,
              {
                color: theme.textPrimary,
              },
            ]}
          >
            AniPlay
          </Text>
          {isAdminEdition() ? <OfficialDevBadge size="sm" /> : null}
        </SpringPressable>

        <View style={styles.actions}>
          {isAdminEdition() ? (
            <FloatingCircleButton
              isDarkMode={isDarkMode}
              size={40}
              accentColor="#c084fc"
              accessibilityLabel="Open Admin Command Center"
              onPress={() => {
                haptic.medium();
                navigation.navigate('AdminDashboard', { initialTab: 0 });
              }}
            >
              <ShieldCheck size={18} color="#c084fc" strokeWidth={2.2} />
            </FloatingCircleButton>
          ) : null}
          <FloatingCircleButton
            isDarkMode={isDarkMode}
            size={40}
            accentColor={accentColor}
            accessibilityLabel="Search anime"
            onPress={() => {
              haptic.light();
              navigation.navigate('Browse', { autoFocusSearch: true });
            }}
          >
            <Search size={18} color={theme.textPrimary} strokeWidth={2.2} />
          </FloatingCircleButton>

          <View style={{ position: 'relative' }}>
            <FloatingCircleButton
              isDarkMode={isDarkMode}
              size={40}
              accentColor={accentColor}
              accessibilityLabel={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
              onPress={() => {
                haptic.light();
                navigation.navigate('Notifications');
              }}
            >
              <Bell size={18} color={theme.textPrimary} strokeWidth={2.2} />
            </FloatingCircleButton>
            {unreadCount > 0 ? (
              <View pointerEvents="none" style={[styles.notifDot, { borderColor: theme.bgDeep }]} />
            ) : null}
          </View>
        </View>
      </View>
    </View>
  );
}

export default React.memo(Header);

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 50,
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  logoShadow: {
    borderRadius: 9,
    ...(Platform.OS === 'ios'
      ? {
          shadowColor: '#6C63FF',
          shadowOffset: { width: 0, height: 3 },
          shadowOpacity: 0.45,
          shadowRadius: 8,
        }
      : {
          elevation: 0,
        }),
  },
  brandText: {
    ...TYPE.brandWordmark,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  notifDot: {
    position: 'absolute',
    top: 1,
    right: 1,
    width: 9,
    height: 9,
    borderRadius: 4.5,
    backgroundColor: '#ef4444',
    borderWidth: 1.5,
    borderColor: '#0e0e18',
    zIndex: 4,
  },
});
