import axios from 'axios';
import { NativeModules, DeviceEventEmitter } from 'react-native';
import { recordNetworkSample } from './networkSpeed.js';

const AniPlayNative = NativeModules.AniPlayNative || null;

export const Capacitor = {
  isNativePlatform: () => true,
  getPlatform: () => 'android',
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
    try {
      const resp = await axios({
        url,
        method: (method || 'GET').toLowerCase(),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36',
          ...headers,
        },
        params,
        data,
        timeout: Math.max(connectTimeout, readTimeout),
        responseType: responseType === 'blob' ? 'blob' : (responseType === 'arraybuffer' ? 'arraybuffer' : 'text'),
        validateStatus: () => true,
      });

      const elapsedMs = Date.now() - startedAt;
      const byteLen = typeof resp.data === 'string'
        ? resp.data.length
        : (resp.data?.byteLength || resp.data?.size || 0);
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

const pluginCache = new Map();

/**
 * Drop-in Capacitor registerPlugin shim backed by Android AniPlayNativeModule.
 */
export function registerPlugin(name) {
  if (pluginCache.has(name)) return pluginCache.get(name);

  if (name === 'EmbedScraper') {
    const plugin = {
      startScrape: (opts) => AniPlayNative?.startScrape
        ? AniPlayNative.startScrape(opts.url || '', opts.referer || 'https://megaplay.buzz/', opts.sessionId || 'default')
        : Promise.reject(new Error('AniPlayNative not linked')),
      stopScrape: (opts) => AniPlayNative?.stopScrape
        ? AniPlayNative.stopScrape(opts?.sessionId || 'default')
        : Promise.resolve(),
      setWebViewVisibility: (opts) => AniPlayNative?.setWebViewVisibility
        ? AniPlayNative.setWebViewVisibility(!!opts?.visible)
        : Promise.resolve(),
      getCookiesForUrl: (opts) => AniPlayNative?.getCookiesForUrl
        ? AniPlayNative.getCookiesForUrl(opts.url || '')
        : Promise.resolve({ cookies: '' }),
      fetchViaWebView: (opts) => AniPlayNative?.fetchViaWebView
        ? AniPlayNative.fetchViaWebView(opts.url || '', opts.referer || '', opts.domainUrl || '')
        : Promise.resolve({ body: '' }),
      extractEmbedIds: (opts) => AniPlayNative?.extractEmbedIds
        ? AniPlayNative.extractEmbedIds(opts.url || '', opts.referer || '', opts.domainUrl || '')
        : Promise.resolve({ body: '' }),
      extractWatchLink: (opts) => AniPlayNative?.extractWatchLink
        ? AniPlayNative.extractWatchLink(opts.url || '', Number(opts.episode || 1), opts.referer || '')
        : Promise.resolve({ body: '' }),
      fetchHtml: (opts) => AniPlayNative?.fetchHtml
        ? AniPlayNative.fetchHtml(opts.url || '', opts.referer || '', Number(opts.timeoutMs || 10000))
        : Promise.resolve({ html: '' }),
      fetchSegmentBinary: (opts) => AniPlayNative?.fetchSegmentBinary
        ? AniPlayNative.fetchSegmentBinary(opts.url || '', opts.referer || '')
        : Promise.reject(new Error('AniPlayNative not linked')),
      setOrientation: (opts) => AniPlayNative?.setOrientation
        ? AniPlayNative.setOrientation(opts?.orientation || 'portrait')
        : Promise.resolve(),
      setImmersiveMode: (opts) => AniPlayNative?.setImmersiveMode
        ? AniPlayNative.setImmersiveMode(opts?.enabled !== false)
        : Promise.resolve(),
      hapticFeedback: (opts) => AniPlayNative?.hapticFeedback
        ? AniPlayNative.hapticFeedback(opts?.type || 'medium')
        : Promise.resolve(),
      addListener: (eventName, cb) => {
        const sub = DeviceEventEmitter.addListener(eventName, cb);
        return Promise.resolve({ remove: () => sub.remove() });
      },
    };
    pluginCache.set(name, plugin);
    return plugin;
  }

  if (name === 'APKUpdater') {
    const normalizeEvt = (evt) => {
      if (!evt || typeof evt !== 'object') return {};
      return {
        ...evt,
        progress: Number(evt.progress ?? 0),
        receivedBytes: Number(evt.receivedBytes ?? 0),
        totalBytes: Number(evt.totalBytes ?? 0),
      };
    };
    const plugin = {
      share: (opts) => AniPlayNative?.share
        ? AniPlayNative.share(opts?.title || 'AniPlay', opts?.text || '', opts?.url || '', opts?.dialogTitle || 'Share via')
        : Promise.resolve(),
      getAppVersion: () => AniPlayNative?.getAppVersion
        ? AniPlayNative.getAppVersion()
        : Promise.resolve({ versionName: '5.0.0', versionCode: 500, packageName: 'com.aniplay.aniplay' }),
      checkInstallPermission: () => AniPlayNative?.checkInstallPermission
        ? AniPlayNative.checkInstallPermission()
        : Promise.resolve(true),
      requestInstallPermission: () => AniPlayNative?.requestInstallPermission
        ? AniPlayNative.requestInstallPermission()
        : Promise.resolve(false),
      installCachedUpdate: () => AniPlayNative?.installCachedUpdate
        ? AniPlayNative.installCachedUpdate()
        : Promise.resolve(false),
      openExternalUrl: (opts) => AniPlayNative?.openExternalUrl
        ? AniPlayNative.openExternalUrl(opts?.url || '')
        : Promise.resolve(false),
      downloadAndInstall: (opts) => AniPlayNative?.downloadAndInstallUpdate
        ? AniPlayNative.downloadAndInstallUpdate(opts?.url || '')
        : Promise.reject(new Error('Native updater unavailable')),
      addListener: (eventName, cb) => {
        const nativeName =
          eventName === 'downloadProgress' ? 'apkUpdateProgress' :
          eventName === 'downloadComplete' ? 'apkUpdateComplete' :
          eventName === 'downloadError' ? 'apkUpdateError' :
          eventName;
        const sub = DeviceEventEmitter.addListener(nativeName, (data) => cb?.(normalizeEvt(data)));
        return Promise.resolve({ remove: () => sub.remove() });
      },
    };
    pluginCache.set(name, plugin);
    return plugin;
  }

  return null;
}

export function getAniPlayNative() {
  return AniPlayNative;
}

export async function readLegacyCapacitorStorage() {
  if (!AniPlayNative?.readLegacyCapacitorStorage) {
    return { found: false, preferences: {}, localStorage: {} };
  }
  try {
    const res = await AniPlayNative.readLegacyCapacitorStorage();
    return {
      found: Boolean(res?.found),
      preferences: res?.preferences && typeof res.preferences === 'object' ? res.preferences : {},
      localStorage: res?.localStorage && typeof res.localStorage === 'object' ? res.localStorage : {},
    };
  } catch (_) {
    return { found: false, preferences: {}, localStorage: {} };
  }
}
