import { getTitle } from './anilist.js';

const NOTIF_STORAGE_KEY = 'aniplay_notifications_v1';
const WELCOME_SEEDED_KEY = 'aniplay_welcome_seeded_v1';
const REMINDERS_STORAGE_KEY = 'aniplay_airing_reminders_v1';

const subscribers = new Set();
const unreadSubscribers = new Set();
const reminderSubscribers = new Set();

let _notifsCache = null;
let _remindersCache = null;

function readJson(key, fallback) {
  if (key === NOTIF_STORAGE_KEY && _notifsCache !== null) return _notifsCache;
  if (key === REMINDERS_STORAGE_KEY && _remindersCache !== null) return _remindersCache;
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : fallback;
    if (key === NOTIF_STORAGE_KEY && Array.isArray(parsed)) _notifsCache = parsed;
    if (key === REMINDERS_STORAGE_KEY && parsed && typeof parsed === 'object') _remindersCache = parsed;
    return parsed;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  if (key === NOTIF_STORAGE_KEY) _notifsCache = value;
  if (key === REMINDERS_STORAGE_KEY) _remindersCache = value;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {}
}

function seedWelcomeNotificationIfNeeded() {
  const existing = readJson(NOTIF_STORAGE_KEY, null);
  if (Array.isArray(existing)) return existing;
  try {
    if (localStorage.getItem(WELCOME_SEEDED_KEY) === '1') {
      return [];
    }
    localStorage.setItem(WELCOME_SEEDED_KEY, '1');
  } catch (_) {}
  const seeded = [
    {
      id: 'welcome_v2',
      type: 'system',
      title: 'Welcome to AniPlay',
      body: 'Synced watchlist, hardware video controls, 14-day airing schedule, and offline downloads are ready.',
      timestamp: Date.now(),
      read: false,
    },
  ];
  writeJson(NOTIF_STORAGE_KEY, seeded);
  return seeded;
}

function notifyAll() {
  const list = getNotifications();
  const unread = list.filter(n => !n.read).length;
  subscribers.forEach(cb => {
    try { cb(list); } catch (_) {}
  });
  unreadSubscribers.forEach(cb => {
    try { cb(unread); } catch (_) {}
  });
}

export function getNotifications() {
  return seedWelcomeNotificationIfNeeded();
}

export function getUnreadCount() {
  return getNotifications().filter(n => !n.read).length;
}

export function subscribeUnreadCount(cb) {
  unreadSubscribers.add(cb);
  try { cb(getUnreadCount()); } catch (_) {}
  return () => unreadSubscribers.delete(cb);
}

export function subscribeNotifications(cb) {
  subscribers.add(cb);
  try { cb(getNotifications()); } catch (_) {}
  return () => subscribers.delete(cb);
}

export function addNotification(item) {
  const list = getNotifications();
  const entry = {
    id: item.id || `n_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: item.type || 'airing',
    title: item.title || 'AniPlay Update',
    body: item.body || '',
    animeId: item.animeId || null,
    anime: item.anime || null,
    timestamp: item.timestamp || Date.now(),
    read: false,
  };
  const next = [entry, ...list.filter(n => n.id !== entry.id)].slice(0, 60);
  writeJson(NOTIF_STORAGE_KEY, next);
  notifyAll();
  return entry;
}

export function markAsRead(id) {
  const list = getNotifications();
  const next = list.map(n => (n.id === id ? { ...n, read: true } : n));
  writeJson(NOTIF_STORAGE_KEY, next);
  notifyAll();
}

export const markNotificationRead = markAsRead;

export function markAllAsRead() {
  const list = getNotifications();
  const next = list.map(n => ({ ...n, read: true }));
  writeJson(NOTIF_STORAGE_KEY, next);
  notifyAll();
}

export const markAllNotificationsRead = markAllAsRead;

export function clearNotifications() {
  writeJson(NOTIF_STORAGE_KEY, []);
  notifyAll();
}

export const clearAllNotifications = clearNotifications;

// ── Airing Reminders ──────────────────────────────────────────────────────────

export function getReminders() {
  const map = readJson(REMINDERS_STORAGE_KEY, {});
  return (map && typeof map === 'object') ? map : {};
}

export function isReminderSet(animeId) {
  if (!animeId) return false;
  const map = getReminders();
  return Boolean(map[String(animeId)]);
}

export const isNotificationSubscribed = isReminderSet;

function notifyReminders() {
  const map = getReminders();
  reminderSubscribers.forEach((cb) => {
    try {
      cb(map);
    } catch {}
  });
}

export function subscribeReminders(cb) {
  reminderSubscribers.add(cb);
  return () => reminderSubscribers.delete(cb);
}

export function toggleReminder(anime, episode = null, airingAt = null) {
  if (!anime?.id) return false;
  const id = String(anime.id);
  const map = getReminders();
  const exists = Boolean(map[id]);

  if (exists) {
    delete map[id];
    writeJson(REMINDERS_STORAGE_KEY, map);
    notifyReminders();
    return false;
  }

  const nextEp = episode || anime.nextAiringEpisode?.episode || ((anime.episodes || 0) + 1);
  const nextAir = airingAt || anime.nextAiringEpisode?.airingAt || null;
  map[id] = {
    id: anime.id,
    title: getTitle(anime),
    coverImage: anime.coverImage,
    episode: nextEp,
    airingAt: nextAir,
    addedAt: Date.now(),
  };
  writeJson(REMINDERS_STORAGE_KEY, map);

  addNotification({
    id: `rem_${id}_${nextEp}`,
    type: 'reminder',
    title: `Reminder enabled · ${getTitle(anime)}`,
    body: nextAir
      ? `You'll be notified when Episode ${nextEp} airs.`
      : `Subscribed to new episode alerts for ${getTitle(anime)}.`,
    animeId: anime.id,
    anime,
  });
  notifyReminders();

  return true;
}

export const toggleAnimeNotification = (anime) => toggleReminder(anime);

export function checkAiringReminders() {
  const map = getReminders();
  const nowSec = Math.floor(Date.now() / 1000);
  let updated = false;
  Object.keys(map).forEach(id => {
    const r = map[id];
    if (r?.airingAt && r.airingAt <= nowSec && !r.notified) {
      r.notified = true;
      updated = true;
      addNotification({
        id: `aired_${id}_${r.episode}`,
        type: 'airing',
        title: `${r.title} · Ep ${r.episode} Aired!`,
        body: `Episode ${r.episode} is now available to watch.`,
        animeId: r.id,
      });
    }
  });
  if (updated) writeJson(REMINDERS_STORAGE_KEY, map);
}

export async function initNotifications() {
  // Refresh memory caches after AsyncStorage hydration completes
  _notifsCache = null;
  _remindersCache = null;
  seedWelcomeNotificationIfNeeded();
  checkAiringReminders();
  notifyAll();
  notifyReminders();
}
