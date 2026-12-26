import { AppState, Platform } from 'react-native';
import { ensureStorageKeyHydrated } from './rnPolyfills.js';

const APP_VERSION = require('../../app.json')?.expo?.version || '5.0.0';
const SLUG_MAP_API = 'https://aniplay-slugmap.skr246357.workers.dev';
const DEVICE_ID_STORAGE_KEY = 'aniplay_device_id';
const VALID_DEVICE_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

const HEARTBEAT_INTERVAL_MS = 10 * 60 * 1000;
const FOREGROUND_RESUME_GAP_MS = 5 * 60 * 1000;
const STATE_COALESCE_MS = 650;
const PING_TIMEOUT_MS = 3500;

let initialized = false;
let currentUserId = null;
let activeWatchSessions = 0;
let appIsActive = Platform.OS === 'web'
  ? (typeof document === 'undefined' ? true : document.visibilityState !== 'hidden')
  : (AppState.currentState !== 'background');

let cachedDeviceId = null;
let lastPingAt = 0;
let lastSentSignature = '';
let pingInFlight = null;
let coalesceTimer = null;
let intervalTimer = null;
let appStateSub = null;
let visibilityCleanup = null;

function generateUuidV4() {
  try {
    if (typeof globalThis?.crypto?.randomUUID === 'function') {
      const id = globalThis.crypto.randomUUID();
      if (VALID_DEVICE_ID_RE.test(id)) return id;
    }
  } catch (_) {}

  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) {
      out += '-';
    } else if (i === 14) {
      out += '4';
    } else if (i === 19) {
      out += hex[(Math.floor(Math.random() * 16) & 0x3) | 0x8];
    } else {
      out += hex[Math.floor(Math.random() * 16)];
    }
  }
  return out;
}

function mix32(str, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function hashUserIdNonPii(userId) {
  const clean = String(userId || '').trim();
  if (!clean) return null;
  const h1 = mix32(clean, 0x811c9dc5);
  const h2 = mix32(clean, 0x9e3779b1);
  const h3 = mix32(clean, 0x243f6a88);
  return `u_${h1}${h2}${h3}`;
}

export function getOrCreateStableDeviceIdSync() {
  if (cachedDeviceId && VALID_DEVICE_ID_RE.test(cachedDeviceId)) {
    return cachedDeviceId;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const stored = String(localStorage.getItem(DEVICE_ID_STORAGE_KEY) || '').trim();
      if (VALID_DEVICE_ID_RE.test(stored)) {
        cachedDeviceId = stored;
        return cachedDeviceId;
      }
      const next = generateUuidV4();
      localStorage.setItem(DEVICE_ID_STORAGE_KEY, next);
      cachedDeviceId = next;
      return cachedDeviceId;
    }
  } catch (_) {}

  cachedDeviceId = generateUuidV4();
  return cachedDeviceId;
}

export async function resolveStableDeviceId() {
  if (cachedDeviceId && VALID_DEVICE_ID_RE.test(cachedDeviceId)) {
    return cachedDeviceId;
  }
  try {
    const hydrated = await ensureStorageKeyHydrated(DEVICE_ID_STORAGE_KEY);
    if (hydrated && VALID_DEVICE_ID_RE.test(String(hydrated).trim())) {
      cachedDeviceId = String(hydrated).trim();
      return cachedDeviceId;
    }
  } catch (_) {}
  return getOrCreateStableDeviceIdSync();
}

async function postPingNow({ force = false, minGapMs = HEARTBEAT_INTERVAL_MS } = {}) {
  if (pingInFlight) return pingInFlight;

  const signedIn = Boolean(currentUserId);
  const userKey = signedIn ? hashUserIdNonPii(currentUserId) : null;
  const watching = activeWatchSessions > 0 ? 1 : 0;
  const signature = `${signedIn ? 1 : 0}:${userKey || ''}:${watching}`;

  const now = Date.now();
  const signatureChanged = signature !== lastSentSignature;
  if (!force && !signatureChanged && now - lastPingAt < minGapMs) {
    return false;
  }

  pingInFlight = (async () => {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), PING_TIMEOUT_MS) : null;
    try {
      const deviceId = await resolveStableDeviceId();
      if (!deviceId) return false;

      const res = await fetch(`${SLUG_MAP_API}/ping`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId,
          userKey,
          signedIn,
          watching: watching === 1,
          appVersion: String(APP_VERSION),
          platform: Platform.OS,
        }),
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (res?.ok) {
        lastPingAt = Date.now();
        lastSentSignature = signature;
        return true;
      }
      return false;
    } catch (_) {
      return false;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      pingInFlight = null;
    }
  })();

  return pingInFlight;
}

function scheduleHeartbeatPing({ delayMs = STATE_COALESCE_MS, force = false, minGapMs = HEARTBEAT_INTERVAL_MS } = {}) {
  if (!initialized) return;
  if (coalesceTimer) {
    clearTimeout(coalesceTimer);
    coalesceTimer = null;
  }
  coalesceTimer = setTimeout(() => {
    coalesceTimer = null;
    if (!initialized) return;
    if (!appIsActive && !force) return;
    postPingNow({ force, minGapMs }).catch(() => {});
  }, Math.max(0, delayMs));
}

export function setHeartbeatUser(userId) {
  const next = userId ? String(userId).trim() : null;
  if (next === currentUserId) return;
  currentUserId = next;
  if (initialized && appIsActive) {
    scheduleHeartbeatPing({ delayMs: STATE_COALESCE_MS });
  }
}

export function enterHeartbeatWatchingSession() {
  activeWatchSessions += 1;
  if (activeWatchSessions === 1 && initialized) {
    scheduleHeartbeatPing({ delayMs: STATE_COALESCE_MS });
  }
  let exited = false;
  return () => {
    if (exited) return;
    exited = true;
    activeWatchSessions = Math.max(0, activeWatchSessions - 1);
    if (activeWatchSessions === 0 && initialized) {
      scheduleHeartbeatPing({ delayMs: STATE_COALESCE_MS, force: true });
    }
  };
}

export function initDeviceHeartbeat(initialUserId = null) {
  if (initialUserId) {
    currentUserId = String(initialUserId).trim();
  }
  if (initialized) return;
  initialized = true;

  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    const onVis = () => {
      appIsActive = document.visibilityState !== 'hidden';
      if (appIsActive) {
        scheduleHeartbeatPing({ delayMs: 250, minGapMs: FOREGROUND_RESUME_GAP_MS });
      }
    };
    document.addEventListener('visibilitychange', onVis);
    visibilityCleanup = () => document.removeEventListener('visibilitychange', onVis);
  } else {
    try {
      appStateSub = AppState.addEventListener('change', (nextState) => {
        appIsActive = nextState === 'active';
        if (appIsActive) {
          scheduleHeartbeatPing({ delayMs: 250, minGapMs: FOREGROUND_RESUME_GAP_MS });
        }
      });
    } catch (_) {}
  }

  if (!intervalTimer) {
    intervalTimer = setInterval(() => {
      if (!initialized || !appIsActive) return;
      postPingNow({ minGapMs: HEARTBEAT_INTERVAL_MS }).catch(() => {});
    }, HEARTBEAT_INTERVAL_MS);
  }

  scheduleHeartbeatPing({ delayMs: 200, minGapMs: 0 });
}

export function stopDeviceHeartbeatForTest() {
  initialized = false;
  if (coalesceTimer) { clearTimeout(coalesceTimer); coalesceTimer = null; }
  if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null; }
  try { appStateSub?.remove?.(); } catch (_) {}
  appStateSub = null;
  try { visibilityCleanup?.(); } catch (_) {}
  visibilityCleanup = null;
}
