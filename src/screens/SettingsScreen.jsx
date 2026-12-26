import React, { useState, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Switch,
  TextInput,
  Share,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import {
  Settings,
  Palette,
  Moon,
  Sparkles,
  Play,
  SkipForward,
  FastForward,
  Languages,
  SlidersHorizontal,
  Subtitles,
  Database,
  Download,
  Upload,
  Monitor,
  Timer,
  Server,
  HardDriveDownload,
  X,
  LifeBuoy,
  Bug,
  MessageSquareHeart,
  Inbox,
  ChevronRight,
  ShieldCheck,
} from 'lucide-react-native';
import { useNavigation } from '@react-navigation/native';
import {
  useThemeApp,
  useSettingsApp,
  useBackupActions,
} from '../context/AppContext.jsx';
import { useResponsiveLayout } from '../utils/responsive.js';
import AppTopBar from '../components/AppTopBar.jsx';
import {
  SpringPressable,
  FloatingCircleButton,
  FastPopupModal,
  FrostedModalSurface,
} from '../components/MotionPrimitives.jsx';
import { PremiumButton, PremiumPill } from '../components/PremiumUI.jsx';
import {
  ACCENT_PRESETS,
  getThemePalette,
  RADIUS,
  hexToRgba,
  TYPE,
} from '../constants/theme.js';
import { getAniPlayNative } from '../utils/nativeHttp.js';
import { haptic } from '../utils/haptics.js';
import { useTransitionSettled } from '../utils/transitionGate.js';
import { isAdminEdition } from '../api/adminService.js';

const SUB_SIZES = [
  { id: 'S', label: 'S', px: 14 },
  { id: 'M', label: 'M', px: 17 },
  { id: 'L', label: 'L', px: 21 },
  { id: 'XL', label: 'XL', px: 25 },
];

const SUB_COLORS = ['#ffffff', '#facc15', '#38bdf8', '#4ade80', '#f472b6'];
const SUB_OPACITIES = [
  { label: '0%', val: 0 },
  { label: '40%', val: 0.4 },
  { label: '65%', val: 0.65 },
  { label: '85%', val: 0.85 },
];
const SKIP_SECONDS = [5, 10, 15, 30];
const DL_QUALITIES = ['1080p', '720p', '480p', '360p'];
const SERVERS = ['Server 1', 'Server 2'];

const resolveSubSizePx = (raw) => {
  if (typeof raw === 'number' && !Number.isNaN(raw)) {
    const near = SUB_SIZES.find((s) => Math.abs(s.px - raw) <= 1);
    return near ? near.px : 17;
  }
  return 17;
};

export default function SettingsScreen() {
  const navigation = useNavigation();
  const sectionsReady = useTransitionSettled(navigation, 480);
  const { insets, padH } = useResponsiveLayout();
  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const { settings, updateSettings } = useSettingsApp();
  const { exportBackupData, importBackupData } = useBackupActions();
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);

  const subFontSize = resolveSubSizePx(settings.subtitleFontSize);
  const subColor = settings.subtitleColor || '#ffffff';
  const subBgOpacity = settings.subtitleBgOpacity ?? 0.65;
  const subPosition = settings.subtitlePosition || 'bottom';
  const skipSec = settings.skipTimeSec || 10;
  const dlQual = settings.downloadQuality || '720p';
  const prefServer = settings.preferredServer || 'Server 1';

  const [importModalVisible, setImportModalVisible] = useState(false);
  const [importDraft, setImportDraft] = useState('');
  const [importError, setImportError] = useState('');

  const sectionLabelColors = useMemo(
    () => ({
      appearance: isDarkMode ? '#f472b6' : '#be185d',
      player: isDarkMode ? '#38bdf8' : '#0369a1',
      subtitles: isDarkMode ? '#34d399' : '#047857',
      backup: isDarkMode ? '#fbbf24' : '#b45309',
      support: isDarkMode ? '#22d3ee' : '#0284c7',
      admin: isDarkMode ? '#c084fc' : '#6d28d9',
    }),
    [isDarkMode]
  );
  const adminBuild = useMemo(() => isAdminEdition(), []);

  const handleExportBackup = async () => {
    haptic.medium();
    const payload = exportBackupData();
    const Native = getAniPlayNative();
    if (Native?.writeTextFile) {
      try {
        const savedPath = await Native.writeTextFile('aniplay-backup-latest.json', payload);
        showToast('Backup saved to Downloads');
        Share.share({
          title: 'AniPlay Backup JSON',
          message: payload,
        }).catch(() => {
          if (savedPath) showToast('Saved aniplay-backup-latest.json');
        });
        return;
      } catch (_) { }
    }
    Share.share({
      title: 'AniPlay Backup JSON',
      message: payload,
    }).catch(() => showToast('Could not export backup'));
  };

  const handleRestoreLastSavedFile = async () => {
    setImportError('');
    const Native = getAniPlayNative();
    if (!Native?.getDownloadsDir || !Native?.readTextFile) {
      setImportError('File restore requires native build — paste JSON below.');
      return;
    }
    try {
      const dir = await Native.getDownloadsDir();
      const raw = await Native.readTextFile(`${dir}/aniplay-backup-latest.json`);
      if (!raw) {
        setImportError('No saved aniplay-backup-latest.json found in Downloads.');
        return;
      }
      const res = importBackupData(raw);
      setImportModalVisible(false);
      setImportDraft('');
      showToast(`Restored ${res.watchlistCount} list · ${res.favoritesCount} fav`);
    } catch (err) {
      setImportError(err?.message || 'Failed to read backup file.');
    }
  };

  const handleApplyPastedBackup = () => {
    setImportError('');
    const trimmed = importDraft.trim();
    if (!trimmed) {
      setImportError('Paste a valid AniPlay backup JSON payload first.');
      return;
    }
    try {
      const res = importBackupData(trimmed);
      setImportModalVisible(false);
      setImportDraft('');
      showToast(`Restored ${res.watchlistCount} list · ${res.favoritesCount} fav`);
    } catch (err) {
      setImportError(err?.message || 'Invalid JSON backup payload.');
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.bgDeep }]}>
      <AppTopBar
        title="App Settings"
        subtitle="Theme, playback, subtitles & backup"
        onBack={() => navigation.goBack()}
        isDarkMode={isDarkMode}
        accentColor={accentColor}
        padH={padH}
        leftIcon={
          <LinearGradient
            colors={[accentColor, '#EC4899']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.settingsHeaderBadge}
          >
            <Settings size={17} color="#fff" />
          </LinearGradient>
        }
      />

      <ScrollView
        showsVerticalScrollIndicator={false}
        overScrollMode="never"
        contentContainerStyle={{
          padding: padH,
          paddingBottom: Math.max(insets.bottom, 32) + 28,
          gap: 16,
        }}
      >
            {/* APPEARANCE */}
            <View style={[styles.settingSection, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
              <View style={styles.secHeaderRow}>
                <LinearGradient
                  colors={['#ec4899', '#f43f5e']}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={styles.secIconBadge}
                >
                  <Palette size={15} color="#fff" />
                </LinearGradient>
                <Text style={[styles.secTitle, { color: sectionLabelColors.appearance }]}>APPEARANCE</Text>
              </View>

              <View style={styles.switchRow}>
                <View style={styles.rowLabelWrap}>
                  <View style={[styles.rowIconPill, { backgroundColor: 'rgba(129, 140, 248, 0.16)', borderColor: 'rgba(129, 140, 248, 0.34)' }]}>
                    <Moon size={15} color="#818cf8" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>Dark Mode</Text>
                    <Text style={[styles.rowSub, { color: theme.textSecondary }]}>Cinema contrast theme</Text>
                  </View>
                </View>
                <Switch
                  value={settings.darkMode !== false}
                  onValueChange={(val) => updateSettings({ darkMode: val })}
                  trackColor={{ false: theme.switchTrackOff, true: hexToRgba(accentColor, 0.55) }}
                  thumbColor={settings.darkMode !== false ? accentColor : theme.switchThumbOff}
                />
              </View>

              <View style={styles.subLabelRow}>
                <View style={[styles.rowIconMini, { backgroundColor: hexToRgba(accentColor, 0.18) }]}>
                  <Sparkles size={12} color={accentColor} />
                </View>
                <Text style={[styles.settingSubLabel, { color: theme.textSecondary, marginTop: 0 }]}>Accent Color</Text>
              </View>
              <View style={styles.swatchRow}>
                {ACCENT_PRESETS.map((p) => {
                  const selected = accentColor.toLowerCase() === p.color.toLowerCase();
                  return (
                    <SpringPressable
                      key={p.id}
                      scrollFriendly
                      scaleTo={0.88}
                      accessibilityRole="button"
                      accessibilityLabel={`Select ${p.label || p.id} accent color`}
                      onPress={() => {
                        haptic.selection();
                        updateSettings({ accentColor: p.color });
                      }}
                      style={[
                        styles.swatch,
                        {
                          backgroundColor: p.color,
                          borderColor: selected ? theme.textPrimary : 'transparent',
                        },
                      ]}
                    />
                  );
                })}
              </View>
            </View>

            {/* PLAYER */}
            <View style={[styles.settingSection, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
              <View style={styles.secHeaderRow}>
                <LinearGradient
                  colors={['#6366f1', '#38bdf8']}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={styles.secIconBadge}
                >
                  <SlidersHorizontal size={15} color="#fff" />
                </LinearGradient>
                <Text style={[styles.secTitle, { color: sectionLabelColors.player }]}>PLAYER & DOWNLOADS</Text>
              </View>

              <View style={styles.switchRow}>
                <View style={styles.rowLabelWrap}>
                  <View style={[styles.rowIconPill, { backgroundColor: 'rgba(34, 197, 94, 0.16)', borderColor: 'rgba(34, 197, 94, 0.34)' }]}>
                    <Play size={14} color="#22c55e" fill="#22c55e" />
                  </View>
                  <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>Auto-Play Episode</Text>
                </View>
                <Switch
                  value={settings.autoPlay !== false}
                  onValueChange={(val) => updateSettings({ autoPlay: val })}
                  trackColor={{ false: theme.switchTrackOff, true: hexToRgba(accentColor, 0.55) }}
                  thumbColor={settings.autoPlay !== false ? accentColor : theme.switchThumbOff}
                />
              </View>

              <View style={styles.switchRow}>
                <View style={styles.rowLabelWrap}>
                  <View style={[styles.rowIconPill, { backgroundColor: 'rgba(56, 189, 248, 0.16)', borderColor: 'rgba(56, 189, 248, 0.34)' }]}>
                    <SkipForward size={14} color="#38bdf8" />
                  </View>
                  <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>Auto-Next Episode</Text>
                </View>
                <Switch
                  value={settings.autoNext !== false}
                  onValueChange={(val) => updateSettings({ autoNext: val })}
                  trackColor={{ false: theme.switchTrackOff, true: hexToRgba(accentColor, 0.55) }}
                  thumbColor={settings.autoNext !== false ? accentColor : theme.switchThumbOff}
                />
              </View>

              <View style={styles.switchRow}>
                <View style={styles.rowLabelWrap}>
                  <View style={[styles.rowIconPill, { backgroundColor: 'rgba(245, 158, 11, 0.16)', borderColor: 'rgba(245, 158, 11, 0.34)' }]}>
                    <FastForward size={14} color="#f59e0b" />
                  </View>
                  <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>Auto-Skip Intro & Outro</Text>
                </View>
                <Switch
                  value={Boolean(settings.autoSkipIntro && settings.autoSkipExplicit)}
                  onValueChange={(val) => updateSettings({ autoSkipIntro: val, autoSkipExplicit: true })}
                  trackColor={{ false: theme.switchTrackOff, true: hexToRgba(accentColor, 0.55) }}
                  thumbColor={(settings.autoSkipIntro && settings.autoSkipExplicit) ? accentColor : theme.switchThumbOff}
                />
              </View>

              <View style={styles.switchRow}>
                <View style={styles.rowLabelWrap}>
                  <View style={[styles.rowIconPill, { backgroundColor: 'rgba(168, 85, 247, 0.16)', borderColor: 'rgba(168, 85, 247, 0.34)' }]}>
                    <Languages size={14} color="#c084fc" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>Auto-Select DUB</Text>
                    <Text style={[styles.rowSub, { color: theme.textSecondary }]}>Always prefer DUB servers (falls back to SUB)</Text>
                  </View>
                </View>
                <Switch
                  value={Boolean(settings.autoSelectDub)}
                  onValueChange={(val) => updateSettings({ autoSelectDub: val })}
                  trackColor={{ false: theme.switchTrackOff, true: hexToRgba(accentColor, 0.55) }}
                  thumbColor={settings.autoSelectDub ? accentColor : theme.switchThumbOff}
                />
              </View>

              <View style={styles.subLabelRow}>
                <View style={[styles.rowIconMini, { backgroundColor: 'rgba(168, 85, 247, 0.18)' }]}>
                  <Monitor size={12} color="#c084fc" />
                </View>
                <Text style={[styles.settingSubLabel, { color: theme.textSecondary, marginTop: 0 }]}>Default Streaming Quality</Text>
              </View>
              <View style={styles.chipRow}>
                {['Auto', '1080p', '720p', '480p'].map((q) => (
                  <PremiumPill
                    key={q}
                    label={q}
                    active={(settings.defaultQuality || 'Auto') === q}
                    size="md"
                    isDarkMode={isDarkMode}
                    accentColor={accentColor}
                    onPress={() => updateSettings({ defaultQuality: q })}
                  />
                ))}
              </View>

              <View style={styles.subLabelRow}>
                <View style={[styles.rowIconMini, { backgroundColor: 'rgba(56, 189, 248, 0.18)' }]}>
                  <Timer size={12} color="#38bdf8" />
                </View>
                <Text style={[styles.settingSubLabel, { color: theme.textSecondary, marginTop: 0 }]}>Double-Tap Seek Step</Text>
              </View>
              <View style={styles.chipRow}>
                {SKIP_SECONDS.map((sec) => (
                  <PremiumPill
                    key={sec}
                    label={`${sec}s`}
                    active={skipSec === sec}
                    size="md"
                    isDarkMode={isDarkMode}
                    accentColor={accentColor}
                    textStyle={TYPE.numeric}
                    onPress={() => updateSettings({ skipTimeSec: sec })}
                  />
                ))}
              </View>

              <View style={styles.subLabelRow}>
                <View style={[styles.rowIconMini, { backgroundColor: 'rgba(34, 197, 94, 0.18)' }]}>
                  <Server size={12} color="#22c55e" />
                </View>
                <Text style={[styles.settingSubLabel, { color: theme.textSecondary, marginTop: 0 }]}>Preferred Stream Server</Text>
              </View>
              <View style={styles.chipRow}>
                {SERVERS.map((srv) => (
                  <PremiumPill
                    key={srv}
                    label={srv}
                    active={prefServer === srv}
                    size="md"
                    isDarkMode={isDarkMode}
                    accentColor={accentColor}
                    onPress={() => updateSettings({ preferredServer: srv })}
                  />
                ))}
              </View>

              <View style={styles.subLabelRow}>
                <View style={[styles.rowIconMini, { backgroundColor: 'rgba(244, 63, 94, 0.18)' }]}>
                  <HardDriveDownload size={12} color="#f43f5e" />
                </View>
                <Text style={[styles.settingSubLabel, { color: theme.textSecondary, marginTop: 0 }]}>Default Download Quality</Text>
              </View>
              <View style={styles.chipRow}>
                {DL_QUALITIES.map((q) => (
                  <PremiumPill
                    key={q}
                    label={q}
                    active={dlQual === q}
                    size="md"
                    isDarkMode={isDarkMode}
                    accentColor={accentColor}
                    textStyle={TYPE.numeric}
                    onPress={() => updateSettings({ downloadQuality: q })}
                  />
                ))}
              </View>
            </View>

              {/* SUBTITLES */}
              <View style={[styles.settingSection, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
              <View style={styles.secHeaderRow}>
                <LinearGradient
                  colors={['#10b981', '#06b6d4']}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={styles.secIconBadge}
                >
                  <Subtitles size={15} color="#fff" />
                </LinearGradient>
                <Text style={[styles.secTitle, { color: sectionLabelColors.subtitles }]}>SUBTITLES</Text>
              </View>

              <LinearGradient
                colors={['#1a0533', '#0d1a3a', '#0a2a1a']}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={[
                  styles.subPreviewBox,
                  { justifyContent: subPosition === 'top' ? 'flex-start' : 'flex-end' },
                ]}
              >
                <View style={[styles.subPreviewPill, { backgroundColor: `rgba(0,0,0,${subBgOpacity})` }]}>
                  <Text style={[TYPE.rowTitle, { color: subColor, fontSize: subFontSize, lineHeight: subFontSize + 5, textAlign: 'center' }]}>
                    Demo subtitle preview text
                  </Text>
                </View>
              </LinearGradient>

              <Text style={[styles.settingSubLabel, { color: theme.textSecondary }]}>Font Size ({subFontSize}px)</Text>
              <View style={styles.chipRow}>
                {SUB_SIZES.map((sz) => (
                  <PremiumPill
                    key={sz.id}
                    label={sz.label}
                    active={subFontSize === sz.px}
                    size="md"
                    isDarkMode={isDarkMode}
                    accentColor={accentColor}
                    onPress={() => updateSettings({ subtitleFontSize: sz.px })}
                  />
                ))}
              </View>

              <Text style={[styles.settingSubLabel, { color: theme.textSecondary }]}>Text Color</Text>
              <View style={styles.swatchRow}>
                {SUB_COLORS.map((c) => (
                  <SpringPressable
                    key={c}
                    scrollFriendly
                    scaleTo={0.88}
                    onPress={() => {
                      haptic.selection();
                      updateSettings({ subtitleColor: c });
                    }}
                    style={[
                      styles.swatchSmall,
                      { backgroundColor: c, borderColor: subColor === c ? accentColor : theme.border },
                    ]}
                  />
                ))}
              </View>

              <Text style={[styles.settingSubLabel, { color: theme.textSecondary }]}>Background Opacity</Text>
              <View style={styles.chipRow}>
                {SUB_OPACITIES.map((o) => (
                  <PremiumPill
                    key={o.label}
                    label={o.label}
                    active={Math.abs(subBgOpacity - o.val) < 0.05}
                    size="md"
                    isDarkMode={isDarkMode}
                    accentColor={accentColor}
                    textStyle={TYPE.numeric}
                    onPress={() => updateSettings({ subtitleBgOpacity: o.val })}
                  />
                ))}
              </View>

              <Text style={[styles.settingSubLabel, { color: theme.textSecondary }]}>Position</Text>
              <View style={styles.chipRow}>
                {['bottom', 'top'].map((pos) => (
                  <PremiumPill
                    key={pos}
                    label={pos === 'bottom' ? 'Bottom' : 'Top'}
                    active={subPosition === pos}
                    size="md"
                    isDarkMode={isDarkMode}
                    accentColor={accentColor}
                    onPress={() => updateSettings({ subtitlePosition: pos })}
                  />
                ))}
              </View>
            </View>

            {/* DATA & BACKUP */}
            <View style={[styles.settingSection, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
              <View style={styles.secHeaderRow}>
                <LinearGradient
                  colors={['#f59e0b', '#ea580c']}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={styles.secIconBadge}
                >
                  <Database size={15} color="#fff" />
                </LinearGradient>
                <Text style={[styles.secTitle, { color: sectionLabelColors.backup }]}>DATA & BACKUP</Text>
              </View>

              <View style={styles.backupActionsRow}>
                <PremiumButton
                  title="Export JSON"
                  variant="subtle"
                  size="md"
                  isDarkMode={isDarkMode}
                  accentColor={sectionLabelColors.backup}
                  leftIcon={<Download size={16} color={sectionLabelColors.backup} />}
                  onPress={handleExportBackup}
                  style={{ flex: 1 }}
                />

                <PremiumButton
                  title="Restore JSON"
                  variant="subtle"
                  size="md"
                  isDarkMode={isDarkMode}
                  accentColor={accentColor}
                  leftIcon={<Upload size={16} color={isDarkMode ? theme.accentLight : theme.accentDeep} />}
                  onPress={() => {
                    setImportError('');
                    setImportModalVisible(true);
                  }}
                  style={{ flex: 1 }}
                />
              </View>
          </View>

            {/* HELP & FEEDBACK */}
            <View style={[styles.settingSection, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
              <View style={styles.secHeaderRow}>
                <LinearGradient
                  colors={['#06b6d4', '#3b82f6']}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={styles.secIconBadge}
                >
                  <LifeBuoy size={15} color="#fff" />
                </LinearGradient>
                <Text style={[styles.secTitle, { color: sectionLabelColors.support }]}>HELP &amp; FEEDBACK</Text>
              </View>

              {[
                {
                  key: 'report_bug',
                  title: 'Report Issue or Broken Stream',
                  sub: 'Notify developer directly about playback or bugs',
                  color: '#f43f5e',
                  bg: 'rgba(244, 63, 94, 0.16)',
                  border: 'rgba(244, 63, 94, 0.34)',
                  Icon: Bug,
                  onPress: () => navigation.navigate('HelpFeedback', { initialCategory: 'broken_stream', initialTab: 'send' }),
                },
                {
                  key: 'send_feedback',
                  title: 'Send Feedback or Request Anime',
                  sub: 'Share suggestions, new features, or improvements',
                  color: '#38bdf8',
                  bg: 'rgba(56, 189, 248, 0.16)',
                  border: 'rgba(56, 189, 248, 0.34)',
                  Icon: MessageSquareHeart,
                  onPress: () => navigation.navigate('HelpFeedback', { initialCategory: 'feedback', initialTab: 'send' }),
                },
                {
                  key: 'my_tickets',
                  title: 'My Tickets & Developer Replies',
                  sub: 'Track your submitted reports and responses',
                  color: '#10b981',
                  bg: 'rgba(16, 185, 129, 0.16)',
                  border: 'rgba(16, 185, 129, 0.34)',
                  Icon: Inbox,
                  onPress: () => navigation.navigate('HelpFeedback', { initialTab: 'tickets' }),
                },
              ].map((item) => {
                const RowIcon = item.Icon;
                return (
                  <SpringPressable
                    key={item.key}
                    scrollFriendly
                    scaleTo={0.98}
                    onPress={() => {
                      haptic.light();
                      item.onPress();
                    }}
                    style={[
                      styles.actionRowCard,
                      {
                        backgroundColor: isDarkMode ? 'rgba(255,255,255,0.035)' : 'rgba(15,23,42,0.03)',
                        borderColor: theme.border,
                      },
                    ]}
                  >
                    <View style={[styles.rowIconPill, { backgroundColor: item.bg, borderColor: item.border }]}>
                      <RowIcon size={15} color={item.color} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>{item.title}</Text>
                      <Text numberOfLines={1} style={[styles.rowSub, { color: theme.textSecondary }]}>
                        {item.sub}
                      </Text>
                    </View>
                    <ChevronRight size={16} color={theme.textMuted} />
                  </SpringPressable>
                );
              })}
            </View>

            {adminBuild ? (
              <View style={[styles.settingSection, { backgroundColor: theme.bgCard, borderColor: hexToRgba('#a855f7', 0.42) }]}>
                <View style={styles.secHeaderRow}>
                  <LinearGradient
                    colors={['#7c3aed', '#ec4899']}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={styles.secIconBadge}
                  >
                    <ShieldCheck size={15} color="#fff" />
                  </LinearGradient>
                  <Text style={[styles.secTitle, { color: sectionLabelColors.admin }]}>ADMIN CONTROL</Text>
                </View>
                <SpringPressable
                  scrollFriendly
                  scaleTo={0.98}
                  onPress={() => {
                    haptic.medium();
                    navigation.navigate('AdminDashboard', { initialTab: 3 });
                  }}
                  style={[
                    styles.actionRowCard,
                    {
                      backgroundColor: hexToRgba('#7c3aed', 0.12),
                      borderColor: hexToRgba('#a855f7', 0.36),
                    },
                  ]}
                >
                  <View style={[styles.rowIconPill, { backgroundColor: 'rgba(168,85,247,0.2)', borderColor: 'rgba(168,85,247,0.45)' }]}>
                    <ShieldCheck size={15} color="#c084fc" />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[styles.rowTitle, { color: theme.textPrimary }]}>Open Admin Hub &amp; Live Alerts</Text>
                    <Text numberOfLines={1} style={[styles.rowSub, { color: theme.textSecondary }]}>
                      Live event monitor, feedback inbox &amp; alert switches
                    </Text>
                  </View>
                  <ChevronRight size={16} color="#c084fc" />
                </SpringPressable>
              </View>
            ) : null}
        </ScrollView>

      {sectionsReady || importModalVisible ? (
        <FastPopupModal visible={importModalVisible} onRequestClose={() => setImportModalVisible(false)}>
        <FrostedModalSurface
          variant="popup"
          isDarkMode={isDarkMode}
          accentColor={accentColor}
          borderRadius={22}
          blurRadius={24}
          style={{ width: '100%' }}
          innerStyle={styles.dialogCard}
        >
          <View style={styles.dialogHeader}>
            <Text style={[TYPE.modalTitle, { color: theme.textPrimary }]}>Restore Backup JSON</Text>
            <FloatingCircleButton
              isDarkMode={isDarkMode}
              size={34}
              accentColor={accentColor}
              accessibilityLabel="Close backup restore dialog"
              onPress={() => setImportModalVisible(false)}
            >
              <X size={16} color={theme.textSecondary} />
            </FloatingCircleButton>
          </View>

          <Text style={[TYPE.bodyCompact, { color: theme.textSecondary }]}>
            Load your previously exported aniplay-backup-latest.json file or paste exported JSON below.
          </Text>

          <PremiumButton
            title="Load Saved Backup File"
            variant="subtle"
            size="md"
            fullWidth
            isDarkMode={isDarkMode}
            accentColor={accentColor}
            leftIcon={<Upload size={15} color={isDarkMode ? theme.accentLight : theme.accentDeep} />}
            onPress={handleRestoreLastSavedFile}
          />

          <TextInput
            value={importDraft}
            onChangeText={(txt) => {
              setImportDraft(txt);
              if (importError) setImportError('');
            }}
            placeholder='{"watchlist": [...], "favorites": [...]}'
            placeholderTextColor={theme.textMuted}
            multiline
            style={[
              styles.importInput,
              {
                color: theme.textPrimary,
                backgroundColor: isDarkMode ? 'rgba(255,255,255,0.07)' : 'rgba(255,255,255,0.62)',
                borderColor: importError ? theme.danger : (isDarkMode ? 'rgba(255,255,255,0.14)' : theme.border),
              },
            ]}
          />

          {importError ? (
            <Text style={[TYPE.meta, { color: theme.danger }]}>{importError}</Text>
          ) : null}

          <View style={styles.dialogBtns}>
            <PremiumButton
              title="Cancel"
              variant="secondary"
              size="sm"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              onPress={() => setImportModalVisible(false)}
            />
            <PremiumButton
              title="Restore Pasted"
              variant="primary"
              size="sm"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              onPress={handleApplyPastedBackup}
            />
          </View>
        </FrostedModalSurface>
      </FastPopupModal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  settingsHeaderBadge: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingSection: { borderRadius: 18, borderWidth: 1, padding: 15, gap: 12 },
  secHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  secIconBadge: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secTitle: { ...TYPE.overline, fontSize: 11, letterSpacing: 1.1 },
  rowLabelWrap: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  rowIconPill: {
    width: 32,
    height: 32,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  subLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 2 },
  rowIconMini: {
    width: 22,
    height: 22,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingSubLabel: { ...TYPE.label, marginTop: 2 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  rowTitle: { ...TYPE.rowTitle },
  rowSub: { ...TYPE.meta },
  swatchRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  swatch: { width: 30, height: 30, borderRadius: 15, borderWidth: 2.5 },
  swatchSmall: { width: 28, height: 28, borderRadius: 14, borderWidth: 2 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chipBtn: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: RADIUS.pill, borderWidth: 1 },
  subPreviewBox: {
    height: 98,
    borderRadius: 14,
    padding: 12,
    alignItems: 'center',
  },
  subPreviewPill: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 8 },
  backupActionsRow: { flexDirection: 'row', gap: 10 },
  backupBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 11.5,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  dialogCard: { padding: 18, gap: 12 },
  dialogHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  importInput: {
    ...TYPE.meta,
    minHeight: 96,
    maxHeight: 160,
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
    textAlignVertical: 'top',
  },
  dialogBtns: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 4 },
  dialogBtn: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 11 },
  actionRowCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingHorizontal: 11,
    paddingVertical: 11,
    borderRadius: 13,
    borderWidth: 1,
  },
});
