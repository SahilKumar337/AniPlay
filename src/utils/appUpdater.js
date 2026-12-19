import { AppState, Linking, Platform } from 'react-native';
import { registerPlugin } from './nativeHttp.js';
import { setDynamicDomains, setDynamicMappings } from '../api/scrapers.js';

const APP_JSON_VERSION = require('../../app.json')?.expo?.version || '5.0.0';
const APP_JSON_VERSION_CODE = require('../../app.json')?.expo?.android?.versionCode || 500;

const GITHUB_OWNER = 'SahilKumar337';
const GITHUB_REPO = 'AniPlay';

const STABLE_UPDATE_URLS = [
  `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/refs/heads/main/update.json`,
  `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/main/update.json`,
];

const TEST_UPDATE_URLS = [
  `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/refs/heads/main/update-test.json`,
  `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/main/update-test.json`,
];

const GITHUB_LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const LATEST_RELEASE_PAGE_BASE = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;

const APKUpdater = registerPlugin('APKUpdater');

const updaterState = {
  checking: false,
  checkedOnce: false,
  currentVersion: APP_JSON_VERSION,
  currentVersionCode: APP_JSON_VERSION_CODE,
  updateInfo: null,
  maintenanceMessage: null,
  progress: null, // { progress, receivedBytes, totalBytes, status: 'downloading'|'installing'|'needs_permission'|'error', error? }
};

const listeners = new Set();
let activeListenersCleanup = null;
let appStateSubscription = null;
let foregroundSyncSubscription = null;
let inFlightCheck = null;
let activePlaybackSessions = 0;
let pendingDeferredUpdateInfo = null;
let deferredRevealTimer = null;
let lastUpdateCheckAt = 0;

function promoteDeferredUpdateNow() {
  if (deferredRevealTimer) {
    clearTimeout(deferredRevealTimer);
    deferredRevealTimer = null;
  }
  if (!pendingDeferredUpdateInfo || activePlaybackSessions > 0) return;
  if (!updaterState.updateInfo) {
    updaterState.updateInfo = pendingDeferredUpdateInfo;
  }
  pendingDeferredUpdateInfo = null;
  notify();
}

export function enterUpdaterPlaybackSession() {
  activePlaybackSessions += 1;
  if (deferredRevealTimer) {
    clearTimeout(deferredRevealTimer);
    deferredRevealTimer = null;
  }
  let exited = false;
  return () => {
    if (exited) return;
    exited = true;
    activePlaybackSessions = Math.max(0, activePlaybackSessions - 1);
    if (activePlaybackSessions === 0 && pendingDeferredUpdateInfo) {
      deferredRevealTimer = setTimeout(() => {
        deferredRevealTimer = null;
        promoteDeferredUpdateNow();
      }, 260);
    }
  };
}

export function attachForegroundUpdateCheck() {
  if (foregroundSyncSubscription) return;
  try {
    foregroundSyncSubscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') return;
      if (activePlaybackSessions === 0 && pendingDeferredUpdateInfo) {
        promoteDeferredUpdateNow();
        return;
      }
      if (activePlaybackSessions === 0 && !updaterState.updateInfo) {
        const now = Date.now();
        if (now - lastUpdateCheckAt >= 5 * 60 * 1000) {
          checkForUpdates().catch(() => {});
        }
      }
    });
  } catch (_) {}
}

function notify() {
  const snapshot = getUpdaterState();
  listeners.forEach((fn) => {
    try { fn(snapshot); } catch (_) {}
  });
}

export function getUpdaterState() {
  return {
    checking: updaterState.checking,
    checkedOnce: updaterState.checkedOnce,
    currentVersion: updaterState.currentVersion,
    currentVersionCode: updaterState.currentVersionCode,
    updateInfo: updaterState.updateInfo,
    maintenanceMessage: updaterState.maintenanceMessage,
    progress: updaterState.progress,
  };
}

export function subscribeUpdater(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  try { listener(getUpdaterState()); } catch (_) {}
  return () => listeners.delete(listener);
}

export function compareSemver(latest, current) {
  const clean = (v) => String(v || '')
    .trim()
    .replace(/^v/i, '')
    .split('-')[0]
    .split('.')
    .map((x) => parseInt(x, 10) || 0);
  const a = clean(latest);
  const b = clean(current);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const va = a[i] || 0;
    const vb = b[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function isUpdateAvailable(remoteData, currentVer, currentCode) {
  if (!remoteData || !remoteData.latestVersion) return false;
  const cmp = compareSemver(remoteData.latestVersion, currentVer);
  if (cmp > 0) return true;
  if (cmp < 0) return false;
  const remoteCode = Number(remoteData.versionCode || 0);
  const localCode = Number(currentCode || 0);
  return remoteCode > 0 && localCode > 0 && remoteCode > localCode;
}

async function fetchJsonWithTimeout(url, timeoutMs = 8000, extraHeaders = {}) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Cache-Control': 'no-cache',
        ...extraHeaders,
      },
      signal: ctrl.signal,
    });
    if (!resp.ok) return null;
    return await resp.json();
  } catch (_) {
    return null;
  } finally {
    clearTimeout(tid);
  }
}

async function fetchLatestReleaseFallback() {
  const rel = await fetchJsonWithTimeout(GITHUB_LATEST_RELEASE_API, 8000, {
    'User-Agent': 'AniPlay-Android-Updater',
  });
  if (!rel || !rel.tag_name) return null;
  const latestVersion = String(rel.tag_name).replace(/^v/i, '').trim();
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const apkAsset =
    assets.find((a) => String(a?.name || '').toLowerCase() === 'aniplay.apk') ||
    assets.find((a) => String(a?.name || '').toLowerCase().endsWith('.apk'));

  const bodyLines = String(rel.body || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s\-*•]+/, '').trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'))
    .slice(0, 8);

  return {
    latestVersion,
    versionCode: 0,
    apkUrl: rel.html_url || `${LATEST_RELEASE_PAGE_BASE}/tag/${rel.tag_name}`,
    directApkUrl: apkAsset?.browser_download_url || '',
    releasePageUrl: rel.html_url || `${LATEST_RELEASE_PAGE_BASE}/tag/${rel.tag_name}`,
    forceUpdate: false,
    changelog: rel.name || `AniPlay v${latestVersion}`,
    changelogItems: bodyLines,
  };
}

export async function getInstalledVersionInfo() {
  try {
    if (APKUpdater?.getAppVersion) {
      const info = await APKUpdater.getAppVersion();
      if (info?.versionName) {
        return {
          versionName: String(info.versionName),
          versionCode: Number(info.versionCode || APP_JSON_VERSION_CODE),
          packageName: String(info.packageName || 'com.aniplay.aniplay'),
        };
      }
    }
  } catch (_) {}
  return {
    versionName: APP_JSON_VERSION,
    versionCode: APP_JSON_VERSION_CODE,
    packageName: Platform.OS === 'web' ? 'com.aniplay.desktop' : 'com.aniplay.aniplay',
  };
}

export async function checkForUpdates({ manual = false } = {}) {
  if (inFlightCheck) return inFlightCheck;

  inFlightCheck = (async () => {
    updaterState.checking = true;
    notify();

    try {
      const verInfo = await getInstalledVersionInfo();
      updaterState.currentVersion = verInfo.versionName;
      updaterState.currentVersionCode = verInfo.versionCode;

      let isTestBuild = false;
      try {
        if (typeof localStorage !== 'undefined' && localStorage.getItem('anilab_test_updates') === 'true') {
          isTestBuild = true;
        }
      } catch (_) {}
      if (verInfo.packageName && verInfo.packageName.endsWith('.beta')) {
        isTestBuild = true;
      }

      const urls = isTestBuild ? TEST_UPDATE_URLS : STABLE_UPDATE_URLS;
      let data = null;
      const cacheBust = Date.now();
      for (const baseUrl of urls) {
        data = await fetchJsonWithTimeout(`${baseUrl}?t=${cacheBust}`, 8000);
        if (data && typeof data === 'object') break;
      }

      if (!data) {
        data = await fetchLatestReleaseFallback();
      }

      if (!data) {
        updaterState.checkedOnce = true;
        return { status: 'error', hasUpdate: false, currentVersion: verInfo.versionName };
      }

      // 1. Apply remote scraper domains & slug mappings (ignore stale pre-5.0.0 domain overrides)
      const remoteCode = Number(data.versionCode || 0);
      const localCode = Number(verInfo.versionCode || 0);
      if (data.domains && typeof data.domains === 'object' && (!remoteCode || remoteCode >= localCode)) {
        const nextDomains = { ...data.domains };
        if (nextDomains.neko && String(nextDomains.neko).includes('anineko.to')) {
          nextDomains.neko = 'https://anineko.es';
        }
        setDynamicDomains(nextDomains);
      }
      if (data.mappings && typeof data.mappings === 'object') {
        setDynamicMappings(data.mappings);
      }

      // 2. Cache release link for Share / Profile footer
      const shareApkUrl = data.apkUrl || data.releasePageUrl || data.directApkUrl;
      if (shareApkUrl && typeof localStorage !== 'undefined') {
        try { localStorage.setItem('aniplay_latest_release_url', String(shareApkUrl)); } catch (_) {}
      }

      // 3. Remote maintenance lock message (only if non-empty)
      updaterState.maintenanceMessage = data.maintenanceMessage ? String(data.maintenanceMessage) : null;

      // 4. Compare version & surface update modal (never prompt user-APK install onto Admin edition)
      lastUpdateCheckAt = Date.now();
      const isAdminPackage = String(verInfo.packageName || '').toLowerCase() === 'com.aniplay.admin';
      const hasUpdate = isAdminPackage ? false : isUpdateAvailable(data, verInfo.versionName, verInfo.versionCode);
      if (hasUpdate) {
        if (!manual && activePlaybackSessions > 0 && !updaterState.updateInfo) {
          pendingDeferredUpdateInfo = data;
        } else {
          pendingDeferredUpdateInfo = null;
          updaterState.updateInfo = data;
        }
      } else {
        pendingDeferredUpdateInfo = null;
        if (manual) {
          updaterState.updateInfo = null;
        }
      }

      updaterState.checkedOnce = true;
      return {
        status: hasUpdate ? 'available' : 'up_to_date',
        hasUpdate,
        updateInfo: hasUpdate ? (updaterState.updateInfo || pendingDeferredUpdateInfo || data) : null,
        deferred: Boolean(hasUpdate && !updaterState.updateInfo && pendingDeferredUpdateInfo),
        currentVersion: verInfo.versionName,
        latestVersion: data.latestVersion || verInfo.versionName,
      };
    } catch (_) {
      return { status: 'error', hasUpdate: false, currentVersion: updaterState.currentVersion };
    } finally {
      updaterState.checking = false;
      notify();
      inFlightCheck = null;
    }
  })();

  return inFlightCheck;
}

export function dismissUpdatePrompt() {
  if (updaterState.updateInfo?.forceUpdate) return;
  updaterState.updateInfo = null;
  updaterState.progress = null;
  notify();
}

export async function openUpdateReleasePage() {
  const info = updaterState.updateInfo;
  const fallbackTag = info?.latestVersion ? `/tag/v${String(info.latestVersion).replace(/^v/i, '')}` : '/latest';
  const target = info?.releasePageUrl || `${LATEST_RELEASE_PAGE_BASE}${fallbackTag}`;
  try {
    if (Platform.OS === 'android' && APKUpdater?.openExternalUrl) {
      await APKUpdater.openExternalUrl({ url: target });
      return;
    }
  } catch (_) {}
  try {
    await Linking.openURL(target);
  } catch (_) {}
}

function attachAppStateResumeInstaller() {
  if (appStateSubscription || Platform.OS !== 'android') return;
  appStateSubscription = AppState.addEventListener('change', async (nextState) => {
    if (nextState !== 'active') return;
    if (updaterState.progress?.status !== 'needs_permission') return;
    try {
      const granted = await APKUpdater?.checkInstallPermission?.();
      if (granted) {
        const started = await APKUpdater?.installCachedUpdate?.();
        if (started) {
          updaterState.progress = {
            ...(updaterState.progress || {}),
            progress: 100,
            status: 'installing',
          };
          notify();
        }
      }
    } catch (_) {}
  });
}

export async function retryInstallPermissionOrCachedApk() {
  if (Platform.OS !== 'android' || !APKUpdater) return;
  try {
    const granted = await APKUpdater.checkInstallPermission?.();
    if (!granted) {
      attachAppStateResumeInstaller();
      await APKUpdater.requestInstallPermission?.();
      return;
    }
    const launched = await APKUpdater.installCachedUpdate?.();
    if (launched) {
      updaterState.progress = {
        progress: 100,
        receivedBytes: updaterState.progress?.receivedBytes || 0,
        totalBytes: updaterState.progress?.totalBytes || 0,
        status: 'installing',
      };
      notify();
      return;
    }
  } catch (_) {}
  await startInAppUpdate();
}

export async function startInAppUpdate() {
  const info = updaterState.updateInfo;
  if (!info) return;
  const candidateApkUrl = String(info.apkUrl || '').trim();
  const downloadUrl =
    info.directApkUrl || (/\.apk(\?|$|#)/i.test(candidateApkUrl) ? candidateApkUrl : '');
  if (!downloadUrl) {
    await openUpdateReleasePage();
    return;
  }

  if (Platform.OS !== 'android' || !APKUpdater?.downloadAndInstall) {
    await openUpdateReleasePage();
    return;
  }

  if (activeListenersCleanup) {
    activeListenersCleanup();
    activeListenersCleanup = null;
  }

  updaterState.progress = {
    progress: 0,
    receivedBytes: 0,
    totalBytes: 0,
    status: 'downloading',
  };
  notify();

  let subProg = null;
  let subComp = null;
  let subErr = null;
  const cleanupSubs = () => {
    try { subProg?.remove?.(); } catch (_) {}
    try { subComp?.remove?.(); } catch (_) {}
    try { subErr?.remove?.(); } catch (_) {}
    activeListenersCleanup = null;
  };
  activeListenersCleanup = cleanupSubs;

  try {
    subProg = await APKUpdater.addListener('downloadProgress', (data) => {
      updaterState.progress = {
        progress: Number(data?.progress || 0),
        receivedBytes: Number(data?.receivedBytes || 0),
        totalBytes: Number(data?.totalBytes || 0),
        status: 'downloading',
      };
      notify();
    });

    subComp = await APKUpdater.addListener('downloadComplete', (data) => {
      const needsPerm = Boolean(data?.needsInstallPermission);
      if (needsPerm) {
        attachAppStateResumeInstaller();
      }
      updaterState.progress = {
        progress: 100,
        receivedBytes: Number(data?.fileLength || updaterState.progress?.receivedBytes || 0),
        totalBytes: Number(data?.fileLength || updaterState.progress?.totalBytes || 0),
        status: needsPerm ? 'needs_permission' : 'installing',
      };
      notify();
      cleanupSubs();
    });

    subErr = await APKUpdater.addListener('downloadError', (err) => {
      updaterState.progress = {
        progress: 0,
        receivedBytes: 0,
        totalBytes: 0,
        status: 'error',
        error: String(err?.error || 'Download failed'),
      };
      notify();
      cleanupSubs();
    });

    await APKUpdater.downloadAndInstall({ url: downloadUrl });
  } catch (err) {
    cleanupSubs();
    updaterState.progress = {
      progress: 0,
      receivedBytes: 0,
      totalBytes: 0,
      status: 'error',
      error: err?.message || 'In-app update failed',
    };
    notify();
  }
}
