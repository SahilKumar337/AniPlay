import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, NativeEventEmitter, Platform, View, Text, ScrollView, TouchableOpacity, StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as NavigationBar from 'expo-navigation-bar';
import { useFonts } from 'expo-font';
import {
  AppProvider,
  useThemeApp,
  useAuthApp,
  subscribePasswordRecovery,
} from './src/context/AppContext.jsx';
import RootNavigator, { navigationRef } from './src/navigation/RootNavigator.jsx';
import { FastModalProvider, FastModalViewport } from './src/components/MotionPrimitives.jsx';
import { TYPE } from './src/constants/theme.js';
import { requestInitialPermissions } from './src/api/permissions.js';
import { handleAuthCallbackUrl, supabase } from './src/api/supabase.js';
import {
  beginTransition,
  endTransition,
  isHomeFirstLayoutCommitted,
  markAppLaunchSettled,
  schedulePostLaunchTask,
  subscribeHomeFirstLayout,
} from './src/utils/transitionGate.js';
import { warmHaptics } from './src/utils/haptics.js';
import { startColdStartWarmup } from './src/utils/coldStartWarmup.js';
import { ensureRemoteOverridesLoaded } from './src/utils/slugMapClient.js';
import { getAniPlayNative } from './src/utils/nativeHttp.js';
import { attachForegroundUpdateCheck, checkForUpdates } from './src/utils/appUpdater.js';
import { initDeviceHeartbeat, setHeartbeatUser } from './src/utils/deviceHeartbeat.js';
import {
  isAdminEdition,
  syncAdminNativeMonitor,
  consumePendingAdminLaunch,
  pollSupabaseActivityForAdmin,
  reportAppEvent,
} from './src/api/adminService.js';
import LaunchLogoIntro from './src/components/LaunchLogoIntro.jsx';
import UpdateModal from './src/components/UpdateModal.jsx';

const USE_NATIVE_ANDROID_SIGNATURE = Platform.OS === 'android';
let hasColdLaunchIntroCompleted = USE_NATIVE_ANDROID_SIGNATURE;

if (USE_NATIVE_ANDROID_SIGNATURE) {
  try {
    SplashScreen.setOptions({ duration: 40, fade: true });
    SplashScreen.hideAsync().catch(() => {});
  } catch (_) {}
  try {
    getAniPlayNative()?.beginLaunchSignature?.();
  } catch (_) {}
} else {
  SplashScreen.preventAutoHideAsync().catch(() => {});
  try {
    SplashScreen.setOptions({ duration: 80, fade: true });
  } catch (_) {}
}

class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <View style={errStyles.container}>
          <Text style={errStyles.title}>Something went wrong</Text>
          <ScrollView style={errStyles.scroll}>
            <Text style={errStyles.msg}>{String(this.state.error?.stack || this.state.error?.message || this.state.error)}</Text>
          </ScrollView>
          <TouchableOpacity style={errStyles.btn} onPress={() => this.setState({ error: null })}>
            <Text style={errStyles.btnText}>Retry</Text>
          </TouchableOpacity>
        </View>
      );
    }
    return this.props.children;
  }
}

function isRealStoredUser() {
  try {
    if (typeof localStorage === 'undefined') return false;
    const raw = localStorage.getItem('aniplay_auth_user');
    if (!raw || raw === 'null' || raw === 'undefined') return false;
    const parsed = JSON.parse(raw);
    return Boolean(parsed && parsed.id);
  } catch (_) {
    return false;
  }
}

function AppRootInner() {
  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const { storageHydrated, user, setUser, syncWithCloud } = useAuthApp();
  const [fontsLoaded, fontError] = useFonts({
    Outfit_600SemiBold: require('./assets/fonts/Outfit_600SemiBold.ttf'),
    Outfit_700Bold: require('./assets/fonts/Outfit_700Bold.ttf'),
    Outfit_800ExtraBold: require('./assets/fonts/Outfit_800ExtraBold.ttf'),
    PlusJakartaSans_400Regular: require('./assets/fonts/PlusJakartaSans_400Regular.ttf'),
    PlusJakartaSans_500Medium: require('./assets/fonts/PlusJakartaSans_500Medium.ttf'),
    PlusJakartaSans_600SemiBold: require('./assets/fonts/PlusJakartaSans_600SemiBold.ttf'),
    PlusJakartaSans_700Bold: require('./assets/fonts/PlusJakartaSans_700Bold.ttf'),
  });
  const fontsReady = Boolean(fontsLoaded || fontError);
  const [navReady, setNavReady] = useState(false);
  const [homePainted, setHomePainted] = useState(() => isHomeFirstLayoutCommitted());
  const [mountNavigator, setMountNavigator] = useState(() => Boolean(storageHydrated));
  const splashHiddenRef = useRef(false);
  const postIntroScheduledRef = useRef(false);
  const [showLaunchIntro, setShowLaunchIntro] = useState(() => !hasColdLaunchIntroCompleted);
  const [launchIntroStarted, setLaunchIntroStarted] = useState(false);
  const [fatalRuntimeError, setFatalRuntimeError] = useState(null);
  const pendingRecoveryRef = useRef(false);

  useEffect(() => {
    const errUtils = globalThis?.ErrorUtils;
    if (!errUtils || typeof errUtils.setGlobalHandler !== 'function') return undefined;
    const prevHandler = typeof errUtils.getGlobalHandler === 'function' ? errUtils.getGlobalHandler() : null;
    errUtils.setGlobalHandler((error, isFatal) => {
      try {
        console.error('[GlobalErrorGuard]', isFatal ? 'FATAL' : 'NON_FATAL', error?.message || error);
      } catch {}
      if (isFatal) {
        SplashScreen.hideAsync().catch(() => {});
        reportAppEvent({
          eventType: 'app_error',
          severity: 'critical',
          title: 'App Fatal Runtime Error',
          body: String(error?.message || error || 'Fatal crash').slice(0, 260),
          meta: { stack: String(error?.stack || '').slice(0, 600) },
          dedupWindowMs: 60_000,
        }).catch(() => {});
        setFatalRuntimeError(error?.stack || error?.message || String(error));
        return;
      }
      if (typeof prevHandler === 'function') {
        prevHandler(error, isFatal);
      }
    });
    return () => {
      if (typeof prevHandler === 'function') {
        errUtils.setGlobalHandler(prevHandler);
      }
    };
  }, []);

  useEffect(() => {
    // Pause background startup jobs until launch entrance & initial Home mount settle cleanly
    beginTransition('app_launch', 500);
    schedulePostLaunchTask(() => {
      ensureRemoteOverridesLoaded().catch(() => {});
    }, 800);
    if (!mountNavigator) {
      const rafId = requestAnimationFrame(() => {
        setMountNavigator(true);
      });
      return () => cancelAnimationFrame(rafId);
    }
    return undefined;
  }, [mountNavigator]);

  useEffect(() => {
    if (!supabase) return undefined;
    const processUrl = async (url) => {
      try {
        const res = await handleAuthCallbackUrl(url);
        if (!res?.handled) return;
        if (res.type === 'error') {
          showToast(res.error || 'Auth link invalid or expired');
          return;
        }
        if (res.session?.user) {
          setUser(res.session.user);
        }
        if (res.type === 'recovery') {
          pendingRecoveryRef.current = true;
          if (navigationRef?.isReady?.()) {
            navigationRef.navigate('Auth', { initialMode: 'recovery' });
            pendingRecoveryRef.current = false;
          }
        } else if (res.session?.user) {
          syncWithCloud(true).catch(() => {});
          showToast('Signed in & synced!');
        }
      } catch (_) {}
    };

    try {
      Linking.getInitialURL().then((url) => { if (url) processUrl(url); }).catch(() => {});
    } catch (_) {}
    let sub = null;
    try {
      sub = Linking.addEventListener('url', ({ url }) => { if (url) processUrl(url); });
    } catch (_) {}

    const recoveryUnsub = subscribePasswordRecovery(() => {
      pendingRecoveryRef.current = true;
      if (navigationRef?.isReady?.()) {
        navigationRef.navigate('Auth', { initialMode: 'recovery' });
        pendingRecoveryRef.current = false;
      }
    });
    return () => {
      sub?.remove?.();
      recoveryUnsub();
    };
  }, [setUser, syncWithCloud, showToast]);

  const userRef = useRef(user);
  userRef.current = user;

  const schedulePostIntroTasks = useCallback(() => {
    if (postIntroScheduledRef.current) return;
    postIntroScheduledRef.current = true;
    endTransition('app_launch');
    markAppLaunchSettled();
    schedulePostLaunchTask(() => {
      warmHaptics();
      startColdStartWarmup();
    }, 180);
    schedulePostLaunchTask(() => {
      requestInitialPermissions().catch(() => {});
    }, 750);
    schedulePostLaunchTask(() => {
      attachForegroundUpdateCheck();
      checkForUpdates().catch(() => {});
      initDeviceHeartbeat();
      const curUser = userRef.current;
      reportAppEvent({
        eventType: 'app_open',
        severity: 'activity',
        title: isAdminEdition() ? 'Admin App Launched' : 'App Opened',
        body: curUser?.email ? `Signed-in (${curUser.email.split('@')[0]})` : 'Guest session',
        userId: curUser?.id || null,
        dedupKey: `open:${isAdminEdition() ? 'admin' : 'user'}`,
        dedupWindowMs: 10 * 60 * 1000,
      }).catch(() => {});
      if (isAdminEdition()) {
        syncAdminNativeMonitor().catch(() => {});
      }
    }, 1800);
  }, []);

  useEffect(() => {
    setHeartbeatUser(user?.id || null);
  }, [user?.id]);

  const handleIntroRevealStart = useCallback(() => {
    endTransition('app_launch');
    markAppLaunchSettled();
  }, []);

  const handleIntroComplete = useCallback(() => {
    hasColdLaunchIntroCompleted = true;
    setShowLaunchIntro(false);
    schedulePostIntroTasks();
  }, [schedulePostIntroTasks]);

  const hideSplashOnce = useCallback(() => {
    if (splashHiddenRef.current) return;
    splashHiddenRef.current = true;
    SplashScreen.hideAsync().catch(() => {});
    if (USE_NATIVE_ANDROID_SIGNATURE) {
      const nativeMod = getAniPlayNative();
      try {
        nativeMod?.beginLaunchSignature?.();
        nativeMod?.markLaunchAppReady?.();
      } catch (_) {}
      let stillActive = false;
      try {
        stillActive = Boolean(nativeMod?.isNativeLaunchSignatureActive?.());
      } catch (_) {}
      if (!stillActive) {
        schedulePostIntroTasks();
      }
      return;
    }
    if (!hasColdLaunchIntroCompleted) {
      setLaunchIntroStarted(true);
    } else {
      schedulePostIntroTasks();
    }
  }, [schedulePostIntroTasks]);

  useEffect(() => {
    if (!USE_NATIVE_ANDROID_SIGNATURE) return undefined;
    const nativeMod = getAniPlayNative();
    if (!nativeMod || typeof NativeEventEmitter !== 'function') return undefined;
    let sub = null;
    try {
      const emitter = new NativeEventEmitter(nativeMod);
      sub = emitter.addListener('aniplayLaunchReveal', () => {
        endTransition('app_launch');
        markAppLaunchSettled();
        schedulePostIntroTasks();
      });
    } catch (_) {}
    return () => {
      try { sub?.remove?.(); } catch (_) {}
    };
  }, [schedulePostIntroTasks]);

  // Admin APK: listen for notification taps + foreground Supabase activity cross-checks
  useEffect(() => {
    if (!isAdminEdition()) return undefined;
    const openAdminFromIntent = (payload) => {
      if (!payload?.openAdminHub) return;
      if (!navigationRef?.isReady?.()) return;
      const initialTab = payload.ticketId > 0 || payload.eventType === 'feedback' ? 1 : 0;
      navigationRef.navigate('AdminDashboard', {
        initialTab,
        highlightEventId: payload.eventId || 0,
        highlightTicketId: payload.ticketId || 0,
      });
    };

    const nativeMod = getAniPlayNative();
    let launchSub = null;
    try {
      if (nativeMod && typeof NativeEventEmitter === 'function') {
        const emitter = new NativeEventEmitter(nativeMod);
        launchSub = emitter.addListener('aniplayAdminLaunch', openAdminFromIntent);
      }
    } catch (_) {}

    const checkPendingTimer = setTimeout(() => {
      consumePendingAdminLaunch().then((p) => {
        if (p) openAdminFromIntent(p);
      }).catch(() => {});
    }, 900);

    const supaTimer = setInterval(() => {
      pollSupabaseActivityForAdmin({ notifyNative: true }).catch(() => {});
    }, 25_000);

    return () => {
      clearTimeout(checkPendingTimer);
      clearInterval(supaTimer);
      try { launchSub?.remove?.(); } catch (_) {}
    };
  }, []);

  useEffect(() => subscribeHomeFirstLayout(() => {
    setHomePainted(true);
  }), []);

  useEffect(() => {
    if (!navReady || homePainted) return undefined;
    const t = setTimeout(() => setHomePainted(true), 480);
    return () => clearTimeout(t);
  }, [navReady, homePainted]);

  useEffect(() => {
    if (storageHydrated && mountNavigator && navReady && fontsReady && homePainted) {
      hideSplashOnce();
    }
  }, [storageHydrated, mountNavigator, navReady, fontsReady, homePainted, hideSplashOnce]);

  useEffect(() => {
    const safetyTimer = setTimeout(hideSplashOnce, 750);
    const introFallbackTimer = setTimeout(() => {
      hasColdLaunchIntroCompleted = true;
      setShowLaunchIntro(false);
      schedulePostIntroTasks();
    }, 2400);
    return () => {
      clearTimeout(safetyTimer);
      clearTimeout(introFallbackTimer);
    };
  }, [hideSplashOnce, schedulePostIntroTasks]);

  const handleNavReady = useCallback(() => {
    setNavReady(true);
    try {
      if (pendingRecoveryRef.current && navigationRef?.isReady?.()) {
        pendingRecoveryRef.current = false;
        navigationRef.navigate('Auth', { initialMode: 'recovery' });
      }
      if (isAdminEdition()) {
        consumePendingAdminLaunch().then((p) => {
          if (p?.openAdminHub && navigationRef?.isReady?.()) {
            const initialTab = p.ticketId > 0 || p.eventType === 'feedback' ? 1 : 0;
            navigationRef.navigate('AdminDashboard', {
              initialTab,
              highlightEventId: p.eventId || 0,
              highlightTicketId: p.ticketId || 0,
            });
          }
        }).catch(() => {});
      }
    } catch (_) {}
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    try {
      if (typeof NavigationBar?.setBackgroundColorAsync === 'function') {
        NavigationBar.setBackgroundColorAsync('transparent').catch(() => {});
      }
      if (typeof NavigationBar?.setStyle === 'function') {
        NavigationBar.setStyle(isDarkMode ? 'light' : 'dark');
      } else if (typeof NavigationBar?.setButtonStyleAsync === 'function') {
        NavigationBar.setButtonStyleAsync(isDarkMode ? 'light' : 'dark').catch(() => {});
      }
    } catch (_) {}
  }, [isDarkMode]);

  const initialNavState = useMemo(() => {
    if (!storageHydrated) return undefined;
    let firstDone = false;
    try {
      if (typeof localStorage !== 'undefined') {
        firstDone = localStorage.getItem('aniplay_first_launch_v2') === '1';
      }
    } catch (_) {}

    const loggedIn = Boolean(user?.id) || isRealStoredUser();
    if (!firstDone && !loggedIn) {
      return {
        index: 1,
        routes: [
          { name: 'MainTabs' },
          { name: 'Auth', params: { isFirstLaunch: true } },
        ],
      };
    }
    return undefined;
  }, [storageHydrated]);

  useEffect(() => {
    if (!storageHydrated) return;
    try {
      if (typeof localStorage !== 'undefined' && localStorage.getItem('aniplay_first_launch_v2') !== '1') {
        localStorage.setItem('aniplay_first_launch_v2', '1');
      }
    } catch (_) {}
  }, [storageHydrated]);

  const stageBg = storageHydrated ? (isDarkMode ? '#04040a' : '#F3F4F8') : '#04040a';

  if (fatalRuntimeError) {
    const recoveryText = isDarkMode ? '#ffffff' : '#0f172a';
    const recoveryBoxBg = isDarkMode ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.06)';
    const recoveryErrColor = isDarkMode ? '#fca5a5' : '#b91c1c';
    return (
      <View style={[errStyles.rootStage, { backgroundColor: stageBg, padding: 24, justifyContent: 'center' }]}>
        <StatusBar style={isDarkMode ? 'light' : 'dark'} backgroundColor="transparent" translucent />
        <Text style={[TYPE.screenTitleCompact, { color: recoveryText, marginBottom: 10 }]}>
          AniPlay Startup Recovery
        </Text>
        <ScrollView style={{ maxHeight: 260, backgroundColor: recoveryBoxBg, borderRadius: 12, padding: 12, marginBottom: 16 }}>
          <Text style={{ color: recoveryErrColor, fontSize: 12, fontFamily: 'monospace' }}>
            {String(fatalRuntimeError)}
          </Text>
        </ScrollView>
        <TouchableOpacity
          onPress={() => {
            setFatalRuntimeError(null);
            setMountNavigator(true);
          }}
          style={{ backgroundColor: '#7C3AED', borderRadius: 12, paddingVertical: 12, alignItems: 'center' }}
        >
          <Text style={[TYPE.button, { color: '#fff' }]}>Retry Launch</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={[errStyles.rootStage, { backgroundColor: stageBg }]}>
      <StatusBar style={isDarkMode ? 'light' : 'dark'} backgroundColor="transparent" translucent />
      <AppErrorBoundary>
        {storageHydrated && mountNavigator ? (
          <RootNavigator initialState={initialNavState} onReady={handleNavReady} />
        ) : (
          <View style={errStyles.rootPlaceholder} />
        )}
      </AppErrorBoundary>
      {showLaunchIntro ? (
        <LaunchLogoIntro
          start={launchIntroStarted}
          onRevealStart={handleIntroRevealStart}
          onComplete={handleIntroComplete}
        />
      ) : null}
    </View>
  );
}

export default function App() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <View collapsable={false} style={errStyles.rootStage}>
          <BottomSheetModalProvider>
            <AppProvider>
              <FastModalProvider>
                <View collapsable={false} style={errStyles.rootStage}>
                  <AppRootInner />
                  <FastModalViewport />
                  <UpdateModal />
                </View>
              </FastModalProvider>
            </AppProvider>
          </BottomSheetModalProvider>
        </View>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const errStyles = StyleSheet.create({
  rootStage: { flex: 1, position: 'relative', backgroundColor: '#04040a' },
  rootPlaceholder: { flex: 1, backgroundColor: '#04040a' },
  container: { flex: 1, backgroundColor: '#04040a', padding: 24, justifyContent: 'center', gap: 16 },
  title: { ...TYPE.screenTitle, color: '#ef4444' },
  scroll: { maxHeight: 340, backgroundColor: '#12121c', borderRadius: 12, padding: 12 },
  msg: { ...TYPE.bodyCompact, color: '#f2f2f8', fontSize: 12 },
  btn: { backgroundColor: '#6C63FF', paddingVertical: 12, borderRadius: 999, alignItems: 'center' },
  btnText: { ...TYPE.button, color: '#fff', fontSize: 15 },
});
