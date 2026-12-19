import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import {
  ArrowUpCircle,
  AlertTriangle,
  ExternalLink,
  ShieldAlert,
  Sparkles,
  Download,
} from 'lucide-react-native';
import { useThemeApp } from '../context/AppContext.jsx';
import {
  FastPopupModal,
  FrostedModalSurface,
  SpringPressable,
} from './MotionPrimitives.jsx';
import { PremiumButton } from './PremiumUI.jsx';
import {
  getUpdaterState,
  subscribeUpdater,
  dismissUpdatePrompt,
  startInAppUpdate,
  retryInstallPermissionOrCachedApk,
  openUpdateReleasePage,
} from '../utils/appUpdater.js';
import { getThemePalette, FONTS, TYPE, hexToRgba, shiftHexColor } from '../constants/theme.js';

function formatMb(bytes) {
  if (!bytes || bytes <= 0) return '';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function UpdateModal() {
  const { isDarkMode, accentColor } = useThemeApp();
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);
  const [state, setState] = useState(() => getUpdaterState());

  useEffect(() => subscribeUpdater(setState), []);

  const { updateInfo, currentVersion, maintenanceMessage, progress } = state;

  if (maintenanceMessage) {
    return (
      <View style={[styles.maintenanceOverlay, { backgroundColor: theme.bgDeep }]}>
        <View
          style={[
            styles.maintenanceIconBox,
            {
              backgroundColor: hexToRgba(accentColor, 0.14),
              borderColor: hexToRgba(accentColor, 0.34),
            },
          ]}
        >
          <AlertTriangle size={28} color={accentColor} />
        </View>
        <Text style={[styles.maintenanceTitle, { color: theme.textPrimary }]}>System Notice</Text>
        <Text style={[styles.maintenanceBody, { color: theme.textSecondary }]}>{maintenanceMessage}</Text>
      </View>
    );
  }

  const isDownloading = progress?.status === 'downloading';
  const isInstalling = progress?.status === 'installing';
  const needsPermission = progress?.status === 'needs_permission';
  const isError = progress?.status === 'error';
  const pct = Math.max(0, Math.min(100, Number(progress?.progress || 0)));

  return (
    <FastPopupModal
      visible={Boolean(updateInfo)}
      closeOnBackdrop={!updateInfo?.forceUpdate && !isDownloading}
      onRequestClose={dismissUpdatePrompt}
    >
      <FrostedModalSurface
        variant="popup"
        isDarkMode={isDarkMode}
        accentColor={accentColor}
        borderRadius={22}
        blurRadius={24}
        style={{ width: '100%' }}
        innerStyle={styles.dialogCard}
      >
        <View style={styles.headerRow}>
          <LinearGradient
            colors={[shiftHexColor(accentColor, 0.16), accentColor]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.headerIcon}
          >
            <ArrowUpCircle size={22} color="#fff" />
          </LinearGradient>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.title, { color: theme.textPrimary }]}>
              {updateInfo?.forceUpdate ? 'Update Required' : 'Update Available'}
            </Text>
            <Text style={[TYPE.meta, { color: theme.textSecondary, fontSize: 12, marginTop: 2 }]}>
              v{updateInfo?.latestVersion || ''} · Installed: v{currentVersion}
            </Text>
          </View>
        </View>

        {(updateInfo?.changelogItems?.length || updateInfo?.changelog) ? (
          <View
            style={[
              styles.changelogBox,
              {
                backgroundColor: isDarkMode ? 'rgba(255,255,255,0.04)' : 'rgba(15,23,42,0.04)',
                borderColor: theme.border,
              },
            ]}
          >
            <View style={styles.changelogHead}>
              <Sparkles size={13} color={accentColor} />
              <Text style={[TYPE.label, { color: theme.textPrimary, fontSize: 12 }]}>{"What's New"}</Text>
            </View>
            <ScrollView style={{ maxHeight: 148 }} showsVerticalScrollIndicator={false}>
              {Array.isArray(updateInfo?.changelogItems) && updateInfo.changelogItems.length > 0 ? (
                <View style={{ gap: 6 }}>
                  {updateInfo.changelogItems.map((item, idx) => (
                    <View key={idx} style={styles.bulletRow}>
                      <View style={[styles.bulletDot, { backgroundColor: accentColor }]} />
                      <Text style={[TYPE.bodyCompact, { color: theme.textSecondary, flex: 1, fontSize: 12.5, lineHeight: 18 }]}>
                        {String(item)}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : (
                <Text style={[TYPE.bodyCompact, { color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 }]}>
                  {String(updateInfo?.changelog || '')}
                </Text>
              )}
            </ScrollView>
          </View>
        ) : null}

        {isDownloading || isInstalling ? (
          <View style={styles.progressSection}>
            <View style={styles.progressTop}>
              <Text style={[TYPE.rowTitle, { color: theme.textPrimary, fontSize: 13 }]}>
                {isInstalling ? 'Opening Android Installer...' : 'Downloading Update...'}
              </Text>
              <Text style={[TYPE.numericBold, { color: accentColor, fontSize: 13 }]}>{pct}%</Text>
            </View>
            <View
              style={[
                styles.progressTrack,
                { backgroundColor: isDarkMode ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.10)' },
              ]}
            >
              <LinearGradient
                colors={[accentColor, shiftHexColor(accentColor, 0.22)]}
                start={{ x: 0, y: 0.5 }}
                end={{ x: 1, y: 0.5 }}
                style={[styles.progressFill, { width: `${pct}%` }]}
              />
            </View>
            <Text style={[TYPE.meta, { color: theme.textMuted, fontSize: 11.5 }]}>
              {progress?.totalBytes > 0
                ? `${formatMb(progress.receivedBytes)} / ${formatMb(progress.totalBytes)}`
                : 'Connecting to GitHub release...'}
            </Text>
          </View>
        ) : needsPermission ? (
          <View style={{ gap: 12 }}>
            <View
              style={[
                styles.alertBox,
                {
                  backgroundColor: hexToRgba(accentColor, 0.10),
                  borderColor: hexToRgba(accentColor, 0.30),
                },
              ]}
            >
              <ShieldAlert size={18} color={accentColor} />
              <Text style={[TYPE.bodyCompact, { color: theme.textPrimary, flex: 1, fontSize: 12.5, lineHeight: 18 }]}>
                Update downloaded. Allow AniPlay to install packages in Android Settings, then return here to finish updating.
              </Text>
            </View>
            <View style={styles.btnRow}>
              {!updateInfo?.forceUpdate ? (
                <PremiumButton
                  title="Later"
                  variant="subtle"
                  size="md"
                  isDarkMode={isDarkMode}
                  accentColor={accentColor}
                  onPress={dismissUpdatePrompt}
                  style={{ flex: 1 }}
                />
              ) : null}
              <PremiumButton
                title="Allow & Install"
                variant="primary"
                size="md"
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                onPress={retryInstallPermissionOrCachedApk}
                style={{ flex: 1.4 }}
              />
            </View>
          </View>
        ) : (
          <View style={{ gap: 10 }}>
            {isError && progress?.error ? (
              <Text style={[TYPE.bodyCompact, { color: theme.danger, fontSize: 12, textAlign: 'center' }]}>
                {progress.error}
              </Text>
            ) : null}
            <View style={styles.btnRow}>
              {!updateInfo?.forceUpdate ? (
                <PremiumButton
                  title="Later"
                  variant="subtle"
                  size="md"
                  isDarkMode={isDarkMode}
                  accentColor={accentColor}
                  onPress={dismissUpdatePrompt}
                  style={{ flex: 1 }}
                />
              ) : null}
              <PremiumButton
                title={isError ? 'Retry Update' : 'Update Now'}
                variant="primary"
                size="md"
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                leftIcon={<Download size={16} color="#fff" />}
                onPress={startInAppUpdate}
                style={{ flex: 1.4 }}
              />
            </View>
            <SpringPressable scaleTo={0.97} onPress={openUpdateReleasePage} style={styles.linkBtn}>
              <ExternalLink size={12} color={theme.textMuted} />
              <Text style={[TYPE.meta, { color: theme.textMuted, fontSize: 11.5, textDecorationLine: 'underline' }]}>
                Or open GitHub Release page
              </Text>
            </SpringPressable>
          </View>
        )}
      </FrostedModalSurface>
    </FastPopupModal>
  );
}

const styles = StyleSheet.create({
  dialogCard: { padding: 18, gap: 14 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  headerIcon: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  title: { ...TYPE.modalTitle, fontSize: 18 },
  changelogBox: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    gap: 8,
  },
  changelogHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  bulletRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  bulletDot: { width: 5, height: 5, borderRadius: 2.5, marginTop: 6 },
  progressSection: { gap: 8, paddingVertical: 4 },
  progressTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  progressTrack: { height: 8, borderRadius: 4, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 4 },
  alertBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    borderRadius: 12,
    borderWidth: 1,
    padding: 11,
  },
  btnRow: { flexDirection: 'row', gap: 10 },
  linkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 4,
  },
  maintenanceOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 99999,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
    gap: 14,
  },
  maintenanceIconBox: {
    width: 60,
    height: 60,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  maintenanceTitle: { fontFamily: FONTS.displayExtraBold, fontSize: 22 },
  maintenanceBody: { ...TYPE.body, textAlign: 'center', maxWidth: 320, lineHeight: 21 },
});
