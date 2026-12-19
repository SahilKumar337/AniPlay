import axios from 'axios';
import { DeviceEventEmitter } from 'react-native';
import { recordNetworkSample } from './networkSpeed.js';

function getDesktopBridge() {
  if (typeof window !== 'undefined' && window.__ANIPLAY_ELECTRON__) {
    return window.__ANIPLAY_ELECTRON__;
  }
  return null;
}

function base64ToArrayBuffer(b64) {
  const bin = globalThis.atob(b64 || '');
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

export const Capacitor = {
  isNativePlatform: () => Boolean(getDesktopBridge()),
  getPlatform: () => (getDesktopBridge() ? 'windows' : 'web'),
};

export const CapacitorHttp = {
  async request({
    url,
    method = 'GET',
    headers = {},
    params = {},
    data,
    responseType = 'text',
    connectTimeout = 12000,
    readTimeout = 12000,
  }) {
    const startedAt = Date.now();
    const bridge = getDesktopBridge();
    if (bridge?.httpRequest) {
      const resp = await bridge.httpRequest({
        url,
        method,
        headers,
        params,
        data,
        responseType: responseType === 'arraybuffer' ? 'arraybuffer' : 'text',
        connectTimeout,
        readTimeout,
      });
      const elapsedMs = Date.now() - startedAt;
      let outData = resp.data;
      let byteLen = typeof outData === 'string' ? outData.length : 0;
      if (responseType === 'arraybuffer' && typeof outData === 'string') {
        outData = base64ToArrayBuffer(outData);
        byteLen = outData.byteLength || 0;
      } else if (responseType === 'blob' && typeof outData === 'string') {
        outData = new Blob([outData]);
        byteLen = outData.size || 0;
      }
      if (byteLen >= 8192 && elapsedMs >= 20) {
        recordNetworkSample(byteLen, elapsedMs);
      }
      return {
        status: resp.status,
        data: outData,
        headers: resp.headers || {},
        url: resp.url || url,
      };
    }

    try {
      const resp = await axios({
        url,
        method: (method || 'GET').toLowerCase(),
        headers,
        params,
        data,
        timeout: Math.max(connectTimeout, readTimeout),
        responseType:
          responseType === 'blob' ? 'blob' : responseType === 'arraybuffer' ? 'arraybuffer' : 'text',
        validateStatus: () => true,
      });
      const elapsedMs = Date.now() - startedAt;
      const byteLen =
        typeof resp.data === 'string'
          ? resp.data.length
          : resp.data?.byteLength || resp.data?.size || 0;
      if (byteLen >= 8192 && elapsedMs >= 20) {
        recordNetworkSample(byteLen, elapsedMs);
      }
      return {
        status: resp.status,
        data: resp.data,
        headers: resp.headers,
        url: resp.request?.responseURL || url,
      };
    } catch (err) {
      if (err.response) {
        return {
          status: err.response.status,
          data: err.response.data,
          headers: err.response.headers,
          url,
        };
      }
      throw err;
    }
  },

  async get(options) {
    return this.request({ ...options, method: 'GET' });
  },

  async post(options) {
    return this.request({ ...options, method: 'POST' });
  },
};

let eventsForwardingAttached = false;
function ensureDesktopEventForwarding() {
  if (eventsForwardingAttached) return;
  const bridge = getDesktopBridge();
  if (!bridge?.onEvent) return;
  eventsForwardingAttached = true;
  bridge.onEvent('streamCaptured', (payload) => {
    DeviceEventEmitter.emit('streamCaptured', payload);
  });
  bridge.onEvent('downloadProgress', (payload) => {
    DeviceEventEmitter.emit('downloadProgress', payload);
  });
  bridge.onEvent('AniPlayNetworkChanged', (payload) => {
    DeviceEventEmitter.emit('AniPlayNetworkChanged', payload);
  });
}

let cachedNativeShim = null;
export function getAniPlayNative() {
  const bridge = getDesktopBridge();
  if (!bridge) return null;
  ensureDesktopEventForwarding();
  if (!cachedNativeShim) {
    cachedNativeShim = bridge;
  }
  return cachedNativeShim;
}

const pluginCache = new Map();

export function registerPlugin(name) {
  if (pluginCache.has(name)) return pluginCache.get(name);
  ensureDesktopEventForwarding();

  if (name === 'EmbedScraper') {
    const plugin = {
      startScrape: (opts) => {
        const Native = getAniPlayNative();
        return Native?.startScrape
          ? Native.startScrape(opts.url || '', opts.referer || 'https://megaplay.buzz/', opts.sessionId || 'default')
          : Promise.reject(new Error('Desktop scraper unavailable'));
      },
      stopScrape: (opts) => getAniPlayNative()?.stopScrape?.(opts?.sessionId || 'default') || Promise.resolve(),
      setWebViewVisibility: (opts) => getAniPlayNative()?.setWebViewVisibility?.(!!opts?.visible) || Promise.resolve(),
      getCookiesForUrl: (opts) =>
        getAniPlayNative()?.getCookiesForUrl?.(opts.url || '') || Promise.resolve({ cookies: '' }),
      fetchViaWebView: (opts) =>
        getAniPlayNative()?.fetchViaWebView?.(opts.url || '', opts.referer || '', opts.domainUrl || '') ||
        Promise.resolve({ body: '' }),
      extractEmbedIds: (opts) =>
        getAniPlayNative()?.extractEmbedIds?.(opts.url || '', opts.referer || '', opts.domainUrl || '') ||
        Promise.resolve({ body: '' }),
      extractWatchLink: (opts) =>
        getAniPlayNative()?.extractWatchLink?.(opts.url || '', Number(opts.episode || 1), opts.referer || '') ||
        Promise.resolve({ body: '' }),
      fetchHtml: (opts) =>
        getAniPlayNative()?.fetchHtml?.(opts.url || '', opts.referer || '', Number(opts.timeoutMs || 10000)) ||
        Promise.resolve({ html: '' }),
      fetchSegmentBinary: (opts) => {
        const Native = getAniPlayNative();
        return Native?.fetchSegmentBinary
          ? Native.fetchSegmentBinary(opts.url || '', opts.referer || '')
          : Promise.reject(new Error('Desktop fetch unavailable'));
      },
      setOrientation: () => Promise.resolve(),
      setImmersiveMode: (opts) =>
        getAniPlayNative()?.setImmersiveMode?.(opts?.enabled !== false) || Promise.resolve(),
      hapticFeedback: () => Promise.resolve(),
      addListener: (eventName, cb) => {
        const sub = DeviceEventEmitter.addListener(eventName, cb);
        return Promise.resolve({ remove: () => sub.remove() });
      },
    };
    pluginCache.set(name, plugin);
    return plugin;
  }

  if (name === 'APKUpdater') {
    const plugin = {
      share: (opts) =>
        getAniPlayNative()?.share?.(
          opts?.title || 'AniPlay',
          opts?.text || '',
          opts?.url || '',
          opts?.dialogTitle || 'Share via'
        ) || Promise.resolve(),
      getAppVersion: () => Promise.resolve({ versionName: '5.0.0', versionCode: 500, packageName: 'com.aniplay.desktop' }),
      checkInstallPermission: () => Promise.resolve(true),
      requestInstallPermission: () => Promise.resolve(false),
      installCachedUpdate: () => Promise.resolve(false),
      openExternalUrl: (opts) => {
        if (opts?.url && typeof window !== 'undefined' && typeof window.open === 'function') {
          window.open(opts.url, '_blank');
        }
        return Promise.resolve(true);
      },
      downloadAndInstall: (opts) => {
        if (opts?.url && typeof window !== 'undefined' && typeof window.open === 'function') {
          window.open(opts.url, '_blank');
        }
        return Promise.resolve({ status: 'external' });
      },
      addListener: () => Promise.resolve({ remove: () => {} }),
    };
    pluginCache.set(name, plugin);
    return plugin;
  }

  return null;
}

export async function readLegacyCapacitorStorage() {
  return { found: false, preferences: {}, localStorage: {} };
}
