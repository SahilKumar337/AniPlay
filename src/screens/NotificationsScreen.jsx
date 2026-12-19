import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { LinearGradient } from 'expo-linear-gradient';
import { Trash2, BellOff, Sparkles, Clock, Bell, CheckCheck } from 'lucide-react-native';
import { useNavigation } from '@react-navigation/native';
import {
  subscribeNotifications,
  markAsRead,
  markAllAsRead,
  clearNotifications,
  getReminders,
  toggleReminder,
} from '../api/notifications.js';
import { useThemeApp, useAuthApp } from '../context/AppContext.jsx';
import { useResponsiveLayout } from '../utils/responsive.js';
import AppTopBar from '../components/AppTopBar.jsx';
import ConfirmActionModal from '../components/ConfirmActionModal.jsx';
import {
  SpringPressable,
  FloatingCircleButton,
  SlidingSegmentedPill,
  FluidSkeletonBox,
} from '../components/MotionPrimitives.jsx';
import { PremiumPill } from '../components/PremiumUI.jsx';
import { getThemePalette, RADIUS, hexToRgba, TYPE } from '../constants/theme.js';
import { haptic } from '../utils/haptics.js';

function relTime(ts) {
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function getDateBucket(ts) {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86400000;
  const startOfWeek = startOfToday - 7 * 86400000;
  if (ts >= startOfToday) return 'Today';
  if (ts >= startOfYesterday) return 'Yesterday';
  if (ts >= startOfWeek) return 'This Week';
  return 'Earlier';
}

function formatAiringEta(secOrMs) {
  if (!secOrMs) return 'Scheduled alert active';
  const ms = secOrMs > 1e12 ? secOrMs : secOrMs * 1000;
  const diff = Math.max(0, Math.floor((ms - Date.now()) / 1000));
  if (diff <= 0) return 'Airing soon';
  const d = Math.floor(diff / 86400);
  const h = Math.floor((diff % 86400) / 3600);
  const m = Math.floor((diff % 3600) / 60);
  if (d > 0) return `Airs in ${d}d ${h}h`;
  if (h > 0) return `Airs in ${h}h ${m}m`;
  return `Airs in ${Math.max(1, m)}m`;
}

export default function NotificationsScreen() {
  const navigation = useNavigation();
  const { padH, stackBottomPad } = useResponsiveLayout();
  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const { storageHydrated } = useAuthApp();
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);

  const [list, setList] = useState([]);
  const [reminders, setReminders] = useState(() => getReminders() || []);
  const [filterTab, setFilterTab] = useState('All');
  const [clearModalVisible, setClearModalVisible] = useState(false);

  useEffect(() => {
    const unsub = subscribeNotifications((items) => {
      setList(items);
      setReminders(getReminders() || []);
    });
    return unsub;
  }, []);

  const unreadTotal = useMemo(() => list.filter((n) => !n.read).length, [list]);

  const rows = useMemo(() => {
    const output = [];
    if (filterTab !== 'Releases' && reminders.length > 0) {
      output.push({
        kind: 'section',
        key: 'sec_active_reminders',
        title: `ACTIVE AIRING REMINDERS (${reminders.length})`,
      });
      reminders.forEach((r) => {
        output.push({
          kind: 'reminder',
          key: `rem_${r.animeId}_${r.episode || 0}`,
          reminder: r,
        });
      });
    }

    const filtered = list.filter((n) => {
      if (filterTab === 'Releases') return n.type === 'airing';
      if (filterTab === 'Reminders') return n.type === 'reminder';
      return true;
    });

    const order = ['Today', 'Yesterday', 'This Week', 'Earlier'];
    const buckets = { Today: [], Yesterday: [], 'This Week': [], Earlier: [] };
    filtered.forEach((item) => {
      const b = getDateBucket(item.timestamp || Date.now());
      buckets[b].push(item);
    });

    order.forEach((title) => {
      if (buckets[title].length === 0) return;
      output.push({
        kind: 'section',
        key: `sec_${title}`,
        title: title.toUpperCase(),
      });
      buckets[title].forEach((n) => {
        output.push({
          kind: 'notif',
          key: String(n.id),
          item: n,
        });
      });
    });

    return output;
  }, [list, reminders, filterTab]);

  const handleMarkAllRead = useCallback(() => {
    haptic.light();
    markAllAsRead();
    showToast('All notifications marked read');
  }, [showToast]);

  const handleConfirmClear = useCallback(() => {
    setClearModalVisible(false);
    haptic.medium();
    clearNotifications();
    showToast('Notifications cleared');
  }, [showToast]);

  const handleCancelReminder = useCallback(
    (rem) => {
      haptic.medium();
      toggleReminder({ id: rem.animeId, title: { english: rem.title, romaji: rem.title } });
      setReminders(getReminders() || []);
      showToast('Reminder removed');
    },
    [showToast]
  );

  const renderRow = useCallback(
    ({ item: row }) => {
      if (row.kind === 'section') {
        return <Text style={[styles.secHeader, { color: theme.textMuted }]}>{row.title}</Text>;
      }

      if (row.kind === 'reminder') {
        const rem = row.reminder;
        return (
          <View style={[styles.card, { backgroundColor: theme.bgCard, borderColor: hexToRgba(accentColor, 0.3) }]}>
            <SpringPressable
              scrollFriendly
              scaleTo={0.985}
              onPress={() => navigation.navigate('Detail', { id: rem.animeId })}
              style={styles.remMainTap}
            >
              <LinearGradient colors={[accentColor, hexToRgba(accentColor, 0.72)]} style={styles.squircle}>
                <Bell size={18} color="#fff" />
              </LinearGradient>
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text numberOfLines={1} style={[styles.cardTitle, { color: theme.textPrimary }]}>
                  {rem.title || 'Scheduled Anime'}
                </Text>
                <Text style={[styles.cardBody, { color: theme.textSecondary }]}>
                  {rem.episode ? `Episode ${rem.episode} · ` : ''}
                  {formatAiringEta(rem.airingAt)}
                </Text>
              </View>
            </SpringPressable>

            <FloatingCircleButton
              scrollFriendly
              isDarkMode={isDarkMode}
              size={36}
              accentColor={theme.danger}
              accessibilityLabel={`Cancel reminder for ${rem.title}`}
              onPress={() => handleCancelReminder(rem)}
            >
              <BellOff size={15} color={theme.danger} />
            </FloatingCircleButton>
          </View>
        );
      }

      const item = row.item;
      const IconComp = item.type === 'airing' ? Bell : item.type === 'reminder' ? Clock : Sparkles;
      const tint = item.type === 'reminder' ? '#818cf8' : item.type === 'airing' ? '#22c55e' : accentColor;

      return (
        <SpringPressable
          scrollFriendly
          scaleTo={0.98}
          onPress={() => {
            haptic.light();
            markAsRead(item.id);
            if (item.animeId || item.anime?.id) {
              navigation.navigate('Detail', { id: item.animeId || item.anime?.id, anime: item.anime });
            }
          }}
          style={[
            styles.card,
            {
              backgroundColor: item.read ? theme.bgCard : hexToRgba(tint, 0.1),
              borderColor: item.read ? theme.border : hexToRgba(tint, 0.35),
            },
          ]}
        >
          <LinearGradient colors={[tint, hexToRgba(tint, 0.68)]} style={styles.squircle}>
            <IconComp size={18} color="#fff" />
          </LinearGradient>

          <View style={{ flex: 1, gap: 4 }}>
            <View style={styles.titleRow}>
              <Text numberOfLines={2} style={[styles.cardTitle, { color: theme.textPrimary }]}>
                {item.title}
              </Text>
              {!item.read ? <View style={[styles.unreadDot, { backgroundColor: tint }]} /> : null}
            </View>
            {item.body ? (
              <Text style={[styles.cardBody, { color: theme.textSecondary }]}>{item.body}</Text>
            ) : null}
            <Text style={[styles.timeText, { color: theme.textMuted }]}>{relTime(item.timestamp)}</Text>
          </View>
        </SpringPressable>
      );
    },
    [theme, accentColor, navigation, handleCancelReminder]
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.bgDeep }]}>
      <AppTopBar
        title="Notifications"
        subtitle={unreadTotal > 0 ? `${unreadTotal} unread · ${reminders.length} reminders` : `${list.length} alerts · ${reminders.length} reminders`}
        onBack={() => navigation.goBack()}
        isDarkMode={isDarkMode}
        accentColor={accentColor}
        padH={padH}
        rightContent={
          <View style={styles.headerActions}>
            {unreadTotal > 0 ? (
              <PremiumPill
                label="Read All"
                active
                variant="soft"
                size="sm"
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                accessibilityLabel="Mark all notifications as read"
                leftIcon={<CheckCheck size={13} color={isDarkMode ? theme.accentLight : theme.accentDeep} />}
                onPress={handleMarkAllRead}
              />
            ) : null}

            <PremiumPill
              label="Clear"
              active={false}
              size="sm"
              disabled={list.length === 0}
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              accessibilityLabel="Clear all notifications"
              leftIcon={<Trash2 size={13} color={theme.textSecondary} />}
              onPress={() => setClearModalVisible(true)}
            />
          </View>
        }
        bottomContent={
          <SlidingSegmentedPill
            options={[
              { key: 'All', label: 'All' },
              { key: 'Releases', label: 'Releases' },
              { key: 'Reminders', label: `Reminders${reminders.length > 0 ? ` (${reminders.length})` : ''}` },
            ]}
            activeKey={filterTab}
            onSelect={setFilterTab}
            accentColor={accentColor}
            theme={theme}
          />
        }
      />

      <View style={styles.container}>
        {!storageHydrated ? (
          <View style={{ paddingHorizontal: padH, paddingTop: 10, gap: 10 }}>
            {[1, 2, 3, 4, 5].map((k) => (
              <FluidSkeletonBox key={k} width="100%" height={78} borderRadius={16} isDarkMode={isDarkMode} />
            ))}
          </View>
        ) : rows.length === 0 ? (
          <View style={[styles.empty, { paddingTop: 36 }]}>
            <View style={[styles.emptyIcon, { backgroundColor: hexToRgba(accentColor, 0.14) }]}>
              <BellOff size={32} color={accentColor} />
            </View>
            <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>No notifications</Text>
            <Text style={[styles.emptySub, { color: theme.textSecondary }]}>
              Episode airing reminders and system updates appear here cleanly.
            </Text>
          </View>
        ) : (
          <FlashList
            data={rows}
            keyExtractor={(row) => row.key}
            getItemType={(row) => row.kind}
            drawDistance={450}
            contentContainerStyle={{
              paddingHorizontal: padH,
              paddingTop: 10,
              paddingBottom: stackBottomPad,
            }}
            showsVerticalScrollIndicator={false}
            renderItem={renderRow}
          />
        )}
      </View>

      <ConfirmActionModal
        visible={clearModalVisible}
        title="Clear All Notifications?"
        message="This removes your notification feed history. Active airing reminders remain scheduled."
        confirmLabel="Clear Feed"
        destructive
        isDarkMode={isDarkMode}
        accentColor={accentColor}
        onCancel={() => setClearModalVisible(false)}
        onConfirm={handleConfirmClear}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  secHeader: { ...TYPE.overline, marginTop: 10, marginBottom: 6 },
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    padding: 13,
    borderRadius: 16,
    borderWidth: 1,
    gap: 12,
    marginBottom: 9,
  },
  remMainTap: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12 },
  squircle: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  cardTitle: { ...TYPE.rowTitle, flex: 1, fontSize: 13.5, lineHeight: 18 },
  unreadDot: { width: 8, height: 8, borderRadius: 4 },
  cardBody: { ...TYPE.bodyCompact, lineHeight: 18.5 },
  timeText: { ...TYPE.meta, fontSize: 11, marginTop: 2 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10 },
  emptyIcon: { width: 68, height: 68, borderRadius: 22, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  emptyTitle: { ...TYPE.sectionTitle, fontSize: 18 },
  emptySub: { ...TYPE.body, textAlign: 'center', lineHeight: 20, maxWidth: 270 },
});
