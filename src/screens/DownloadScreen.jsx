import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import Svg, { Circle } from 'react-native-svg';
import {
  Download,
  Film,
  Play,
  Trash2,
  X,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react-native';
import { useNavigation } from '@react-navigation/native';
import { downloadManager } from '../utils/DownloadManager.js';
import { useThemeApp, useAuthApp } from '../context/AppContext.jsx';
import { useResponsiveLayout } from '../utils/responsive.js';
import AppTopBar from '../components/AppTopBar.jsx';
import ConfirmActionModal from '../components/ConfirmActionModal.jsx';
import {
  SpringPressable,
  FadeImage,
  FloatingCircleButton,
  NativeMotionView,
  FluidSkeletonBox,
} from '../components/MotionPrimitives.jsx';
import { PremiumButton } from '../components/PremiumUI.jsx';
import { getThemePalette, RADIUS, hexToRgba, TYPE } from '../constants/theme.js';
import { haptic } from '../utils/haptics.js';

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

function ProgressRing({ pct = 0, accentColor = '#6C63FF' }) {
  const size = 36;
  const stroke = 3;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ - (circ * Math.min(100, Math.max(0, pct))) / 100;

  return (
    <View style={styles.ringWrap}>
      <Svg width={size} height={size}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke="rgba(255,255,255,0.22)" strokeWidth={stroke} fill="rgba(0,0,0,0.62)" />
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={accentColor}
          strokeWidth={stroke}
          fill="transparent"
          strokeDasharray={`${circ}`}
          strokeDashoffset={offset}
          strokeLinecap="round"
          rotation="-90"
          origin={`${size / 2}, ${size / 2}`}
        />
      </Svg>
      <Text style={[styles.ringText, { color: accentColor }]}>{pct}%</Text>
    </View>
  );
}

export default function DownloadScreen() {
  const navigation = useNavigation();
  const { padH, tabBottomPad } = useResponsiveLayout();
  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const { storageHydrated } = useAuthApp();
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);
  const [downloads, setDownloads] = useState(() => downloadManager.getDownloadsList());
  const [deleteTarget, setDeleteTarget] = useState(null);

  useEffect(() => {
    const sync = () => setDownloads(downloadManager.getDownloadsList());
    const unsub = downloadManager.subscribe(sync);
    return unsub;
  }, []);

  const { activeList, completedList, failedList, groupedRows } = useMemo(() => {
    const active = [];
    const completed = [];
    const failed = [];
    const bySeries = new Map();

    for (let i = 0; i < downloads.length; i++) {
      const d = downloads[i];
      if (!d) continue;
      if (d.status === 'downloading') active.push(d);
      else if (d.status === 'completed') completed.push(d);
      else failed.push(d);

      const aid = String(d.animeId || d.animeTitle || 'other');
      if (!bySeries.has(aid)) {
        bySeries.set(aid, {
          animeId: d.animeId,
          title: d.animeTitle || 'Downloaded Anime',
          items: [],
          totalBytes: 0,
          latestAt: 0,
        });
      }
      const grp = bySeries.get(aid);
      grp.items.push(d);
      grp.totalBytes += Number(d.totalBytes || d.downloadedBytes || 0);
      grp.latestAt = Math.max(grp.latestAt, Number(d.createdAt || 0));
    }

    const groups = Array.from(bySeries.values()).sort((a, b) => b.latestAt - a.latestAt);
    const rows = [];
    groups.forEach((g) => {
      g.items.sort((a, b) => Number(a.episode || 0) - Number(b.episode || 0));
      rows.push({
        kind: 'header',
        key: `grp_${g.animeId || g.title}`,
        title: g.title,
        count: g.items.length,
        totalBytes: g.totalBytes,
      });
      g.items.forEach((item) => {
        rows.push({
          kind: 'item',
          key: item.taskId,
          item,
        });
      });
    });

    return { activeList: active, completedList: completed, failedList: failed, groupedRows: rows };
  }, [downloads]);

  const playOffline = useCallback(
    (item) => {
      if (!item.filePath) {
        showToast('Downloaded file missing');
        return;
      }
      haptic.medium();
      navigation.navigate('Player', {
        anime: {
          id: item.animeId,
          title: { romaji: item.animeTitle, english: item.animeTitle },
          coverImage: { large: item.coverImage },
          bannerImage: item.bannerImage,
          format: item.format || 'TV',
        },
        episode: item.episode,
        subOrDub: item.track || 'sub',
        localFileUri: downloadManager.resolvePlayableUri(item.filePath),
        localSubtitlePath: item.subtitlePath || null,
        subtitles: item.subtitles || [],
        startFullscreen: true,
      });
    },
    [navigation, showToast]
  );

  const handleRetry = useCallback(
    (item) => {
      haptic.medium();
      if (item.streamUrl) {
        showToast(`Retrying Episode ${item.episode}...`);
        downloadManager
          .startDownload({
            anime: {
              id: item.animeId,
              title: { romaji: item.animeTitle, english: item.animeTitle },
              coverImage: { large: item.coverImage },
              bannerImage: item.bannerImage,
              format: item.format || 'TV',
            },
            episode: item.episode,
            streamUrl: item.streamUrl,
            referer: item.referer || '',
            subtitles: item.subtitles || [],
            audioTrack: item.track || 'sub',
            quality: item.quality || 'HD',
            isHls: item.isHls !== false,
          })
          .catch(() => {
            showToast('Stream link expired — pick a fresh server');
            navigation.navigate('Detail', { id: item.animeId });
          });
      } else {
        showToast('Open episode to select a fresh source');
        navigation.navigate('Detail', { id: item.animeId });
      }
    },
    [navigation, showToast]
  );

  const handleTrashPress = useCallback(
    (item) => {
      haptic.medium();
      if (item.status === 'downloading') {
        downloadManager.cancelDownload(item.animeId, item.episode, item.track);
        showToast('Download cancelled');
      } else if (item.status === 'completed') {
        setDeleteTarget(item);
      } else {
        downloadManager.removeDownload(item.taskId);
        showToast('Failed entry removed');
      }
    },
    [showToast]
  );

  const confirmDelete = useCallback(() => {
    if (!deleteTarget) return;
    downloadManager.removeDownload(deleteTarget.taskId);
    setDeleteTarget(null);
    showToast('Offline episode deleted');
  }, [deleteTarget, showToast]);

  const subtitleParts = [];
  if (downloads.length === 0) subtitleParts.push('No downloads yet');
  else {
    subtitleParts.push(`${completedList.length} saved`);
    if (activeList.length > 0) subtitleParts.push(`${activeList.length} active`);
    if (failedList.length > 0) subtitleParts.push(`${failedList.length} failed`);
  }

  const renderRow = useCallback(
    ({ item: row }) => {
      if (row.kind === 'header') {
        const sizeLabel = formatBytes(row.totalBytes);
        return (
          <View style={styles.groupHeader}>
            <Text numberOfLines={1} style={[styles.groupTitle, { color: theme.textPrimary }]}>
              {row.title}
            </Text>
            <Text style={[styles.groupMeta, { color: theme.textMuted }]}>
              {row.count} {row.count === 1 ? 'ep' : 'eps'}{sizeLabel ? ` · ${sizeLabel}` : ''}
            </Text>
          </View>
        );
      }

      const item = row.item;
      const isDownloading = item.status === 'downloading';
      const isCompleted = item.status === 'completed';
      const isFailed = item.status === 'error' || item.status === 'failed';
      const trackUpper = String(item.track || 'sub').toUpperCase();
      const sizeStr = formatBytes(item.totalBytes || item.downloadedBytes);

      return (
        <View style={[styles.card, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
          <SpringPressable
            scrollFriendly
            scaleTo={0.975}
            accessibilityRole="button"
            accessibilityLabel={
              isCompleted
                ? `Play ${item.animeTitle} Episode ${item.episode}`
                : `Open ${item.animeTitle}`
            }
            onPress={() =>
              isCompleted
                ? playOffline(item)
                : navigation.navigate('Detail', { id: item.animeId })
            }
            style={styles.cardMainTap}
          >
            <View style={[styles.posterWrap, { backgroundColor: theme.imagePlaceholder }]}>
              {item.coverImage ? (
                <FadeImage
                  source={{ uri: item.coverImage }}
                  style={StyleSheet.absoluteFill}
                  resizeMode="cover"
                  isDarkMode={isDarkMode}
                  placeholderColor={theme.imagePlaceholder}
                  recyclingKey={`dl_${item.taskId}`}
                  transition={0}
                />
              ) : null}
              {isDownloading ? <ProgressRing pct={item.progress || 0} accentColor={accentColor} /> : null}
            </View>

            <View style={styles.cardBody}>
              <View style={styles.metaRow}>
                <Text style={[styles.epMeta, { color: theme.textPrimary }]}>
                  Episode {item.episode}
                </Text>
                <View style={[styles.trackPill, { backgroundColor: theme.bgElevated }]}>
                  <Text style={[styles.trackPillText, { color: theme.textSecondary }]}>{trackUpper}</Text>
                </View>
                {item.quality ? (
                  <View style={[styles.trackPill, { backgroundColor: hexToRgba(accentColor, 0.14) }]}>
                    <Text style={[styles.trackPillText, { color: accentColor }]}>{item.quality}</Text>
                  </View>
                ) : null}
                {sizeStr ? (
                  <Text style={[styles.sizeMeta, { color: theme.textMuted }]}>{sizeStr}</Text>
                ) : null}
              </View>

              {isDownloading ? (
                <View style={styles.dlProgRow}>
                  <View style={[styles.progressTrack, { backgroundColor: theme.progressTrack }]}>
                    <View style={[styles.progressFill, { width: `${item.progress || 0}%`, backgroundColor: accentColor }]} />
                  </View>
                  <Text numberOfLines={1} style={[TYPE.numeric, { color: theme.textMuted, fontSize: 10.5, flexShrink: 0 }]}>
                    {item.statusText ? `${item.statusText} · ` : ''}{item.progress || 0}%
                  </Text>
                </View>
              ) : isCompleted ? (
                <View style={styles.savedRow}>
                  <CheckCircle2 size={12} color={theme.success} />
                  <Text style={[styles.savedStatus, { color: theme.success }]}>Saved to device</Text>
                </View>
              ) : (
                <View style={styles.savedRow}>
                  <AlertTriangle size={12} color={theme.danger} />
                  <Text style={[styles.failedStatus, { color: theme.danger }]} numberOfLines={1}>
                    {item.error || 'Download failed'}
                  </Text>
                </View>
              )}
            </View>
          </SpringPressable>

          <View style={styles.rightBtns}>
            {isCompleted ? (
              <FloatingCircleButton
                isDarkMode={isDarkMode}
                size={36}
                active
                accentColor={accentColor}
                accessibilityLabel={`Play downloaded Episode ${item.episode}`}
                onPress={() => playOffline(item)}
              >
                <Play size={14} color={theme.onAccent} fill={theme.onAccent} />
              </FloatingCircleButton>
            ) : null}

            {isFailed ? (
              <FloatingCircleButton
                isDarkMode={isDarkMode}
                size={36}
                active
                accentColor={theme.danger}
                accessibilityLabel={`Retry downloading Episode ${item.episode}`}
                onPress={() => handleRetry(item)}
              >
                <RotateCcw size={14} color="#FFFFFF" />
              </FloatingCircleButton>
            ) : null}

            <FloatingCircleButton
              isDarkMode={isDarkMode}
              size={36}
              accentColor={accentColor}
              accessibilityLabel={isDownloading ? 'Cancel download' : 'Delete download'}
              onPress={() => handleTrashPress(item)}
            >
              {isDownloading ? (
                <X size={14} color={theme.textSecondary} />
              ) : (
                <Trash2 size={14} color={theme.textSecondary} />
              )}
            </FloatingCircleButton>
          </View>
        </View>
      );
    },
    [theme, accentColor, navigation, playOffline, handleRetry, handleTrashPress]
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.bgDeep }]}>
      <AppTopBar
        title="Download Center"
        subtitle={subtitleParts.join(' · ')}
        isDarkMode={isDarkMode}
        accentColor={accentColor}
        padH={padH}
        leftIcon={
          <View style={[styles.headerBadge, { backgroundColor: accentColor }]}>
            <Download size={17} color="#fff" />
          </View>
        }
      />

      <View style={styles.container}>
        {!storageHydrated ? (
          <View style={{ paddingHorizontal: padH, paddingTop: 14, gap: 12 }}>
            {[1, 2, 3, 4].map((k) => (
              <FluidSkeletonBox key={k} width="100%" height={84} borderRadius={16} isDarkMode={isDarkMode} />
            ))}
          </View>
        ) : downloads.length === 0 ? (
          <NativeMotionView visible appear transitionMode="fade" style={styles.empty}>
            <View style={[styles.emptyIcon, { backgroundColor: hexToRgba(accentColor, 0.12), borderColor: hexToRgba(accentColor, 0.25) }]}>
              <Film size={34} color={accentColor} strokeWidth={1.6} />
            </View>
            <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>No Downloads Yet</Text>
            <Text style={[styles.emptySub, { color: theme.textMuted }]}>
              Go to any anime episode and tap Download to save episodes for offline viewing.
            </Text>
            <PremiumButton
              title="Browse Anime"
              variant="primary"
              pill
              size="md"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              onPress={() => navigation.navigate('Home')}
              style={{ marginTop: 6 }}
            />
          </NativeMotionView>
        ) : (
          <FlashList
            data={groupedRows}
            keyExtractor={(row) => row.key}
            getItemType={(row) => row.kind}
            drawDistance={480}
            contentContainerStyle={{
              paddingHorizontal: padH,
              paddingTop: 10,
              paddingBottom: tabBottomPad,
            }}
            showsVerticalScrollIndicator={false}
            renderItem={renderRow}
          />
        )}
      </View>

      <ConfirmActionModal
        visible={Boolean(deleteTarget)}
        title="Delete Offline Episode?"
        message={
          deleteTarget
            ? `Remove ${deleteTarget.animeTitle} Episode ${deleteTarget.episode} from device storage?`
            : ''
        }
        confirmLabel="Delete"
        destructive
        isDarkMode={isDarkMode}
        accentColor={accentColor}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerBadge: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 48, paddingHorizontal: 28, gap: 12 },
  emptyIcon: { width: 82, height: 82, borderRadius: 26, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  emptyTitle: { ...TYPE.sectionTitle, fontSize: 18 },
  emptySub: { ...TYPE.body, textAlign: 'center', lineHeight: 20, maxWidth: 280 },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: 12,
    marginBottom: 8,
    paddingHorizontal: 2,
  },
  groupTitle: { ...TYPE.sectionTitle, fontSize: 14.5, flex: 1 },
  groupMeta: { ...TYPE.meta, ...TYPE.numeric, fontSize: 11.5 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 11,
    borderRadius: 16,
    borderWidth: 1,
    gap: 10,
    marginBottom: 9,
  },
  cardMainTap: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 11 },
  posterWrap: {
    width: 48,
    height: 66,
    borderRadius: 10,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  ringWrap: { alignItems: 'center', justifyContent: 'center' },
  ringText: { ...TYPE.numeric, position: 'absolute', fontSize: 8.5 },
  cardBody: { flex: 1, minWidth: 0, gap: 5 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  epMeta: { ...TYPE.rowTitle, ...TYPE.numeric, fontSize: 13.5 },
  sizeMeta: { ...TYPE.meta, ...TYPE.numeric, fontSize: 11.5 },
  trackPill: { paddingHorizontal: 5.5, paddingVertical: 1.5, borderRadius: 4 },
  trackPillText: { ...TYPE.badge, fontSize: 9.5 },
  dlProgRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  progressTrack: { flex: 1, height: 3.5, borderRadius: 2, overflow: 'hidden' },
  progressFill: { height: '100%' },
  savedRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  savedStatus: { ...TYPE.meta, fontSize: 11.5 },
  failedStatus: { ...TYPE.meta, fontSize: 11.5, flex: 1 },
  rightBtns: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 },
});
