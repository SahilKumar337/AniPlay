import React, { useCallback, useEffect } from 'react';
import {
  BackHandler,
  Platform,
  Pressable,
  View,
  StyleSheet,
  UIManager,
  requireNativeComponent,
  useWindowDimensions,
} from 'react-native';
import Animated, {
  cancelAnimation,
  interpolate,
  interpolateColor,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Gesture, GestureDetector, Touchable } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import { LinearGradient } from 'expo-linear-gradient';
import { enableScreens, enableFreeze } from 'react-native-screens';
import {
  NavigationContainer,
  DarkTheme,
  DefaultTheme,
  CommonActions,
  StackActions,
  TabRouter,
  createNavigationContainerRef,
  createNavigatorFactory,
  useIsFocused,
  useNavigationBuilder,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Home, Calendar, Bookmark, Download, User } from 'lucide-react-native';

import HomeScreen from '../screens/HomeScreen.jsx';
import {
  HERO_SHIFT_EASE,
  closeTopFastModal,
} from '../components/MotionPrimitives.jsx';
import { useThemeApp, useUnreadNotifications } from '../context/AppContext.jsx';
import {
  COLORS,
  LIGHT_COLORS,
  getLuminance,
  FONTS,
  TYPE,
  hexToRgba,
  shiftHexColor,
} from '../constants/theme.js';
import { haptic, hapticWorklet } from '../utils/haptics.js';
import { getAniPlayNative } from '../utils/nativeHttp.js';
import { isAdminEdition } from '../api/adminService.js';

enableScreens(true);
// Keep React Freeze disabled on React 19 + Fabric: <Offscreen mode="hidden"> drops RNGH v2/v3 handlers,
// resets Pressability config, and detaches Reanimated listeners on MainTabs when depth >= 3 (e.g. Player).
enableFreeze(false);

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

const HAS_SCOPED_BLUR_SOURCE = hasNativeViewManager('AniPlayBlurSourceView');
const HAS_SCOPED_BLUR_VIEW = hasNativeViewManager('AniPlayScopedBlurView');
const HAS_TAB_SCENE_VIEW = hasNativeViewManager('AniPlayTabSceneView');
const AniPlayBlurSourceView = HAS_SCOPED_BLUR_SOURCE
  ? requireNativeComponent('AniPlayBlurSourceView')
  : View;
const AniPlayScopedBlurView = HAS_SCOPED_BLUR_VIEW
  ? requireNativeComponent('AniPlayScopedBlurView')
  : null;
const AniPlayTabSceneView = HAS_TAB_SCENE_VIEW
  ? requireNativeComponent('AniPlayTabSceneView')
  : null;
const ExpoBlurView = Platform.OS === 'ios' ? require('expo-blur').BlurView : null;

const Stack = createNativeStackNavigator();
export const navigationRef = createNavigationContainerRef();

function createLazyTabScreen(loadScreen) {
  let CachedMemoScreen = null;
  return React.memo(function LazyTabScreen(props) {
    if (!CachedMemoScreen) {
      const Raw = typeof loadScreen === 'function' ? loadScreen() : loadScreen;
      CachedMemoScreen = React.memo(Raw);
    }
    const ScreenComp = CachedMemoScreen;
    return <ScreenComp {...props} />;
  });
}

const TabHomeScreen = createLazyTabScreen(() => HomeScreen);
const TabScheduleScreen = createLazyTabScreen(() => require('../screens/ScheduleScreen.jsx').default);
const TabMyListScreen = createLazyTabScreen(() => require('../screens/MyListScreen.jsx').default);
const TabDownloadScreen = createLazyTabScreen(() => require('../screens/DownloadScreen.jsx').default);
const TabProfileScreen = createLazyTabScreen(() => require('../screens/ProfileScreen.jsx').default);

const getBrowseScreen = () => require('../screens/BrowseScreen.jsx').default;
const getDetailScreen = () => require('../screens/DetailScreen.jsx').default;
const getPlayerScreen = () => require('../screens/PlayerScreen.jsx').default;
const getNotificationsScreen = () => require('../screens/NotificationsScreen.jsx').default;
const getFavoritesScreen = () => require('../screens/FavoritesScreen.jsx').default;
const getWatchedScreen = () => require('../screens/WatchedScreen.jsx').default;
const getHistoryScreen = () => require('../screens/HistoryScreen.jsx').default;
const getSettingsScreen = () => require('../screens/SettingsScreen.jsx').default;
const getHelpFeedbackScreen = () => require('../screens/HelpFeedbackScreen.jsx').default;
const getAdminDashboardScreen = () => require('../screens/AdminDashboardScreen.jsx').default;
const getAuthScreen = () => require('../screens/AuthScreen.jsx').default;

export function getWarmupScreenLoaders() {
  return [
    () => require('../screens/ScheduleScreen.jsx'),
    () => require('../screens/DetailScreen.jsx'),
    () => require('../screens/BrowseScreen.jsx'),
    () => require('../screens/MyListScreen.jsx'),
    () => require('../screens/DownloadScreen.jsx'),
    () => require('../screens/ProfileScreen.jsx'),
    () => require('../screens/PlayerScreen.jsx'),
    () => require('../screens/SettingsScreen.jsx'),
    () => require('../screens/HelpFeedbackScreen.jsx'),
    () => require('../screens/FavoritesScreen.jsx'),
    () => require('../screens/WatchedScreen.jsx'),
    () => require('../screens/HistoryScreen.jsx'),
    () => require('../screens/NotificationsScreen.jsx'),
    () => require('../screens/AuthScreen.jsx'),
  ];
}

const TAB_META = {
  Home: { label: 'Home', Icon: Home },
  Schedule: { label: 'Schedule', Icon: Calendar },
  MyList: { label: 'My List', Icon: Bookmark },
  Download: { label: 'Download', Icon: Download },
  Profile: { label: 'Profile', Icon: User },
};

const SELECTED_A11Y_STATE = { selected: true };
const DEFAULT_A11Y_STATE = {};

const TabBarButtonVisual = React.memo(function TabBarButtonVisual({
  routeName,
  label,
  IconComponent,
  inactiveInk,
  activeInk,
  activeMyListFill,
  focusProg,
  pressProg,
  reducedMotion,
  unreadCount,
  badgeBorderColor,
}) {
  const animIconStyle = useAnimatedStyle(() => {
    if (reducedMotion) return {};
    const pressScale = interpolate(pressProg.value, [0, 1], [1, 0.92]);
    const focusScale = interpolate(focusProg.value, [0, 1], [0.95, 1.09]);
    return {
      transform: [
        { translateY: interpolate(focusProg.value, [0, 1], [0.5, -1]) },
        { scale: pressScale * focusScale },
      ],
    };
  });

  const animInactiveIconStyle = useAnimatedStyle(() => ({
    opacity: 1 - focusProg.value,
  }));

  const animActiveIconStyle = useAnimatedStyle(() => ({
    opacity: focusProg.value,
  }));

  const animLabelStyle = useAnimatedStyle(() => ({
    color: interpolateColor(focusProg.value, [0, 1], [inactiveInk, activeInk]),
    opacity: interpolate(focusProg.value, [0, 1], [0.88, 1]),
    transform: [
      { translateY: interpolate(focusProg.value, [0, 1], [0, -0.5]) },
    ],
  }));

  return (
    <View style={styles.tabInner}>
      <Animated.View style={[styles.iconContainer, animIconStyle]}>
        <Animated.View pointerEvents="none" style={[styles.iconLayer, animInactiveIconStyle]}>
          <IconComponent
            size={19}
            color={inactiveInk}
            strokeWidth={2.0}
            fill="transparent"
          />
        </Animated.View>
        <Animated.View pointerEvents="none" style={[styles.iconLayer, animActiveIconStyle]}>
          <IconComponent
            size={19}
            color={activeInk}
            strokeWidth={2.35}
            fill={routeName === 'MyList' ? activeMyListFill : 'transparent'}
          />
        </Animated.View>
        {routeName === 'Profile' && unreadCount > 0 ? (
          <View
            style={[
              styles.badgeDot,
              { borderColor: badgeBorderColor },
            ]}
          />
        ) : null}
      </Animated.View>
      <Animated.Text
        numberOfLines={1}
        style={[
          styles.tabLabel,
          { fontFamily: FONTS.sansSemi },
          animLabelStyle,
        ]}
      >
        {label}
      </Animated.Text>
    </View>
  );
});

const TabBarButton = React.memo(function TabBarButton({
  route,
  index,
  focused,
  activeIdxSV,
  accentColor,
  isDarkMode,
  unreadCount,
  onSelectRoute,
  onTabLayout,
}) {
  const reducedMotion = useReducedMotion();
  const focusProg = useSharedValue(focused ? 1 : 0);
  const pressProg = useSharedValue(0);
  const lastPressInAtRef = React.useRef(0);

  useAnimatedReaction(
    () => (activeIdxSV.value === index ? 1 : 0),
    (next, prev) => {
      if (next === prev) return;
      cancelAnimation(focusProg);
      focusProg.value = reducedMotion
        ? next
        : withSpring(next, {
          damping: 26,
          stiffness: 225,
          mass: 0.92,
        });
    },
    [index, reducedMotion, activeIdxSV]
  );

  const meta = TAB_META[route.name] || { label: route.name, Icon: Home };

  const activeInk = isDarkMode
    ? '#FFFFFF'
    : (getLuminance(accentColor) > 0.5 ? shiftHexColor(accentColor, -0.34) : accentColor);
  const inactiveInk = isDarkMode ? '#C7CBD6' : '#334155';
  const activeMyListFill = hexToRgba(activeInk, 0.24);
  const badgeBorderColor = isDarkMode ? 'rgba(28, 28, 30, 0.94)' : '#FFFFFF';

  const handlePress = useCallback(() => {
    const recentPressIn = Date.now() - lastPressInAtRef.current < 450;
    if (!reducedMotion && !recentPressIn && pressProg.value < 0.2) {
      cancelAnimation(pressProg);
      pressProg.value = withSequence(
        withTiming(1, { duration: 110, easing: HERO_SHIFT_EASE }),
        withSpring(0, { damping: 24, stiffness: 215, mass: 0.94 })
      );
    }
    onSelectRoute(route.name, route.key, index);
  }, [onSelectRoute, route.name, route.key, index, reducedMotion, pressProg]);

  const a11yLabel = route.name === 'Profile' && unreadCount > 0
    ? `${meta.label}, ${unreadCount} unread notifications`
    : meta.label;
  const a11yState = focused ? SELECTED_A11Y_STATE : DEFAULT_A11Y_STATE;
  const handlePressIn = useCallback(() => {
    lastPressInAtRef.current = Date.now();
    if (!reducedMotion) {
      cancelAnimation(pressProg);
      pressProg.value = withTiming(1, { duration: 110, easing: HERO_SHIFT_EASE });
    }
  }, [reducedMotion, pressProg]);
  const handlePressOut = useCallback(() => {
    if (!reducedMotion) {
      cancelAnimation(pressProg);
      pressProg.value = withSpring(0, { damping: 24, stiffness: 215, mass: 0.94 });
    }
  }, [reducedMotion, pressProg]);
  const handleTabLayout = useCallback((e) => {
    const { x, width: tabW } = e.nativeEvent.layout;
    if (onTabLayout && tabW > 0) {
      onTabLayout(index, x, tabW);
    }
  }, [onTabLayout, index]);

  const Wrapper = Platform.OS === 'web' ? Pressable : Touchable;
  const nativeTouchableProps = Platform.OS === 'web'
    ? {}
    : { cancelOnLeave: true, activeScale: 1, activeOpacity: 1, animationDuration: 0 };

  return (
    <Wrapper
      accessibilityRole="tab"
      accessibilityLabel={a11yLabel}
      accessibilityState={a11yState}
      hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      onPress={handlePress}
      onLayout={handleTabLayout}
      style={Platform.OS === 'web' ? [styles.tabItem, { cursor: 'pointer' }] : styles.tabItem}
      {...nativeTouchableProps}
    >
      <TabBarButtonVisual
        routeName={route.name}
        label={meta.label}
        IconComponent={meta.Icon}
        inactiveInk={inactiveInk}
        activeInk={activeInk}
        activeMyListFill={activeMyListFill}
        focusProg={focusProg}
        pressProg={pressProg}
        reducedMotion={reducedMotion}
        unreadCount={unreadCount}
        badgeBorderColor={badgeBorderColor}
      />
    </Wrapper>
  );
});

const CAPSULE_SLIDE_SPRING = { damping: 28, stiffness: 235, mass: 0.94 };

const CapsuleScopedBlur = React.memo(function CapsuleScopedBlur({
  blurRadius = 16,
  isDarkMode,
  style,
}) {
  const isMainFocused = useIsFocused();
  if (!AniPlayScopedBlurView) return null;
  return (
    <AniPlayScopedBlurView
      pointerEvents="none"
      sourceId="main_tabs"
      blurRadius={blurRadius}
      paused={!isMainFocused}
      isDark={isDarkMode}
      style={style}
    />
  );
});

const FloatingCapsuleTabBar = React.memo(function FloatingCapsuleTabBar({
  state,
  navigation,
}) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const { accentColor, isDarkMode } = useThemeApp();
  const unreadCount = useUnreadNotifications();
  const safeBottom = Math.max(insets.bottom, 10);
  const sideMargin = width < 360 ? 16 : 24;
  const padH = 4;
  const [trackWidth, setTrackWidth] = React.useState(0);
  const tabLayoutsRef = React.useRef({});
  const [layoutRevision, setLayoutRevision] = React.useState(0);
  const displayIndex = state.index;

  const routeCount = Math.max(1, state.routes.length);
  const slotW = trackWidth > 0 ? trackWidth / routeCount : 0;

  const getPillMetrics = useCallback(
    (idx) => {
      const measured = tabLayoutsRef.current[idx];
      if (measured && measured.width > 0) {
        const pillW = Math.max(54, Math.min(76, Math.round(measured.width - 2)));
        const translateX = Math.round(measured.x + (measured.width - pillW) * 0.5);
        return { pillW, translateX };
      }
      if (slotW > 0) {
        const pillW = Math.max(54, Math.min(76, Math.round(slotW - 2)));
        const translateX = Math.round(idx * slotW + (slotW - pillW) * 0.5);
        return { pillW, translateX };
      }
      return { pillW: 0, translateX: 0 };
    },
    [slotW, layoutRevision]
  );

  const activePillMetrics = getPillMetrics(displayIndex);
  const pillW = activePillMetrics.pillW;

  const pillSlideX = useSharedValue(activePillMetrics.translateX);
  const pillOffsetsSV = useSharedValue([]);
  const pillBoundsSV = useSharedValue({ min: 0, max: 0, slotW: 0, pillW: 0 });
  const isScrubbingSV = useSharedValue(false);
  const pillScrubScale = useSharedValue(1);
  const activeIdxSV = useSharedValue(displayIndex);
  const scrubActiveIdxSV = useSharedValue(displayIndex);
  const curStateIdxSV = useSharedValue(state.index);
  const curStateIdxRef = React.useRef(state.index);
  const hasInitializedSlide = React.useRef(false);
  const prevIdxRef = React.useRef(displayIndex);
  const lastAnimatedRef = React.useRef({ idx: -1, x: -1 });

  useEffect(() => {
    curStateIdxRef.current = state.index;
    curStateIdxSV.value = state.index;
  }, [state.index, curStateIdxSV]);

  useEffect(() => {
    const offsets = [];
    for (let i = 0; i < routeCount; i++) {
      offsets.push(getPillMetrics(i).translateX);
    }
    pillOffsetsSV.value = offsets;
    const firstX = offsets[0] ?? 0;
    const lastX = offsets[routeCount - 1] ?? 0;
    const activeM = getPillMetrics(0);
    pillBoundsSV.value = {
      min: Math.min(firstX, lastX),
      max: Math.max(firstX, lastX),
      slotW,
      pillW: activeM.pillW,
    };
  }, [routeCount, slotW, getPillMetrics, pillOffsetsSV, pillBoundsSV]);

  const handleTabLayout = useCallback((idx, x, tabW) => {
    const prev = tabLayoutsRef.current[idx];
    if (prev && Math.abs(prev.x - x) < 0.5 && Math.abs(prev.width - tabW) < 0.5) return;
    tabLayoutsRef.current[idx] = { x, width: tabW };
    setLayoutRevision((v) => (v + 1) % 10000);
  }, []);

  const animatePillToIndex = useCallback(
    (nextIdx) => {
      const metrics = getPillMetrics(nextIdx);
      if (metrics.pillW <= 0) return;
      if (
        hasInitializedSlide.current &&
        lastAnimatedRef.current.idx === nextIdx &&
        Math.abs(lastAnimatedRef.current.x - metrics.translateX) < 0.5
      ) {
        return;
      }
      lastAnimatedRef.current = { idx: nextIdx, x: metrics.translateX };
      prevIdxRef.current = nextIdx;
      if (reducedMotion || !hasInitializedSlide.current) {
        hasInitializedSlide.current = true;
        cancelAnimation(pillSlideX);
        pillSlideX.value = metrics.translateX;
        return;
      }
      cancelAnimation(pillSlideX);
      pillSlideX.value = withSpring(metrics.translateX, CAPSULE_SLIDE_SPRING);
    },
    [getPillMetrics, reducedMotion, pillSlideX]
  );

  useEffect(() => {
    activeIdxSV.value = state.index;
    scrubActiveIdxSV.value = state.index;
    if (!isScrubbingSV.value) {
      animatePillToIndex(state.index);
    }
  }, [state.index, animatePillToIndex, activeIdxSV, scrubActiveIdxSV, isScrubbingSV]);

  const animPillSlideStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: pillSlideX.value },
      { scale: pillScrubScale.value },
    ],
  }));

  const handleSelectRoute = useCallback(
    (routeName, routeKey, idx) => {
      const focused = curStateIdxRef.current === idx;
      const event = navigation.emit({
        type: 'tabPress',
        target: routeKey,
        canPreventDefault: true,
      });
      if (!focused && !event.defaultPrevented) {
        haptic.selection();
        activeIdxSV.value = idx;
        scrubActiveIdxSV.value = idx;
        animatePillToIndex(idx);
        navigation.navigate(routeName);
      }
    },
    [navigation, animatePillToIndex, activeIdxSV, scrubActiveIdxSV]
  );

  const handleScrubCommit = useCallback(
    (idx) => {
      const targetRoute = state.routes[idx];
      if (!targetRoute) {
        activeIdxSV.value = state.index;
        return;
      }
      hasInitializedSlide.current = true;
      prevIdxRef.current = idx;
      const metrics = getPillMetrics(idx);
      lastAnimatedRef.current = { idx, x: metrics.translateX };
      const event = navigation.emit({
        type: 'tabPress',
        target: targetRoute.key,
        canPreventDefault: true,
      });
      if (state.index !== idx && !event.defaultPrevented) {
        navigation.navigate(targetRoute.name);
      } else {
        activeIdxSV.value = state.index;
      }
    },
    [navigation, state.routes, state.index, getPillMetrics, activeIdxSV]
  );

  const handleScrubCommitRef = React.useRef(handleScrubCommit);
  handleScrubCommitRef.current = handleScrubCommit;
  const commitScrubFromWorklet = useCallback((idx) => {
    handleScrubCommitRef.current?.(idx);
  }, []);

  const scrubGesture = React.useMemo(() => {
    const countVal = routeCount;
    const springCfg = CAPSULE_SLIDE_SPRING;

    return Gesture.Pan()
      .enabled(Platform.OS !== 'web' && !reducedMotion && trackWidth > 0 && countVal > 1)
      .activeOffsetX([-8, 8])
      .failOffsetY([-14, 14])
      .minDistance(8)
      .onStart((e) => {
        'worklet';
        const bounds = pillBoundsSV.value;
        isScrubbingSV.value = true;
        cancelAnimation(pillSlideX);
        pillScrubScale.value = withTiming(1.045, { duration: 150, easing: HERO_SHIFT_EASE });
        const rawX = e.x - bounds.pillW * 0.5;
        const clamped = rawX < bounds.min ? bounds.min : rawX > bounds.max ? bounds.max : rawX;
        pillSlideX.value = withTiming(clamped, { duration: 36 });
        if (bounds.slotW > 0) {
          const startIdx = Math.max(0, Math.min(countVal - 1, Math.floor(e.x / bounds.slotW)));
          scrubActiveIdxSV.value = startIdx;
          activeIdxSV.value = startIdx;
        }
        hapticWorklet.light();
      })
      .onUpdate((e) => {
        'worklet';
        const bounds = pillBoundsSV.value;
        if (bounds.slotW <= 0) return;
        const rawX = e.x - bounds.pillW * 0.5;
        const clamped = rawX < bounds.min ? bounds.min : rawX > bounds.max ? bounds.max : rawX;
        pillSlideX.value = clamped;
        const slotIdx = Math.max(0, Math.min(countVal - 1, Math.floor(e.x / bounds.slotW)));
        if (slotIdx !== scrubActiveIdxSV.value) {
          scrubActiveIdxSV.value = slotIdx;
          activeIdxSV.value = slotIdx;
          hapticWorklet.selection();
        }
      })
      .onEnd((e) => {
        'worklet';
        const bounds = pillBoundsSV.value;
        isScrubbingSV.value = false;
        pillScrubScale.value = withSpring(1, springCfg);
        if (bounds.slotW <= 0) return;
        const finalIdx = Math.max(0, Math.min(countVal - 1, Math.floor(e.x / bounds.slotW)));
        activeIdxSV.value = finalIdx;
        scrubActiveIdxSV.value = finalIdx;
        const offsets = pillOffsetsSV.value;
        const target =
          offsets && finalIdx < offsets.length
            ? offsets[finalIdx]
            : Math.round(finalIdx * bounds.slotW + (bounds.slotW - bounds.pillW) * 0.5);
        pillSlideX.value = withSpring(target, springCfg);
        scheduleOnRN(commitScrubFromWorklet, finalIdx);
      })
      .onFinalize((_e, success) => {
        'worklet';
        const bounds = pillBoundsSV.value;
        const curStateIdx = curStateIdxSV.value;
        const wasScrubbing = isScrubbingSV.value;
        isScrubbingSV.value = false;
        pillScrubScale.value = withSpring(1, springCfg);
        if (wasScrubbing && !success && bounds.slotW > 0) {
          activeIdxSV.value = curStateIdx;
          scrubActiveIdxSV.value = curStateIdx;
          const offsets = pillOffsetsSV.value;
          const target =
            offsets && curStateIdx < offsets.length
              ? offsets[curStateIdx]
              : Math.round(curStateIdx * bounds.slotW + (bounds.slotW - bounds.pillW) * 0.5);
          pillSlideX.value = withSpring(target, springCfg);
        }
      });
  }, [
    reducedMotion,
    trackWidth,
    routeCount,
    pillBoundsSV,
    isScrubbingSV,
    pillScrubScale,
    activeIdxSV,
    scrubActiveIdxSV,
    curStateIdxSV,
    pillSlideX,
    pillOffsetsSV,
    commitScrubFromWorklet,
  ]);

  const pillGradientColors = isDarkMode
    ? ['rgba(255, 255, 255, 0.085)', 'rgba(255, 255, 255, 0.050)']
    : [hexToRgba(accentColor, 0.16), hexToRgba(accentColor, 0.09)];
  const supportsHardwareBlur =
    Platform.OS === 'web' ||
    (Platform.OS === 'ios' && Boolean(ExpoBlurView)) ||
    (Platform.OS === 'android' && Number(Platform.Version) >= 31 && HAS_SCOPED_BLUR_VIEW);
  const capsuleBodyColors = supportsHardwareBlur
    ? (isDarkMode
      ? ['rgba(34, 34, 36, 0.80)', 'rgba(28, 28, 30, 0.84)', 'rgba(25, 25, 27, 0.88)']
      : ['rgba(252, 252, 254, 0.82)', 'rgba(246, 247, 250, 0.86)', 'rgba(240, 242, 246, 0.90)'])
    : (isDarkMode
      ? ['rgba(36, 36, 38, 0.94)', 'rgba(29, 29, 31, 0.96)', 'rgba(24, 24, 26, 0.98)']
      : ['rgba(252, 252, 254, 0.94)', 'rgba(246, 247, 250, 0.96)', 'rgba(238, 240, 245, 0.98)']);
  const glassBorder = supportsHardwareBlur
    ? (isDarkMode ? 'rgba(255, 255, 255, 0.11)' : 'rgba(255, 255, 255, 0.82)')
    : (isDarkMode ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.12)');
  const innerRimBorder = isDarkMode ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.85)';
  const topSheenColors = isDarkMode
    ? ['rgba(255, 255, 255, 0)', 'rgba(255, 255, 255, 0.15)', 'rgba(255, 255, 255, 0)']
    : ['rgba(255, 255, 255, 0)', 'rgba(255, 255, 255, 0.90)', 'rgba(255, 255, 255, 0)'];
  const bottomEdgeColors = isDarkMode
    ? ['rgba(255, 255, 255, 0)', 'rgba(255, 255, 255, 0.28)', 'rgba(255, 255, 255, 0)']
    : ['rgba(15, 23, 42, 0)', 'rgba(15, 23, 42, 0.08)', 'rgba(15, 23, 42, 0)'];

  return (
    <View
      pointerEvents="box-none"
      style={[styles.tabBarWrap, { bottom: safeBottom + 6, left: sideMargin, right: sideMargin }]}
    >
      <View
        style={[
          styles.capsuleShadow,
          Platform.OS === 'ios'
            ? {
              shadowColor: '#000',
              shadowOpacity: isDarkMode ? 0.34 : 0.12,
            }
            : {
              elevation: isDarkMode ? 10 : 7,
              shadowColor: '#000',
              backgroundColor: isDarkMode ? 'rgba(10, 10, 14, 0.04)' : 'rgba(255, 255, 255, 0.04)',
            },
        ]}
      >
        <View
          style={[
            styles.capsule,
            {
              paddingHorizontal: padH,
              backgroundColor: 'transparent',
              borderWidth: 1,
              borderColor: glassBorder,
            },
          ]}
        >
          {Platform.OS === 'web' ? (
            <View
              pointerEvents="none"
              style={[
                styles.capsuleBlurLayer,
                {
                  backdropFilter: 'blur(20px) saturate(165%)',
                  WebkitBackdropFilter: 'blur(20px) saturate(165%)',
                },
              ]}
            />
          ) : Platform.OS === 'ios' && ExpoBlurView ? (
            <ExpoBlurView
              pointerEvents="none"
              tint={isDarkMode ? 'systemUltraThinMaterialDark' : 'systemUltraThinMaterialLight'}
              intensity={isDarkMode ? 52 : 60}
              style={styles.capsuleBlurLayer}
            />
          ) : supportsHardwareBlur && AniPlayScopedBlurView ? (
            <CapsuleScopedBlur
              blurRadius={16}
              isDarkMode={isDarkMode}
              style={styles.capsuleBlurLayer}
            />
          ) : null}
          <LinearGradient
            pointerEvents="none"
            colors={capsuleBodyColors}
            locations={[0, 0.45, 1]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <View
            pointerEvents="none"
            style={[styles.capsuleInnerRim, { borderColor: innerRimBorder }]}
          />
          <LinearGradient
            pointerEvents="none"
            colors={topSheenColors}
            locations={[0, 0.5, 1]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={styles.topSheen}
          />
          <LinearGradient
            pointerEvents="none"
            colors={bottomEdgeColors}
            locations={[0, 0.5, 1]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={styles.bottomEdge}
          />
          <GestureDetector gesture={scrubGesture}>
            <View
              onLayout={(e) => {
                const w = e.nativeEvent.layout.width;
                if (w > 0 && Math.abs(w - trackWidth) > 0.5) setTrackWidth(w);
              }}
              style={styles.trackRow}
            >
              {pillW > 0 ? (
                <Animated.View
                  pointerEvents="none"
                  style={[
                    styles.activePillWrap,
                    {
                      left: 0,
                      width: pillW,
                      backgroundColor: 'transparent',
                    },
                    animPillSlideStyle,
                  ]}
                >
                  <LinearGradient
                    pointerEvents="none"
                    colors={pillGradientColors}
                    start={{ x: 0.5, y: 0 }}
                    end={{ x: 0.5, y: 1 }}
                    style={StyleSheet.absoluteFill}
                  />
                </Animated.View>
              ) : null}

              {state.routes.map((route, idx) => (
                <TabBarButton
                  key={route.key}
                  route={route}
                  index={idx}
                  focused={displayIndex === idx}
                  activeIdxSV={activeIdxSV}
                  accentColor={accentColor}
                  isDarkMode={isDarkMode}
                  unreadCount={unreadCount}
                  onSelectRoute={handleSelectRoute}
                  onTabLayout={handleTabLayout}
                />
              ))}
            </View>
          </GestureDetector>
        </View>
      </View>
    </View>
  );
});

const TabSlot = React.memo(function TabSlot({
  descriptor,
  active,
  reducedMotion,
}) {
  if (AniPlayTabSceneView) {
    return (
      <AniPlayTabSceneView
        collapsable={false}
        importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
        pointerEvents={active ? 'box-none' : 'none'}
        tabActive={active}
        crossfadeDuration={reducedMotion ? 0 : 190}
        style={StyleSheet.absoluteFill}
      >
        {descriptor.render()}
      </AniPlayTabSceneView>
    );
  }
  return (
    <View
      collapsable={false}
      importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
      pointerEvents={active ? 'box-none' : 'none'}
      style={[
        StyleSheet.absoluteFill,
        active ? { opacity: 1, zIndex: 1 } : { opacity: 0, zIndex: 0 },
        Platform.OS === 'web' && !active ? { visibility: 'hidden' } : null,
      ]}
    >
      {descriptor.render()}
    </View>
  );
});

const SOURCE_ID_PROPS = HAS_SCOPED_BLUR_SOURCE ? { sourceId: 'main_tabs' } : {};

function AnilifeTabNavigator({
  id,
  initialRouteName,
  backBehavior,
  children,
  screenListeners,
  screenOptions,
  bg,
}) {
  const reducedMotion = useReducedMotion();
  const { state, descriptors, navigation, render } = useNavigationBuilder(TabRouter, {
    id,
    initialRouteName,
    backBehavior,
    children,
    screenListeners,
    screenOptions,
  });

  const focusedKey = state.routes[state.index]?.key;
  const [loadedKeys, setLoadedKeys] = React.useState(() => (focusedKey ? [focusedKey] : []));
  React.useEffect(() => {
    if (focusedKey) {
      setLoadedKeys((prev) => (prev.includes(focusedKey) ? prev : [...prev, focusedKey]));
    }
  }, [focusedKey]);

  return render(
    <View style={{ flex: 1, backgroundColor: bg }}>
      <AniPlayBlurSourceView
        collapsable={false}
        style={{ flex: 1, backgroundColor: bg }}
        {...SOURCE_ID_PROPS}
      >
        <View style={styles.tabStage}>
          {state.routes.map((route, idx) => {
            if (route.key !== focusedKey && !loadedKeys.includes(route.key)) return null;
            const descriptor = descriptors[route.key];
            if (!descriptor) return null;
            return (
              <TabSlot
                key={route.key}
                descriptor={descriptor}
                active={idx === state.index}
                reducedMotion={reducedMotion}
              />
            );
          })}
        </View>
      </AniPlayBlurSourceView>
      <FloatingCapsuleTabBar
        state={state}
        navigation={navigation}
      />
    </View>
  );
}

const Tab = createNavigatorFactory(AnilifeTabNavigator)();

const TAB_SCREEN_OPTIONS = { headerShown: false };

const MainTabs = React.memo(function MainTabs() {
  const { isDarkMode } = useThemeApp();
  const bg = (isDarkMode ? COLORS : LIGHT_COLORS).bgDeep;

  return (
    <Tab.Navigator
      backBehavior="initialRoute"
      screenOptions={TAB_SCREEN_OPTIONS}
      bg={bg}
    >
      <Tab.Screen name="Home" component={TabHomeScreen} />
      <Tab.Screen name="Schedule" component={TabScheduleScreen} />
      <Tab.Screen name="MyList" component={TabMyListScreen} />
      <Tab.Screen name="Download" component={TabDownloadScreen} />
      <Tab.Screen name="Profile" component={TabProfileScreen} />
    </Tab.Navigator>
  );
});

const RootNavigator = React.memo(function RootNavigator({ onReady, initialState } = {}) {
  const { isDarkMode, accentColor } = useThemeApp();
  const theme = isDarkMode ? COLORS : LIGHT_COLORS;

  const navTheme = React.useMemo(
    () => ({
      ...(isDarkMode ? DarkTheme : DefaultTheme),
      colors: {
        ...(isDarkMode ? DarkTheme.colors : DefaultTheme.colors),
        background: theme.bgDeep,
        card: theme.bgSurface,
        text: theme.textPrimary,
        primary: accentColor,
        border: theme.border,
      },
    }),
    [isDarkMode, accentColor, theme.bgDeep, theme.bgSurface, theme.textPrimary, theme.border]
  );

  const stackScreenOptions = React.useMemo(
    () => ({
      headerShown: false,
      contentStyle: { backgroundColor: theme.bgDeep },
      animation: Platform.OS === 'web' ? 'default' : 'ios_from_right',
      gestureEnabled: true,
      fullScreenGestureEnabled: true,
    }),
    [theme.bgDeep]
  );

  const stackScreenListeners = React.useMemo(
    () => ({
      transitionStart: (e) => {
        try {
          getAniPlayNative()?.prepareScreenTransition?.(Boolean(e?.data?.closing));
        } catch (_) { }
      },
      transitionEnd: () => {
        try {
          getAniPlayNative()?.endScreenTransition?.();
        } catch (_) { }
      },
    }),
    []
  );

  const lastBackPopAtRef = React.useRef(0);

  // Authoritative hardware-back & desktop Escape/Alt+Left guard so pushed stack routes always pop back cleanly
  React.useEffect(() => {
    const handleBackAction = () => {
      if (closeTopFastModal()) {
        return true;
      }
      if (!navigationRef.isReady()) {
        return false;
      }
      const rootState = navigationRef.getRootState();
      if (rootState && Array.isArray(rootState.routes) && rootState.index > 0) {
        const now = Date.now();
        if (now - lastBackPopAtRef.current < 180) {
          return true;
        }
        lastBackPopAtRef.current = now;
        try { getAniPlayNative()?.prepareScreenTransition?.(true); } catch (_) { }
        navigationRef.dispatch({
          ...StackActions.pop(1),
          target: rootState.key,
        });
        return true;
      }
      if (navigationRef.canGoBack()) {
        const now = Date.now();
        if (now - lastBackPopAtRef.current < 180) {
          return true;
        }
        lastBackPopAtRef.current = now;
        try { getAniPlayNative()?.prepareScreenTransition?.(true); } catch (_) { }
        navigationRef.goBack();
        return true;
      }
      const mainTabsState = rootState?.routes?.[0]?.state;
      if (mainTabsState && typeof mainTabsState.index === 'number' && mainTabsState.index > 0) {
        navigationRef.dispatch(CommonActions.navigate({ name: 'Home' }));
        return true;
      }
      return false;
    };

    const sub = typeof BackHandler?.addEventListener === 'function'
      ? BackHandler.addEventListener('hardwareBackPress', handleBackAction)
      : null;

    const onWebKey = (e) => {
      if (e.defaultPrevented) return;
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      if ((e.altKey && e.key === 'ArrowLeft') || e.key === 'BrowserBack') {
        if (handleBackAction()) e.preventDefault();
      }
    };
    const onMouseUp = (e) => {
      if (e.button === 3) {
        if (handleBackAction()) e.preventDefault();
      }
    };
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.addEventListener('keydown', onWebKey);
      window.addEventListener('mouseup', onMouseUp);
    }
    return () => {
      sub?.remove?.();
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.removeEventListener('keydown', onWebKey);
        window.removeEventListener('mouseup', onMouseUp);
      }
    };
  }, []);

  return (
    <NavigationContainer ref={navigationRef} initialState={initialState} onReady={onReady} theme={navTheme}>
      <Stack.Navigator screenOptions={stackScreenOptions} screenListeners={stackScreenListeners}>
        <Stack.Screen name="MainTabs" component={MainTabs} />
        <Stack.Screen name="Browse" getComponent={getBrowseScreen} />
        <Stack.Screen name="Detail" getComponent={getDetailScreen} />
        <Stack.Screen
          name="Player"
          getComponent={getPlayerScreen}
          options={{ gestureEnabled: false, animation: Platform.OS === 'web' ? 'default' : 'ios_from_right' }}
        />
        <Stack.Screen name="Notifications" getComponent={getNotificationsScreen} />
        <Stack.Screen name="Favorites" getComponent={getFavoritesScreen} />
        <Stack.Screen name="Watched" getComponent={getWatchedScreen} />
        <Stack.Screen name="History" getComponent={getHistoryScreen} />
        <Stack.Screen name="Settings" getComponent={getSettingsScreen} />
        <Stack.Screen name="HelpFeedback" getComponent={getHelpFeedbackScreen} />
        {isAdminEdition() ? (
          <Stack.Screen name="AdminDashboard" getComponent={getAdminDashboardScreen} />
        ) : null}
        <Stack.Screen name="Auth" getComponent={getAuthScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  );
});

export default RootNavigator;

const styles = StyleSheet.create({
  tabBarWrap: {
    position: 'absolute',
    left: 24,
    right: 24,
    alignItems: 'center',
    zIndex: 100,
  },
  capsuleShadow: {
    width: '100%',
    maxWidth: 384,
    alignSelf: 'center',
    borderRadius: 27,
    ...(Platform.OS === 'ios'
      ? {
        shadowOffset: { width: 0, height: 6 },
        shadowRadius: 12,
      }
      : {
        elevation: 0,
      }),
  },
  capsule: {
    width: '100%',
    height: 54,
    borderRadius: 27,
    overflow: 'hidden',
    position: 'relative',
  },
  capsuleBlurLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 27,
  },
  capsuleInnerRim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 26,
    borderWidth: StyleSheet.hairlineWidth,
    zIndex: 5,
  },
  tabStage: {
    flex: 1,
    position: 'relative',
    overflow: 'hidden',
  },
  iconLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trackRow: {
    flex: 1,
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    overflow: 'hidden',
    position: 'relative',
    zIndex: 6,
  },
  topSheen: {
    position: 'absolute',
    top: 0,
    left: 16,
    right: 16,
    height: 1,
    zIndex: 5,
  },
  bottomEdge: {
    position: 'absolute',
    bottom: 0,
    left: 18,
    right: 18,
    height: 1,
    zIndex: 5,
  },
  activePillWrap: {
    position: 'absolute',
    top: 5,
    bottom: 5,
    borderRadius: 22,
    overflow: 'hidden',
    zIndex: 1,
  },
  tabItem: {
    flex: 1,
    flexBasis: 0,
    minWidth: 0,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 4,
    position: 'relative',
  },
  tabInner: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1.5,
  },
  iconContainer: {
    width: 28,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  badgeDot: {
    position: 'absolute',
    top: 0,
    right: 2,
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#ef4444',
    borderWidth: 1.2,
    borderColor: '#0e0e14',
  },
  tabLabel: {
    ...TYPE.badge,
    fontSize: 9.5,
    lineHeight: 12,
    letterSpacing: 0.12,
  },
});
