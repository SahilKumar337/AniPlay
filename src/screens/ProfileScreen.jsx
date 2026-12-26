import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  ActivityIndicator,
  RefreshControl,
  Linking,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import {
  User as UserIcon,
  Bookmark,
  Heart,
  Clock,
  Sparkles,
  Settings,
  Bell,
  Info,
  Shield,
  LogOut,
  Trash2,
  ChevronRight,
  Cloud,
  Edit3,
  Camera,
  RotateCcw,
  RefreshCw,
  Share2,
  ShieldCheck,
  LifeBuoy,
  ExternalLink,
} from 'lucide-react-native';
import { useNavigation } from '@react-navigation/native';
import {
  useThemeApp,
  useAuthApp,
  useSyncStatus,
  useWatchlistApp,
  useFavoritesApp,
  useRecentlyViewedApp,
  useBackupActions,
  useUnreadNotifications,
} from '../context/AppContext.jsx';
import { useResponsiveLayout } from '../utils/responsive.js';
import { cloudSignOut, fetchUserProfile, updateUserNickname, saveAvatarToProfile } from '../api/supabase.js';
import {
  fetchOncePerSession,
  getSessionValue,
  hasSessionFetched,
  setSessionValue,
} from '../utils/sessionMemory.js';
import AniPlayLogo from '../components/AniPlayLogo.jsx';
import OfficialDevBadge from '../components/OfficialDevBadge.jsx';
import AppTopBar from '../components/AppTopBar.jsx';
import {
  isOfficialDevUser,
  isBrandLogoAvatar,
  BRAND_AVATAR_PRESET,
} from '../utils/officialIdentity.js';
import ConfirmActionModal from '../components/ConfirmActionModal.jsx';
import {
  SpringPressable,
  FadeImage,
  FloatingCircleButton,
  FastPopupModal,
  FrostedModalSurface,
  FluidSkeletonBox,
} from '../components/MotionPrimitives.jsx';
import { PremiumButton } from '../components/PremiumUI.jsx';
import { getThemePalette, RADIUS, hexToRgba, FONTS, TYPE } from '../constants/theme.js';
import { getAniPlayNative } from '../utils/nativeHttp.js';
import { haptic } from '../utils/haptics.js';
import {
  checkForUpdates,
  subscribeUpdater,
  getUpdaterState,
} from '../utils/appUpdater.js';
import { shareAniPlayApp } from '../utils/shareAniPlay.js';
import { isAdminEdition } from '../api/adminService.js';

const APP_VERSION = require('../../app.json')?.expo?.version || '5.0.0';

const AVATAR_GRADIENTS = [
  { id: 'accent', colors: null },
  { id: 'preset-violet', colors: ['#7c3aed', '#4f46e5'] },
  { id: 'preset-rose', colors: ['#e11d48', '#be123c'] },
  { id: 'preset-emerald', colors: ['#10b981', '#047857'] },
  { id: 'preset-sky', colors: ['#0ea5e9', '#0369a1'] },
  { id: 'preset-amber', colors: ['#f59e0b', '#b45309'] },
  { id: 'preset-pink', colors: ['#ec4899', '#be185d'] },
];

const isCustomAvatarImage = (val) =>
  typeof val === 'string' && /^(data:image\/|https?:\/\/|file:\/\/|content:\/\/)/i.test(val.trim());

export default function ProfileScreen() {
  const navigation = useNavigation();
  const { padH, tabBottomPad } = useResponsiveLayout();
  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const { user, setUser, syncWithCloud, storageHydrated } = useAuthApp();
  const isSyncing = useSyncStatus();
  const unreadCount = useUnreadNotifications();
  const { watchlist } = useWatchlistApp();
  const { favorites } = useFavoritesApp();
  const { recentlyViewed } = useRecentlyViewedApp();
  const { resetAllData } = useBackupActions();
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);

  const initialLocalProf = getSessionValue('profile_local_session');
  const [nickname, setNickname] = useState(() => initialLocalProf?.nickname || 'Anime Fan');
  const [avatarPreset, setAvatarPreset] = useState(() => initialLocalProf?.avatar || 'accent');
  const [editModal, setEditModal] = useState(false);
  const [nickDraft, setNickDraft] = useState('');
  const [nickError, setNickError] = useState('');
  const [avatarDraft, setAvatarDraft] = useState('accent');
  const [pickingAvatar, setPickingAvatar] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [confirmKind, setConfirmKind] = useState(null);
  const lastConfirmKindRef = useRef('reset');
  if (confirmKind) lastConfirmKindRef.current = confirmKind;
  const activeConfirmKind = confirmKind || lastConfirmKindRef.current;
  const [infoModal, setInfoModal] = useState(null);
  const lastInfoModalRef = useRef('about');
  if (infoModal) lastInfoModalRef.current = infoModal;
  const activeInfoModal = infoModal || lastInfoModalRef.current;
  const [tapCount, setTapCount] = useState(0);

  const isOfficialDev = isOfficialDevUser(user?.id);
  const usingBrandAvatar = isBrandLogoAvatar(avatarPreset, user?.id);
  const draftUsesBrandAvatar = isBrandLogoAvatar(avatarDraft, user?.id);

  const cloudProfileKey = user?.id ? `profile_cloud_${user.id}` : null;
  const diskCloudProfile = useMemo(() => {
    if (!user?.id) return null;
    try {
      const raw = localStorage.getItem(`aniplay_cloud_profile_${user.id}`);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }, [user?.id]);
  const [refreshing, setRefreshing] = useState(false);
  const [profileLoading, setProfileLoading] = useState(() =>
    Boolean(user?.id && !(cloudProfileKey && hasSessionFetched(cloudProfileKey)) && !diskCloudProfile)
  );
  const [updaterState, setUpdaterState] = useState(() => getUpdaterState());
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  useEffect(() => subscribeUpdater(setUpdaterState), []);

  useEffect(() => {
    let active = true;

    let localProf = getSessionValue('profile_local_session');
    if (!localProf) {
      try {
        localProf = JSON.parse(localStorage.getItem('aniplay_local_profile') || '{}');
        setSessionValue('profile_local_session', localProf, true);
      } catch (_) {
        localProf = {};
      }
    }
    if (localProf?.nickname) setNickname(localProf.nickname);
    if (localProf?.avatar) setAvatarPreset(localProf.avatar);

    if (user?.id) {
      const cKey = `profile_cloud_${user.id}`;
      if (hasSessionFetched(cKey)) {
        const cachedCloud = getSessionValue(cKey);
        if (cachedCloud?.nickname) setNickname(cachedCloud.nickname);
        if (cachedCloud?.avatar_url) setAvatarPreset(cachedCloud.avatar_url);
        setProfileLoading(false);
        return undefined;
      }

      if (diskCloudProfile) {
        setSessionValue(cKey, diskCloudProfile, true);
        if (diskCloudProfile?.nickname) setNickname(diskCloudProfile.nickname);
        if (diskCloudProfile?.avatar_url) setAvatarPreset(diskCloudProfile.avatar_url);
        setProfileLoading(false);
        return undefined;
      }

      if (!(navigation.isFocused ? navigation.isFocused() : true)) {
        return undefined;
      }

      setProfileLoading(true);
      fetchOncePerSession(cKey, () => fetchUserProfile(user.id), { cacheEmpty: true })
        .then((p) => {
          if (!active) return;
          if (p) {
            try { localStorage.setItem(`aniplay_cloud_profile_${user.id}`, JSON.stringify(p)); } catch (_) {}
          }
          if (p?.nickname) setNickname(p.nickname);
          if (p?.avatar_url) setAvatarPreset(p.avatar_url);
        })
        .catch(() => { })
        .finally(() => {
          if (active) setProfileLoading(false);
        });
    } else {
      setProfileLoading(false);
    }

    return () => { active = false; };
  }, [user?.id, diskCloudProfile, navigation]);

  useEffect(() => {
    if (isSyncing) return;
    try {
      const prof = JSON.parse(localStorage.getItem('aniplay_local_profile') || '{}');
      setSessionValue('profile_local_session', prof, true);
      if (prof.nickname) setNickname(prof.nickname);
      if (prof.avatar) setAvatarPreset(prof.avatar);
    } catch (_) { }
  }, [isSyncing]);

  const avatarColors = useMemo(() => {
    const found = AVATAR_GRADIENTS.find((p) => p.id === avatarPreset);
    return found?.colors || [accentColor, '#818cf8'];
  }, [avatarPreset, accentColor]);

  const draftAvatarColors = useMemo(() => {
    const found = AVATAR_GRADIENTS.find((p) => p.id === avatarDraft);
    return found?.colors || [accentColor, '#818cf8'];
  }, [avatarDraft, accentColor]);

  const openEditProfile = () => {
    setNickDraft(nickname);
    setAvatarDraft(avatarPreset);
    setNickError('');
    setEditModal(true);
  };

  const handlePickGalleryAvatar = async () => {
    if (pickingAvatar) return;
    const Native = getAniPlayNative();
    if (!Native?.pickAvatarImage) {
      showToast('Gallery picker requires native build');
      return;
    }
    setPickingAvatar(true);
    try {
      haptic.light();
      const dataUrl = await Native.pickAvatarImage();
      if (dataUrl && typeof dataUrl === 'string') {
        setAvatarDraft(dataUrl);
      }
    } catch (err) {
      console.warn('[AvatarPicker] failed:', err?.message || err);
      showToast(err?.message || 'Could not load selected image');
    } finally {
      setPickingAvatar(false);
    }
  };

  const handleSaveProfile = async () => {
    const clean = nickDraft.trim();
    if (clean.length < 2) {
      setNickError('Display name must be at least 2 characters.');
      return;
    }
    setSavingProfile(true);
    setNickError('');
    try {
      setNickname(clean);
      setAvatarPreset(avatarDraft);
      const updatedProf = { nickname: clean, avatar: avatarDraft };
      setSessionValue('profile_local_session', updatedProf, true);
      try {
        localStorage.setItem('aniplay_local_profile', JSON.stringify(updatedProf));
      } catch (_) { }
      if (user?.id) {
        await Promise.allSettled([
          updateUserNickname(clean),
          saveAvatarToProfile(avatarDraft),
        ]);
      }
      setEditModal(false);
      showToast('Profile updated');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleConfirmAction = async () => {
    const kind = confirmKind;
    setConfirmKind(null);
    if (kind === 'logout') {
      await cloudSignOut().catch(() => { });
      setUser(null);
      showToast('Signed out from cloud');
    } else if (kind === 'reset') {
      haptic.heavy();
      resetAllData();
    }
  };

  const handleManualUpdateCheck = async () => {
    if (checkingUpdate) return;
    haptic.light();
    setCheckingUpdate(true);
    try {
      const res = await checkForUpdates({ manual: true });
      if (res?.status === 'available' && res?.updateInfo?.latestVersion) {
        showToast(`Update v${res.updateInfo.latestVersion} available`);
      } else if (res?.status === 'up_to_date') {
        showToast(`AniPlay v${res.currentVersion || APP_VERSION} is up to date`);
      } else {
        showToast(res?.error || 'Could not reach GitHub update server');
      }
    } catch (_) {
      showToast('Could not check for updates');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleVersionTap = () => {
    const next = tapCount + 1;
    setTapCount(next);
    if (next >= 7) {
      setTapCount(0);
      showToast(`AniPlay Native v${updaterState?.currentVersion || APP_VERSION} · Hermes + Media3`);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.bgDeep }]}>
      <AppTopBar
        title={nickname}
        titleBadge={isOfficialDev ? <OfficialDevBadge size="md" /> : null}
        subtitle={
          isOfficialDev
            ? 'Official AniPlay Developer'
            : user
              ? 'Cloud Synced Member'
              : 'Local Guest Mode'
        }
        isDarkMode={isDarkMode}
        accentColor={accentColor}
        padH={padH}
        leftIcon={
          <SpringPressable
            scaleTo={0.92}
            accessibilityRole="button"
            accessibilityLabel="Edit profile avatar"
            onPress={openEditProfile}
          >
            {usingBrandAvatar ? (
              <AniPlayLogo size={38} style={styles.brandAvatarLogo} />
            ) : isCustomAvatarImage(avatarPreset) ? (
              <FadeImage
                source={{ uri: avatarPreset }}
                style={styles.avatarCircle}
                resizeMode="cover"
                isDarkMode={isDarkMode}
                placeholderColor={theme.imagePlaceholder}
                recyclingKey="prof_avatar"
              />
            ) : (
              <LinearGradient colors={avatarColors} style={styles.avatarCircle}>
                {nickname ? (
                  <Text style={styles.avatarLetter}>{nickname.charAt(0).toUpperCase()}</Text>
                ) : (
                  <UserIcon size={22} color="#fff" />
                )}
              </LinearGradient>
            )}
          </SpringPressable>
        }
        rightContent={
          <FloatingCircleButton
            isDarkMode={isDarkMode}
            size={38}
            accentColor={accentColor}
            accessibilityLabel="Edit profile"
            onPress={openEditProfile}
          >
            <Edit3 size={16} color={theme.textPrimary} />
          </FloatingCircleButton>
        }
      />

      <View style={styles.container}>
        {!storageHydrated || profileLoading ? (
          <View style={{ paddingHorizontal: padH, paddingTop: 16, gap: 16 }}>
            <FluidSkeletonBox width="100%" height={84} borderRadius={20} isDarkMode={isDarkMode} />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              {[1, 2, 3].map((k) => (
                <View key={k} style={{ flex: 1 }}>
                  <FluidSkeletonBox width="100%" height={74} borderRadius={16} isDarkMode={isDarkMode} />
                </View>
              ))}
            </View>
            <FluidSkeletonBox width="100%" height={180} borderRadius={18} isDarkMode={isDarkMode} />
          </View>
        ) : (
          <ScrollView
            showsVerticalScrollIndicator={false}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={async () => {
                  setRefreshing(true);
                  try {
                    if (user?.id) {
                      const [p, syncRes] = await Promise.all([
                        fetchOncePerSession(`profile_cloud_${user.id}`, () => fetchUserProfile(user.id), { force: true, cacheEmpty: true }).catch(() => null),
                        syncWithCloud(true).catch((err) => ({ error: err?.message || 'Cloud sync failed' })),
                      ]);
                      if (p) {
                        try { localStorage.setItem(`aniplay_cloud_profile_${user.id}`, JSON.stringify(p)); } catch (_) {}
                        if (p.nickname) setNickname(p.nickname);
                        if (p.avatar_url) setAvatarPreset(p.avatar_url);
                      }
                      if (syncRes?.error) {
                        showToast(syncRes.error);
                      } else {
                        showToast(p ? 'Profile & cloud synced' : 'Could not reach cloud server');
                      }
                    } else {
                      try {
                        const prof = JSON.parse(localStorage.getItem('aniplay_local_profile') || '{}');
                        if (prof.nickname) setNickname(prof.nickname);
                        if (prof.avatar) setAvatarPreset(prof.avatar);
                      } catch (_) {}
                      showToast('Profile refreshed');
                    }
                  } finally {
                    setRefreshing(false);
                  }
                }}
                tintColor={accentColor}
                colors={[accentColor]}
              />
            }
            contentContainerStyle={{
              paddingHorizontal: padH,
              paddingTop: 16,
              paddingBottom: tabBottomPad,
              gap: 18,
              flexGrow: 1,
            }}
          >
            {user ? (
              <View style={[styles.cloudActiveCard, { borderColor: 'rgba(56,189,248,0.25)' }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1, minWidth: 0 }}>
                  <LinearGradient
                    colors={['#0ea5e9', '#2563eb']}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={styles.cloudActiveIcon}
                  >
                    <Cloud size={17} color="#ffffff" />
                  </LinearGradient>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[styles.cloudActiveTitle, { color: theme.textPrimary }]}>Cloud Active</Text>
                    <Text numberOfLines={1} style={styles.cloudActiveEmail}>{user.email}</Text>
                  </View>
                </View>

                <PremiumButton
                  title={isSyncing ? 'Syncing' : 'Sync'}
                  loading={isSyncing}
                  variant="subtle"
                  pill
                  size="xs"
                  isDarkMode={isDarkMode}
                  accentColor="#0ea5e9"
                  hapticType="selection"
                  onPress={() =>
                    syncWithCloud(true)
                      .then((res) => showToast(res?.error ? res.error : 'Cloud sync completed!'))
                      .catch((err) => showToast(err?.message || 'Cloud sync failed'))
                  }
                />
              </View>
            ) : (
              <LinearGradient
                colors={[hexToRgba(accentColor, 0.14), 'rgba(99,102,241,0.06)']}
                style={[styles.guestCloudCard, { borderColor: hexToRgba(accentColor, 0.25) }]}
              >
                <View style={styles.guestCloudHeader}>
                  <Cloud size={16} color={accentColor} />
                  <Text style={[styles.guestCloudTitle, { color: theme.textPrimary }]}>Backup & Sync</Text>
                </View>
                <Text style={[styles.guestCloudSub, { color: theme.textSecondary }]}>
                  Keep your watchlist, favorites, and watch progress safe across devices.
                </Text>
                <PremiumButton
                  title="Sign Up / Log In"
                  variant="primary"
                  pill
                  size="md"
                  fullWidth
                  isDarkMode={isDarkMode}
                  accentColor={accentColor}
                  onPress={() => navigation.navigate('Auth')}
                  style={{ marginTop: 4 }}
                />
              </LinearGradient>
            )}

            <View style={styles.statsRow}>
              {[
                { label: 'My List', count: watchlist.length, grad: ['#818cf8', '#4f46e5'], icon: Bookmark, onPress: () => navigation.navigate('MyList') },
                { label: 'Favorites', count: favorites.length, grad: ['#fb7185', '#e11d48'], icon: Heart, onPress: () => navigation.navigate('Favorites') },
                { label: 'History', count: recentlyViewed.length, grad: ['#38bdf8', '#0284c7'], icon: Clock, onPress: () => navigation.navigate('History') },
              ].map((stat) => {
                const IconComp = stat.icon;
                return (
                  <SpringPressable
                    key={stat.label}
                    scaleTo={0.95}
                    onPress={() => { haptic.light(); stat.onPress(); }}
                    style={[styles.statCard, { backgroundColor: theme.bgCard, borderColor: theme.border }]}
                  >
                    <LinearGradient
                      colors={stat.grad}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 1 }}
                      style={styles.statIcon}
                    >
                      <IconComp size={17} color="#ffffff" />
                    </LinearGradient>
                    <Text style={[styles.statNum, { color: theme.textPrimary }]}>{stat.count}</Text>
                    <Text style={[styles.statLabel, { color: theme.textSecondary }]}>{stat.label}</Text>
                  </SpringPressable>
                );
              })}
            </View>

            <View style={styles.menuStack}>
              {[
                isAdminEdition()
                  ? {
                    title: 'Admin Command Center',
                    sub: 'Live events, feedback inbox, active users & alerts',
                    badge: 'ADMIN',
                    color: '#a855f7',
                    grad: ['#7c3aed', '#ec4899'],
                    highlight: true,
                    icon: ShieldCheck,
                    onPress: () => navigation.navigate('AdminDashboard', { initialTab: 0 }),
                  }
                  : null,
                {
                  title: "What's New",
                  sub: 'Release notes & highlights',
                  badge: `v${APP_VERSION}`,
                  color: '#f59e0b',
                  grad: ['#fbbf24', '#ea580c'],
                  highlight: true,
                  icon: Sparkles,
                  onPress: () => setInfoModal('whatsnew'),
                },
                {
                  title: 'Settings',
                  sub: 'Player, Theme, Subtitles & Backup',
                  color: accentColor,
                  grad: ['#818cf8', '#7c3aed'],
                  icon: Settings,
                  onPress: () => navigation.navigate('Settings'),
                },
                {
                  title: 'Help & Feedback',
                  sub: 'Report issues, request anime & check dev replies',
                  color: '#06b6d4',
                  grad: ['#06b6d4', '#3b82f6'],
                  icon: LifeBuoy,
                  onPress: () => navigation.navigate('HelpFeedback', { initialTab: 'send' }),
                },
                {
                  title: 'Check for Updates',
                  sub: checkingUpdate
                    ? 'Checking GitHub releases...'
                    : updaterState?.updateInfo
                      ? `Tap to install v${updaterState.updateInfo.latestVersion}`
                      : `Installed v${updaterState?.currentVersion || APP_VERSION} · GitHub Releases`,
                  ...(updaterState?.updateInfo ? { badge: `v${updaterState.updateInfo.latestVersion}`, highlight: true } : {}),
                  color: '#34d399',
                  grad: ['#34d399', '#059669'],
                  icon: RefreshCw,
                  onPress: handleManualUpdateCheck,
                },
                {
                  title: 'Notifications',
                  sub: 'Airing alerts & reminders',
                  badge: unreadCount > 0 ? String(unreadCount) : null,
                  color: '#818cf8',
                  grad: ['#6366f1', '#ec4899'],
                  icon: Bell,
                  onPress: () => navigation.navigate('Notifications'),
                },
                {
                  title: 'Share AniPlay',
                  sub: 'Send the ad-free APK link to friends',
                  color: '#ec4899',
                  grad: ['#ec4899', '#7c3aed'],
                  icon: Share2,
                  onPress: () => {
                    shareAniPlayApp().catch(() => showToast('Could not open share sheet'));
                  },
                },
                {
                  title: 'About AniPlay',
                  sub: 'App engine & architecture',
                  color: '#38bdf8',
                  grad: ['#38bdf8', '#2563eb'],
                  icon: Info,
                  onPress: () => setInfoModal('about'),
                },
                {
                  title: 'Privacy Policy',
                  sub: 'Local storage & cloud privacy',
                  color: '#10b981',
                  grad: ['#34d399', '#0f766e'],
                  icon: Shield,
                  onPress: () => setInfoModal('privacy'),
                },
                user
                  ? {
                    title: 'Sign Out from Cloud',
                    sub: 'Disconnect cloud sync',
                    color: '#06b6d4',
                    grad: ['#22d3ee', '#0284c7'],
                    icon: LogOut,
                    onPress: () => setConfirmKind('logout'),
                  }
                  : null,
                {
                  title: 'Clear Cache & Reset',
                  sub: 'Reset local data & settings',
                  color: theme.danger,
                  grad: ['#f87171', '#dc2626'],
                  icon: Trash2,
                  destructive: true,
                  onPress: () => setConfirmKind('reset'),
                },
              ]
                .filter(Boolean)
                .map((row) => {
                  const IconComp = row.icon;
                  return (
                    <SpringPressable
                      key={row.title}
                      scaleTo={0.98}
                      onPress={() => { haptic.light(); row.onPress(); }}
                      style={[
                        styles.menuCard,
                        {
                          backgroundColor: row.highlight ? hexToRgba(accentColor, 0.12) : theme.bgCard,
                          borderColor: row.highlight ? hexToRgba(accentColor, 0.32) : theme.border,
                        },
                      ]}
                    >
                      <LinearGradient
                        colors={row.grad}
                        start={{ x: 0, y: 0 }}
                        end={{ x: 1, y: 1 }}
                        style={styles.menuIcon}
                      >
                        <IconComp size={18} color="#ffffff" />
                      </LinearGradient>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={[styles.menuTitle, { color: row.destructive ? theme.danger : theme.textPrimary }]}>
                          {row.title}
                        </Text>
                        <Text numberOfLines={1} style={[styles.menuSub, { color: theme.textSecondary }]}>
                          {row.sub}
                        </Text>
                      </View>
                      {row.badge ? (
                        <View style={[styles.menuBadge, { backgroundColor: row.color }]}>
                          <Text style={[TYPE.badge, { color: '#ffffff', fontSize: 10.5 }]}>{row.badge}</Text>
                        </View>
                      ) : null}
                      <ChevronRight size={17} color={theme.textMuted} />
                    </SpringPressable>
                  );
                })}
            </View>

            <SpringPressable scaleTo={0.98} onPress={handleVersionTap} style={styles.footerVersion}>
              <Text style={[TYPE.label, { color: theme.textSecondary, fontSize: 11.5 }]}>
                AniPlay Native v{APP_VERSION}{isAdminEdition() ? ' · Admin Edition' : ''}
              </Text>
              <Text style={[TYPE.meta, { color: theme.textMuted, fontSize: 11, marginTop: 2 }]}>
                Native Android Streaming Experience
              </Text>
            </SpringPressable>
          </ScrollView>
        )}
      </View>

      {/* Edit Profile Modal */}
      <FastPopupModal visible={editModal} onRequestClose={() => setEditModal(false)}>
        <FrostedModalSurface
          variant="popup"
          isDarkMode={isDarkMode}
          accentColor={accentColor}
          borderRadius={22}
          blurRadius={24}
          style={{ width: '100%' }}
          innerStyle={styles.dialogCard}
        >
          <Text style={[styles.dialogTitle, { color: theme.textPrimary }]}>Edit Profile</Text>

          <View style={styles.editAvatarRow}>
            <SpringPressable scaleTo={0.93} onPress={handlePickGalleryAvatar} style={styles.editAvatarPreviewWrap}>
              {draftUsesBrandAvatar ? (
                <AniPlayLogo size={62} style={styles.editBrandAvatar} />
              ) : isCustomAvatarImage(avatarDraft) ? (
                <FadeImage
                  source={{ uri: avatarDraft }}
                  style={styles.editAvatarImg}
                  resizeMode="cover"
                  isDarkMode={isDarkMode}
                  placeholderColor={theme.imagePlaceholder}
                  recyclingKey="prof_draft_avatar"
                />
              ) : (
                <LinearGradient colors={draftAvatarColors} style={styles.editAvatarImg}>
                  <Text style={styles.editAvatarLetter}>
                    {(nickDraft.trim() || nickname || 'A').charAt(0).toUpperCase()}
                  </Text>
                </LinearGradient>
              )}
              <View style={[styles.editCameraBadge, { backgroundColor: accentColor, borderColor: theme.bgCard }]}>
                {pickingAvatar ? (
                  <ActivityIndicator size={11} color="#fff" />
                ) : (
                  <Camera size={12} color="#fff" />
                )}
              </View>
            </SpringPressable>

            <View style={{ flex: 1, gap: 7 }}>
              <PremiumButton
                title={pickingAvatar ? 'Opening Gallery...' : 'Choose from Gallery'}
                variant="subtle"
                size="sm"
                loading={pickingAvatar}
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                leftIcon={<Camera size={14} color={isDarkMode ? theme.accentLight : theme.accentDeep} />}
                onPress={handlePickGalleryAvatar}
              />

              {isCustomAvatarImage(avatarDraft) || draftUsesBrandAvatar ? (
                <PremiumButton
                  title="Use Color Preset"
                  variant="secondary"
                  size="sm"
                  hapticType="selection"
                  isDarkMode={isDarkMode}
                  accentColor={accentColor}
                  leftIcon={<RotateCcw size={13} color={theme.textSecondary} />}
                  onPress={() => setAvatarDraft('accent')}
                />
              ) : (
                <Text style={[TYPE.meta, { color: theme.textMuted }]}>
                  Pick a photo or choose a color below
                </Text>
              )}
            </View>
          </View>

          <View style={{ gap: 5 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={[styles.settingSubLabel, { color: theme.textSecondary }]}>Display Name</Text>
              <Text style={[TYPE.meta, TYPE.numeric, { color: theme.textMuted, fontSize: 11 }]}>
                {nickDraft.length}/28
              </Text>
            </View>
            <TextInput
              value={nickDraft}
              onChangeText={(txt) => {
                setNickDraft(txt);
                if (nickError) setNickError('');
              }}
              maxLength={28}
              returnKeyType="done"
              onSubmitEditing={handleSaveProfile}
              placeholder="Display name"
              placeholderTextColor={theme.textMuted}
              style={[
                styles.dialogInput,
                {
                  color: theme.textPrimary,
                  backgroundColor: isDarkMode ? 'rgba(255,255,255,0.07)' : 'rgba(255,255,255,0.62)',
                  borderColor: nickError ? theme.danger : (isDarkMode ? 'rgba(255,255,255,0.14)' : theme.border),
                },
              ]}
            />
            {nickError ? (
              <Text style={[TYPE.meta, { color: theme.danger }]}>{nickError}</Text>
            ) : null}
          </View>

          <Text style={[styles.settingSubLabel, { color: theme.textSecondary }]}>Avatar Style</Text>
          <View style={styles.swatchRow}>
            {isOfficialDev ? (
              <SpringPressable
                scaleTo={0.9}
                accessibilityLabel="Use official AniPlay app logo avatar"
                onPress={() => setAvatarDraft(BRAND_AVATAR_PRESET)}
                style={[
                  styles.avatarPresetWrap,
                  { borderColor: draftUsesBrandAvatar ? theme.textPrimary : 'transparent' },
                ]}
              >
                <AniPlayLogo size={26} style={styles.avatarPresetDot} />
              </SpringPressable>
            ) : null}
            {AVATAR_GRADIENTS.map((preset) => {
              const cols = preset.colors || [accentColor, '#818cf8'];
              const active = avatarDraft === preset.id;
              return (
                <SpringPressable
                  key={preset.id}
                  scaleTo={0.9}
                  onPress={() => setAvatarDraft(preset.id)}
                  style={[
                    styles.avatarPresetWrap,
                    { borderColor: active ? theme.textPrimary : 'transparent' },
                  ]}
                >
                  <LinearGradient colors={cols} style={styles.avatarPresetDot} />
                </SpringPressable>
              );
            })}
          </View>
          <View style={styles.dialogBtns}>
            <PremiumButton
              title="Cancel"
              variant="secondary"
              size="sm"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              onPress={() => setEditModal(false)}
            />
            <PremiumButton
              title="Save"
              variant="primary"
              size="sm"
              loading={savingProfile}
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              onPress={handleSaveProfile}
            />
          </View>
        </FrostedModalSurface>
      </FastPopupModal>

      {/* Info Modal */}
      <FastPopupModal visible={Boolean(infoModal)} onRequestClose={() => setInfoModal(null)}>
        <FrostedModalSurface
          variant="popup"
          isDarkMode={isDarkMode}
          accentColor={accentColor}
          borderRadius={22}
          blurRadius={24}
          style={{ width: '100%' }}
          innerStyle={styles.dialogCard}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <AniPlayLogo size={28} />
            <Text style={[styles.dialogTitle, { color: theme.textPrimary }]}>
              {activeInfoModal === 'whatsnew'
                ? `What's New in v${APP_VERSION}`
                : activeInfoModal === 'privacy'
                  ? 'Privacy Policy'
                  : 'About AniPlay'}
            </Text>
          </View>
          {activeInfoModal === 'about' ? (
            <>
              <ScrollView
                style={{ maxHeight: 380 }}
                contentContainerStyle={styles.aboutScrollContent}
                showsVerticalScrollIndicator={false}
              >
                <Text style={[TYPE.bodyCompact, { color: theme.textSecondary, fontSize: 13, lineHeight: 19.5 }]}>
                  AniPlay is an independent, ad-free anime streaming and offline viewing app built for fans who want a clean, fast, distraction-free place to watch.
                </Text>

                <View style={[styles.aboutDivider, { backgroundColor: theme.border }]} />

                <View style={styles.aboutSection}>
                  <Text style={[styles.aboutHeading, { color: theme.textPrimary }]}>The Story</Text>
                  <Text style={[styles.aboutItem, { color: theme.textSecondary }]}>
                    What started as a personal passion project has evolved into AniPlay Native v{APP_VERSION}—rebuilt from the ground up for Android with smooth everyday performance, offline saving, optional cloud sync, and steady improvements driven by real viewer feedback.
                  </Text>
                </View>

                <View style={[styles.aboutDivider, { backgroundColor: theme.border }]} />

                <View style={styles.aboutSection}>
                  <Text style={[styles.aboutHeading, { color: theme.textPrimary }]}>Developer</Text>
                  <View style={styles.aboutDevRow}>
                    <Text style={[TYPE.rowTitle, { color: theme.textPrimary, fontSize: 14 }]}>Sahil</Text>
                    <OfficialDevBadge size="sm" />
                    <Text style={[TYPE.meta, { color: theme.textMuted }]}>@SahilKumar337</Text>
                  </View>
                  <Text style={[styles.aboutItem, { color: theme.textSecondary }]}>
                    Created, designed, and maintained independently. Have an idea, bug report, or anime request? Reach out directly through Help &amp; Feedback.
                  </Text>
                </View>

                <View style={[styles.aboutDivider, { backgroundColor: theme.border }]} />

                <Text style={[TYPE.meta, { color: theme.textMuted, lineHeight: 16.5, fontSize: 11.5 }]}>
                  AniPlay does not host or upload any media files. Anime information is provided by AniList, and streams are loaded from third-party sources.
                </Text>
              </ScrollView>

              <View style={styles.aboutBtnRow}>
                <PremiumButton
                  title="GitHub"
                  variant="secondary"
                  pill
                  size="sm"
                  leftIcon={<ExternalLink size={13} color={theme.textPrimary} />}
                  isDarkMode={isDarkMode}
                  accentColor={accentColor}
                  onPress={() => {
                    Linking.openURL('https://github.com/SahilKumar337/AniPlay').catch(() => {});
                  }}
                />
                <PremiumButton
                  title="Close"
                  variant="primary"
                  pill
                  size="sm"
                  isDarkMode={isDarkMode}
                  accentColor={accentColor}
                  onPress={() => setInfoModal(null)}
                />
              </View>
            </>
          ) : activeInfoModal === 'whatsnew' ? (
            <>
              <ScrollView
                style={{ maxHeight: 380 }}
                contentContainerStyle={styles.aboutScrollContent}
                showsVerticalScrollIndicator={false}
              >
                <Text style={[TYPE.bodyCompact, { color: theme.textSecondary, fontSize: 13, lineHeight: 19 }]}>
                  Faster streaming, smarter audio and quality handling, dramatically quicker offline downloads, and UI refinements across the app.
                </Text>

                <View style={[styles.aboutDivider, { backgroundColor: theme.border }]} />

                <View style={styles.aboutSection}>
                  <Text style={[styles.aboutHeading, { color: theme.textPrimary }]}>Streaming &amp; Servers</Text>
                  <Text style={[styles.aboutItem, { color: theme.textSecondary }]}>
                    Clean S1 / S2 / S3 server layout with faster single-request resolving, silent episode prewarming from the details page, native 720p HLS prefetching, and smarter failover.
                  </Text>
                </View>

                <View style={[styles.aboutDivider, { backgroundColor: theme.border }]} />

                <View style={styles.aboutSection}>
                  <Text style={[styles.aboutHeading, { color: theme.textPrimary }]}>Audio &amp; Quality</Text>
                  <Text style={[styles.aboutItem, { color: theme.textSecondary }]}>
                    Added an Auto-Select Dub setting, automatic Dub fallback when Sub is unavailable on load, protection against duplicate Japanese audio on Dub streams, removal of broken ghost/trick-play qualities, and safe auto-revert to Auto when a chosen quality stalls or fails.
                  </Text>
                </View>

                <View style={[styles.aboutDivider, { backgroundColor: theme.border }]} />

                <View style={styles.aboutSection}>
                  <Text style={[styles.aboutHeading, { color: theme.textPrimary }]}>Downloads</Text>
                  <Text style={[styles.aboutItem, { color: theme.textSecondary }]}>
                    New single-pass MP4 saver directly to Download/AniPlay for much faster saving, exact sync between app and notification progress with live stage labels, real decoded quality labels, and a cleaner Download Episodes sheet.
                  </Text>
                </View>

                <View style={[styles.aboutDivider, { backgroundColor: theme.border }]} />

                <View style={styles.aboutSection}>
                  <Text style={[styles.aboutHeading, { color: theme.textPrimary }]}>Catalog &amp; Auto-Updates</Text>
                  <Text style={[styles.aboutItem, { color: theme.textSecondary }]}>
                    Preloaded anime details, lighter per-anime airing snapshots, automatic live episode checks when a newly aired episode is missing from the static cache, and a new Harem filter in Search.
                  </Text>
                </View>

                <View style={[styles.aboutDivider, { backgroundColor: theme.border }]} />

                <View style={styles.aboutSection}>
                  <Text style={[styles.aboutHeading, { color: theme.textPrimary }]}>UI &amp; Bug Fixes</Text>
                  <Text style={[styles.aboutItem, { color: theme.textSecondary }]}>
                    Smoother details page and PiP resize animations, audio selector waits until servers are ready, refreshed About AniPlay story page, and fixed multiline typing alignment in Help &amp; Feedback.
                  </Text>
                </View>
              </ScrollView>

              <PremiumButton
                title="Close"
                variant="primary"
                pill
                size="sm"
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                onPress={() => setInfoModal(null)}
                style={{ alignSelf: 'flex-end', marginTop: 6 }}
              />
            </>
          ) : (
            <>
              <Text style={[TYPE.body, { color: theme.textSecondary }]}>
                Your watchlist, history, and subtitle preferences live locally on your device. Optional cloud sync stores data strictly in your authenticated Supabase account.
              </Text>
              <PremiumButton
                title="Close"
                variant="primary"
                pill
                size="sm"
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                onPress={() => setInfoModal(null)}
                style={{ alignSelf: 'flex-end', marginTop: 6 }}
              />
            </>
          )}
        </FrostedModalSurface>
      </FastPopupModal>

      {/* Sign Out / Reset Confirmation Modal */}
      <ConfirmActionModal
        visible={Boolean(confirmKind)}
        title={activeConfirmKind === 'logout' ? 'Sign Out from Cloud?' : 'Clear Cache & Reset?'}
        message={
          activeConfirmKind === 'logout'
            ? 'Your local watchlist and progress stay on this device, but cloud sync will pause until you sign back in.'
            : 'This permanently deletes local watchlist, history, downloaded metadata, and custom settings on this device.'
        }
        confirmLabel={activeConfirmKind === 'logout' ? 'Sign Out' : 'Reset All'}
        destructive={activeConfirmKind === 'reset'}
        isDarkMode={isDarkMode}
        accentColor={accentColor}
        onCancel={() => setConfirmKind(null)}
        onConfirm={handleConfirmAction}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  avatarCircle: {
    width: 46,
    height: 46,
    borderRadius: 23,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  brandAvatarLogo: {
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.28)',
  },
  editBrandAvatar: {
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.24)',
  },
  avatarLetter: { fontFamily: FONTS.displayExtraBold, color: '#fff', fontSize: 20 },
  editBtn: { width: 36, height: 36, borderRadius: 11, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  guestCloudCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 15,
    alignItems: 'center',
    gap: 8,
  },
  guestCloudHeader: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  guestCloudTitle: { ...TYPE.rowTitle, fontSize: 14.5 },
  guestCloudSub: { ...TYPE.bodyCompact, fontSize: 12, textAlign: 'center', lineHeight: 17.5 },
  guestSignInBtn: {
    width: '100%',
    height: 40,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  guestSignInText: { ...TYPE.button, color: '#fff', fontSize: 13.5 },
  cloudActiveCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 14,
    backgroundColor: 'rgba(56,189,248,0.08)',
    borderWidth: 1,
    gap: 10,
  },
  cloudActiveIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cloudActiveTitle: { ...TYPE.rowTitle, fontSize: 13 },
  cloudActiveEmail: { ...TYPE.meta, color: '#38bdf8', fontSize: 11 },
  syncPill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: 'rgba(56,189,248,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.35)',
  },
  syncPillText: { ...TYPE.buttonCompact, color: '#38bdf8' },
  statsRow: { flexDirection: 'row', gap: 10 },
  statCard: {
    flex: 1,
    paddingVertical: 14,
    paddingHorizontal: 6,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: 'center',
    gap: 6,
  },
  statIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statNum: { ...TYPE.numericBold, fontSize: 21, letterSpacing: -0.4 },
  statLabel: { ...TYPE.meta, fontSize: 10.5 },
  menuStack: { gap: 12 },
  menuCard: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 15,
    paddingVertical: 14,
    borderRadius: 16,
    borderWidth: 1,
    gap: 14,
  },
  menuIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  menuTitle: { ...TYPE.rowTitle },
  menuSub: { ...TYPE.meta, marginTop: 1 },
  menuBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: RADIUS.pill },
  footerVersion: { alignItems: 'center', paddingTop: 12, marginTop: 'auto' },
  swatchRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  avatarPresetWrap: { padding: 2, borderRadius: 16, borderWidth: 2 },
  avatarPresetDot: { width: 26, height: 26, borderRadius: 13 },
  editAvatarRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  editAvatarPreviewWrap: { position: 'relative' },
  editAvatarImg: {
    width: 62,
    height: 62,
    borderRadius: 31,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  editAvatarLetter: { fontFamily: FONTS.displayExtraBold, color: '#fff', fontSize: 24 },
  editCameraBadge: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
  },
  galleryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 11,
    borderWidth: 1,
  },
  removePhotoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
  },
  dialogCard: { padding: 18, gap: 12 },
  dialogTitle: { ...TYPE.modalTitle },
  dialogInput: { ...TYPE.body, borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  dialogBtns: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 4 },
  dialogBtn: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 11 },
  settingSubLabel: { ...TYPE.label },
  aboutScrollContent: { gap: 11, paddingVertical: 2 },
  aboutDivider: { height: StyleSheet.hairlineWidth, opacity: 0.7 },
  aboutSection: { gap: 5 },
  aboutHeading: { ...TYPE.label, fontSize: 12.5 },
  aboutDevRow: { flexDirection: 'row', alignItems: 'center', gap: 7, flexWrap: 'wrap' },
  aboutItem: { ...TYPE.meta, fontSize: 12, lineHeight: 17.5 },
  aboutBtnRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 10, marginTop: 4 },
});
