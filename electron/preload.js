const { contextBridge, ipcRenderer } = require('electron');

const eventListeners = new Map();

ipcRenderer.on('aniplay:event', (_evt, message) => {
  const name = message?.name;
  if (!name) return;
  const set = eventListeners.get(name);
  if (!set || set.size === 0) return;
  for (const cb of Array.from(set)) {
    try {
      cb(message.payload);
    } catch (_) {}
  }
});

contextBridge.exposeInMainWorld('__ANIPLAY_ELECTRON__', {
  isDesktop: true,
  platform: process.platform,

  httpRequest: (opts) => ipcRenderer.invoke('aniplay:httpRequest', opts),
  startScrape: (url, referer, sessionId) =>
    ipcRenderer.invoke('aniplay:startScrape', { url, referer, sessionId }),
  stopScrape: (sessionId) =>
    ipcRenderer.invoke('aniplay:stopScrape', { sessionId }),
  setWebViewVisibility: (visible) =>
    ipcRenderer.invoke('aniplay:setWebViewVisibility', { visible }),
  getCookiesForUrl: (url) =>
    ipcRenderer.invoke('aniplay:getCookiesForUrl', { url }),
  fetchViaWebView: (url, referer, domainUrl) =>
    ipcRenderer.invoke('aniplay:fetchViaWebView', { url, referer, domainUrl }),
  extractEmbedIds: (url, referer, domainUrl) =>
    ipcRenderer.invoke('aniplay:extractEmbedIds', { url, referer, domainUrl }),
  extractWatchLink: (url, episode, referer) =>
    ipcRenderer.invoke('aniplay:extractWatchLink', { url, episode, referer }),
  fetchHtml: (url, referer, timeoutMs) =>
    ipcRenderer.invoke('aniplay:fetchHtml', { url, referer, timeoutMs }),
  fetchSegmentBinary: (url, referer) =>
    ipcRenderer.invoke('aniplay:fetchSegmentBinary', { url, referer }),

  getNetworkState: () => ipcRenderer.invoke('aniplay:getNetworkState'),
  setOrientation: () => Promise.resolve(null),
  setImmersiveMode: (enabled) =>
    ipcRenderer.invoke('aniplay:setImmersiveMode', { enabled }),
  setPlayerWindowMode: (fullscreen) =>
    ipcRenderer.invoke('aniplay:setPlayerWindowMode', { fullscreen }),
  getBrightness: () => Promise.resolve(1),
  setBrightness: () => Promise.resolve(1),
  setBrightnessFast: () => {},
  getVolume: () => Promise.resolve(1),
  setVolume: () => Promise.resolve(1),
  setVolumeFast: () => {},
  triggerHapticFast: () => {},
  hapticFeedback: () => Promise.resolve(null),
  share: (title, text, url, dialogTitle) =>
    ipcRenderer.invoke('aniplay:share', { title, text, url, dialogTitle }),

  getDownloadsDir: () => ipcRenderer.invoke('aniplay:getDownloadsDir'),
  downloadEpisode: (taskId, url, referer, fileName, isHls, subtitleUrl, preferredHeight, audioTrack, subtitleReferer, extraSubtitlesJson) =>
    ipcRenderer.invoke('aniplay:downloadEpisode', {
      taskId,
      url,
      referer,
      fileName,
      isHls,
      subtitleUrl,
      preferredHeight,
      audioTrack,
      subtitleReferer,
      extraSubtitlesJson,
    }),
  cancelDownload: (taskId) => ipcRenderer.invoke('aniplay:cancelDownload', { taskId }),
  deleteLocalFile: (filePath) => ipcRenderer.invoke('aniplay:deleteLocalFile', { filePath }),
  fileExists: (filePath) => ipcRenderer.invoke('aniplay:fileExists', { filePath }),
  readTextFile: (filePath) => ipcRenderer.invoke('aniplay:readTextFile', { filePath }),
  writeTextFile: (fileName, content) =>
    ipcRenderer.invoke('aniplay:writeTextFile', { fileName, content }),
  pickAvatarImage: () => ipcRenderer.invoke('aniplay:pickAvatarImage'),

  decryptMegaPlay: (encStr) => ipcRenderer.invoke('aniplay:decryptMegaPlay', { encStr }),
  signMegaPlayToken: (m3u8Url) => ipcRenderer.invoke('aniplay:signMegaPlayToken', { m3u8Url }),
  warmUpPipeline: () => Promise.resolve(true),
  prepareTabTransition: () => {},
  prepareScreenTransition: () => {},
  endScreenTransition: () => {},
  configureThreadAffinity: () => Promise.resolve(true),
  pinPlaybackThreads: () => {},
  prewarmStreamUrl: (url, referer, origin, ua) =>
    ipcRenderer.invoke('aniplay:prewarmStreamUrl', { url, referer, origin, ua }),
  setStandbyStream: (primaryUrl, standbyUrl, referer) =>
    ipcRenderer.invoke('aniplay:setStandbyStream', { primaryUrl, standbyUrl, referer }),
  getPlayableStreamUrl: (url, referer, isLocal, preferredAudio) =>
    ipcRenderer.invoke('aniplay:getPlayableStreamUrl', { url, referer, isLocal, preferredAudio }),

  onEvent: (eventName, cb) => {
    if (!eventName || typeof cb !== 'function') return () => {};
    if (!eventListeners.has(eventName)) {
      eventListeners.set(eventName, new Set());
    }
    eventListeners.get(eventName).add(cb);
    return () => {
      eventListeners.get(eventName)?.delete(cb);
    };
  },
});
