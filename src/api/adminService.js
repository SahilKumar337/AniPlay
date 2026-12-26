import { Platform } from 'react-native';
import { getAniPlayNative } from '../utils/nativeHttp.js';
import { resolveStableDeviceId } from '../utils/deviceHeartbeat.js';
import { supabase } from './supabase.js';

const WORKER_API_URL = 'https://aniplay-slugmap.skr246357.workers.dev';
const APP_VERSION = require('../../app.json')?.expo?.version || '5.1.0';
const ADMIN_PREFS_STORAGE_KEY = 'aniplay_admin_prefs_v1';
const MY_TICKETS_CACHE_KEY = 'aniplay_my_feedback_tickets_v1';

export const DEFAULT_ADMIN_ALERT_PREFS = Object.freeze({
  enabled: true,
  foregroundService: true,
  intervalSec: 30,
  categories: {
    feedback: true,
    stream_error: true,
    app_error: true,
    comment: true,
    reply: true,
    signup: true,
    playback: false,
    app_open: false,
  },
});

const FEEDBACK_TIMEOUT_MS = 10_000;
const EVENT_TIMEOUT_MS = 5_000;
const RECENT_EVENT_DEDUP = new Map();

export function isAdminEdition() {
  if (Platform.OS !== 'android') return false;
  try {
    return Boolean(getAniPlayNative()?.isAdminBuild?.());
  } catch (_) {
    return false;
  }
}

export function getAdminSecretKey() {
  if (!isAdminEdition()) return '';
  try {
    return String(getAniPlayNative()?.getAdminApiKey?.() || '').trim();
  } catch (_) {
    return '';
  }
}

export function getDeviceOsSummary() {
  try {
    const nativeSummary = getAniPlayNative()?.getDeviceInfoSummary?.();
    if (nativeSummary) return String(nativeSummary);
  } catch (_) {}
  return `${Platform.OS} ${Platform.Version || ''}`.trim();
}

function getEnabledTypesList(categories = DEFAULT_ADMIN_ALERT_PREFS.categories) {
  return Object.entries(categories || {})
    .filter(([, on]) => Boolean(on))
    .map(([k]) => k);
}

export function loadAdminAlertPrefs() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(ADMIN_PREFS_STORAGE_KEY) : null;
    if (!raw) {
      return {
        ...DEFAULT_ADMIN_ALERT_PREFS,
        categories: { ...DEFAULT_ADMIN_ALERT_PREFS.categories },
      };
    }
    const parsed = JSON.parse(raw);
    return {
      enabled: parsed?.enabled !== false,
      foregroundService: parsed?.foregroundService !== false,
      intervalSec: Math.min(120, Math.max(15, Number(parsed?.intervalSec || 30))),
      categories: {
        ...DEFAULT_ADMIN_ALERT_PREFS.categories,
        ...(parsed?.categories && typeof parsed.categories === 'object' ? parsed.categories : {}),
      },
    };
  } catch (_) {
    return {
      ...DEFAULT_ADMIN_ALERT_PREFS,
      categories: { ...DEFAULT_ADMIN_ALERT_PREFS.categories },
    };
  }
}

export async function saveAndApplyAdminAlertPrefs(nextPrefs, { lastSeenEventId = 0 } = {}) {
  const normalized = {
    enabled: nextPrefs?.enabled !== false,
    foregroundService: nextPrefs?.foregroundService !== false,
    intervalSec: Math.min(120, Math.max(15, Number(nextPrefs?.intervalSec || 30))),
    categories: {
      ...DEFAULT_ADMIN_ALERT_PREFS.categories,
      ...(nextPrefs?.categories || {}),
    },
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ADMIN_PREFS_STORAGE_KEY, JSON.stringify(normalized));
    }
  } catch (_) {}

  if (!isAdminEdition()) return normalized;

  try {
    const native = getAniPlayNative();
    if (native?.configureAdminMonitor) {
      await native.configureAdminMonitor({
        enabled: normalized.enabled,
        foregroundService: normalized.foregroundService,
        intervalSec: normalized.intervalSec,
        lastSeenEventId: Number(lastSeenEventId || 0),
        enabledTypes: getEnabledTypesList(normalized.categories),
        baseUrl: WORKER_API_URL,
      });
    }
  } catch (_) {}
  return normalized;
}

export async function syncAdminNativeMonitor({ lastSeenEventId = 0 } = {}) {
  if (!isAdminEdition()) return null;
  const prefs = loadAdminAlertPrefs();
  return saveAndApplyAdminAlertPrefs(prefs, { lastSeenEventId });
}

export async function getAdminNativeMonitorStatus() {
  if (!isAdminEdition()) return null;
  try {
    return await getAniPlayNative()?.getAdminMonitorStatus?.();
  } catch (_) {
    return null;
  }
}

export async function consumePendingAdminLaunch() {
  if (!isAdminEdition()) return null;
  try {
    return await getAniPlayNative()?.consumePendingAdminLaunchIntent?.();
  } catch (_) {
    return null;
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = FEEDBACK_TIMEOUT_MS) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      ...options,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function getCachedMyFeedbackTickets() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(MY_TICKETS_CACHE_KEY) : null;
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

function setCachedMyFeedbackTickets(tickets) {
  try {
    if (typeof localStorage !== 'undefined' && Array.isArray(tickets)) {
      localStorage.setItem(MY_TICKETS_CACHE_KEY, JSON.stringify(tickets.slice(0, 25)));
    }
  } catch (_) {}
}

export async function submitHelpFeedback({
  category = 'feedback',
  subject = '',
  message = '',
  contactInfo = '',
  animeId = null,
  animeTitle = '',
  episode = null,
  serverName = '',
  includeDiagnostics = true,
  user = null,
  displayName = '',
} = {}) {
  const cleanMsg = String(message || '').trim();
  if (cleanMsg.length < 4) {
    throw new Error('Please write at least 4 characters explaining your feedback or issue.');
  }
  const deviceId = await resolveStableDeviceId();
  const resolvedName = String(displayName || '').trim()
    || user?.user_metadata?.nickname
    || (user?.email ? String(user.email).split('@')[0] : '')
    || 'Guest User';

  const osInfo = includeDiagnostics ? getDeviceOsSummary() : null;
  const diagnostics = includeDiagnostics
    ? {
        appVersion: APP_VERSION,
        platform: Platform.OS,
        osInfo,
        signedIn: Boolean(user?.id),
        screenAtSubmit: animeTitle ? 'Player/Detail' : 'Settings',
      }
    : null;

  const res = await fetchWithTimeout(`${WORKER_API_URL}/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceId,
      userId: user?.id || null,
      displayName: resolvedName,
      contactInfo: String(contactInfo || user?.email || '').trim() || null,
      category,
      subject: String(subject || '').trim(),
      message: cleanMsg,
      animeId: animeId ? String(animeId) : null,
      animeTitle: animeTitle ? String(animeTitle).trim() : null,
      episode: episode ? Number(episode) : null,
      serverName: serverName ? String(serverName).trim() : null,
      appVersion: String(APP_VERSION),
      platform: Platform.OS,
      osInfo,
      diagnostics,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || `Failed to send feedback (${res.status})`);
  }

  const localEntry = {
    id: data.ticketId,
    category,
    subject: String(subject || '').trim() || category,
    message: cleanMsg,
    anime_id: animeId ? String(animeId) : null,
    anime_title: animeTitle || null,
    episode: episode ? Number(episode) : null,
    server_name: serverName || null,
    status: 'open',
    admin_reply: null,
    created_at: data.createdAt || Math.floor(Date.now() / 1000),
    updated_at: data.createdAt || Math.floor(Date.now() / 1000),
  };
  const nextCache = [localEntry, ...getCachedMyFeedbackTickets().filter((t) => t.id !== localEntry.id)];
  setCachedMyFeedbackTickets(nextCache);

  return data;
}

export async function fetchMyFeedbackTickets(userId = null) {
  try {
    const deviceId = await resolveStableDeviceId();
    const qs = new URLSearchParams();
    if (deviceId) qs.set('deviceId', deviceId);
    if (userId) qs.set('userId', String(userId));
    const res = await fetchWithTimeout(`${WORKER_API_URL}/feedback/mine?${qs.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return getCachedMyFeedbackTickets();
    const data = await res.json();
    if (Array.isArray(data?.tickets)) {
      setCachedMyFeedbackTickets(data.tickets);
      return data.tickets;
    }
    return getCachedMyFeedbackTickets();
  } catch (_) {
    return getCachedMyFeedbackTickets();
  }
}

export async function reportAppEvent({
  eventType,
  severity = null,
  title,
  body = '',
  actorName = '',
  userId = null,
  animeId = null,
  animeTitle = '',
  episode = null,
  meta = null,
  dedupKey = '',
  dedupWindowMs = 5 * 60 * 1000,
} = {}) {
  if (!eventType || !title) return false;
  try {
    const now = Date.now();
    // Keep critical alerts real-time while deduplicating routine activity to protect free Worker/D1 quotas
    const defaultWindowMs = eventType === 'app_open'
      ? 60 * 60 * 1000
      : (eventType === 'playback' ? 20 * 60 * 1000 : dedupWindowMs);
    const effectiveWindowMs = Math.max(dedupWindowMs, defaultWindowMs);
    const effectiveKey = dedupKey || `${eventType}:${animeId || ''}:${episode || 0}:${title.slice(0, 60)}`;
    const prevAt = RECENT_EVENT_DEDUP.get(effectiveKey) || 0;
    if (now - prevAt < effectiveWindowMs) return false;
    RECENT_EVENT_DEDUP.set(effectiveKey, now);
    if (RECENT_EVENT_DEDUP.size > 80) {
      const oldest = RECENT_EVENT_DEDUP.keys().next().value;
      if (oldest) RECENT_EVENT_DEDUP.delete(oldest);
    }

    const deviceId = await resolveStableDeviceId();
    const res = await fetchWithTimeout(
      `${WORKER_API_URL}/app-event`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventType,
          severity,
          title: String(title).slice(0, 160),
          body: String(body || '').slice(0, 500),
          actorName: String(actorName || '').slice(0, 60) || null,
          deviceId,
          userId: userId ? String(userId) : null,
          animeId: animeId ? String(animeId) : null,
          animeTitle: animeTitle ? String(animeTitle).slice(0, 140) : null,
          episode: episode ? Number(episode) : null,
          appVersion: String(APP_VERSION),
          meta,
        }),
      },
      EVENT_TIMEOUT_MS
    );
    return Boolean(res?.ok);
  } catch (_) {
    return false;
  }
}

// ── Admin-Only API Client (Gated by BuildConfig.IS_ADMIN_APP + ADMIN_API_KEY) ──

async function adminFetch(path, options = {}) {
  const secret = getAdminSecretKey();
  if (!isAdminEdition() || !secret) {
    throw new Error('Admin credentials unavailable in this build.');
  }
  const res = await fetchWithTimeout(`${WORKER_API_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${secret}`,
      ...(options.headers || {}),
    },
  }, 12_000);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Admin request failed (${res.status})`);
  }
  return data;
}

export async function fetchAdminOverview() {
  return adminFetch('/admin/overview');
}

export async function fetchAdminEvents({ sinceId = 0, limit = 60, type = 'all' } = {}) {
  const qs = new URLSearchParams();
  if (sinceId > 0) qs.set('sinceId', String(sinceId));
  qs.set('limit', String(limit));
  if (type && type !== 'all') qs.set('type', type);
  return adminFetch(`/admin/events?${qs.toString()}`);
}

export async function fetchAdminFeedback({ status = 'all', limit = 60 } = {}) {
  const qs = new URLSearchParams();
  qs.set('status', status);
  qs.set('limit', String(limit));
  return adminFetch(`/admin/feedback?${qs.toString()}`);
}

export async function replyAdminFeedback({ ticketId, status, adminReply }) {
  return adminFetch('/admin/feedback/reply', {
    method: 'POST',
    body: JSON.stringify({ ticketId, status, adminReply }),
  });
}

export async function sendAdminTestNotification(label = 'Test Push · AniPlay Admin') {
  const data = await adminFetch('/admin/test-event', {
    method: 'POST',
    body: JSON.stringify({ label }),
  });
  // Trigger immediate background poll or direct alert display so user sees it instantly
  try {
    await getAniPlayNative()?.pollAdminEventsNow?.();
  } catch (_) {}
  return data;
}

export async function triggerCloudSlugCron() {
  return adminFetch('/admin/trigger-cron', { method: 'POST' });
}

export async function triggerNativeAdminPollNow() {
  if (!isAdminEdition()) return 0;
  try {
    return Number(await getAniPlayNative()?.pollAdminEventsNow?.()) || 0;
  } catch (_) {
    return 0;
  }
}

/**
 * Fallback live watcher against Supabase comments & public_profiles for Admin APK.
 * Catches activity even from v5.0.0 users before they update to v5.1.0!
 */
const SUPA_LAST_SEEN_KEY = 'aniplay_admin_supa_cursor_v1';

export async function pollSupabaseActivityForAdmin({ notifyNative = true } = {}) {
  if (!isAdminEdition() || !supabase) return [];
  const prefs = loadAdminAlertPrefs();
  if (!prefs.enabled) return [];

  let cursor = { commentIso: '', profileIso: '' };
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SUPA_LAST_SEEN_KEY) : null;
    if (raw) cursor = { ...cursor, ...JSON.parse(raw) };
  } catch (_) {}

  const nowIso = new Date().toISOString();
  if (!cursor.commentIso || !cursor.profileIso) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SUPA_LAST_SEEN_KEY, JSON.stringify({ commentIso: nowIso, profileIso: nowIso }));
      }
    } catch (_) {}
    return [];
  }

  const captured = [];
  let nextCommentIso = cursor.commentIso;
  let nextProfileIso = cursor.profileIso;

  try {
    const [cmtRes, profRes] = await Promise.all([
      supabase
        .from('comments')
        .select('id, anime_id, episode, username, content, parent_id, created_at')
        .gt('created_at', cursor.commentIso)
        .order('created_at', { ascending: true })
        .limit(10),
      supabase
        .from('public_profiles')
        .select('id, nickname, created_at')
        .gt('created_at', cursor.profileIso)
        .order('created_at', { ascending: true })
        .limit(10),
    ]);

    for (const c of cmtRes?.data || []) {
      if (c.created_at && c.created_at > nextCommentIso) nextCommentIso = c.created_at;
      const evType = c.parent_id ? 'reply' : 'comment';
      const epStr = c.episode ? ` Ep ${c.episode}` : '';
      const ev = {
        id: `supa_c_${c.id}`,
        event_type: evType,
        severity: 'info',
        title: `${evType === 'reply' ? 'Reply' : 'Comment'} by ${c.username || 'User'}`,
        body: `Anime #${c.anime_id}${epStr}: ${(c.content || '').slice(0, 140)}`,
        actor_name: c.username || 'User',
        anime_id: c.anime_id ? String(c.anime_id) : null,
        episode: c.episode || null,
        created_at: Math.floor(new Date(c.created_at || nowIso).getTime() / 1000),
      };
      captured.push(ev);
      if (notifyNative && prefs.categories?.[evType]) {
        getAniPlayNative()?.showAdminNotification?.(
          ev.title,
          ev.body,
          900000 + (Number(c.id || 0) % 50000),
          evType,
          0,
          ev.anime_id
        )?.catch?.(() => {});
      }
    }

    for (const p of profRes?.data || []) {
      if (p.created_at && p.created_at > nextProfileIso) nextProfileIso = p.created_at;
      const ev = {
        id: `supa_u_${p.id}`,
        event_type: 'signup',
        severity: 'info',
        title: `New Account: ${p.nickname || 'New Member'}`,
        body: 'Signed up to AniPlay Cloud Sync',
        actor_name: p.nickname || 'New Member',
        created_at: Math.floor(new Date(p.created_at || nowIso).getTime() / 1000),
      };
      captured.push(ev);
      if (notifyNative && prefs.categories?.signup) {
        getAniPlayNative()?.showAdminNotification?.(
          ev.title,
          ev.body,
          950000 + Math.floor(Math.random() * 40000),
          'signup',
          0,
          null
        )?.catch?.(() => {});
      }
    }

    if (nextCommentIso !== cursor.commentIso || nextProfileIso !== cursor.profileIso) {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(
          SUPA_LAST_SEEN_KEY,
          JSON.stringify({ commentIso: nextCommentIso, profileIso: nextProfileIso })
        );
      }
    }
  } catch (_) {}

  return captured;
}
