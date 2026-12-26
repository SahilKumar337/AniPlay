import React, { useState, useMemo, useCallback } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { Clock, Trash2, Play, Info, CheckCheck, Sparkles } from 'lucide-react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import {
  useThemeApp,
  useAuthApp,
  useWatchlistApp,
  useRecentlyViewedApp,
  useAllProgress,
} from '../context/AppContext.jsx';
import { useResponsiveLayout } from '../utils/responsive.js';
import { getTitle, getCover } from '../api/anilist.js';
import { getDetailCache } from '../utils/cache.js';
import { getVerifiedDisplayEpisodeCount } from '../utils/animeStreamUtils.js';
import AppTopBar from '../components/AppTopBar.jsx';
import ConfirmActionModal from '../components/ConfirmActionModal.jsx';
import {
  SpringPressable,
  FadeImage,
  FloatingCircleButton,
  SlidingSegmentedPill,
  FluidSkeletonBox,
} from '../components/MotionPrimitives.jsx';
import { PremiumButton } from '../components/PremiumUI.jsx';
import { getThemePalette, hexToRgba, TYPE, RADIUS } from '../constants/theme.js';
import { haptic } from '../utils/haptics.js';

const HIST_SEPARATOR = () => <View style={{ height: 10 }} />;

function summarizeProgressEntries(epEntries) {
  let doneEpsCount = 0;
  let latestEntry = null;
  let latestTs = -1;
  for (let i = 0; i < epEntries.length; i++) {
    const entry = epEntries[i];
    const v = entry[1];
    if (v?.completed || (v?.duration > 0 && v.time / v.duration >= 0.85)) {
      doneEpsCount += 1;
    }
    const ts = v?.updatedAt || 0;
    if (ts > latestTs || !latestEntry) {
      latestTs = ts;
      latestEntry = entry;
    }
  }
  return { doneEpsCount, latestProgEntry: latestEntry };
}

export default function HistoryScreen({ initialTab: propInitialTab = 'All', headerTitle: propHeaderTitle = 'Watch History' } = {}) {
  const navigation = useNavigation();
  const route = useRoute();
  const { padH, stackBottomPad } = useResponsiveLayout();
  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const { storageHydrated } = useAuthApp();
  const { watchlist } = useWatchlistApp();
  const {
    recentlyViewed,
    addToRecentlyViewed,
    removeFromRecentlyViewed,
    clearRecentlyViewed,
  } = useRecentlyViewedApp();
  const progress = useAllProgress();
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);

  const startingTab = route?.params?.initialTab || propInitialTab || 'All';
  const [tab, setTab] = useState(startingTab);
  const [clearModalVisible, setClearModalVisible] = useState(false);

  const entries = useMemo(() => {
    if (!storageHydrated) return [];
    const map = new Map();

    // 1. Seed from recentlyViewed (preserves preferred audioTrack and last watched episode)
    (recentlyViewed || []).forEach((item) => {
      if (!item?.id) return;
      const aid = String(item.id);
      const epsMap = progress?.[aid] || {};
      const epEntries = Object.entries(epsMap);
      const { doneEpsCount, latestProgEntry } = summarizeProgressEntries(epEntries);

      const ep = Number(item.lastEp || latestProgEntry?.[0] || 1);
      const p = epsMap[String(ep)] || null;
      const pct = p?.duration > 0 ? Math.min(100, Math.round((p.time / p.duration) * 100)) : 0;
      const epDone = Boolean(p?.completed || (p?.duration > 0 && p.time / p.duration >= 0.85));
      const totalEps = getVerifiedDisplayEpisodeCount(item);
      const isDone = totalEps
        ? doneEpsCount >= totalEps || (ep >= totalEps && epDone)
        : epDone;

      map.set(aid, {
        id: aid,
        item,
        ep,
        pct,
        epDone,
        doneEpsCount: Math.max(doneEpsCount, isDone && totalEps ? totalEps : 0),
        totalEps,
        isDone,
        audioTrack: item.audioTrack || 'sub',
        inRecent: true,
        sortTs: Math.max(Number(item.viewedAt || 0), Number(latestProgEntry?.[1]?.updatedAt || 0)),
      });
    });

    // 2. Fold in any tracked progress entries not currently present in recentlyViewed
    const watchlistById = new Map();
    for (let i = 0; i < watchlist.length; i++) {
      const w = watchlist[i];
      if (w?.id != null) watchlistById.set(String(w.id), w);
    }

    Object.entries(progress || {}).forEach(([aid, epsMap]) => {
      if (map.has(String(aid))) return;
      const epEntries = Object.entries(epsMap || {});
      if (epEntries.length === 0) return;

      const animeMeta =
        watchlistById.get(String(aid)) ||
        getDetailCache(aid);
      if (!animeMeta) return;

      const { doneEpsCount, latestProgEntry } = summarizeProgressEntries(epEntries);
      const ep = Number(latestProgEntry?.[0] || 1);
      const p = latestProgEntry?.[1] || null;
      const pct = p?.duration > 0 ? Math.min(100, Math.round((p.time / p.duration) * 100)) : 0;
      const epDone = Boolean(p?.completed || (p?.duration > 0 && p.time / p.duration >= 0.85));
      const totalEps = getVerifiedDisplayEpisodeCount(animeMeta);
      const isDone = totalEps
        ? doneEpsCount >= totalEps || (ep >= totalEps && epDone)
        : epDone;

      map.set(String(aid), {
        id: String(aid),
        item: animeMeta,
        ep,
        pct,
        epDone,
        doneEpsCount,
        totalEps,
        isDone,
        audioTrack: 'sub',
        inRecent: false,
        sortTs: Number(p?.updatedAt || 0),
      });
    });

    return Array.from(map.values()).sort((a, b) => b.sortTs - a.sortTs);
  }, [storageHydrated, recentlyViewed, watchlist, progress]);

  const counts = useMemo(() => {
    let watching = 0;
    let completed = 0;
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].isDone) completed += 1;
      else watching += 1;
    }
    return { All: entries.length, Watching: watching, Completed: completed };
  }, [entries]);

  const filtered = useMemo(() => {
    if (tab === 'Watching') return entries.filter((x) => !x.isDone);
    if (tab === 'Completed') return entries.filter((x) => x.isDone);
    return entries;
  }, [entries, tab]);

  const handleRemoveEntry = useCallback(
    (entry) => {
      haptic.medium();
      removeFromRecentlyViewed(entry.item.id);
      showToast('Removed from History', {
        label: 'Undo',
        onPress: () => addToRecentlyViewed(entry.item, entry.ep, entry.audioTrack),
      });
    },
    [removeFromRecentlyViewed, addToRecentlyViewed, showToast]
  );

  const handleConfirmClearAll = useCallback(() => {
    setClearModalVisible(false);
    haptic.heavy();
    clearRecentlyViewed();
    showToast('Watch history cleared');
  }, [clearRecentlyViewed, showToast]);

  const openResume = useCallback(
    (entry) => {
      haptic.light();
      navigation.navigate('Player', {
        anime: entry.item,
        episode: entry.ep,
        subOrDub: entry.audioTrack || 'sub',
      });
    },
    [navigation]
  );

  const openDetail = useCallback(
    (entry) => {
      haptic.light();
      navigation.navigate('Detail', { id: entry.item.id, anime: entry.item });
    },
    [navigation]
  );

  const renderItem = useCallback(
    ({ item: entry }) => {
      const { item, ep, pct, isDone, doneEpsCount, totalEps, inRecent } = entry;
      const barPct = isDone ? 100 : totalEps && doneEpsCount > 0 ? Math.max(pct, Math.round((doneEpsCount / totalEps) * 100)) : pct;

      return (
        <View style={[styles.row, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
          <SpringPressable
            scrollFriendly
            scaleTo={0.975}
            accessibilityRole="button"
            accessibilityLabel={`Resume ${getTitle(item)} Episode ${ep}`}
            onPress={() => openResume(entry)}
            style={styles.rowTap}
          >
            <View style={[styles.posterWrap, { backgroundColor: theme.imagePlaceholder }]}>
              <FadeImage
                source={{ uri: getCover(item, 'thumb', 64) }}
                style={StyleSheet.absoluteFill}
                resizeMode="cover"
                isDarkMode={isDarkMode}
                placeholderColor={theme.imagePlaceholder}
                recyclingKey={`hist_${item.id}`}
                transition={0}
              />
              <View style={styles.playOverlay}>
                <Play size={14} color="#fff" fill="#fff" />
              </View>
            </View>

            <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
              <Text numberOfLines={2} style={[styles.title, { color: theme.textPrimary }]}>
                {getTitle(item)}
              </Text>

              <View style={styles.badgeRow}>
                <View
                  style={[
                    styles.stateBadge,
                    { backgroundColor: isDone ? 'rgba(56,189,248,0.16)' : theme.successDim },
                  ]}
                >
                  <Text style={[styles.stateBadgeText, { color: isDone ? '#0284c7' : theme.success }]}>
                    {isDone ? 'COMPLETED' : 'WATCHING'}
                  </Text>
                </View>
                <Text style={[styles.epMeta, { color: theme.textSecondary }]}>
                  Ep {ep}{totalEps ? ` / ${totalEps}` : ''}
                </Text>
                {entry.audioTrack === 'dub' ? (
                  <View style={[styles.dubBadge, { backgroundColor: hexToRgba(accentColor, 0.14) }]}>
                    <Text style={[styles.dubText, { color: accentColor }]}>DUB</Text>
                  </View>
                ) : null}
              </View>

              <View style={[styles.progTrack, { backgroundColor: theme.progressTrack }]}>
                <View style={[styles.progFill, { width: `${barPct}%`, backgroundColor: accentColor }]} />
              </View>
            </View>
          </SpringPressable>

          <View style={styles.rowActions}>
            <FloatingCircleButton
              scrollFriendly
              isDarkMode={isDarkMode}
              size={36}
              accentColor={accentColor}
              accessibilityLabel={`Details for ${getTitle(item)}`}
              onPress={() => openDetail(entry)}
            >
              <Info size={15} color={theme.textSecondary} />
            </FloatingCircleButton>

            {inRecent ? (
              <FloatingCircleButton
                scrollFriendly
                isDarkMode={isDarkMode}
                size={36}
                accentColor={theme.danger}
                accessibilityLabel={`Remove ${getTitle(item)} from history`}
                onPress={() => handleRemoveEntry(entry)}
              >
                <Trash2 size={15} color={theme.textMuted} />
              </FloatingCircleButton>
            ) : null}
          </View>
        </View>
      );
    },
    [theme, accentColor, openResume, openDetail, handleRemoveEntry]
  );

  const HeaderIcon = startingTab === 'Watching' ? CheckCheck : Clock;

  return (
    <View style={[styles.container, { backgroundColor: theme.bgDeep }]}>
      <AppTopBar
        title={propHeaderTitle}
        subtitle={
          !storageHydrated
            ? 'Synced local & cloud watch history'
            : `${counts.Watching} watching · ${counts.Completed} completed`
        }
        onBack={() => navigation.goBack()}
        isDarkMode={isDarkMode}
        accentColor={accentColor}
        padH={padH}
        leftIcon={
          <View
            style={[
              styles.clockBadge,
              { backgroundColor: hexToRgba(accentColor, 0.16), borderColor: hexToRgba(accentColor, 0.35) },
            ]}
          >
            <HeaderIcon size={16} color={accentColor} />
          </View>
        }
        rightContent={
          recentlyViewed.length > 0 ? (
            <PremiumButton
              title="Clear"
              variant="danger"
              pill
              size="xs"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              hapticType="selection"
              accessibilityLabel="Clear all watch history"
              leftIcon={<Trash2 size={12} color="#FFFFFF" />}
              onPress={() => setClearModalVisible(true)}
            />
          ) : null
        }
        bottomContent={
          <SlidingSegmentedPill
            options={[
              { key: 'All', label: `All (${counts.All})` },
              { key: 'Watching', label: `Watching (${counts.Watching})` },
              { key: 'Completed', label: `Done (${counts.Completed})` },
            ]}
            activeKey={tab}
            onSelect={setTab}
            accentColor={accentColor}
            theme={theme}
          />
        }
      />

      <View style={styles.container}>
        {!storageHydrated ? (
          <View style={{ paddingHorizontal: padH, paddingTop: 14, gap: 10 }}>
            {[1, 2, 3, 4, 5].map((k) => (
              <FluidSkeletonBox key={k} width="100%" height={106} borderRadius={16} isDarkMode={isDarkMode} />
            ))}
          </View>
        ) : filtered.length === 0 ? (
          <View style={[styles.empty, { paddingTop: 36 }]}>
            <View style={[styles.emptyIcon, { backgroundColor: hexToRgba(accentColor, 0.14) }]}>
              <Clock size={32} color={accentColor} />
            </View>
            <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>
              {entries.length === 0 ? 'No watch history yet' : `No ${tab.toLowerCase()} anime`}
            </Text>
            <Text style={[styles.emptySub, { color: theme.textSecondary }]}>
              {entries.length === 0
                ? 'Episodes you stream appear here so you can jump straight back in.'
                : 'Try switching tabs or start another episode.'}
            </Text>
            {entries.length === 0 ? (
              <PremiumButton
                title="Explore Anime"
                variant="primary"
                pill
                size="md"
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                leftIcon={<Sparkles size={15} color={theme.onAccent} />}
                onPress={() => navigation.navigate('Browse')}
                style={{ marginTop: 6 }}
              />
            ) : null}
          </View>
        ) : (
          <FlashList
            data={filtered}
            keyExtractor={(entry) => entry.id}
            drawDistance={480}
            ItemSeparatorComponent={HIST_SEPARATOR}
            contentContainerStyle={{
              paddingHorizontal: padH,
              paddingTop: 14,
              paddingBottom: stackBottomPad,
            }}
            showsVerticalScrollIndicator={false}
            renderItem={renderItem}
          />
        )}
      </View>

      <ConfirmActionModal
        visible={clearModalVisible}
        title="Clear Watch History?"
        message="This clears your recently watched list on this device. Saved episode timestamps remain intact."
        confirmLabel="Clear History"
        destructive
        isDarkMode={isDarkMode}
        accentColor={accentColor}
        onCancel={() => setClearModalVisible(false)}
        onConfirm={handleConfirmClearAll}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  clockBadge: {
    width: 36,
    height: 36,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10 },
  emptyIcon: { width: 68, height: 68, borderRadius: 22, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  emptyTitle: { ...TYPE.sectionTitle, fontSize: 18 },
  emptySub: { ...TYPE.body, textAlign: 'center', lineHeight: 20, maxWidth: 280 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 15,
    borderWidth: 1,
    gap: 10,
  },
  rowTap: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12 },
  posterWrap: {
    width: 56,
    height: 78,
    borderRadius: 10,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  playOverlay: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(0,0,0,0.68)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { ...TYPE.rowTitle, fontSize: 13.5, lineHeight: 18 },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 7, flexWrap: 'wrap' },
  stateBadge: { paddingHorizontal: 6.5, paddingVertical: 2, borderRadius: 5 },
  stateBadgeText: { ...TYPE.badge, fontSize: 9.5, letterSpacing: 0.4 },
  epMeta: { ...TYPE.meta, ...TYPE.numeric, fontSize: 11.5 },
  dubBadge: { paddingHorizontal: 5, paddingVertical: 1.5, borderRadius: 4 },
  dubText: { ...TYPE.badge, fontSize: 9 },
  progTrack: { height: 3.5, borderRadius: 2, overflow: 'hidden' },
  progFill: { height: '100%' },
  rowActions: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 },
});
