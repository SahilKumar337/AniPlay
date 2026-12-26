import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Switch,
  TextInput,
  RefreshControl,
  DeviceEventEmitter,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import {
  ShieldCheck,
  RefreshCw,
  BellRing,
  Inbox,
  Users,
  Activity,
  MessageSquareHeart,
  AlertTriangle,
  Bug,
  MessageSquare,
  UserPlus,
  Play,
  Send,
  CheckCircle2,
  Clock,
  AlertCircle,
  Radio,
  Sparkles,
  X,
  Globe,
  Cpu,
} from 'lucide-react-native';
import { useNavigation, useRoute, useFocusEffect } from '@react-navigation/native';
import { useThemeApp } from '../context/AppContext.jsx';
import { useResponsiveLayout } from '../utils/responsive.js';
import AppTopBar from '../components/AppTopBar.jsx';
import OfficialDevBadge from '../components/OfficialDevBadge.jsx';
import {
  SpringPressable,
  FloatingCircleButton,
  SlidingSegmentedPill,
  FastPopupModal,
  FrostedModalSurface,
} from '../components/MotionPrimitives.jsx';
import { PremiumButton, PremiumPill } from '../components/PremiumUI.jsx';
import { getThemePalette, hexToRgba, RADIUS, FONTS, TYPE } from '../constants/theme.js';
import { haptic } from '../utils/haptics.js';
import { ensureNotificationPermission } from '../api/permissions.js';
import {
  isAdminEdition,
  fetchAdminOverview,
  fetchAdminEvents,
  fetchAdminFeedback,
  replyAdminFeedback,
  sendAdminTestNotification,
  triggerCloudSlugCron,
  triggerNativeAdminPollNow,
  loadAdminAlertPrefs,
  saveAndApplyAdminAlertPrefs,
  pollSupabaseActivityForAdmin,
} from '../api/adminService.js';

const EVENT_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'feedback', label: 'Feedback' },
  { id: 'stream_error', label: 'Streams' },
  { id: 'comment', label: 'Comments' },
  { id: 'signup', label: 'Signups' },
  { id: 'playback', label: 'Activity' },
];

const TICKET_FILTERS = [
  { id: 'open', label: 'Open' },
  { id: 'in_progress', label: 'Reviewing' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'all', label: 'All' },
];

const POLL_INTERVALS = [10, 12, 20, 30];

const EVENT_VISUALS = {
  feedback: { Icon: MessageSquareHeart, color: '#ec4899', label: 'Feedback' },
  stream_error: { Icon: AlertTriangle, color: '#ef4444', label: 'Broken Stream' },
  app_error: { Icon: Bug, color: '#f43f5e', label: 'App Error' },
  comment: { Icon: MessageSquare, color: '#8b5cf6', label: 'Comment' },
  reply: { Icon: MessageSquare, color: '#6366f1', label: 'Reply' },
  signup: { Icon: UserPlus, color: '#10b981', label: 'New Account' },
  playback: { Icon: Play, color: '#38bdf8', label: 'Watching' },
  app_open: { Icon: Sparkles, color: '#f59e0b', label: 'App Open' },
};

const TICKET_STATUS_META = {
  open: { label: 'Open', color: '#38bdf8', Icon: Clock },
  in_progress: { label: 'Reviewing', color: '#f59e0b', Icon: AlertCircle },
  resolved: { label: 'Resolved', color: '#10b981', Icon: CheckCircle2 },
};

function relEpoch(epochSec) {
  if (!epochSec) return '';
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - Number(epochSec));
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export default function AdminDashboardScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const { padH, insets } = useResponsiveLayout();
  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);

  const isAdmin = useMemo(() => isAdminEdition(), []);
  const initialTabParam = Number(route?.params?.initialTab);
  const [activeTab, setActiveTab] = useState(
    Number.isFinite(initialTabParam) && initialTabParam >= 0 && initialTabParam <= 3 ? initialTabParam : 0
  );

  const [eventFilter, setEventFilter] = useState('all');
  const [ticketFilter, setTicketFilter] = useState('open');

  const [events, setEvents] = useState([]);
  const [tickets, setTickets] = useState([]);
  const [ticketCounts, setTicketCounts] = useState({ open: 0, in_progress: 0, resolved: 0, total: 0 });
  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(false);

  const [alertPrefs, setAlertPrefs] = useState(() => loadAdminAlertPrefs());
  const [testingPush, setTestingPush] = useState(false);
  const [runningCron, setRunningCron] = useState(false);

  const [replyModalTicket, setReplyModalTicket] = useState(null);
  const [replyText, setReplyText] = useState('');
  const [replyStatus, setReplyStatus] = useState('resolved');
  const [sendingReply, setSendingReply] = useState(false);

  const latestEventIdRef = useRef(0);

  useEffect(() => {
    const raw = route?.params?.initialTab;
    if (raw === undefined) return undefined;
    const idx = Number(raw);
    if (!Number.isFinite(idx) || idx < 0 || idx > 3) return undefined;
    const id = requestAnimationFrame(() => setActiveTab(idx));
    return () => cancelAnimationFrame(id);
  }, [route?.params?.initialTab, route?.params?.highlightTicketId]);

  const loadAllAdminData = useCallback(async ({ silent = false } = {}) => {
    if (!isAdmin) return;
    if (!silent) setLoading(true);
    try {
      const [evRes, fbRes, ovRes, supaEvents] = await Promise.all([
        fetchAdminEvents({ limit: 80, type: eventFilter === 'playback' ? 'all' : eventFilter }).catch(() => null),
        fetchAdminFeedback({ status: ticketFilter, limit: 60 }).catch(() => null),
        fetchAdminOverview().catch(() => null),
        pollSupabaseActivityForAdmin({ notifyNative: false }).catch(() => []),
      ]);

      if (evRes?.events) {
        const merged = [...(supaEvents || []), ...evRes.events];
        const filteredMerged = eventFilter === 'all'
          ? merged
          : merged.filter((item) =>
              eventFilter === 'comment'
                ? item.event_type === 'comment' || item.event_type === 'reply'
                : eventFilter === 'playback'
                  ? item.event_type === 'playback' || item.event_type === 'app_open'
                  : item.event_type === eventFilter
            );
        setEvents(filteredMerged);
        const maxId = Number(evRes.latestEventId || 0);
        if (maxId > latestEventIdRef.current) {
          latestEventIdRef.current = maxId;
          saveAndApplyAdminAlertPrefs(loadAdminAlertPrefs(), { lastSeenEventId: maxId }).catch(() => {});
        }
      }

      if (fbRes?.tickets) {
        setTickets(fbRes.tickets);
        if (fbRes.counts) setTicketCounts(fbRes.counts);
      }
      if (ovRes?.liveUsers) {
        setOverview(ovRes);
        if (ovRes.tickets) setTicketCounts(ovRes.tickets);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [isAdmin, eventFilter, ticketFilter]);

  useFocusEffect(
    useCallback(() => {
      if (!isAdmin) return undefined;
      loadAllAdminData();
      return undefined;
    }, [isAdmin, loadAllAdminData])
  );

  // Real-time stream update when native monitor receives events while screen is mounted
  useEffect(() => {
    if (!isAdmin) return undefined;
    const sub = DeviceEventEmitter.addListener('aniplayAdminEventsReceived', (payload) => {
      const incoming = Array.isArray(payload?.events) ? payload.events : [];
      if (incoming.length > 0) {
        setEvents((prev) => {
          const seen = new Set(prev.map((p) => String(p.id)));
          const fresh = incoming.filter((e) => !seen.has(String(e.id))).reverse();
          return [...fresh, ...prev].slice(0, 120);
        });
      }
    });
    return () => {
      try { sub?.remove?.(); } catch (_) {}
    };
  }, [isAdmin]);

  const updateAlertPrefs = useCallback(async (updater) => {
    const next = typeof updater === 'function' ? updater(alertPrefs) : updater;
    setAlertPrefs(next);
    if (next.enabled) {
      await ensureNotificationPermission().catch(() => {});
    }
    await saveAndApplyAdminAlertPrefs(next, { lastSeenEventId: latestEventIdRef.current });
  }, [alertPrefs]);

  const openTicketReplyModal = (ticket) => {
    haptic.light();
    setReplyModalTicket(ticket);
    setReplyText(ticket.admin_reply || '');
    setReplyStatus(ticket.admin_reply ? (ticket.status || 'resolved') : 'resolved');
  };

  const handleSaveReply = async () => {
    if (!replyModalTicket) return;
    setSendingReply(true);
    try {
      const res = await replyAdminFeedback({
        ticketId: replyModalTicket.id,
        status: replyStatus,
        adminReply: replyText.trim(),
      });
      if (res?.ticket) {
        setTickets((prev) => prev.map((t) => (t.id === res.ticket.id ? res.ticket : t)));
      }
      setReplyModalTicket(null);
      showToast('Reply & status saved');
      loadAllAdminData({ silent: true });
    } catch (err) {
      showToast(err?.message || 'Failed to save reply');
    } finally {
      setSendingReply(false);
    }
  };

  const handleSendTestPush = async () => {
    haptic.medium();
    setTestingPush(true);
    try {
      await ensureNotificationPermission();
      await sendAdminTestNotification('Test Alert · AniPlay Admin');
      showToast('Test notification sent via Cloud D1!');
      loadAllAdminData({ silent: true });
    } catch (err) {
      showToast(err?.message || 'Test alert failed');
    } finally {
      setTestingPush(false);
    }
  };

  const handleRunCron = async () => {
    haptic.medium();
    setRunningCron(true);
    try {
      await triggerCloudSlugCron();
      showToast('Cloud auto-resolver cron completed');
    } catch (err) {
      showToast(err?.message || 'Cron trigger failed');
    } finally {
      setRunningCron(false);
    }
  };

  if (!isAdmin) return null;

  const w5 = overview?.liveUsers?.windows?.['5m'];
  const w15 = overview?.liveUsers?.windows?.['15m'];
  const w1h = overview?.liveUsers?.windows?.['1h'];
  const w24h = overview?.liveUsers?.windows?.['24h'];
  const w7d = overview?.liveUsers?.windows?.['7d'];
  const versions24h = overview?.liveUsers?.versions?.['24h'] || [];
  const pops24h = overview?.liveUsers?.topPoPs?.['24h'] || [];

  const monitorSubtitle = `${alertPrefs.enabled && alertPrefs.foregroundService ? 'Monitor ON' : alertPrefs.enabled ? 'Periodic ON' : 'Alerts Paused'}${w15 ? ` · ${w15.uniquePeople} live (15m)` : ''}`;

  return (
    <View style={[styles.container, { backgroundColor: theme.bgDeep }]}>
      <AppTopBar
        title="Admin Hub"
        titleBadge={<OfficialDevBadge size="md" />}
        subtitle={monitorSubtitle}
        onBack={() => navigation.goBack()}
        isDarkMode={isDarkMode}
        accentColor={accentColor}
        padH={padH}
        leftIcon={
          <LinearGradient
            colors={['#7c3aed', '#ec4899']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.headerIcon}
          >
            <ShieldCheck size={17} color="#fff" />
          </LinearGradient>
        }
        rightContent={
          <FloatingCircleButton
            isDarkMode={isDarkMode}
            size={38}
            accentColor={accentColor}
            accessibilityLabel="Refresh Admin Hub"
            onPress={() => {
              haptic.light();
              triggerNativeAdminPollNow().catch(() => {});
              loadAllAdminData();
            }}
          >
            <RefreshCw size={16} color={theme.textPrimary} />
          </FloatingCircleButton>
        }
      />

      <View style={{ paddingHorizontal: padH, paddingBottom: 10 }}>
        <SlidingSegmentedPill
          options={[
            { key: '0', label: 'Feed' },
            { key: '1', label: ticketCounts.open > 0 ? `Inbox (${ticketCounts.open})` : 'Inbox' },
            { key: '2', label: 'Users' },
            { key: '3', label: 'Alerts' },
          ]}
          activeKey={String(activeTab)}
          onSelect={(key) => {
            haptic.selection();
            const next = Number(key);
            if (Number.isFinite(next)) setActiveTab(next);
          }}
          theme={theme}
          isDarkMode={isDarkMode}
          accentColor={accentColor}
        />
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        overScrollMode="never"
        refreshControl={
          <RefreshControl
            refreshing={loading}
            onRefresh={() => loadAllAdminData()}
            tintColor={accentColor}
            colors={[accentColor]}
          />
        }
        contentContainerStyle={{
          paddingHorizontal: padH,
          paddingTop: 2,
          paddingBottom: Math.max(insets.bottom, 28) + 32,
          gap: 12,
        }}
      >
        {/* TAB 0: LIVE EVENT FEED */}
        {activeTab === 0 ? (
          <>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterRow}
            >
              {EVENT_FILTERS.map((f) => (
                <PremiumPill
                  key={f.id}
                  label={f.label}
                  active={eventFilter === f.id}
                  size="sm"
                  isDarkMode={isDarkMode}
                  accentColor={accentColor}
                  onPress={() => setEventFilter(f.id)}
                />
              ))}
            </ScrollView>

            {events.length === 0 ? (
              <View style={[styles.emptyCard, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
                <Activity size={26} color={accentColor} />
                <Text style={[TYPE.rowTitle, { color: theme.textPrimary, marginTop: 4 }]}>No events in this filter yet</Text>
                <Text style={[TYPE.bodyCompact, { color: theme.textSecondary, textAlign: 'center' }]}>
                  User feedback, stream failures, comments, signups &amp; crashes stream here automatically in real time.
                </Text>
              </View>
            ) : (
              events.map((ev) => {
                const vis = EVENT_VISUALS[ev.event_type] || { Icon: Activity, color: accentColor, label: ev.event_type };
                const EvIcon = vis.Icon;
                return (
                  <SpringPressable
                    key={String(ev.id)}
                    scrollFriendly
                    scaleTo={0.985}
                    onPress={() => {
                      haptic.light();
                      if (ev.event_type === 'feedback' || ev.ticket_id) {
                        setActiveTab(1);
                      } else if (ev.anime_id && Number(ev.anime_id) > 0) {
                        navigation.navigate('Detail', { id: Number(ev.anime_id) });
                      }
                    }}
                    style={[
                      styles.eventCard,
                      {
                        backgroundColor: theme.bgCard,
                        borderColor: ev.severity === 'critical'
                          ? hexToRgba('#ec4899', 0.45)
                          : ev.severity === 'high'
                            ? hexToRgba('#ef4444', 0.4)
                            : theme.border,
                      },
                    ]}
                  >
                    <View style={[styles.eventIconBox, { backgroundColor: hexToRgba(vis.color, 0.16) }]}>
                      <EvIcon size={16} color={vis.color} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                      <View style={styles.eventMetaTop}>
                        <Text style={[TYPE.badge, { color: vis.color }]}>{vis.label}</Text>
                        <Text style={[TYPE.meta, { color: theme.textMuted, fontSize: 11 }]}>
                          {[ev.colo, ev.app_version ? `v${ev.app_version}` : null, relEpoch(ev.created_at)]
                            .filter(Boolean)
                            .join(' · ')}
                        </Text>
                      </View>
                      <Text style={[TYPE.rowTitle, { color: theme.textPrimary }]} numberOfLines={2}>
                        {ev.title}
                      </Text>
                      {ev.body ? (
                        <Text style={[TYPE.bodyCompact, { color: theme.textSecondary }]} numberOfLines={3}>
                          {ev.body}
                        </Text>
                      ) : null}
                    </View>
                  </SpringPressable>
                );
              })
            )}
          </>
        ) : null}

        {/* TAB 1: HELP & FEEDBACK INBOX */}
        {activeTab === 1 ? (
          <>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterRow}
            >
              {TICKET_FILTERS.map((f) => {
                const count = ticketCounts[f.id] ?? 0;
                return (
                  <PremiumPill
                    key={f.id}
                    label={`${f.label} (${count})`}
                    active={ticketFilter === f.id}
                    size="sm"
                    isDarkMode={isDarkMode}
                    accentColor={accentColor}
                    onPress={() => setTicketFilter(f.id)}
                  />
                );
              })}
            </ScrollView>

            {tickets.length === 0 ? (
              <View style={[styles.emptyCard, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
                <Inbox size={26} color={accentColor} />
                <Text style={[TYPE.rowTitle, { color: theme.textPrimary, marginTop: 4 }]}>Inbox clear!</Text>
                <Text style={[TYPE.bodyCompact, { color: theme.textSecondary, textAlign: 'center' }]}>
                  No {ticketFilter === 'all' ? '' : `${ticketFilter.replace('_', ' ')} `}feedback tickets right now.
                </Text>
              </View>
            ) : (
              tickets.map((t) => {
                const st = TICKET_STATUS_META[t.status] || TICKET_STATUS_META.open;
                const StIcon = st.Icon;
                return (
                  <View
                    key={String(t.id)}
                    style={[
                      styles.ticketCard,
                      {
                        backgroundColor: theme.bgCard,
                        borderColor: t.status === 'open' ? hexToRgba('#38bdf8', 0.36) : theme.border,
                      },
                    ]}
                  >
                    <View style={styles.ticketHeaderRow}>
                      <View style={[styles.catBadge, { backgroundColor: hexToRgba(accentColor, 0.14) }]}>
                        <Text style={[TYPE.badge, { color: theme.accentLight }]}>
                          #{t.id} · {(t.category || 'feedback').replace('_', ' ')}
                        </Text>
                      </View>
                      <View style={[styles.statusBadge, { backgroundColor: hexToRgba(st.color, 0.16) }]}>
                        <StIcon size={11} color={st.color} />
                        <Text style={[TYPE.badge, { color: st.color }]}>{st.label}</Text>
                      </View>
                    </View>

                    <Text style={[TYPE.rowTitle, { color: theme.textPrimary }]}>{t.subject}</Text>
                    <Text style={[TYPE.bodyCompact, { color: theme.textSecondary }]}>{t.message}</Text>

                    <Text style={[TYPE.meta, { color: theme.textMuted }]}>
                      From: {t.display_name || 'Guest'}
                      {t.contact_info ? ` · ${t.contact_info}` : ''}
                      {t.app_version ? ` · v${t.app_version}` : ''}
                      {t.os_info ? ` · ${t.os_info}` : ''}
                      {` · ${relEpoch(t.created_at)}`}
                    </Text>

                    {t.anime_title || t.episode ? (
                      <SpringPressable
                        scaleTo={0.97}
                        onPress={() => {
                          if (t.anime_id && Number(t.anime_id) > 0) {
                            navigation.navigate('Detail', { id: Number(t.anime_id) });
                          }
                        }}
                        style={[styles.animeLinkPill, { backgroundColor: hexToRgba(accentColor, 0.1) }]}
                      >
                        <Text style={[TYPE.meta, { color: theme.accentLight }]}>
                          Anime: {t.anime_title || `#${t.anime_id}`}
                          {t.episode ? ` Ep ${t.episode}` : ''}
                          {t.server_name ? ` (${t.server_name})` : ''}
                        </Text>
                      </SpringPressable>
                    ) : null}

                    {t.admin_reply ? (
                      <View
                        style={[
                          styles.replyPreviewBox,
                          { backgroundColor: hexToRgba('#7c3aed', 0.14), borderColor: hexToRgba('#a855f7', 0.4) },
                        ]}
                      >
                        <Text style={[TYPE.badge, { color: '#c084fc' }]}>YOUR REPLY</Text>
                        <Text style={[TYPE.bodyCompact, { color: theme.textPrimary }]}>{t.admin_reply}</Text>
                      </View>
                    ) : null}

                    <View style={styles.ticketActionRow}>
                      <PremiumButton
                        title={t.admin_reply ? 'Edit Reply / Status' : 'Reply & Resolve'}
                        variant="subtle"
                        size="sm"
                        isDarkMode={isDarkMode}
                        accentColor={accentColor}
                        leftIcon={<Send size={13} color={theme.accentLight} />}
                        onPress={() => openTicketReplyModal(t)}
                        style={{ flex: 1 }}
                      />
                    </View>
                  </View>
                );
              })
            )}
          </>
        ) : null}

        {/* TAB 2: LIVE USERS & INFRA */}
        {activeTab === 2 ? (
          <>
            <View style={styles.metricsGrid}>
              {[
                { label: 'Live 5m', val: w5?.uniquePeople ?? 0, sub: `${w5?.watchingNow ?? 0} watching`, color: '#10b981' },
                { label: 'Live 15m', val: w15?.uniquePeople ?? 0, sub: `${w15?.signedInPeople ?? 0} signed-in`, color: '#38bdf8' },
                { label: 'Active 1h', val: w1h?.uniquePeople ?? 0, sub: `${w1h?.guestDevices ?? 0} guests`, color: '#818cf8' },
                { label: 'Active 24h', val: w24h?.uniquePeople ?? 0, sub: `${w24h?.devices ?? 0} devices`, color: '#a855f7' },
                { label: '7-Day Users', val: w7d?.uniquePeople ?? 0, sub: `${overview?.events24h ?? 0} events / 24h`, color: '#ec4899' },
                { label: '24h Errors', val: overview?.errors24h ?? 0, sub: `${ticketCounts.open} open tickets`, color: '#ef4444' },
              ].map((m) => (
                <View
                  key={m.label}
                  style={[styles.metricBox, { backgroundColor: theme.bgCard, borderColor: theme.border }]}
                >
                  <Text style={[TYPE.meta, { color: m.color, fontWeight: '700' }]}>{m.label}</Text>
                  <Text style={[TYPE.numericBold, { color: theme.textPrimary, fontSize: 22, marginTop: 2 }]}>
                    {m.val}
                  </Text>
                  <Text numberOfLines={1} style={[TYPE.meta, { color: theme.textMuted, fontSize: 11, marginTop: 2 }]}>
                    {m.sub}
                  </Text>
                </View>
              ))}
            </View>

            <View style={[styles.sectionCard, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
              <View style={styles.sectionHeader}>
                <Cpu size={15} color={accentColor} />
                <Text style={[TYPE.rowTitle, { color: theme.textPrimary }]}>Active App Versions (24h)</Text>
              </View>
              <View style={styles.chipWrap}>
                {versions24h.length === 0 ? (
                  <Text style={[TYPE.meta, { color: theme.textMuted }]}>Waiting for live ping window</Text>
                ) : (
                  versions24h.map((v) => (
                    <View
                      key={v.version}
                      style={[styles.statPill, { backgroundColor: hexToRgba(accentColor, 0.14) }]}
                    >
                      <Text style={[TYPE.label, { color: theme.textPrimary }]}>
                        v{v.version}: <Text style={{ color: theme.accentLight }}>{v.people}</Text>
                      </Text>
                    </View>
                  ))
                )}
              </View>
            </View>

            <View style={[styles.sectionCard, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
              <View style={styles.sectionHeader}>
                <Globe size={15} color="#38bdf8" />
                <Text style={[TYPE.rowTitle, { color: theme.textPrimary }]}>Top Regions / PoPs (24h)</Text>
              </View>
              <View style={styles.chipWrap}>
                {pops24h.length === 0 ? (
                  <Text style={[TYPE.meta, { color: theme.textMuted }]}>No regional PoP data yet</Text>
                ) : (
                  pops24h.slice(0, 12).map((p) => (
                    <View
                      key={p.colo}
                      style={[styles.statPill, { backgroundColor: 'rgba(56,189,248,0.12)' }]}
                    >
                      <Text style={[TYPE.label, { color: theme.textPrimary }]}>
                        {p.colo}: <Text style={{ color: '#38bdf8' }}>{p.people}</Text>
                      </Text>
                    </View>
                  ))
                )}
              </View>
            </View>

            <PremiumButton
              title={runningCron ? 'Running Cloud Slug Resolver...' : 'Run Auto-Slug Cloud Cron Now'}
              variant="subtle"
              size="md"
              fullWidth
              loading={runningCron}
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              leftIcon={<Users size={15} color={theme.accentLight} />}
              onPress={handleRunCron}
            />
          </>
        ) : null}

        {/* TAB 3: NATIVE ANDROID ALERT SETTINGS */}
        {activeTab === 3 ? (
          <>
            <View style={[styles.sectionCard, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
              <View style={styles.switchRow}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[TYPE.rowTitle, { color: theme.textPrimary }]}>Enable Admin Push Alerts</Text>
                  <Text style={[TYPE.meta, { color: theme.textSecondary, marginTop: 2 }]}>
                    Deliver real-time Android status bar notifications
                  </Text>
                </View>
                <Switch
                  value={alertPrefs.enabled}
                  onValueChange={(val) => updateAlertPrefs((p) => ({ ...p, enabled: val }))}
                  trackColor={{ false: theme.switchTrackOff, true: hexToRgba(accentColor, 0.55) }}
                  thumbColor={alertPrefs.enabled ? accentColor : theme.switchThumbOff}
                />
              </View>

              <View style={styles.switchRow}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[TYPE.rowTitle, { color: theme.textPrimary }]}>Instant Background Monitor</Text>
                  <Text style={[TYPE.meta, { color: theme.textSecondary, marginTop: 2 }]}>
                    Runs lightweight Android service for immediate alerts even when closed
                  </Text>
                </View>
                <Switch
                  value={alertPrefs.foregroundService}
                  disabled={!alertPrefs.enabled}
                  onValueChange={(val) => updateAlertPrefs((p) => ({ ...p, foregroundService: val }))}
                  trackColor={{ false: theme.switchTrackOff, true: hexToRgba('#10b981', 0.55) }}
                  thumbColor={alertPrefs.foregroundService ? '#10b981' : theme.switchThumbOff}
                />
              </View>

              <Text style={[TYPE.label, { color: theme.textSecondary, marginTop: 4 }]}>
                Check Speed ({alertPrefs.intervalSec}s)
              </Text>
              <View style={styles.chipWrap}>
                {POLL_INTERVALS.map((sec) => (
                  <PremiumPill
                    key={sec}
                    label={`${sec}s`}
                    active={alertPrefs.intervalSec === sec}
                    size="md"
                    isDarkMode={isDarkMode}
                    accentColor={accentColor}
                    textStyle={TYPE.numeric}
                    onPress={() => updateAlertPrefs((p) => ({ ...p, intervalSec: sec }))}
                  />
                ))}
              </View>
            </View>

            <View style={[styles.sectionCard, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
              <View style={styles.sectionHeader}>
                <Radio size={15} color="#ec4899" />
                <Text style={[TYPE.rowTitle, { color: theme.textPrimary }]}>Notify Me When...</Text>
              </View>

              {[
                { key: 'feedback', label: 'Help & Feedback Tickets', sub: 'Instant alert on user reports & bug messages' },
                { key: 'stream_error', label: 'Broken Streams & Server Errors', sub: 'Alert when playback or scrapers fail' },
                { key: 'app_error', label: 'App Crashes & Fatal Errors', sub: 'Alert immediately if any client crashes' },
                { key: 'comment', label: 'New Comments & Replies', sub: 'Catch community discussions across anime' },
                { key: 'signup', label: 'New Registered Accounts', sub: 'Know whenever someone creates an account' },
                { key: 'playback', label: 'Every Episode Play (Live)', sub: 'High volume — buzz on episode playback' },
                { key: 'app_open', label: 'Every App Launch', sub: 'High volume — buzz whenever an app opens' },
              ].map((cat) => {
                const isOn = Boolean(alertPrefs.categories?.[cat.key]);
                return (
                  <View key={cat.key} style={styles.switchRow}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={[TYPE.rowTitle, { color: theme.textPrimary }]}>{cat.label}</Text>
                      <Text numberOfLines={1} style={[TYPE.meta, { color: theme.textMuted }]}>{cat.sub}</Text>
                    </View>
                    <Switch
                      value={isOn}
                      disabled={!alertPrefs.enabled}
                      onValueChange={(val) =>
                        updateAlertPrefs((p) => ({
                          ...p,
                          categories: {
                            ...p.categories,
                            [cat.key]: val,
                            ...(cat.key === 'comment' ? { reply: val } : {}),
                          },
                        }))
                      }
                      trackColor={{ false: theme.switchTrackOff, true: hexToRgba(accentColor, 0.55) }}
                      thumbColor={isOn ? accentColor : theme.switchThumbOff}
                    />
                  </View>
                );
              })}
            </View>

            <PremiumButton
              title={testingPush ? 'Sending Test Alert...' : 'Send Test Notification (End-to-End)'}
              variant="primary"
              size="md"
              fullWidth
              loading={testingPush}
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              leftIcon={<BellRing size={15} color="#fff" />}
              onPress={handleSendTestPush}
            />
          </>
        ) : null}
      </ScrollView>

      {/* Admin Ticket Reply Modal */}
      <FastPopupModal
        visible={Boolean(replyModalTicket)}
        onRequestClose={() => setReplyModalTicket(null)}
      >
        <FrostedModalSurface
          variant="popup"
          isDarkMode={isDarkMode}
          accentColor={accentColor}
          borderRadius={22}
          blurRadius={24}
          style={{ width: '100%' }}
          innerStyle={styles.modalCard}
        >
          <View style={styles.modalHeader}>
            <Text style={[TYPE.modalTitle, { color: theme.textPrimary }]}>
              Reply to Ticket #{replyModalTicket?.id || ''}
            </Text>
            <FloatingCircleButton
              isDarkMode={isDarkMode}
              size={34}
              accentColor={accentColor}
              accessibilityLabel="Close reply modal"
              onPress={() => setReplyModalTicket(null)}
            >
              <X size={16} color={theme.textSecondary} />
            </FloatingCircleButton>
          </View>

          <Text numberOfLines={2} style={[TYPE.bodyCompact, { color: theme.textSecondary }]}>
            {replyModalTicket?.subject} — {replyModalTicket?.message}
          </Text>

          <View style={styles.chipWrap}>
            {['open', 'in_progress', 'resolved'].map((st) => (
              <PremiumPill
                key={st}
                label={st === 'in_progress' ? 'Reviewing' : st === 'resolved' ? 'Resolved' : 'Open'}
                active={replyStatus === st}
                size="sm"
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                onPress={() => setReplyStatus(st)}
              />
            ))}
          </View>

          <View
            style={[
              styles.replyInputWrap,
              {
                backgroundColor: isDarkMode ? 'rgba(255,255,255,0.07)' : 'rgba(15,23,42,0.05)',
                borderColor: theme.border,
              },
            ]}
          >
            <TextInput
              value={replyText}
              onChangeText={setReplyText}
              multiline
              scrollEnabled
              nestedScrollEnabled
              maxLength={1500}
              textAlign="left"
              textAlignVertical="top"
              selectionColor={accentColor}
              underlineColorAndroid="transparent"
              placeholder="Write your reply (visible to the user in Help & Feedback)..."
              placeholderTextColor={theme.textMuted}
              style={[styles.replyInput, { color: theme.textPrimary }]}
            />
          </View>

          <View style={styles.modalBtns}>
            <PremiumButton
              title="Cancel"
              variant="secondary"
              size="sm"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              onPress={() => setReplyModalTicket(null)}
            />
            <PremiumButton
              title="Save & Send Reply"
              variant="primary"
              size="sm"
              loading={sendingReply}
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              onPress={handleSaveReply}
            />
          </View>
        </FrostedModalSurface>
      </FastPopupModal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerIcon: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterRow: { flexDirection: 'row', gap: 8, paddingVertical: 2 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  emptyCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 26,
    alignItems: 'center',
    gap: 8,
    marginTop: 6,
  },
  eventCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 11,
    borderRadius: 15,
    borderWidth: 1,
    padding: 12,
  },
  eventIconBox: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  eventMetaTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  ticketCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
    gap: 8,
  },
  ticketHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  catBadge: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: RADIUS.pill,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: RADIUS.pill,
  },
  animeLinkPill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
  },
  replyPreviewBox: {
    borderRadius: 11,
    borderWidth: 1,
    padding: 9,
    gap: 3,
  },
  ticketActionRow: { flexDirection: 'row', gap: 10, marginTop: 2 },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  metricBox: {
    width: '48.2%',
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
  },
  sectionCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 15,
    gap: 12,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statPill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: RADIUS.pill,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  modalCard: { padding: 18, gap: 12 },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  replyInputWrap: {
    height: 124,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    overflow: 'hidden',
  },
  replyInput: {
    flex: 1,
    fontFamily: FONTS.sansRegular,
    fontSize: 13.5,
    letterSpacing: 0,
    includeFontPadding: false,
    padding: 0,
    margin: 0,
    textAlign: 'left',
    textAlignVertical: 'top',
    backgroundColor: 'transparent',
  },
  modalBtns: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 4 },
});
