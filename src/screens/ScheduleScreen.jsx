import React, { memo, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  AppState,
  View,
  Text,
  StyleSheet,
  ScrollView,
  RefreshControl,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { LinearGradient } from 'expo-linear-gradient';
import { Bell, BellRing, Plus, Check, Play, RefreshCw, Calendar } from 'lucide-react-native';
import { useNavigation } from '@react-navigation/native';
import { getFullSchedule, buildScheduleSynthesisFallback, getTitle, getCover } from '../api/anilist.js';
import {
  getCachedData,
  setCachedData,
  getCacheAge,
  getCacheAgeLabel,
} from '../utils/cache.js';
import {
  fetchOncePerSession,
  getSessionValue,
  hasSessionFetched,
  clearSessionKey,
  setSessionValue,
} from '../utils/sessionMemory.js';
import { getReminders, toggleReminder } from '../api/notifications.js';
import { useThemeApp, useWatchlistApp } from '../context/AppContext.jsx';
import { useResponsiveLayout } from '../utils/responsive.js';
import {
  SpringPressable,
  FadeImage,
  NativeMotionView,
  FluidSkeletonBox,
} from '../components/MotionPrimitives.jsx';
import { PremiumButton } from '../components/PremiumUI.jsx';
import { getThemePalette, RADIUS, hexToRgba, shiftHexColor, FONTS, TYPE } from '../constants/theme.js';
import { haptic } from '../utils/haptics.js';

const SCHEDULE_SESSION_KEY = 'schedule_session';
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatClock24(d) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function getDayKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function getHourBucket(date) {
  const hourNum = date.getHours();
  return { key: `${String(hourNum).padStart(2, '0')}:00`, hourNum };
}

function normalizeAndMergeSlots(existingSlots, incomingList) {
  const seen = new Set();
  const merged = [];
  const appendList = (list) => {
    if (!Array.isArray(list)) return;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item?.media || !item?.airingAt) continue;
      const k = `${item.media.id}_${item.episode}_${item.airingAt}`;
      if (seen.has(k)) continue;
      seen.add(k);
      if (item._dayKey && item._hourKey && item._exactTime) {
        merged.push(item);
      } else {
        const d = new Date(item.airingAt * 1000);
        const { key: hourKey } = getHourBucket(d);
        merged.push({
          ...item,
          _dayKey: getDayKey(d),
          _hourKey: hourKey,
          _exactTime: formatClock24(d),
        });
      }
    }
  };
  appendList(existingSlots);
  appendList(incomingList);
  return merged;
}

function hasUpcomingScheduleCoverage(slots, todayKey) {
  if (!Array.isArray(slots) || slots.length === 0) {
    return { hasUpcoming: false, dayCount: 0, upcomingCount: 0 };
  }
  let upcomingCount = 0;
  const dayKeys = new Set();
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (s?._dayKey && s._dayKey >= todayKey) {
      upcomingCount += 1;
      dayKeys.add(s._dayKey);
    }
  }
  return {
    hasUpcoming: upcomingCount >= 4,
    dayCount: dayKeys.size,
    upcomingCount,
  };
}

const SKELETON_HOUR_GROUPS = [
  { id: 'sg1', cards: [0, 1] },
  { id: 'sg2', cards: [0] },
  { id: 'sg3', cards: [0, 1] },
];

const ScheduleSkeletonList = memo(function ScheduleSkeletonList({ padH, bottomPad, isDarkMode, theme }) {
  return (
    <ScrollView
      showsVerticalScrollIndicator={false}
      scrollEnabled={false}
      contentContainerStyle={{
        paddingHorizontal: padH,
        paddingTop: 12,
        paddingBottom: bottomPad,
        gap: 14,
      }}
    >
      {SKELETON_HOUR_GROUPS.map((grp) => (
        <View key={grp.id} style={{ gap: 9 }}>
          <View style={styles.hourRow}>
            <FluidSkeletonBox width={52} height={15} borderRadius={6} isDarkMode={isDarkMode} />
            <View style={[styles.hourRule, { backgroundColor: theme.border }]} />
          </View>
          {grp.cards.map((cIdx) => (
            <View
              key={`${grp.id}_${cIdx}`}
              style={[
                styles.card,
                {
                  backgroundColor: theme.bgCard,
                  borderColor: theme.border,
                },
              ]}
            >
              <FluidSkeletonBox width={52} height={74} borderRadius={10} isDarkMode={isDarkMode} />
              <View style={{ flex: 1, minWidth: 0, gap: 7 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <FluidSkeletonBox width={74} height={18} borderRadius={6} isDarkMode={isDarkMode} />
                  <FluidSkeletonBox width={38} height={13} borderRadius={5} isDarkMode={isDarkMode} />
                </View>
                <FluidSkeletonBox width="88%" height={15} borderRadius={6} isDarkMode={isDarkMode} />
                <FluidSkeletonBox width="56%" height={13} borderRadius={6} isDarkMode={isDarkMode} />
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 }}>
                  <FluidSkeletonBox width={70} height={24} borderRadius={12} isDarkMode={isDarkMode} />
                  <FluidSkeletonBox width={74} height={24} borderRadius={12} isDarkMode={isDarkMode} />
                </View>
              </View>
            </View>
          ))}
        </View>
      ))}
    </ScrollView>
  );
});

function buildReminderLookup(slots) {
  const map = {};
  if (!Array.isArray(slots) || slots.length === 0) return map;
  const stored = getReminders();
  for (let i = 0; i < slots.length; i++) {
    const aid = slots[i]?.media?.id;
    if (aid && stored[String(aid)]) {
      map[aid] = true;
    }
  }
  return map;
}

function ScheduleScreen() {
  const navigation = useNavigation();
  const { insets, padH, tabBottomPad, isNarrow } = useResponsiveLayout();
  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const { isInWatchlist, addToWatchlist, removeFromWatchlist } = useWatchlistApp();
  const theme = getThemePalette(isDarkMode, accentColor);
  const flashRef = useRef(null);
  const autoScrolledTodayRef = useRef(false);
  const [clockTick, setClockTick] = useState(0);

  useEffect(() => {
    let iv = null;
    let syncDelayTimer = null;
    let lastMinuteEpoch = Math.floor(Date.now() / 60000);
    let focused = navigation?.isFocused ? navigation.isFocused() : true;
    let active = AppState.currentState === 'active';

    const stopTicker = () => {
      if (iv) {
        clearInterval(iv);
        iv = null;
      }
      if (syncDelayTimer) {
        clearTimeout(syncDelayTimer);
        syncDelayTimer = null;
      }
    };
    const syncClockIfStale = () => {
      const nowEpoch = Math.floor(Date.now() / 60000);
      if (nowEpoch === lastMinuteEpoch) return;
      lastMinuteEpoch = nowEpoch;
      if (syncDelayTimer) clearTimeout(syncDelayTimer);
      // Defer past the 160ms tab crossfade so Schedule focus triggers 0 React work during transition
      syncDelayTimer = setTimeout(() => {
        syncDelayTimer = null;
        if (focused && active) {
          setClockTick((t) => (t + 1) & 0xffff);
        }
      }, 190);
    };
    const syncTicker = () => {
      if (focused && active) {
        if (!iv) {
          iv = setInterval(() => {
            lastMinuteEpoch = Math.floor(Date.now() / 60000);
            setClockTick((t) => (t + 1) & 0xffff);
          }, 60000);
        }
      } else {
        stopTicker();
      }
    };

    syncTicker();
    const unsubFocus = navigation?.addListener?.('focus', () => {
      focused = true;
      syncClockIfStale();
      syncTicker();
    });
    const unsubBlur = navigation?.addListener?.('blur', () => {
      focused = false;
      syncTicker();
    });
    const appSub = AppState.addEventListener('change', (nextState) => {
      active = nextState === 'active';
      if (active && focused) syncClockIfStale();
      syncTicker();
    });

    return () => {
      stopTicker();
      if (typeof unsubFocus === 'function') unsubFocus();
      if (typeof unsubBlur === 'function') unsubBlur();
      appSub?.remove?.();
    };
  }, [navigation]);

  const days = useMemo(() => {
    const arr = [];
    const base = new Date();
    for (let i = 0; i < 14; i++) {
      const d = new Date(base);
      d.setDate(base.getDate() + i);
      arr.push({
        key: getDayKey(d),
        label: i === 0 ? 'Today' : i === 1 ? 'Tmrw' : WEEKDAY_SHORT[d.getDay()],
        dateNum: d.getDate(),
      });
    }
    return arr;
  }, [Math.floor(clockTick / 15)]);

  const todayKey = days[0].key;

  // Read RAM or disk cache ONLY if it actually contains upcoming today/future broadcasts.
  const initialCacheState = useMemo(() => {
    const ram = getSessionValue(SCHEDULE_SESSION_KEY);
    if (hasSessionFetched(SCHEDULE_SESSION_KEY) && Array.isArray(ram?.slots)) {
      const cov = hasUpcomingScheduleCoverage(ram.slots, todayKey);
      if (cov.hasUpcoming) {
        return { slots: ram.slots, isFresh: true, hasUsable: true };
      }
    }
    const fullDisk = getCachedData('schedule_full', { allowOfflineFallback: false });
    const w1Disk = !fullDisk ? getCachedData('schedule_week1', { allowOfflineFallback: false }) : null;
    const w2Disk = !fullDisk ? getCachedData('schedule_week2', { allowOfflineFallback: false }) : null;
    const diskMerged = fullDisk
      ? normalizeAndMergeSlots([], fullDisk)
      : normalizeAndMergeSlots(w1Disk || [], w2Disk || []);
    if (diskMerged.length > 0) {
      const cov = hasUpcomingScheduleCoverage(diskMerged, todayKey);
      if (cov.hasUpcoming) {
        const ageMin = getCacheAge('schedule_full') ?? getCacheAge('schedule_week1');
        const isFresh = typeof ageMin === 'number' && ageMin < 30 && cov.dayCount >= 5;
        if (isFresh) {
          setSessionValue(SCHEDULE_SESSION_KEY, { slots: diskMerged }, true);
        }
        return { slots: diskMerged, isFresh, hasUsable: true };
      }
    }
    return { slots: [], isFresh: false, hasUsable: false };
  }, [todayKey]);

  const hasInitialSchedule = initialCacheState.hasUsable;
  const [selectedDayKey, setSelectedDayKey] = useState(todayKey);
  const [slots, setSlots] = useState(initialCacheState.slots);
  const slotsRef = useRef(slots);
  slotsRef.current = slots;
  const [fetchError, setFetchError] = useState(false);
  const [bgRefreshing, setBgRefreshing] = useState(false);
  const mountedRef = useRef(true);
  const focusedRef = useRef(navigation.isFocused ? navigation.isFocused() : true);
  const loadScheduleRef = useRef(null);
  const fetchAbortRef = useRef(null);
  const [scheduleAgeLabel, setScheduleAgeLabel] = useState(() =>
    getCacheAgeLabel(['schedule_full', 'schedule_week1', 'schedule_week2'])
  );

  useEffect(() => {
    mountedRef.current = true;
    const unsubFocus = navigation.addListener?.('focus', () => {
      focusedRef.current = true;
      const curCov = hasUpcomingScheduleCoverage(slotsRef.current, getDayKey(new Date()));
      const ageMin = getCacheAge('schedule_full');
      if (!hasSessionFetched(SCHEDULE_SESSION_KEY) || !curCov.hasUpcoming || (ageMin != null && ageMin >= 30)) {
        loadScheduleRef.current?.(false);
      }
    });
    const unsubBlur = navigation.addListener?.('blur', () => {
      focusedRef.current = false;
      if (fetchAbortRef.current) {
        fetchAbortRef.current.abort();
        fetchAbortRef.current = null;
        if (!hasSessionFetched(SCHEDULE_SESSION_KEY)) {
          clearSessionKey(SCHEDULE_SESSION_KEY);
        }
      }
    });
    return () => {
      mountedRef.current = false;
      if (fetchAbortRef.current) {
        fetchAbortRef.current.abort();
        fetchAbortRef.current = null;
        if (!hasSessionFetched(SCHEDULE_SESSION_KEY)) {
          clearSessionKey(SCHEDULE_SESSION_KEY);
        }
      }
      if (typeof unsubFocus === 'function') unsubFocus();
      if (typeof unsubBlur === 'function') unsubBlur();
    };
  }, [navigation]);

  const [loading, setLoading] = useState(!hasInitialSchedule);
  const [refreshing, setRefreshing] = useState(false);
  const [reminderMap, setReminderMap] = useState(() =>
    buildReminderLookup(initialCacheState.slots)
  );

  const loadScheduleSession = useCallback(async (force = false) => {
    const curTodayKey = getDayKey(new Date());
    if (!force && hasSessionFetched(SCHEDULE_SESSION_KEY)) {
      const ram = getSessionValue(SCHEDULE_SESSION_KEY);
      if (ram?.slots?.length) {
        const cov = hasUpcomingScheduleCoverage(ram.slots, curTodayKey);
        if (cov.hasUpcoming) {
          if (mountedRef.current) {
            setSlots(ram.slots);
            setReminderMap(buildReminderLookup(ram.slots));
            setLoading(false);
            setFetchError(false);
          }
          return true;
        }
      }
    }

    if (force) {
      clearSessionKey(SCHEDULE_SESSION_KEY);
    }

    if (!force && !focusedRef.current) return false;

    // Avoid self-aborting an already active passive fetch triggered by mount + focus listeners
    if (!force && fetchAbortRef.current && !fetchAbortRef.current.signal.aborted) {
      return false;
    }

    fetchAbortRef.current?.abort();
    const ctrl = new AbortController();
    fetchAbortRef.current = ctrl;

    const currentlyEmpty = slotsRef.current.length === 0 || !hasUpcomingScheduleCoverage(slotsRef.current, curTodayKey).hasUpcoming;
    if (mountedRef.current) {
      setFetchError(false);
      if (currentlyEmpty && !force) {
        setLoading(true);
      } else if (!force) {
        setBgRefreshing(true);
      }
    }

    let skeletonFallbackTimer = null;
    if (currentlyEmpty && !force) {
      skeletonFallbackTimer = setTimeout(() => {
        skeletonFallbackTimer = null;
        if (!mountedRef.current || ctrl.signal.aborted || slotsRef.current.length > 0) return;
        const todayMidnight = new Date();
        todayMidnight.setHours(0, 0, 0, 0);
        const fbRaw = buildScheduleSynthesisFallback(Math.floor(todayMidnight.getTime() / 1000) - 1800);
        const fbNorm = normalizeAndMergeSlots([], fbRaw);
        if (fbNorm.length > 0) {
          setSlots(fbNorm);
          setReminderMap(buildReminderLookup(fbNorm));
          setScheduleAgeLabel('Offline cache');
          setFetchError(false);
        }
        setLoading(false);
        setBgRefreshing(true);
      }, 6500);
    }

    try {
      let resultSource = 'fallback';
      const res = await fetchOncePerSession(
        SCHEDULE_SESSION_KEY,
        async () => {
          const out = await getFullSchedule(force, ctrl.signal);
          if (ctrl.signal.aborted) return null;
          resultSource = out?.source || 'fallback';
          const rawSlots = Array.isArray(out?.slots) ? out.slots : [];
          if (force && rawSlots.length === 0) {
            return null;
          }
          const normalized = normalizeAndMergeSlots([], rawSlots);
          if (normalized.length > 0 && resultSource === 'live') {
            setCachedData('schedule_full', normalized);
            setCachedData('schedule_week1', normalized);
          }
          return normalized.length > 0 ? { slots: normalized, source: resultSource } : null;
        },
        { force }
      );

      if (ctrl.signal.aborted) return false;
      const nextSlots = Array.isArray(res?.slots) ? res.slots : [];
      if (nextSlots.length > 0) {
        const markSession = res?.source === 'live';
        if (markSession) {
          setSessionValue(SCHEDULE_SESSION_KEY, { slots: nextSlots }, true);
        } else {
          clearSessionKey(SCHEDULE_SESSION_KEY);
          setSessionValue(SCHEDULE_SESSION_KEY, { slots: nextSlots }, false);
        }
        if (mountedRef.current) {
          setSlots(nextSlots);
          setReminderMap(buildReminderLookup(nextSlots));
          setFetchError(false);
          setScheduleAgeLabel(
            res?.source === 'live'
              ? (getCacheAgeLabel(['schedule_full', 'schedule_week1']) || 'Just now')
              : 'Offline cache'
          );
        }
        return true;
      }

      if (mountedRef.current && slotsRef.current.length === 0) {
        setFetchError(true);
      }
      return false;
    } catch (_) {
      if (mountedRef.current && slotsRef.current.length === 0) {
        setFetchError(true);
      }
      return false;
    } finally {
      if (skeletonFallbackTimer) {
        clearTimeout(skeletonFallbackTimer);
        skeletonFallbackTimer = null;
      }
      if (fetchAbortRef.current === ctrl) fetchAbortRef.current = null;
      if (mountedRef.current) {
        setLoading(false);
        setBgRefreshing(false);
      }
    }
  }, []);

  loadScheduleRef.current = loadScheduleSession;

  useEffect(() => {
    const curTodayKey = getDayKey(new Date());
    if (hasSessionFetched(SCHEDULE_SESSION_KEY)) {
      const ram = getSessionValue(SCHEDULE_SESSION_KEY);
      if (ram?.slots?.length && hasUpcomingScheduleCoverage(ram.slots, curTodayKey).hasUpcoming) {
        setSlots(ram.slots);
        setReminderMap(buildReminderLookup(ram.slots));
        setLoading(false);
        return undefined;
      }
    }
    if (focusedRef.current && !initialCacheState.isFresh) {
      loadScheduleSession(false);
    }
    return undefined;
  }, [loadScheduleSession, initialCacheState.isFresh]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const ok = await loadScheduleSession(true);
      if (mountedRef.current) {
        showToast(ok ? 'Schedule refreshed' : 'Could not refresh schedule — check connection');
      }
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  }, [loadScheduleSession, showToast]);

  const handleSelectDay = useCallback((dayKey) => {
    haptic.selection();
    setSelectedDayKey(dayKey);
    requestAnimationFrame(() => {
      flashRef.current?.scrollToOffset?.({ offset: 0, animated: false });
    });
  }, []);

  const dayItems = useMemo(() => {
    return slots
      .filter(s => s._dayKey === selectedDayKey)
      .sort((a, b) => a.airingAt - b.airingAt);
  }, [slots, selectedDayKey]);

  const isToday = selectedDayKey === days[0].key;

  const { currentHourKey, currentTimeStr, nowSec } = useMemo(() => {
    const nowDate = new Date();
    return {
      currentHourKey: `${String(nowDate.getHours()).padStart(2, '0')}:00`,
      currentTimeStr: formatClock24(nowDate),
      nowSec: Math.floor(nowDate.getTime() / 1000),
    };
  }, [selectedDayKey, slots, clockTick]);

  const flatRows = useMemo(() => {
    const groupsMap = new Map();
    dayItems.forEach(item => {
      const key = item._hourKey || '00:00';
      if (!groupsMap.has(key)) {
        groupsMap.set(key, { hourKey: key, items: [] });
      }
      groupsMap.get(key).items.push(item);
    });
    const out = [];
    groupsMap.forEach((group) => {
      out.push({
        kind: 'header',
        key: `hdr_${group.hourKey}`,
        hourKey: group.hourKey,
        isCurrentSlot: isToday && group.hourKey === currentHourKey,
      });
      group.items.forEach((item, idx) => {
        out.push({
          kind: 'slot',
          key: `slot_${item.media.id}_${item.episode}_${item.airingAt}_${idx}`,
          item,
        });
      });
    });
    return out;
  }, [dayItems, isToday, currentHourKey]);

  const renderScheduleRow = useCallback(({ item: row }) => {
    if (row.kind === 'header') {
      const isCurrentSlot = row.isCurrentSlot;
      return (
        <View style={[styles.hourRow, { marginTop: 10, marginBottom: 8 }]}>
          <Text style={[styles.hourBadge, { color: isCurrentSlot ? accentColor : theme.textPrimary }]}>
            {row.hourKey}
          </Text>
          {isCurrentSlot ? (
            <Text style={[TYPE.numeric, { color: accentColor, fontSize: 11, fontFamily: FONTS.sansBold }]}>
              — Current Time · {currentTimeStr}
            </Text>
          ) : null}
          <View style={[styles.hourRule, { backgroundColor: isCurrentSlot ? hexToRgba(accentColor, 0.5) : theme.border }]} />
        </View>
      );
    }

    const item = row.item;
    const anime = item.media;
    const exactTime = item._exactTime || '';
    const isPast = isToday && item.airingAt < nowSec;
    const isSoon = item.airingAt > nowSec && item.airingAt - nowSec < 7200;
    const inList = isInWatchlist(anime.id);
    const reminded = Boolean(reminderMap[anime.id]);

    return (
      <SpringPressable
        scrollFriendly
        scaleTo={0.98}
        accessibilityRole="button"
        accessibilityLabel={`${getTitle(anime)}, Episode ${item.episode}, ${exactTime}`}
        onPress={() => {
          haptic.light();
          navigation.navigate('Detail', { id: anime.id, anime });
        }}
        style={[
          styles.card,
          {
            marginBottom: 9,
            backgroundColor: theme.bgCard,
            borderColor: isSoon ? hexToRgba(accentColor, 0.45) : theme.border,
          },
        ]}
      >
        <FadeImage
          source={{ uri: getCover(anime, 'thumb', 64) }}
          style={[styles.thumbPortrait, { backgroundColor: theme.imagePlaceholder }]}
          resizeMode="cover"
          isDarkMode={isDarkMode}
          placeholderColor={theme.imagePlaceholder}
          recyclingKey={`sch_${anime.id}`}
          transition={0}
        />

        <View style={styles.cardBody}>
          <View style={styles.metaLine}>
            <Text style={[styles.epPill, { color: accentColor, backgroundColor: hexToRgba(accentColor, 0.14) }]}>
              Episode {item.episode}
            </Text>
            <Text style={[styles.exactTime, { color: theme.textMuted }]}>
              {exactTime}
            </Text>
            {isSoon ? <Text style={[styles.soonTag, { color: theme.success }]}>SOON</Text> : null}
            {isPast ? <Text style={[styles.airedTag, { color: theme.textMuted, backgroundColor: theme.surfaceSubtle }]}>AIRED</Text> : null}
          </View>

          <Text numberOfLines={2} style={[styles.animeTitle, { color: theme.textPrimary }]}>
            {getTitle(anime)}
          </Text>

          <View style={styles.actionRow}>
            <SpringPressable
              scrollFriendly
              scaleTo={0.96}
              hapticType="light"
              hitSlop={4}
              onPress={() => {
                if (inList) {
                  removeFromWatchlist(anime.id);
                  showToast('Removed from My List', {
                    label: 'Undo',
                    onPress: () => addToWatchlist(anime, 'Watching'),
                  });
                } else {
                  addToWatchlist(anime, 'Watching');
                  showToast('Added to My List');
                }
              }}
              style={[
                styles.pillBtn,
                {
                  backgroundColor: inList ? 'rgba(52, 211, 153, 0.14)' : theme.surfaceSubtle,
                  borderColor: inList ? theme.success : theme.rimMid,
                },
              ]}
            >
              {inList ? <Check size={11} color={theme.success} /> : <Plus size={11} color={theme.textSecondary} />}
              <Text style={[TYPE.badge, { color: inList ? theme.success : theme.textSecondary, fontSize: 11 }]}>
                {inList ? 'In List' : 'My List'}
              </Text>
            </SpringPressable>

            {!isPast ? (
              <SpringPressable
                scrollFriendly
                scaleTo={0.94}
                hitSlop={4}
                hapticType="medium"
                onPress={() => {
                  const next = toggleReminder(anime, item.episode, item.airingAt);
                  setReminderMap(prev => ({ ...prev, [anime.id]: next }));
                  showToast(next ? 'Airing reminder set!' : 'Reminder removed');
                }}
                style={[
                  styles.pillBtn,
                  {
                    backgroundColor: reminded ? accentColor : theme.surfaceSubtle,
                    borderColor: reminded ? shiftHexColor(accentColor, 0.36) : theme.rimMid,
                  },
                ]}
              >
                {reminded ? <BellRing size={11} color={theme.onAccent} /> : <Bell size={11} color={theme.textSecondary} />}
                <Text style={[TYPE.badge, { color: reminded ? theme.onAccent : theme.textSecondary, fontSize: 11 }]}>
                  {reminded ? 'Alert Set' : 'Remind'}
                </Text>
              </SpringPressable>
            ) : null}
          </View>
        </View>
      </SpringPressable>
    );
  }, [accentColor, theme, isDarkMode, currentTimeStr, isToday, nowSec, isInWatchlist, reminderMap, navigation, removeFromWatchlist, addToWatchlist, showToast]);

  useEffect(() => {
    if (loading || !isToday || autoScrolledTodayRef.current || flatRows.length === 0) return;
    const idx = flatRows.findIndex(r => r.kind === 'header' && r.hourKey >= currentHourKey);
    if (idx > 0) {
      autoScrolledTodayRef.current = true;
      requestAnimationFrame(() => {
        flashRef.current?.scrollToIndex?.({ index: idx, animated: false });
      });
    }
  }, [loading, isToday, flatRows, currentHourKey]);

  return (
    <View style={[styles.container, { backgroundColor: theme.bgDeep }]}>
      <View
        style={[
          styles.stickyHeader,
          {
            paddingTop: Math.max(insets.top, 20) + 8,
            paddingHorizontal: padH,
            borderBottomColor: theme.headerBorder,
          },
        ]}
      >
        <LinearGradient
          colors={[theme.headerGradTop, theme.headerGradMid]}
          style={StyleSheet.absoluteFill}
        />

        <View style={styles.headerTopRow}>
          <View style={styles.headerLeft}>
            <View style={[styles.playSquare, { backgroundColor: accentColor }]}>
              <Play size={15} color="#fff" fill="#fff" />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[styles.title, { color: theme.textPrimary }]}>Schedule</Text>
              <Text style={[styles.subtitle, { color: theme.textMuted }]} numberOfLines={1}>
                {`AIRING CALENDAR · LOCAL TIME${scheduleAgeLabel ? ` · UPDATED ${scheduleAgeLabel.toUpperCase()}` : ''}`}
              </Text>
            </View>
          </View>
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.dayRow}>
          {days.map((d, dayIdx) => {
            const active = selectedDayKey === d.key;
            return (
              <SpringPressable
                key={d.key}
                scrollFriendly
                scaleTo={0.94}
                onPress={() => handleSelectDay(d.key, dayIdx)}
                style={[
                  styles.dayPill,
                  {
                    backgroundColor: active ? accentColor : theme.bgCard,
                    borderColor: active ? shiftHexColor(accentColor, 0.36) : theme.rimMid,
                  },
                ]}
              >
                {active ? (
                  <LinearGradient
                    colors={[theme.accentLight, theme.accentDeep]}
                    start={{ x: 0.5, y: 0 }}
                    end={{ x: 0.5, y: 1 }}
                    style={StyleSheet.absoluteFill}
                    pointerEvents="none"
                  />
                ) : null}
                <Text style={[TYPE.badge, { color: active ? theme.onAccent : theme.textMuted, opacity: active ? 0.9 : 1, fontSize: 10, letterSpacing: 0.2 }]}>
                  {d.label}
                </Text>
                <Text style={[TYPE.numericBold, { color: active ? theme.onAccent : theme.textPrimary, fontSize: 14.5 }]}>
                  {d.dateNum}
                </Text>
                {dayIdx === 0 ? (
                  <View
                    style={{
                      width: 12,
                      height: 2.5,
                      borderRadius: 2,
                      marginTop: 1,
                      backgroundColor: active ? theme.onAccent : accentColor,
                      opacity: active ? 0.9 : 0.75,
                    }}
                  />
                ) : null}
              </SpringPressable>
            );
          })}
        </ScrollView>
      </View>

      <View style={styles.container}>
        {loading || (refreshing && slots.length === 0) ? (
          <ScheduleSkeletonList
            padH={padH}
            bottomPad={tabBottomPad}
            isDarkMode={isDarkMode}
            theme={theme}
          />
        ) : (
          <View style={{ flex: 1 }}>
            <FlashList
              ref={flashRef}
              data={flatRows}
              keyExtractor={(row) => row.key}
              getItemType={(row) => row.kind}
              renderItem={renderScheduleRow}
              drawDistance={380}
              showsVerticalScrollIndicator={false}
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={onRefresh}
                  tintColor={accentColor}
                  colors={[accentColor]}
                />
              }
              contentContainerStyle={{
                paddingHorizontal: padH,
                paddingTop: 10,
                paddingBottom: tabBottomPad,
              }}
              ListEmptyComponent={
                <NativeMotionView visible appear transitionMode="fade" style={styles.emptyBox}>
                  <Calendar size={34} color={theme.textMuted} style={{ marginBottom: 10 }} />
                  <Text style={[TYPE.sectionTitle, { color: theme.textPrimary, fontSize: 15, marginBottom: 4, textAlign: 'center' }]}>
                    {fetchError ? "Couldn't load upcoming schedule" : 'No scheduled broadcasts for this day'}
                  </Text>
                  <Text style={[TYPE.bodyCompact, { color: theme.textMuted, textAlign: 'center', marginBottom: 14 }]}>
                    {fetchError
                      ? 'Check your internet connection and tap retry to load airing episodes.'
                      : 'Pull down or refresh to sync the latest simulcast release times.'}
                  </Text>
                  <PremiumButton
                    title={fetchError ? 'Retry Schedule' : 'Refresh Schedule'}
                    variant="subtle"
                    pill
                    size="sm"
                    isDarkMode={isDarkMode}
                    accentColor={accentColor}
                    leftIcon={<RefreshCw size={13} color={isDarkMode ? theme.accentLight : theme.accentDeep} />}
                    onPress={() => loadScheduleSession(true)}
                  />
                </NativeMotionView>
              }
            />
          </View>
        )}
      </View>
    </View>
  );
}

export default memo(ScheduleScreen);

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  stickyHeader: {
    position: 'relative',
    zIndex: 20,
    paddingBottom: 12,
    gap: 10,
    borderBottomWidth: 1,
    overflow: 'hidden',
  },
  headerTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 },
  playSquare: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  title: { ...TYPE.screenTitleCompact },
  subtitle: { ...TYPE.overline, fontSize: 9.5, letterSpacing: 0.8 },
  dayRow: { gap: 8, paddingTop: 2 },
  dayPill: {
    width: 54,
    paddingVertical: 8,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    gap: 2,
    overflow: 'hidden',
  },
  hourRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  hourBadge: { ...TYPE.numericBold, fontSize: 13.5, letterSpacing: 0.2 },
  hourRule: { flex: 1, height: 1 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 15,
    borderWidth: 1,
    gap: 11,
  },
  thumbPortrait: { width: 52, height: 74, borderRadius: 10, flexShrink: 0 },
  cardBody: { flex: 1, minWidth: 0, gap: 5 },
  metaLine: { flexDirection: 'row', alignItems: 'center', gap: 7, flexWrap: 'wrap' },
  epPill: { ...TYPE.badge, ...TYPE.numeric, fontSize: 10.5, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, overflow: 'hidden' },
  exactTime: { ...TYPE.meta, ...TYPE.numeric, fontSize: 11 },
  soonTag: { ...TYPE.overline, fontSize: 10, letterSpacing: 0.5 },
  airedTag: { ...TYPE.overline, fontSize: 9.5, paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 4, letterSpacing: 0.4 },
  animeTitle: { ...TYPE.rowTitle, fontSize: 13.5, lineHeight: 18 },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  pillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
  },
  emptyBox: { padding: 42, alignItems: 'center' },
});
