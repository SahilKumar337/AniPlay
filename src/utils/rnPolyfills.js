import 'react-native-url-polyfill/auto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import CryptoJS from 'crypto-js';
import { Capacitor, readLegacyCapacitorStorage } from './nativeHttp.js';
import { getJsiKvStore } from './cppEngine.js';
import { CAP_MIGRATION_FLAG, applyLegacyCapacitorMigration } from './legacyCapacitorMigrator.js';

const LS_PREFIX = '@aniplay_ls:';
const MIGRATED_KV_FLAG = '__aniplay_async_migrated_v1';
const memoryLS = new Map();
const memorySS = new Map();
const pendingWrites = new Map();
const pendingHydrations = new Map();
let flushTimer = null;

let hydrationPromise = null;
let capMigrationPromise = null;
let syncHydratedFlag = false;

const PRIORITY_LS_PREFIXES = [
  'anilab_',
  'aniplay_auth_',
  'aniplay_device_id',
  'aniplay_local_',
  'aniplay_downloads_',
  'aniplay_notifications_',
  'aniplay_airing_',
  'aniplay_welcome_',
  'aniplay_first_launch_',
  'aniplay_cache_',
  'verified_ep_count_',
];

function isPriorityStorageKey(rawKey) {
  return PRIORITY_LS_PREFIXES.some((prefix) => rawKey.startsWith(prefix));
}

export function flushPersistentStorage({ sync = false } = {}) {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  const kv = getJsiKvStore();
  if (kv) {
    if (sync && typeof kv.kvFlushSync === 'function') {
      try { kv.kvFlushSync(); } catch (_) {}
    } else if (!sync && typeof kv.kvFlushAsync === 'function') {
      try { kv.kvFlushAsync(); } catch (_) {}
    } else if (typeof kv.kvFlushSync === 'function') {
      try { kv.kvFlushSync(); } catch (_) {}
    }
  }
  if (pendingWrites.size === 0) return Promise.resolve();
  const entries = Array.from(pendingWrites.entries());
  pendingWrites.clear();
  if (entries.length === 1) {
    return AsyncStorage.setItem(entries[0][0], entries[0][1]).catch(() => {});
  }
  return AsyncStorage.multiSet(entries).catch(() => {
    entries.forEach(([fk, fv]) => AsyncStorage.setItem(fk, fv).catch(() => {}));
  });
}

function scheduleWrite(fullKey, val) {
  pendingWrites.set(fullKey, val);
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushPersistentStorage();
  }, 650);
}

function createStorageAdapter(storeMap, persist = false) {
  let cachedKeys = null;
  const invalidateKeys = () => {
    cachedKeys = null;
  };
  const getKeysSnapshot = () => {
    if (cachedKeys !== null) return cachedKeys;
    if (persist && !syncHydratedFlag) {
      const kv = getJsiKvStore();
      if (kv && kv.kvGet(MIGRATED_KV_FLAG) === '1' && typeof kv.kvKeys === 'function') {
        const keys = kv.kvKeys().filter((k) => k !== MIGRATED_KV_FLAG);
        cachedKeys = keys;
        return keys;
      }
    }
    cachedKeys = Array.from(storeMap.keys());
    return cachedKeys;
  };
  storeMap._invalidateKeys = invalidateKeys;

  return {
    get length() {
      return getKeysSnapshot().length;
    },
    key(index) {
      const keys = getKeysSnapshot();
      return index >= 0 && index < keys.length ? keys[index] : null;
    },
    getItem(k) {
      const key = String(k);
      if (storeMap.has(key)) return storeMap.get(key);
      if (persist) {
        const kv = getJsiKvStore();
        if (kv) {
          const nativeVal = kv.kvGet(key);
          if (typeof nativeVal === 'string') {
            storeMap.set(key, nativeVal);
            cachedKeys = null;
            return nativeVal;
          }
        }
      }
      return null;
    },
    setItem(k, v) {
      const key = String(k);
      const val = String(v);
      const isNew = !storeMap.has(key);
      storeMap.set(key, val);
      if (isNew) cachedKeys = null;
      if (persist) {
        const kv = getJsiKvStore();
        if (kv) {
          kv.kvSet(key, val);
          return;
        }
        scheduleWrite(LS_PREFIX + key, val);
      }
    },
    removeItem(k) {
      const key = String(k);
      if (storeMap.delete(key)) {
        cachedKeys = null;
      }
      if (persist) {
        const kv = getJsiKvStore();
        if (kv) {
          kv.kvRemove(key);
        }
        pendingWrites.delete(LS_PREFIX + key);
        AsyncStorage.removeItem(LS_PREFIX + key).catch(() => {});
      }
    },
    clear() {
      cachedKeys = null;
      if (persist) {
        const kv = getJsiKvStore();
        if (kv) {
          kv.kvClear();
          kv.kvSet(MIGRATED_KV_FLAG, '1');
        }
        pendingWrites.clear();
        const keysToRemove = Array.from(storeMap.keys()).map(k => LS_PREFIX + k);
        if (keysToRemove.length > 0) {
          AsyncStorage.multiRemove(keysToRemove).catch(() => {});
        }
      }
      storeMap.clear();
    },
  };
}

/**
 * Hydrate a single key on demand: instant ~0.01ms synchronous C++ JSI read when available,
 * falling back to AsyncStorage only on unmigrated installs.
 */
export async function ensureStorageKeyHydrated(rawKey) {
  if (!rawKey) return null;
  const key = String(rawKey);
  if (memoryLS.has(key)) return memoryLS.get(key);
  const kv = getJsiKvStore();
  if (kv) {
    const val = kv.kvGet(key);
    if (typeof val === 'string') {
      memoryLS.set(key, val);
      return val;
    }
    if (kv.kvGet(MIGRATED_KV_FLAG) === '1') {
      return null;
    }
  }
  if (pendingHydrations.has(key)) return pendingHydrations.get(key);
  const run = AsyncStorage.getItem(LS_PREFIX + key)
    .then((val) => {
      if (val != null && !memoryLS.has(key)) {
        memoryLS.set(key, val);
        if (kv) kv.kvSet(key, val);
      }
      return memoryLS.has(key) ? memoryLS.get(key) : null;
    })
    .catch(() => null)
    .finally(() => {
      pendingHydrations.delete(key);
    });
  pendingHydrations.set(key, run);
  return run;
}

export function isStorageHydratedSync() {
  return syncHydratedFlag;
}

export function hasCompletedLegacyCapacitorMigration() {
  if (typeof globalThis.window !== 'undefined' && typeof globalThis.document !== 'undefined' && typeof globalThis.localStorage !== 'undefined') {
    return true;
  }
  if (Capacitor?.getPlatform?.() !== 'android') {
    return true;
  }
  if (memoryLS.get(CAP_MIGRATION_FLAG) === '1') {
    return true;
  }
  try {
    const kv = getJsiKvStore();
    if (kv && typeof kv.kvGet === 'function' && kv.kvGet(CAP_MIGRATION_FLAG) === '1') {
      memoryLS.set(CAP_MIGRATION_FLAG, '1');
      return true;
    }
  } catch (_) {}
  return false;
}

export function ensureLegacyCapacitorMigration() {
  if (hasCompletedLegacyCapacitorMigration()) {
    return Promise.resolve({ migrated: false, importedCount: 0, restoredAuth: false, skipped: true });
  }
  if (capMigrationPromise) return capMigrationPromise;
  capMigrationPromise = (async () => {
    try {
      const legacyPayload = await readLegacyCapacitorStorage();
      const kv = getJsiKvStore();
      const res = await applyLegacyCapacitorMigration(legacyPayload, {
        getLocal: (k) => {
          if (memoryLS.has(k)) return memoryLS.get(k);
          if (kv && typeof kv.kvGet === 'function') {
            const v = kv.kvGet(k);
            if (typeof v === 'string') return v;
          }
          return null;
        },
        setLocal: (k, v) => {
          const val = String(v);
          memoryLS.set(k, val);
          memoryLS._invalidateKeys?.();
          if (kv && typeof kv.kvSet === 'function') {
            kv.kvSet(k, val);
          } else {
            scheduleWrite(LS_PREFIX + k, val);
          }
        },
        getAsync: (k) => AsyncStorage.getItem(k),
        setAsync: (k, v) => AsyncStorage.setItem(k, v),
      });
      flushPersistentStorage({ sync: Boolean(res?.migrated) });
      return res;
    } catch (e) {
      console.warn('[Polyfills] Legacy Capacitor migration error:', e?.message || e);
      return { migrated: false, importedCount: 0, restoredAuth: false };
    }
  })();
  return capMigrationPromise;
}

export function hydratePersistentStorageSync() {
  if (syncHydratedFlag) return true;
  if (typeof globalThis.window !== 'undefined' && typeof globalThis.document !== 'undefined' && typeof globalThis.localStorage !== 'undefined') {
    syncHydratedFlag = true;
    return true;
  }
  try {
    const kv = getJsiKvStore();
    if (kv && typeof kv.kvMultiGet === 'function' && kv.kvGet(MIGRATED_KV_FLAG) === '1') {
      const pairs = kv.kvMultiGet();
      if (Array.isArray(pairs)) {
        for (let i = 0; i < pairs.length; i++) {
          const k = pairs[i]?.[0];
          const v = pairs[i]?.[1];
          if (k && k !== MIGRATED_KV_FLAG && typeof v === 'string' && !memoryLS.has(k)) {
            memoryLS.set(k, v);
          }
        }
        memoryLS._invalidateKeys?.();
      }
      syncHydratedFlag = true;
      return true;
    }
  } catch (_) {}
  return false;
}

/**
 * Synchronous-first C++ JSI storage hydration (<1ms on repeat launches, 0 AsyncStorage hops).
 * Performs a one-time automatic migration from AsyncStorage when updating from older builds.
 */
export function hydratePersistentStorage() {
  if ((syncHydratedFlag || hydratePersistentStorageSync()) && hasCompletedLegacyCapacitorMigration()) {
    return Promise.resolve();
  }
  if (hydrationPromise) return hydrationPromise;
  hydrationPromise = (async () => {
    try {
      const kv = getJsiKvStore();
      if (kv && typeof kv.kvMultiGet === 'function') {
        const pairs = kv.kvMultiGet();
        if (Array.isArray(pairs)) {
          for (let i = 0; i < pairs.length; i++) {
            const k = pairs[i]?.[0];
            const v = pairs[i]?.[1];
            if (k && k !== MIGRATED_KV_FLAG && typeof v === 'string' && !memoryLS.has(k)) {
              memoryLS.set(k, v);
            }
          }
        }
        if (kv.kvGet(MIGRATED_KV_FLAG) !== '1') {
          // First run with C++ JSI KV: one-time migration of legacy @aniplay_ls: keys from AsyncStorage
          const allKeys = await AsyncStorage.getAllKeys();
          const lsKeys = (allKeys || []).filter(k => k.startsWith(LS_PREFIX));
          if (lsKeys.length > 0) {
            const legacyPairs = await AsyncStorage.multiGet(lsKeys);
            for (const [fullKey, val] of legacyPairs) {
              if (fullKey && val != null) {
                const rawKey = fullKey.slice(LS_PREFIX.length);
                if (!memoryLS.has(rawKey)) memoryLS.set(rawKey, val);
                kv.kvSet(rawKey, val);
              }
            }
          }
          kv.kvSet(MIGRATED_KV_FLAG, '1');
        }
        await ensureLegacyCapacitorMigration();
        if (typeof kv.kvFlushAsync === 'function') kv.kvFlushAsync();
        else if (typeof kv.kvFlushSync === 'function') kv.kvFlushSync();
        syncHydratedFlag = true;
        return;
      }

      // Non-JSI fallback
      const allKeys = await AsyncStorage.getAllKeys();
      const lsKeys = (allKeys || []).filter(k => k.startsWith(LS_PREFIX));
      const priorityKeys = [];
      for (const fullKey of lsKeys) {
        const rawKey = fullKey.slice(LS_PREFIX.length);
        if (isPriorityStorageKey(rawKey)) priorityKeys.push(fullKey);
      }

      if (priorityKeys.length > 0) {
        const pairs = await AsyncStorage.multiGet(priorityKeys);
        for (const [fullKey, val] of pairs) {
          if (fullKey && val != null) {
            const rawKey = fullKey.slice(LS_PREFIX.length);
            if (!memoryLS.has(rawKey)) {
              memoryLS.set(rawKey, val);
            }
          }
        }
      }
      await ensureLegacyCapacitorMigration();
      syncHydratedFlag = true;
    } catch (e) {
      console.warn('[Polyfills] Storage hydration error:', e?.message);
    }
  })();
  return hydrationPromise;
}

// Install synchronous Web Storage polyfills and prime JSI KV store synchronously on frame 0
if (typeof globalThis.localStorage === 'undefined') {
  globalThis.localStorage = createStorageAdapter(memoryLS, true);
}
if (typeof globalThis.sessionStorage === 'undefined') {
  globalThis.sessionStorage = createStorageAdapter(memorySS, false);
}
hydratePersistentStorageSync();

// Install EventTarget / CustomEvent / window shims for scraper & event listeners
const eventListeners = new Map();

if (typeof globalThis.CustomEvent === 'undefined') {
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, params = {}) {
      this.type = type;
      this.detail = params.detail ?? null;
    }
  };
}

if (typeof globalThis.window === 'undefined') {
  globalThis.window = globalThis;
}

if (typeof globalThis.window.addEventListener !== 'function') {
  globalThis.window.addEventListener = (type, fn) => {
    if (!type || typeof fn !== 'function') return;
    if (!eventListeners.has(type)) eventListeners.set(type, new Set());
    eventListeners.get(type).add(fn);
  };
  globalThis.window.removeEventListener = (type, fn) => {
    eventListeners.get(type)?.delete(fn);
  };
  globalThis.window.dispatchEvent = (event) => {
    const type = event?.type;
    if (!type) return true;
    const set = eventListeners.get(type);
    if (set) {
      for (const fn of Array.from(set)) {
        try { fn(event); } catch (_) {}
      }
    }
    return true;
  };
}

// Attach Capacitor globally so window.Capacitor.isNativePlatform() returns true everywhere
globalThis.window.Capacitor = Capacitor;
globalThis.Capacitor = Capacitor;

// Safe location stub (never 'localhost' without port so native branch detection stays consistent)
if (!globalThis.window.location) {
  globalThis.window.location = {
    hostname: 'aniplay.app',
    port: '443',
    origin: 'https://aniplay.app',
    protocol: 'https:',
    pathname: '/',
    href: 'https://aniplay.app/',
  };
}

// AbortSignal.timeout polyfill (missing in some Hermes builds)
if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout !== 'function') {
  AbortSignal.timeout = (ms) => {
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(new Error('TimeoutError')), ms);
    ctrl.signal?.addEventListener?.('abort', () => clearTimeout(tid), { once: true });
    return ctrl.signal;
  };
}

// Pure JS btoa / atob Latin1-safe polyfill fallback
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
if (typeof globalThis.btoa !== 'function') {
  globalThis.btoa = (input = '') => {
    const str = String(input);
    let output = '';
    for (let block = 0, charCode, idx = 0, map = B64_CHARS;
      str.charAt(idx | 0) || ((map = '='), idx % 1);
      output += map.charAt(63 & (block >> (8 - (idx % 1) * 8)))) {
      charCode = str.charCodeAt((idx += 3 / 4));
      if (charCode > 0xff) {
        throw new Error("'btoa' failed: character out of Latin1 range");
      }
      block = (block << 8) | charCode;
    }
    return output;
  };
}

if (typeof globalThis.atob !== 'function') {
  globalThis.atob = (input = '') => {
    const str = String(input).replace(/=+$/, '');
    let output = '';
    for (let bc = 0, bs = 0, buffer, i = 0;
      (buffer = str.charAt(i++));
      ~buffer && ((bs = bc % 4 ? bs * 64 + buffer : buffer), bc++ % 4)
        ? (output += String.fromCharCode(255 & (bs >> ((-2 * bc) & 6))))
        : 0) {
      buffer = B64_CHARS.indexOf(buffer);
    }
    return output;
  };
}

// UTF-8 TextEncoder fallback (ensures PKCE SHA-256 works in all Hermes builds)
if (typeof globalThis.TextEncoder !== 'function') {
  globalThis.TextEncoder = class TextEncoder {
    encode(input = '') {
      const str = unescape(encodeURIComponent(String(input)));
      const out = new Uint8Array(str.length);
      for (let i = 0; i < str.length; i++) {
        out[i] = str.charCodeAt(i);
      }
      return out;
    }
  };
}

// WebCrypto polyfill (getRandomValues + subtle.digest SHA-256 + randomUUID)
// Required by @supabase/auth-js PKCE Sign Up & Password Recovery on React Native Hermes.
if (typeof globalThis.crypto === 'undefined') {
  globalThis.crypto = {};
}
if (typeof globalThis.crypto.getRandomValues !== 'function') {
  let rngState = ((Date.now() ^ 0x9e3779b9) >>> 0) || 0x6d2b79f5;
  globalThis.crypto.getRandomValues = (typedArray) => {
    if (!typedArray || !ArrayBuffer.isView(typedArray)) {
      throw new TypeError('Expected a TypedArray argument in crypto.getRandomValues');
    }
    const bytes = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
    const perfNow = typeof globalThis.performance?.now === 'function' ? Math.floor(globalThis.performance.now() * 1000) : Date.now();
    rngState = (rngState ^ perfNow ^ ((Math.random() * 0x100000000) >>> 0)) >>> 0;
    for (let i = 0; i < bytes.length; i++) {
      rngState ^= rngState << 13;
      rngState ^= rngState >>> 17;
      rngState ^= rngState << 5;
      const rnd = (rngState ^ ((Math.random() * 256) | 0)) & 0xff;
      bytes[i] = rnd;
    }
    return typedArray;
  };
}
if (typeof globalThis.crypto.subtle === 'undefined' || typeof globalThis.crypto.subtle.digest !== 'function') {
  const existingSubtle = typeof globalThis.crypto.subtle === 'object' && globalThis.crypto.subtle ? globalThis.crypto.subtle : {};
  globalThis.crypto.subtle = {
    ...existingSubtle,
    digest: async (algorithm, data) => {
      const algName = (typeof algorithm === 'string' ? algorithm : algorithm?.name || '').toUpperCase();
      if (algName !== 'SHA-256') {
        throw new Error(`Unsupported digest algorithm in polyfill: ${algName || 'unknown'}`);
      }
      const view = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
      const words = [];
      for (let i = 0; i < view.length; i++) {
        words[i >>> 2] |= view[i] << (24 - (i % 4) * 8);
      }
      const wordArray = CryptoJS.lib.WordArray.create(words, view.length);
      const hashWords = CryptoJS.SHA256(wordArray);
      const sigBytes = hashWords.sigBytes;
      const out = new Uint8Array(sigBytes);
      for (let i = 0; i < sigBytes; i++) {
        out[i] = (hashWords.words[i >>> 2] >>> (24 - (i % 4) * 8)) & 0xff;
      }
      return out.buffer;
    },
  };
}
if (typeof globalThis.crypto.randomUUID !== 'function') {
  globalThis.crypto.randomUUID = () => {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
}
