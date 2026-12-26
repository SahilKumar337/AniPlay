import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  Switch,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import {
  LifeBuoy,
  Send,
  Bug,
  Film,
  Subtitles,
  Sparkles,
  MessageSquareHeart,
  CheckCircle2,
  Clock,
  AlertCircle,
  X,
  ShieldCheck,
} from 'lucide-react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useThemeApp, useAuthApp } from '../context/AppContext.jsx';
import { useResponsiveLayout } from '../utils/responsive.js';
import AppTopBar from '../components/AppTopBar.jsx';
import AniPlayLogo from '../components/AniPlayLogo.jsx';
import OfficialDevBadge from '../components/OfficialDevBadge.jsx';
import { SpringPressable, FloatingCircleButton, SlidingSegmentedPill } from '../components/MotionPrimitives.jsx';
import { PremiumButton, PremiumPill } from '../components/PremiumUI.jsx';
import { getThemePalette, hexToRgba, RADIUS, FONTS, TYPE } from '../constants/theme.js';
import { haptic } from '../utils/haptics.js';
import {
  submitHelpFeedback,
  fetchMyFeedbackTickets,
  getCachedMyFeedbackTickets,
  getDeviceOsSummary,
} from '../api/adminService.js';

const APP_VERSION = require('../../app.json')?.expo?.version || '5.1.0';

const CATEGORIES = [
  { id: 'broken_stream', label: 'Broken Stream', Icon: Film },
  { id: 'subtitles', label: 'Subtitles / Audio', Icon: Subtitles },
  { id: 'app_bug', label: 'App Bug', Icon: Bug },
  { id: 'request', label: 'Anime Request', Icon: Sparkles },
  { id: 'feedback', label: 'Feedback', Icon: MessageSquareHeart },
];

const STATUS_META = {
  open: { label: 'Open', color: '#38bdf8', Icon: Clock },
  in_progress: { label: 'Reviewing', color: '#f59e0b', Icon: AlertCircle },
  resolved: { label: 'Resolved', color: '#10b981', Icon: CheckCircle2 },
};

function formatShortDate(epochSec) {
  if (!epochSec) return '';
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - Number(epochSec));
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export default function HelpFeedbackScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const params = route?.params || {};
  const { padH, insets } = useResponsiveLayout();
  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const { user } = useAuthApp();
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);

  const initialTab = params.initialTab === 'tickets' ? 1 : 0;
  const [activeTab, setActiveTab] = useState(initialTab);

  useEffect(() => {
    if (params.initialTab === 'tickets') {
      const id = requestAnimationFrame(() => setActiveTab(1));
      return () => cancelAnimationFrame(id);
    }
    if (params.initialTab === 'send') {
      const id = requestAnimationFrame(() => setActiveTab(0));
      return () => cancelAnimationFrame(id);
    }
    return undefined;
  }, [params.initialTab]);

  const [category, setCategory] = useState(() => params.initialCategory || 'feedback');
  const [subject, setSubject] = useState(() => params.initialSubject || '');
  const [message, setMessage] = useState(() => params.initialMessage || '');
  const [contactInfo, setContactInfo] = useState(() => user?.email || '');
  const [includeDiag, setIncludeDiag] = useState(true);
  const [linkedContext, setLinkedContext] = useState(() => (
    params.animeTitle || params.animeId
      ? {
          animeId: params.animeId || null,
          animeTitle: params.animeTitle || '',
          episode: params.episode || null,
          serverName: params.serverName || '',
        }
      : null
  ));
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState('');

  const [tickets, setTickets] = useState(() => getCachedMyFeedbackTickets());
  const [loadingTickets, setLoadingTickets] = useState(false);

  const osSummary = useMemo(() => getDeviceOsSummary(), []);

  const loadTickets = useCallback(async (withSpinner = true) => {
    if (withSpinner) setLoadingTickets(true);
    try {
      const list = await fetchMyFeedbackTickets(user?.id || null);
      setTickets(list);
    } finally {
      if (withSpinner) setLoadingTickets(false);
    }
  }, [user?.id]);

  useEffect(() => {
    let active = true;
    fetchMyFeedbackTickets(user?.id || null)
      .then((list) => {
        if (active) setTickets(list);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [user?.id]);

  const replyCount = useMemo(
    () => tickets.filter((t) => Boolean(t.admin_reply)).length,
    [tickets]
  );

  const handleSubmit = async () => {
    setErrorText('');
    if (message.trim().length < 4) {
      setErrorText('Please enter at least a short message describing your issue or feedback.');
      return;
    }
    haptic.medium();
    setSubmitting(true);
    try {
      let localProfile = null;
      try {
        localProfile = JSON.parse(localStorage.getItem('aniplay_local_profile') || '{}');
      } catch (_) {}

      await submitHelpFeedback({
        category,
        subject: subject.trim(),
        message: message.trim(),
        contactInfo: contactInfo.trim(),
        animeId: linkedContext?.animeId || null,
        animeTitle: linkedContext?.animeTitle || '',
        episode: linkedContext?.episode || null,
        serverName: linkedContext?.serverName || '',
        includeDiagnostics: includeDiag,
        user,
        displayName: localProfile?.nickname || '',
      });

      haptic.success?.();
      setSubject('');
      setMessage('');
      showToast('Sent directly to developer! Track replies in My Tickets.');
      await loadTickets();
      setActiveTab(1);
    } catch (err) {
      setErrorText(err?.message || 'Could not send report. Check your connection.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.bgDeep }]}>
      <AppTopBar
        title="Help & Feedback"
        subtitle="Direct line to AniPlay developer"
        onBack={() => navigation.goBack()}
        isDarkMode={isDarkMode}
        accentColor={accentColor}
        padH={padH}
        leftIcon={
          <LinearGradient
            colors={['#06b6d4', '#3b82f6']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.headerBadge}
          >
            <LifeBuoy size={17} color="#fff" />
          </LinearGradient>
        }
      />

      <View style={{ paddingHorizontal: padH, paddingBottom: 10 }}>
        <SlidingSegmentedPill
          options={[
            { key: 'report', label: 'Send Report' },
            { key: 'tickets', label: tickets.length > 0 ? `My Tickets (${tickets.length}${replyCount > 0 ? ` · ${replyCount} reply` : ''})` : 'My Tickets' },
          ]}
          activeKey={activeTab === 1 ? 'tickets' : 'report'}
          onSelect={(key) => {
            haptic.selection();
            const nextIdx = key === 'tickets' ? 1 : 0;
            setActiveTab(nextIdx);
            if (nextIdx === 1) {
              loadTickets(false);
            }
          }}
          theme={theme}
          isDarkMode={isDarkMode}
          accentColor={accentColor}
        />
      </View>

      {activeTab === 0 ? (
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <ScrollView
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            overScrollMode="never"
            contentContainerStyle={{
              paddingHorizontal: padH,
              paddingTop: 4,
              paddingBottom: Math.max(insets.bottom, 28) + 32,
              gap: 14,
            }}
          >
            {linkedContext ? (
              <View
                style={[
                  styles.contextBanner,
                  {
                    backgroundColor: hexToRgba(accentColor, 0.12),
                    borderColor: hexToRgba(accentColor, 0.34),
                  },
                ]}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[TYPE.overline, { color: theme.accentLight, fontSize: 10 }]}>
                    ATTACHED EPISODE CONTEXT
                  </Text>
                  <Text numberOfLines={1} style={[TYPE.rowTitle, { color: theme.textPrimary, marginTop: 2 }]}>
                    {linkedContext.animeTitle || `Anime #${linkedContext.animeId}`}
                    {linkedContext.episode ? ` · Ep ${linkedContext.episode}` : ''}
                    {linkedContext.serverName ? ` (${linkedContext.serverName})` : ''}
                  </Text>
                </View>
                <FloatingCircleButton
                  isDarkMode={isDarkMode}
                  size={30}
                  accentColor={accentColor}
                  accessibilityLabel="Remove attached anime context"
                  onPress={() => setLinkedContext(null)}
                >
                  <X size={14} color={theme.textSecondary} />
                </FloatingCircleButton>
              </View>
            ) : null}

            <View style={[styles.card, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
              <Text style={[styles.label, { color: theme.textSecondary }]}>Topic / Issue Type</Text>
              <View style={styles.chipWrap}>
                {CATEGORIES.map(({ id, label, Icon }) => {
                  const active = category === id;
                  return (
                    <PremiumPill
                      key={id}
                      label={label}
                      active={active}
                      size="sm"
                      isDarkMode={isDarkMode}
                      accentColor={accentColor}
                      leftIcon={<Icon size={13} color={active ? '#fff' : theme.textSecondary} />}
                      onPress={() => setCategory(id)}
                    />
                  );
                })}
              </View>

              <Text style={[styles.label, { color: theme.textSecondary, marginTop: 4 }]}>
                Subject / Anime Name (Optional)
              </Text>
              <TextInput
                value={subject}
                onChangeText={setSubject}
                maxLength={140}
                placeholder={
                  category === 'broken_stream'
                    ? 'e.g. Solo Leveling Ep 6 — Server 1 won’t load'
                    : 'Short summary'
                }
                placeholderTextColor={theme.textMuted}
                style={[
                  styles.input,
                  {
                    color: theme.textPrimary,
                    backgroundColor: isDarkMode ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)',
                    borderColor: theme.border,
                  },
                ]}
              />

              <View style={styles.msgHeaderRow}>
                <Text style={[styles.label, { color: theme.textSecondary }]}>Details *</Text>
                <Text style={[TYPE.meta, TYPE.numeric, { color: theme.textMuted }]}>
                  {message.length}/1500
                </Text>
              </View>
              <View
                style={[
                  styles.textAreaWrap,
                  {
                    backgroundColor: isDarkMode ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)',
                    borderColor: errorText ? theme.danger : theme.border,
                  },
                ]}
              >
                <TextInput
                  value={message}
                  onChangeText={(txt) => {
                    setMessage(txt);
                    if (errorText) setErrorText('');
                  }}
                  maxLength={1500}
                  multiline
                  scrollEnabled
                  nestedScrollEnabled
                  textAlign="left"
                  textAlignVertical="top"
                  selectionColor={accentColor}
                  underlineColorAndroid="transparent"
                  placeholder="Tell me what happened, what didn’t work, or what you’d love to see improved..."
                  placeholderTextColor={theme.textMuted}
                  style={[styles.textAreaInput, { color: theme.textPrimary }]}
                />
              </View>

              <Text style={[styles.label, { color: theme.textSecondary, marginTop: 2 }]}>
                Contact Handle / Email (Optional)
              </Text>
              <TextInput
                value={contactInfo}
                onChangeText={setContactInfo}
                maxLength={100}
                placeholder="Email, Discord or Telegram"
                placeholderTextColor={theme.textMuted}
                style={[
                  styles.input,
                  {
                    color: theme.textPrimary,
                    backgroundColor: isDarkMode ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)',
                    borderColor: theme.border,
                  },
                ]}
              />

              <View style={styles.diagRow}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[TYPE.rowTitle, { color: theme.textPrimary }]}>
                    Attach Device &amp; App Diagnostics
                  </Text>
                  <Text numberOfLines={1} style={[TYPE.meta, { color: theme.textMuted, marginTop: 2 }]}>
                    AniPlay v{APP_VERSION} · {osSummary}
                  </Text>
                </View>
                <Switch
                  value={includeDiag}
                  onValueChange={(val) => setIncludeDiag(val)}
                  trackColor={{ false: theme.switchTrackOff, true: hexToRgba(accentColor, 0.55) }}
                  thumbColor={includeDiag ? accentColor : theme.switchThumbOff}
                />
              </View>

              {errorText ? (
                <Text style={[TYPE.meta, { color: theme.danger }]}>{errorText}</Text>
              ) : null}

              <PremiumButton
                title={submitting ? 'Sending to Developer...' : 'Send Directly to Developer'}
                variant="primary"
                size="md"
                fullWidth
                loading={submitting}
                leftIcon={<Send size={15} color="#fff" />}
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                onPress={handleSubmit}
                style={{ marginTop: 4 }}
              />
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      ) : (
        <ScrollView
          showsVerticalScrollIndicator={false}
          overScrollMode="never"
          refreshControl={
            <RefreshControl
              refreshing={loadingTickets}
              onRefresh={loadTickets}
              tintColor={accentColor}
              colors={[accentColor]}
            />
          }
          contentContainerStyle={{
            paddingHorizontal: padH,
            paddingTop: 4,
            paddingBottom: Math.max(insets.bottom, 28) + 32,
            gap: 12,
          }}
        >
          {tickets.length === 0 ? (
            <View style={[styles.emptyCard, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
              <ShieldCheck size={28} color={accentColor} />
              <Text style={[TYPE.rowTitle, { color: theme.textPrimary, marginTop: 4 }]}>
                No reports sent yet
              </Text>
              <Text style={[TYPE.bodyCompact, { color: theme.textSecondary, textAlign: 'center' }]}>
                Any bug report, broken stream, or suggestion you submit shows up here along with replies from AniPlay Dev.
              </Text>
            </View>
          ) : (
            tickets.map((t) => {
              const st = STATUS_META[t.status] || STATUS_META.open;
              const StIcon = st.Icon;
              const catLabel = CATEGORIES.find((c) => c.id === t.category)?.label || 'Report';
              return (
                <SpringPressable
                  key={String(t.id)}
                  scrollFriendly
                  scaleTo={0.99}
                  style={[styles.ticketCard, { backgroundColor: theme.bgCard, borderColor: theme.border }]}
                >
                  <View style={styles.ticketTop}>
                    <View style={[styles.catBadge, { backgroundColor: hexToRgba(accentColor, 0.14) }]}>
                      <Text style={[TYPE.badge, { color: theme.accentLight }]}>{catLabel}</Text>
                    </View>
                    <View style={[styles.statusBadge, { backgroundColor: hexToRgba(st.color, 0.16) }]}>
                      <StIcon size={11} color={st.color} />
                      <Text style={[TYPE.badge, { color: st.color }]}>{st.label}</Text>
                    </View>
                  </View>

                  <Text style={[TYPE.rowTitle, { color: theme.textPrimary }]} numberOfLines={2}>
                    {t.subject}
                  </Text>
                  <Text style={[TYPE.bodyCompact, { color: theme.textSecondary }]}>
                    {t.message}
                  </Text>

                  {t.anime_title || t.episode ? (
                    <Text style={[TYPE.meta, { color: theme.textMuted }]}>
                      Anime: {t.anime_title || `#${t.anime_id}`}{t.episode ? ` · Ep ${t.episode}` : ''}
                    </Text>
                  ) : null}

                  {t.admin_reply ? (
                    <View
                      style={[
                        styles.replyBox,
                        {
                          backgroundColor: hexToRgba('#7c3aed', isDarkMode ? 0.14 : 0.08),
                          borderColor: hexToRgba('#a855f7', 0.4),
                        },
                      ]}
                    >
                      <View style={styles.replyAuthorRow}>
                        <AniPlayLogo size={18} />
                        <Text style={[TYPE.label, { color: theme.textPrimary, fontSize: 12 }]}>
                          Aniplay DEV
                        </Text>
                        <OfficialDevBadge size="sm" />
                      </View>
                      <Text style={[TYPE.bodyCompact, { color: theme.textPrimary }]}>
                        {t.admin_reply}
                      </Text>
                    </View>
                  ) : null}

                  <Text style={[TYPE.meta, { color: theme.textMuted, fontSize: 11 }]}>
                    Ticket #{t.id} · Sent {formatShortDate(t.created_at)}
                  </Text>
                </SpringPressable>
              );
            })
          )}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerBadge: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  contextBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 15,
    gap: 10,
  },
  label: { ...TYPE.label },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: {
    fontFamily: FONTS.sansRegular,
    fontSize: 13.5,
    letterSpacing: 0,
    includeFontPadding: false,
    textAlignVertical: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: Platform.OS === 'android' ? 9 : 11,
  },
  msgHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  textAreaWrap: {
    height: 136,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    overflow: 'hidden',
  },
  textAreaInput: {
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
  diagRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingTop: 4,
  },
  emptyCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 26,
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
  },
  ticketCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    gap: 8,
  },
  ticketTop: {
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
  replyBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
    gap: 6,
    marginTop: 2,
  },
  replyAuthorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
});
