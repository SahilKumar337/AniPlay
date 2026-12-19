const { app, BrowserWindow, ipcMain, protocol, session, dialog, clipboard, net } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const {
  normalizeHlsManifest,
  parseMediaSegmentsWithDurations,
  arePlaylistsSegmentAligned,
  canonicalizeSegmentUrl,
} = require('./hlsManifestNormalizer');

const UA_MOBILE =
  'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';

const AD_DOMAINS = [
  'doubleclick.net', 'googlesyndication.com', 'google-analytics.com',
  'adservice.', 'popads.', 'popcash.', 'propellerads.', 'acscdn.com',
  'onclickalgo.', 'trafficjunky.', 'exoclick.', 'histats.com',
  'mc.yandex.ru', 'yandex.ru/metrika', 'cloudflareinsights.com',
  'whos.amung.us', 'mgid.com', 'outbrain.com', 'taboola.com',
  'realsrv.com', 'tsyndicate.com', 'adskeeper.com', 'juicyads.com',
  'bet365.', '1xbet.', 'stake.com', 'disable-devtool',
];

const NON_STREAM_EXTENSIONS = [
  '.ts', '.m4s', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg',
  '.css', '.woff', '.woff2', '.ttf', '.ico', '.json', '.txt', '.xml',
];

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.ts': 'video/mp2t',
  '.m3u8': 'application/vnd.apple.mpegurl; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
};

const BOOSTER_JS = `
(function() {
  try {
    if (window.__aniPlayBoosted) return;
    window.__aniPlayBoosted = true;
    window.open = function() { return null; };

    function reportStream(url) {
      if (typeof url === 'string' && (url.indexOf('.m3u8') !== -1 || url.indexOf('.mp4') !== -1)) {
        if (url.indexOf('.ts') === -1) {
          console.log('__ANIPLAY_BRIDGE__:' + JSON.stringify({ type: 'stream', url: url }));
        }
      }
    }
    function reportSub(file, label, isDef) {
      if (typeof file === 'string' && (file.indexOf('.vtt') !== -1 || file.indexOf('.srt') !== -1)) {
        console.log('__ANIPLAY_BRIDGE__:' + JSON.stringify({ type: 'sub', file: file, label: label || 'English', isDefault: !!isDef }));
      }
    }

    var origFetch = window.fetch;
    if (origFetch) {
      window.fetch = function(input) {
        try {
          var u = typeof input === 'string' ? input : (input && input.url);
          reportStream(u);
          if (typeof u === 'string' && (u.indexOf('.vtt') !== -1 || u.indexOf('.srt') !== -1)) {
            reportSub(u, 'English', false);
          }
        } catch(e) {}
        return origFetch.apply(this, arguments);
      };
    }

    var origOpen = XMLHttpRequest && XMLHttpRequest.prototype && XMLHttpRequest.prototype.open;
    if (origOpen) {
      XMLHttpRequest.prototype.open = function(m, url) {
        try {
          reportStream(url);
          if (typeof url === 'string' && (url.indexOf('.vtt') !== -1 || url.indexOf('.srt') !== -1)) {
            reportSub(url, 'English', false);
          }
        } catch(e) {}
        return origOpen.apply(this, arguments);
      };
    }

    function scanDom() {
      try {
        var vids = document.querySelectorAll('video, source');
        for (var i = 0; i < vids.length; i++) {
          var s = vids[i].currentSrc || vids[i].src || (vids[i].getAttribute && vids[i].getAttribute('src'));
          if (s) reportStream(s);
        }
        var trks = document.querySelectorAll('track');
        for (var j = 0; j < trks.length; j++) {
          var tSrc = trks[j].src || (trks[j].getAttribute && trks[j].getAttribute('src'));
          if (tSrc) reportSub(tSrc, trks[j].label || trks[j].srclang || 'English', !!trks[j].default);
        }
        var btns = document.querySelectorAll('.jw-icon-playback, .plyr__control--overlaid, .vjs-big-play-button, button[aria-label*="Play" i], .play-btn, #play-btn, #btn-play');
        btns.forEach(function(b) { try { if (b && b.click) b.click(); } catch(e) {} });
      } catch(e) {}
    }
    scanDom();
    var count = 0;
    var iv = setInterval(function() {
      count++;
      scanDom();
      if (count > 12) clearInterval(iv);
    }, 550);
  } catch(e) {}
})();
`;

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'aniplay',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

let mainWindow = null;
let mediaServer = null;
let mediaPort = 0;
const activeSessions = new Map();
const cancelledDownloads = new Set();
const scraperWebContentsReferer = new Map();
const streamRefererCache = new Map();
const standbyStreamMap = new Map();
const alignedStandbySegmentMap = new Map();
const desktopSegmentCache = new Map();
let desktopSegmentCacheBytes = 0;
const DESKTOP_CACHE_MAX_ENTRIES = 48;
const DESKTOP_CACHE_MAX_BYTES = 96 * 1024 * 1024;
const DESKTOP_CACHE_MAX_SINGLE_BYTES = 12 * 1024 * 1024;

function getCachedDesktopSegment(key) {
  if (!key || !desktopSegmentCache.has(key)) return null;
  const entry = desktopSegmentCache.get(key);
  desktopSegmentCache.delete(key);
  desktopSegmentCache.set(key, entry);
  return entry;
}

function putCachedDesktopSegment(key, buf, contentType) {
  if (!key || !buf || buf.length === 0 || buf.length > DESKTOP_CACHE_MAX_SINGLE_BYTES) return;
  const prev = desktopSegmentCache.get(key);
  if (prev) {
    desktopSegmentCacheBytes -= prev.buf.length;
    desktopSegmentCache.delete(key);
  }
  while (
    desktopSegmentCache.size >= DESKTOP_CACHE_MAX_ENTRIES ||
    (desktopSegmentCacheBytes + buf.length > DESKTOP_CACHE_MAX_BYTES && desktopSegmentCache.size > 0)
  ) {
    const oldestKey = desktopSegmentCache.keys().next().value;
    const oldest = desktopSegmentCache.get(oldestKey);
    desktopSegmentCache.delete(oldestKey);
    if (oldest) desktopSegmentCacheBytes -= oldest.buf.length;
  }
  desktopSegmentCache.set(key, { buf, contentType: contentType || 'video/mp2t' });
  desktopSegmentCacheBytes += buf.length;
}
let scraperRequestHookInstalled = false;

function getDownloadsDirPath() {
  const dir = path.join(app.getPath('downloads'), 'AniPlay');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sendAppEvent(name, payload) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('aniplay:event', { name, payload });
    }
  } catch (_) {}
}

function isAdUrl(url) {
  const low = String(url || '').toLowerCase();
  return AD_DOMAINS.some((d) => low.includes(d));
}

function isCandidateStreamUrl(url) {
  const low = String(url || '').toLowerCase();
  if (!low.startsWith('http')) return false;
  if (isAdUrl(low)) return false;
  if (low.includes('.vtt') || low.includes('.srt')) return false;
  const pathNoQuery = low.split('?')[0].split('#')[0];
  if (NON_STREAM_EXTENSIONS.some((ext) => pathNoQuery.endsWith(ext))) return false;
  return (
    low.includes('.m3u8') ||
    low.includes('.mp4') ||
    pathNoQuery.endsWith('.m3u') ||
    low.includes('/master.txt')
  );
}

function isSubtitleUrl(url) {
  const low = String(url || '').toLowerCase();
  if (!low.startsWith('http') || isAdUrl(low)) return false;
  const pathNoQuery = low.split('?')[0];
  return (
    pathNoQuery.endsWith('.vtt') ||
    pathNoQuery.endsWith('.srt') ||
    (low.includes('/subtitles/') && (low.includes('.vtt') || low.includes('.srt')))
  );
}

function guessSubLabel(url, fallback) {
  const low = String(url || '').toLowerCase();
  if (low.includes('eng') || low.includes('english')) return 'English';
  if (low.includes('spa') || low.includes('spanish')) return 'Spanish';
  if (low.includes('por') || low.includes('portuguese')) return 'Portuguese';
  if (low.includes('fre') || low.includes('fra')) return 'French';
  if (low.includes('ara') || low.includes('arabic')) return 'Arabic';
  if (low.includes('ind')) return 'Indonesian';
  return fallback;
}

function installScraperSessionHooks() {
  if (scraperRequestHookInstalled) return;
  scraperRequestHookInstalled = true;
  const ses = session.fromPartition('persist:scraper');

  ses.webRequest.onBeforeRequest((details, callback) => {
    const reqUrl = details.url || '';
    if (isAdUrl(reqUrl)) {
      callback({ cancel: true });
      return;
    }
    const sid = details.webContentsId ? scraperWebContentsReferer.get(details.webContentsId)?.sessionId : null;
    const active = sid ? activeSessions.get(sid) : null;
    if (active && !active.destroyed) {
      if (isSubtitleUrl(reqUrl)) {
        if (!active.subtitleUrlsSeen.has(reqUrl)) {
          active.subtitleUrlsSeen.add(reqUrl);
          active.capturedSubtitles.push({
            file: reqUrl,
            label: guessSubLabel(reqUrl, `Track ${active.capturedSubtitles.length + 1}`),
            isDefault: active.capturedSubtitles.length === 0,
          });
        }
      } else if (isCandidateStreamUrl(reqUrl)) {
        scheduleEmitStream(active, reqUrl);
      }
    }
    callback({ cancel: false });
  });

  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const meta = details.webContentsId ? scraperWebContentsReferer.get(details.webContentsId) : null;
    const headers = { ...details.requestHeaders };
    headers['User-Agent'] = UA_MOBILE;
    if (meta?.referer && !headers.Referer && !headers.referer) {
      headers.Referer = meta.referer;
      try {
        headers.Origin = new URL(meta.referer).origin;
      } catch (_) {}
    }
    callback({ requestHeaders: headers });
  });
}

function scheduleEmitStream(sess, streamUrl) {
  if (!sess || sess.destroyed) return;
  const isMaster = /master|index/i.test(streamUrl);
  const alreadyHadMaster = Array.from(sess.capturedStreams).some((u) => /master|index/i.test(u));
  if (alreadyHadMaster && !isMaster && sess.emitted) return;
  sess.capturedStreams.add(streamUrl);

  if (sess.pendingEmitTimer) clearTimeout(sess.pendingEmitTimer);
  sess.pendingEmitTimer = setTimeout(() => {
    sess.pendingEmitTimer = null;
    if (sess.destroyed) return;
    const list = Array.from(sess.capturedStreams);
    const chosen = list.find((u) => /master/i.test(u)) || list[list.length - 1];
    if (!chosen) return;
    sess.emitted = true;
    sendAppEvent('streamCaptured', {
      url: chosen,
      sessionId: sess.sessionId,
      referer: sess.referer,
      subtitles: sess.capturedSubtitles.map((s, idx) => ({
        file: s.file,
        label: s.label,
        default: Boolean(s.isDefault || idx === 0),
      })),
    });
  }, sess.emitted ? 0 : 280);
}

function destroySessionInternal(sessionId) {
  const sid = sessionId || 'default';
  const sess = activeSessions.get(sid);
  if (!sess) return;
  activeSessions.delete(sid);
  sess.destroyed = true;
  if (sess.pendingEmitTimer) clearTimeout(sess.pendingEmitTimer);
  try {
    scraperWebContentsReferer.delete(sess.wcId);
    if (sess.win && !sess.win.isDestroyed()) {
      sess.win.destroy();
    }
  } catch (_) {}
}

async function getScraperCookies(targetUrl) {
  try {
    const ses = session.fromPartition('persist:scraper');
    const cookies = await ses.cookies.get({ url: targetUrl });
    if (!cookies || cookies.length === 0) return '';
    return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  } catch (_) {
    return '';
  }
}

async function nodeHttpFetch(targetUrl, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  const referer = opts.referer || opts.Referer || '';
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs || 12000));
  const headers = {
    'User-Agent': UA_MOBILE,
    ...(opts.headers || {}),
  };
  if (referer && !headers.Referer && !headers.referer) {
    headers.Referer = referer;
  }
  if (!headers.Cookie && !headers.cookie) {
    const ck = await getScraperCookies(targetUrl);
    if (ck) headers.Cookie = ck;
  }

  let body = opts.body;
  if (body && typeof body === 'object' && !Buffer.isBuffer(body)) {
    body = JSON.stringify(body);
    if (!headers['Content-Type'] && !headers['content-type']) {
      headers['Content-Type'] = 'application/json';
    }
  }

  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(targetUrl, {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : body,
      redirect: 'follow',
      signal: ctrl.signal,
    });
    const arrBuf = await res.arrayBuffer();
    const outHeaders = {};
    res.headers.forEach((v, k) => {
      outHeaders[k] = v;
    });
    return {
      status: res.status,
      headers: outHeaders,
      url: res.url || targetUrl,
      buffer: Buffer.from(arrBuf),
    };
  } finally {
    clearTimeout(tid);
  }
}

function parseHeightHintFromUrl(url) {
  const m = String(url || '').match(/[-_/](\d{3,4})p?(?:[./?_-]|$)/i);
  if (!m) return 0;
  const h = parseInt(m[1], 10);
  return h >= 240 && h <= 2160 ? h : 0;
}

async function prepareStandbySegmentsForPlaylist(primaryText, primaryBaseUrl, rootKey, primaryUrlHint) {
  try {
    if (!rootKey || !primaryText.includes('#EXTINF:')) return;
    const sb = standbyStreamMap.get(rootKey);
    if (!sb?.standbyUrl || sb.attemptedPlaylists.has(primaryBaseUrl)) return;
    sb.attemptedPlaylists.add(primaryBaseUrl);

    const parsedPrimary = parseMediaSegmentsWithDurations(primaryText, primaryBaseUrl);
    if (parsedPrimary.urls.length < 4) return;

    const makeHdrs = (ref) => {
      const h = { 'User-Agent': UA_MOBILE };
      if (ref) {
        h.Referer = ref;
        try { h.Origin = new URL(ref).origin; } catch (_) {}
      }
      return h;
    };

    const sbResp = await fetch(sb.standbyUrl, { headers: makeHdrs(sb.referer), redirect: 'follow' });
    if (!sbResp.ok) return;
    let levelText = await sbResp.text();
    let levelBase = sbResp.url || sb.standbyUrl;

    if (levelText.includes('#EXT-X-STREAM-INF:')) {
      const targetH = parseHeightHintFromUrl(primaryUrlHint) || 720;
      const lines = levelText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      let bestUrl = null;
      let bestDiff = Infinity;
      for (let i = 0; i < lines.length - 1; i++) {
        if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
        const rm = lines[i].match(/RESOLUTION=\s*\d+\s*x\s*(\d+)/i);
        const h = rm ? parseInt(rm[1], 10) : 720;
        const nextLine = lines[i + 1];
        if (nextLine && !nextLine.startsWith('#')) {
          const diff = Math.abs(h - targetH);
          if (diff < bestDiff) {
            bestDiff = diff;
            try { bestUrl = new URL(nextLine, levelBase).toString(); } catch (_) {}
          }
        }
      }
      if (!bestUrl) return;
      const lvResp = await fetch(bestUrl, { headers: makeHdrs(sb.referer), redirect: 'follow' });
      if (!lvResp.ok) return;
      levelText = await lvResp.text();
      levelBase = lvResp.url || bestUrl;
    }

    const parsedStandby = parseMediaSegmentsWithDurations(levelText, levelBase);
    if (!arePlaylistsSegmentAligned(parsedPrimary, parsedStandby)) return;

    if (alignedStandbySegmentMap.size > 4000) {
      alignedStandbySegmentMap.clear();
    }
    for (let i = 0; i < parsedPrimary.urls.length; i++) {
      alignedStandbySegmentMap.set(parsedPrimary.urls[i], {
        url: parsedStandby.urls[i],
        referer: sb.referer || '',
      });
    }
  } catch (_) {}
}

function rewriteM3u8Playlist(text, baseUrl, referer, preferredAudio = 'ja', rootKey = '') {
  const encodeProxy = (rawTarget, kind) => {
    try {
      const abs = new URL(rawTarget, baseUrl).toString();
      const q = new URLSearchParams({ u: abs });
      if (referer) q.set('ref', referer);
      if (preferredAudio) q.set('aud', preferredAudio);
      if (rootKey) q.set('root', rootKey);
      if (kind === 'segment') q.set('seg', '1');
      return `http://127.0.0.1:${mediaPort}/stream?${q.toString()}`;
    } catch (_) {
      return rawTarget;
    }
  };

  return normalizeHlsManifest(text, {
    preferredAudio,
    rewriteUri: encodeProxy,
  });
}

function startLocalMediaServer() {
  return new Promise((resolve) => {
    mediaServer = http.createServer(async (req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', '*');
      res.setHeader('Access-Control-Expose-Headers', '*');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      try {
        const reqUrl = new URL(req.url, `http://127.0.0.1:${mediaPort}`);
        if (reqUrl.pathname === '/local-hls.m3u8') {
          const rawPath = reqUrl.searchParams.get('path') || '';
          const dlRoot = path.resolve(getDownloadsDirPath());
          const targetPath = path.resolve(rawPath.replace(/^file:\/\//i, ''));
          if (!targetPath.startsWith(dlRoot) || !fs.existsSync(targetPath)) {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
          const segUrl = `http://127.0.0.1:${mediaPort}/local?${new URLSearchParams({ path: targetPath }).toString()}`;
          const m3u8 = [
            '#EXTM3U',
            '#EXT-X-VERSION:3',
            '#EXT-X-TARGETDURATION:7200',
            '#EXT-X-MEDIA-SEQUENCE:0',
            '#EXT-X-PLAYLIST-TYPE:VOD',
            '#EXTINF:7200.0,',
            segUrl,
            '#EXT-X-ENDLIST',
          ].join('\n');
          res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8' });
          res.end(m3u8);
          return;
        }

        if (reqUrl.pathname === '/local') {
          const rawPath = reqUrl.searchParams.get('path') || '';
          const dlRoot = path.resolve(getDownloadsDirPath());
          const targetPath = path.resolve(rawPath.replace(/^file:\/\//i, ''));
          if (!targetPath.startsWith(dlRoot) || !fs.existsSync(targetPath)) {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
          const stat = fs.statSync(targetPath);
          const ext = path.extname(targetPath).toLowerCase();
          const mime = MIME_MAP[ext] || 'application/octet-stream';
          const range = req.headers.range;
          if (range) {
            const parts = range.replace(/bytes=/, '').split('-');
            const start = parseInt(parts[0], 10);
            const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
            const chunkSize = end - start + 1;
            res.writeHead(206, {
              'Content-Range': `bytes ${start}-${end}/${stat.size}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': chunkSize,
              'Content-Type': mime,
            });
            fs.createReadStream(targetPath, { start, end }).pipe(res);
          } else {
            res.writeHead(200, {
              'Content-Length': stat.size,
              'Accept-Ranges': 'bytes',
              'Content-Type': mime,
            });
            fs.createReadStream(targetPath).pipe(res);
          }
          return;
        }

        if (reqUrl.pathname === '/stream') {
          const target = reqUrl.searchParams.get('u');
          const ref = reqUrl.searchParams.get('ref') || streamRefererCache.get(target) || '';
          const preferredAudio = reqUrl.searchParams.get('aud') || 'ja';
          const rootKey = reqUrl.searchParams.get('root') || target;
          const isExplicitSeg = reqUrl.searchParams.get('seg') === '1';
          if (!target || !/^https?:\/\//i.test(target)) {
            res.writeHead(400);
            res.end('Invalid URL');
            return;
          }

          const canonicalKey = isExplicitSeg ? canonicalizeSegmentUrl(target) : '';
          const cachedSeg = canonicalKey ? getCachedDesktopSegment(canonicalKey) : null;
          if (cachedSeg && cachedSeg.buf && cachedSeg.buf.length > 0) {
            const totalLen = cachedSeg.buf.length;
            const range = req.headers.range;
            if (range) {
              const parts = range.replace(/bytes=/, '').split('-');
              const start = Math.max(0, parseInt(parts[0], 10) || 0);
              const end = parts[1] ? Math.min(totalLen - 1, parseInt(parts[1], 10)) : totalLen - 1;
              if (start <= end && start < totalLen) {
                const slice = cachedSeg.buf.subarray(start, end + 1);
                res.writeHead(206, {
                  'Content-Range': `bytes ${start}-${end}/${totalLen}`,
                  'Accept-Ranges': 'bytes',
                  'Content-Length': slice.length,
                  'Content-Type': cachedSeg.contentType,
                });
                res.end(slice);
                return;
              }
            } else {
              res.writeHead(200, {
                'Content-Length': totalLen,
                'Accept-Ranges': 'bytes',
                'Content-Type': cachedSeg.contentType,
              });
              res.end(cachedSeg.buf);
              return;
            }
          }

          const buildUpstreamHeaders = async (targetUrl, refUrl) => {
            const hdrs = { 'User-Agent': UA_MOBILE };
            if (refUrl) {
              hdrs.Referer = refUrl;
              try { hdrs.Origin = new URL(refUrl).origin; } catch (_) {}
            }
            if (req.headers.range) {
              hdrs.Range = req.headers.range;
            }
            const ck = await getScraperCookies(targetUrl);
            if (ck) hdrs.Cookie = ck;
            return hdrs;
          };

          const ctrl = new AbortController();
          let aborted = false;
          const onResClose = () => {
            if (!res.writableEnded) {
              aborted = true;
              try { ctrl.abort(); } catch (_) {}
            }
          };
          res.on('close', onResClose);

          let upstream = null;
          let activeTarget = target;
          try {
            const hdrs = await buildUpstreamHeaders(target, ref);
            upstream = await fetch(target, { headers: hdrs, redirect: 'follow', signal: ctrl.signal });
          } catch (fetchErr) {
            const sbSeg = alignedStandbySegmentMap.get(target);
            if (sbSeg && !aborted) {
              const sbHdrs = await buildUpstreamHeaders(sbSeg.url, sbSeg.referer);
              upstream = await fetch(sbSeg.url, { headers: sbHdrs, redirect: 'follow', signal: ctrl.signal });
              activeTarget = sbSeg.url;
            } else {
              throw fetchErr;
            }
          }

          // Stitch aligned standby chunk seamlessly on transient 5xx/404 upstream errors (never override 401/403/410 auth errors)
          if (upstream && (upstream.status >= 500 || upstream.status === 404) && alignedStandbySegmentMap.has(target) && !aborted) {
            const sbSeg = alignedStandbySegmentMap.get(target);
            const sbHdrs = await buildUpstreamHeaders(sbSeg.url, sbSeg.referer);
            const sbResp = await fetch(sbSeg.url, { headers: sbHdrs, redirect: 'follow', signal: ctrl.signal }).catch(() => null);
            if (sbResp && sbResp.ok && !(sbResp.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
              upstream = sbResp;
              activeTarget = sbSeg.url;
            }
          }

          const ct = (upstream.headers.get('content-type') || '').toLowerCase();
          const ce = (upstream.headers.get('content-encoding') || '').toLowerCase();
          const finalUrl = upstream.url || activeTarget;
          const isPlaylist = !isExplicitSeg && (
            ct.includes('mpegurl') ||
            /\.m3u8?(?:$|\?)/i.test(finalUrl) ||
            /\/master\.txt(?:$|\?)/i.test(finalUrl)
          );

          if (isPlaylist) {
            const text = await upstream.text();
            res.off('close', onResClose);
            if (text.trimStart().startsWith('#EXTM3U')) {
              if (text.includes('#EXTINF:')) {
                prepareStandbySegmentsForPlaylist(text, finalUrl, rootKey, target);
              }
              const rewritten = rewriteM3u8Playlist(text, finalUrl, ref, preferredAudio, rootKey);
              res.writeHead(upstream.status, {
                'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
                'Cache-Control': 'no-cache',
              });
              res.end(rewritten);
              return;
            }
            res.writeHead(upstream.status, {
              'Content-Type': ct || 'text/plain; charset=utf-8',
            });
            res.end(text);
            return;
          }

          const outHdrs = {};
          const passList = ce
            ? ['content-type', 'content-range', 'accept-ranges']
            : ['content-type', 'content-length', 'content-range', 'accept-ranges'];
          for (const k of passList) {
            const v = upstream.headers.get(k);
            if (v) outHdrs[k] = v;
          }
          const shouldCacheDesktopSeg = Boolean(
            isExplicitSeg &&
            canonicalKey &&
            upstream.status === 200 &&
            !req.headers.range &&
            !ce &&
            !ct.includes('text/html') &&
            !ct.includes('application/json') &&
            !ct.includes('mpegurl')
          );
          const cacheChunks = shouldCacheDesktopSeg ? [] : null;
          let cacheBytesAcc = 0;
          let cacheAborted = false;

          res.writeHead(upstream.status, outHdrs);
          if (upstream.body) {
            try {
              for await (const chunk of upstream.body) {
                if (aborted || res.destroyed || res.writableEnded) {
                  cacheAborted = true;
                  break;
                }
                if (cacheChunks && !cacheAborted) {
                  const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                  if (cacheChunks.length === 0) {
                    const headStr = bufChunk.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
                    if (headStr.startsWith('#extm3u') || headStr.startsWith('<html') || headStr.startsWith('<!doc')) {
                      cacheAborted = true;
                    }
                  }
                  if (!cacheAborted && cacheBytesAcc + bufChunk.length <= DESKTOP_CACHE_MAX_SINGLE_BYTES) {
                    cacheChunks.push(bufChunk);
                    cacheBytesAcc += bufChunk.length;
                  } else {
                    cacheAborted = true;
                  }
                }
                if (!res.write(chunk)) {
                  await new Promise((r) => res.once('drain', r));
                }
              }
            } catch (_) {
              cacheAborted = true;
            }
          }
          res.off('close', onResClose);
          if (!res.writableEnded) res.end();
          if (cacheChunks && !cacheAborted && !aborted && cacheChunks.length > 0) {
            putCachedDesktopSegment(canonicalKey, Buffer.concat(cacheChunks), ct || 'video/mp2t');
          }
          return;
        }

        res.writeHead(404);
        res.end('Not found');
      } catch (err) {
        res.writeHead(502);
        res.end(String(err?.message || 'Proxy error'));
      }
    });

    mediaServer.listen(0, '127.0.0.1', () => {
      const addr = mediaServer.address();
      mediaPort = addr && typeof addr === 'object' ? addr.port : 0;
      resolve();
    });
  });
}

function setupAppProtocol() {
  const distDir = path.resolve(__dirname, '..', 'dist');
  protocol.handle('aniplay', (request) => {
    const urlObj = new URL(request.url);
    let relPath = decodeURIComponent(urlObj.pathname || '/');
    if (relPath === '/' || !relPath) relPath = '/index.html';
    const candidate = path.resolve(distDir, relPath.replace(/^\/+/, ''));
    let fileToServe = candidate;
    if (!candidate.startsWith(distDir) || !fs.existsSync(candidate) || fs.statSync(candidate).isDirectory()) {
      fileToServe = path.join(distDir, 'index.html');
    }
    const ext = path.extname(fileToServe).toLowerCase();
    const mime = MIME_MAP[ext] || 'application/octet-stream';
    const buf = fs.readFileSync(fileToServe);
    return new Response(buf, {
      status: 200,
      headers: { 'Content-Type': mime },
    });
  });
}

function createWindow() {
  const iconPath = path.resolve(__dirname, '..', 'assets', 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 940,
    minHeight: 620,
    show: true,
    title: 'AniPlay',
    backgroundColor: '#04040a',
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.on('enter-full-screen', () => sendAppEvent('fullscreenChanged', { fullscreen: true }));
  mainWindow.on('leave-full-screen', () => sendAppEvent('fullscreenChanged', { fullscreen: false }));
  mainWindow.on('closed', () => {
    for (const sid of Array.from(activeSessions.keys())) {
      destroySessionInternal(sid);
    }
    mainWindow = null;
  });

  const devUrl = process.env.ANIPLAY_DEV_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadURL('aniplay://app/index.html');
  }
}

// ── IPC Handlers (matching Android AniPlayNativeModule contracts) ──

ipcMain.handle('aniplay:httpRequest', async (_e, opts = {}) => {
  const url = String(opts.url || '');
  const method = String(opts.method || 'GET').toUpperCase();
  const params = opts.params || {};
  let fullUrl = url;
  if (params && typeof params === 'object' && Object.keys(params).length > 0) {
    const u = new URL(url);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    }
    fullUrl = u.toString();
  }
  const resp = await nodeHttpFetch(fullUrl, {
    method,
    headers: opts.headers || {},
    body: opts.data,
    timeoutMs: Math.max(Number(opts.connectTimeout || 12000), Number(opts.readTimeout || 12000)),
  });
  const rt = opts.responseType || 'text';
  return {
    status: resp.status,
    data: rt === 'arraybuffer' ? resp.buffer.toString('base64') : resp.buffer.toString('utf8'),
    headers: resp.headers,
    url: resp.url,
  };
});

ipcMain.handle('aniplay:startScrape', (_e, { url, referer, sessionId }) => {
  installScraperSessionHooks();
  const sid = sessionId && String(sessionId).trim() ? String(sessionId) : 'default';
  destroySessionInternal(sid);

  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 720,
    webPreferences: {
      partition: 'persist:scraper',
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.webContents.setAudioMuted(true);
  win.webContents.setUserAgent(UA_MOBILE);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const sess = {
    sessionId: sid,
    referer: referer || '',
    win,
    wcId: win.webContents.id,
    capturedStreams: new Set(),
    capturedSubtitles: [],
    subtitleUrlsSeen: new Set(),
    pendingEmitTimer: null,
    emitted: false,
    destroyed: false,
  };
  scraperWebContentsReferer.set(win.webContents.id, { sessionId: sid, referer: referer || '' });
  activeSessions.set(sid, sess);

  win.webContents.on('console-message', (ev) => {
    const msg = typeof ev?.message === 'string' ? ev.message : '';
    if (sess.destroyed || typeof msg !== 'string' || !msg.startsWith('__ANIPLAY_BRIDGE__:')) return;
    try {
      const data = JSON.parse(msg.slice('__ANIPLAY_BRIDGE__:'.length));
      if (data.type === 'stream' && isCandidateStreamUrl(data.url)) {
        scheduleEmitStream(sess, data.url);
      } else if (data.type === 'sub' && isSubtitleUrl(data.file)) {
        if (!sess.subtitleUrlsSeen.has(data.file)) {
          sess.subtitleUrlsSeen.add(data.file);
          sess.capturedSubtitles.push({
            file: data.file,
            label: data.label || guessSubLabel(data.file, 'English'),
            isDefault: Boolean(data.isDefault),
          });
        }
      }
    } catch (_) {}
  });

  win.webContents.on('did-finish-load', () => {
    if (!sess.destroyed && !win.isDestroyed()) {
      win.webContents.executeJavaScript(BOOSTER_JS).catch(() => {});
    }
  });

  const loadOpts = referer ? { httpReferrer: referer } : undefined;
  win.loadURL(url, loadOpts).catch(() => {});
  return null;
});

ipcMain.handle('aniplay:stopScrape', (_e, { sessionId }) => {
  destroySessionInternal(sessionId || 'default');
  return null;
});

ipcMain.handle('aniplay:setWebViewVisibility', (_e, { visible }) => {
  for (const sess of activeSessions.values()) {
    if (!sess.destroyed && sess.win && !sess.win.isDestroyed()) {
      if (visible) sess.win.showInactive();
      else sess.win.hide();
    }
  }
  return null;
});

ipcMain.handle('aniplay:getCookiesForUrl', async (_e, { url }) => {
  const cookies = await getScraperCookies(url);
  return { cookies };
});

ipcMain.handle('aniplay:fetchViaWebView', (_e, { url, referer, domainUrl }) => {
  installScraperSessionHooks();
  return new Promise((resolve) => {
    let settled = false;
    const win = new BrowserWindow({
      show: false,
      width: 1000,
      height: 700,
      webPreferences: {
        partition: 'persist:scraper',
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    win.webContents.setAudioMuted(true);
    win.webContents.setUserAgent(UA_MOBILE);

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (!win.isDestroyed()) win.destroy();
      } catch (_) {}
      resolve({ body: JSON.stringify(payload) });
    };

    const timer = setTimeout(() => finish({ error: 'WebView fetch timeout' }), 12000);
    win.webContents.once('did-finish-load', async () => {
      try {
        const js = `
          fetch(${JSON.stringify(url)}, {
            method: 'GET',
            credentials: 'include',
            headers: {
              'X-Requested-With': 'XMLHttpRequest',
              'Referer': ${JSON.stringify(referer || '')}
            }
          }).then(async function(r) {
            return { status: r.status, body: await r.text() };
          }).catch(function(err) {
            return { error: String(err) };
          });
        `;
        const result = await win.webContents.executeJavaScript(js);
        finish(result);
      } catch (err) {
        finish({ error: String(err?.message || err) });
      }
    });

    const targetOrigin = domainUrl && domainUrl.trim() ? domainUrl : referer || url;
    win.loadURL(targetOrigin, referer ? { httpReferrer: referer } : undefined).catch((e) => {
      finish({ error: String(e?.message || e) });
    });
  });
});

ipcMain.handle('aniplay:extractEmbedIds', async (_e, { url, referer }) => {
  try {
    const resp = await nodeHttpFetch(url, { referer, timeoutMs: 9000 });
    const html = resp.buffer.toString('utf8');
    const ids = [];
    const re = /data-(?:id|link-id)=["'](\d+)["']/g;
    let m;
    while ((m = re.exec(html)) !== null) ids.push(m[1]);
    return { body: JSON.stringify({ ok: ids.length > 0, ids }) };
  } catch (err) {
    return { body: JSON.stringify({ ok: false, error: err?.message || '' }) };
  }
});

ipcMain.handle('aniplay:extractWatchLink', async (_e, { url, referer }) => {
  try {
    const resp = await nodeHttpFetch(url, { referer, timeoutMs: 9000 });
    const html = resp.buffer.toString('utf8');
    const match = html.match(/href=["']([^"']*?\/watch\/[^"']+)["']/);
    const watchUrl = match ? match[1] : '';
    return { body: JSON.stringify({ ok: Boolean(watchUrl), watchUrl }) };
  } catch (err) {
    return { body: JSON.stringify({ ok: false, error: err?.message || '' }) };
  }
});

ipcMain.handle('aniplay:fetchHtml', async (_e, { url, referer, timeoutMs }) => {
  try {
    const resp = await nodeHttpFetch(url, { referer, timeoutMs: timeoutMs || 10000 });
    return { html: resp.buffer.toString('utf8') };
  } catch (_) {
    return { html: '' };
  }
});

ipcMain.handle('aniplay:fetchSegmentBinary', async (_e, { url, referer }) => {
  const resp = await nodeHttpFetch(url, { referer, timeoutMs: 12000 });
  return { data: resp.buffer.toString('base64') };
});

ipcMain.handle('aniplay:getNetworkState', () => ({
  isConnected: net.isOnline(),
  transport: 'wifi',
}));

ipcMain.handle('aniplay:setPlayerWindowMode', (_e, { fullscreen }) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setFullScreen(Boolean(fullscreen));
  }
  return null;
});

ipcMain.handle('aniplay:setImmersiveMode', (_e, { enabled }) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setFullScreen(Boolean(enabled));
  }
  return null;
});

ipcMain.handle('aniplay:share', (_e, { text, url }) => {
  const combined = [text, url].filter((s) => s && String(s).trim()).join('\n');
  if (combined) clipboard.writeText(combined);
  return true;
});

ipcMain.handle('aniplay:getDownloadsDir', () => getDownloadsDirPath());

ipcMain.handle('aniplay:fileExists', (_e, { filePath }) => {
  try {
    const clean = String(filePath || '').replace(/^file:\/\//i, '');
    return fs.existsSync(clean) && fs.statSync(clean).size > 0;
  } catch (_) {
    return false;
  }
});

ipcMain.handle('aniplay:deleteLocalFile', (_e, { filePath }) => {
  try {
    const dlRoot = path.resolve(getDownloadsDirPath());
    const target = path.resolve(String(filePath || '').replace(/^file:\/\//i, ''));
    if (target.startsWith(dlRoot) && fs.existsSync(target)) {
      fs.unlinkSync(target);
      return true;
    }
    return false;
  } catch (_) {
    return false;
  }
});

ipcMain.handle('aniplay:readTextFile', (_e, { filePath }) => {
  try {
    const clean = String(filePath || '').replace(/^file:\/\//i, '');
    if (!fs.existsSync(clean)) return '';
    return fs.readFileSync(clean, 'utf8');
  } catch (_) {
    return '';
  }
});

ipcMain.handle('aniplay:writeTextFile', (_e, { fileName, content }) => {
  const safeName = String(fileName || 'file.txt').replace(/[^a-zA-Z0-9._-]/g, '_');
  const out = path.join(getDownloadsDirPath(), safeName);
  fs.writeFileSync(out, String(content || ''), 'utf8');
  return out;
});

ipcMain.handle('aniplay:pickAvatarImage', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose Profile Avatar',
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
  });
  if (res.canceled || !res.filePaths || !res.filePaths[0]) return null;
  const file = res.filePaths[0];
  const ext = path.extname(file).toLowerCase().slice(1);
  const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  const buf = fs.readFileSync(file);
  return `data:${mime};base64,${buf.toString('base64')}`;
});

ipcMain.handle('aniplay:decryptMegaPlay', (_e, { encStr }) => {
  try {
    if (!encStr || !String(encStr).trim()) return null;
    const keyBytes = Buffer.alloc(32, 0);
    Buffer.from('i?LMTAx0Q6,:}50U', 'latin1').copy(keyBytes);
    const ivBytes = Buffer.alloc(16, 0);
    Buffer.from("W0;27ToaUpl_P%'c", 'latin1').copy(ivBytes);

    let b64 = String(encStr).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) b64 += '=';
    const decipher = crypto.createDecipheriv('aes-256-cbc', keyBytes, ivBytes);
    const dec = Buffer.concat([decipher.update(Buffer.from(b64, 'base64')), decipher.final()]);
    const plain = dec.toString('utf8');
    return plain || null;
  } catch (_) {
    return null;
  }
});

ipcMain.handle('aniplay:signMegaPlayToken', (_e, { m3u8Url }) => {
  try {
    if (!m3u8Url || /[?&]token=/.test(m3u8Url)) return m3u8Url;
    const match = String(m3u8Url).match(/\/([a-f0-9]{32})\/([a-f0-9]{32})\//i);
    if (!match) return m3u8Url;
    const pathKey = `${match[1].toLowerCase()}/${match[2].toLowerCase()}`;
    const expiry = Math.floor(Date.now() / 1000) + 7200;
    const payloadStr = `${expiry}|${pathKey}`;
    const payloadB64 = Buffer.from(payloadStr, 'utf8').toString('base64url');
    const sigB64 = crypto
      .createHmac('sha256', 'MpCdnT0k3n!9f2K#xQ7vL5mR8wN1pY4s')
      .update(payloadStr)
      .digest('base64url');
    const sep = m3u8Url.includes('?') ? '&' : '?';
    return `${m3u8Url}${sep}token=${payloadB64}.${sigB64}`;
  } catch (_) {
    return m3u8Url;
  }
});

ipcMain.handle('aniplay:prewarmStreamUrl', (_e, { url, referer }) => {
  if (url && referer) {
    streamRefererCache.set(url, referer);
  }
  return true;
});

ipcMain.handle('aniplay:setStandbyStream', (_e, { primaryUrl, standbyUrl, referer }) => {
  if (!primaryUrl || !standbyUrl || primaryUrl === standbyUrl) return false;
  standbyStreamMap.set(primaryUrl, {
    standbyUrl,
    referer: referer || '',
    attemptedPlaylists: new Set(),
  });
  return true;
});

ipcMain.handle('aniplay:getPlayableStreamUrl', (_e, { url, referer, isLocal, preferredAudio }) => {
  if (!url) return '';
  if (isLocal || /^file:\/\//i.test(url) || /^[a-zA-Z]:[\\/]/.test(url)) {
    const clean = String(url).replace(/^file:\/\//i, '');
    const route = clean.toLowerCase().endsWith('.ts') ? '/local-hls.m3u8' : '/local';
    return `http://127.0.0.1:${mediaPort}${route}?${new URLSearchParams({ path: clean }).toString()}`;
  }
  if (!/^https?:\/\//i.test(url)) return url;
  if (url.startsWith(`http://127.0.0.1:${mediaPort}/`)) return url;
  const q = new URLSearchParams({ u: url, root: url });
  if (referer) q.set('ref', referer);
  if (preferredAudio) q.set('aud', preferredAudio === 'en' || preferredAudio === 'dub' ? 'en' : 'ja');
  return `http://127.0.0.1:${mediaPort}/stream?${q.toString()}`;
});

// ── Desktop Offline Episode Downloader (MP4 + HLS with AES-128 & parallel workers) ──

ipcMain.handle(
  'aniplay:downloadEpisode',
  (_e, { taskId, url, referer, fileName, isHls, subtitleUrl, preferredHeight, audioTrack, subtitleReferer, extraSubtitlesJson }) => {
    cancelledDownloads.delete(taskId);
    setImmediate(() =>
      runDesktopDownload(
        taskId,
        url,
        referer || '',
        fileName || taskId,
        Boolean(isHls),
        subtitleUrl || '',
        Number(preferredHeight || 0),
        audioTrack || 'sub',
        subtitleReferer || '',
        extraSubtitlesJson || ''
      )
    );
    return true;
  }
);

ipcMain.handle('aniplay:cancelDownload', (_e, { taskId }) => {
  cancelledDownloads.add(taskId);
  return true;
});

function isLikelySubtitleBuffer(buf) {
  if (!buf || buf.length === 0) return false;
  const head = buf.slice(0, Math.min(buf.length, 768)).toString('utf8').replace(/^\uFEFF/, '').trimStart().toLowerCase();
  if (head.startsWith('<!doctype') || head.startsWith('<html')) return false;
  return head.includes('-->') || head.includes('webvtt') || head.includes('[script info]') || head.includes('dialogue:');
}

async function fetchSubtitleBufferSafely(subUrl, primaryRef, fallbackRef) {
  const refs = Array.from(new Set([primaryRef || '', fallbackRef || '', '']));
  for (const ref of refs) {
    try {
      const resp = await nodeHttpFetch(subUrl, { referer: ref, timeoutMs: 12000 });
      if (resp.status >= 200 && resp.status < 300 && isLikelySubtitleBuffer(resp.buffer)) {
        return resp.buffer;
      }
    } catch (_) {}
  }
  return null;
}

async function runDesktopDownload(
  taskId,
  url,
  referer,
  fileName,
  isHls,
  subtitleUrl,
  preferredHeight,
  audioTrack = 'sub',
  subtitleReferer = '',
  extraSubtitlesJson = ''
) {
  const dir = getDownloadsDirPath();
  const safeBase = String(fileName || taskId).replace(/[^a-zA-Z0-9._-]/g, '_');
  const partFile = path.join(dir, `${safeBase}.part`);
  const segDir = path.join(dir, `.seg_${safeBase}`);
  let subFilePath = null;
  let subtitlePathsJson = null;

  const emitProgress = (progress, status, filePath = null, downloadedBytes = 0, totalBytes = 0, error = null) => {
    sendAppEvent('downloadProgress', {
      taskId,
      progress: Math.max(0, Math.min(100, Math.round(progress))),
      status,
      downloadedBytes,
      totalBytes,
      ...(filePath ? { filePath } : {}),
      ...(subFilePath ? { subtitlePath: subFilePath } : {}),
      ...(subtitlePathsJson ? { subtitlePathsJson } : {}),
      ...(error ? { error } : {}),
    });
  };

  try {
    emitProgress(0, 'downloading');

    const savedSubs = [];
    if (extraSubtitlesJson) {
      try {
        const arr = JSON.parse(extraSubtitlesJson);
        if (Array.isArray(arr)) {
          for (let i = 0; i < arr.length; i++) {
            const entry = arr[i];
            if (!entry?.url) continue;
            const buf = await fetchSubtitleBufferSafely(entry.url, entry.referer || subtitleReferer, referer);
            if (buf && buf.length > 0) {
              const sIdx = Number.isInteger(entry.idx) ? entry.idx : i;
              const sf = path.join(dir, `${safeBase}_sub${sIdx}.vtt`);
              fs.writeFileSync(sf, buf);
              if (!subFilePath) subFilePath = sf;
              savedSubs.push({ idx: sIdx, localPath: sf });
            }
          }
        }
      } catch (_) {}
    }
    if (!subFilePath && subtitleUrl) {
      const buf = await fetchSubtitleBufferSafely(subtitleUrl, subtitleReferer, referer);
      if (buf && buf.length > 0) {
        const sf = path.join(dir, `${safeBase}.vtt`);
        fs.writeFileSync(sf, buf);
        subFilePath = sf;
        savedSubs.push({ idx: 0, localPath: sf });
      }
    }
    if (savedSubs.length > 0) {
      subtitlePathsJson = JSON.stringify(savedSubs);
    }

    if (!isHls && !/\.m3u8/i.test(url)) {
      const hdrs = { 'User-Agent': UA_MOBILE };
      if (referer) hdrs.Referer = referer;
      const resp = await fetch(url, { headers: hdrs, redirect: 'follow' });
      if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status} downloading episode`);
      const total = Number(resp.headers.get('content-length') || 0);
      let downloaded = 0;
      let lastPct = -1;
      const ws = fs.createWriteStream(partFile);
      const reader = resp.body.getReader();
      while (true) {
        if (cancelledDownloads.has(taskId)) {
          await reader.cancel().catch(() => {});
          ws.close();
          try { fs.unlinkSync(partFile); } catch (_) {}
          emitProgress(0, 'cancelled');
          return;
        }
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        ws.write(buf);
        downloaded += buf.length;
        const pct = total > 0 ? Math.min(99, Math.floor((downloaded * 100) / total)) : 0;
        if (pct !== lastPct) {
          lastPct = pct;
          emitProgress(pct, 'downloading', null, downloaded, total);
        }
      }
      await new Promise((r) => ws.end(r));
      const outFile = path.join(dir, `${safeBase}.mp4`);
      if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
      fs.renameSync(partFile, outFile);
      emitProgress(100, 'completed', outFile, downloaded, downloaded);
      return;
    }

    let playlistUrl = url;
    let playlistText = (await nodeHttpFetch(playlistUrl, { referer, timeoutMs: 15000 })).buffer.toString('utf8');
    if (playlistText.includes('#EXT-X-STREAM-INF')) {
      const lines = playlistText.split(/\r?\n/);
      const variants = [];
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i].trim();
        if (l.startsWith('#EXT-X-STREAM-INF')) {
          const resM = l.match(/RESOLUTION=\d+x(\d+)/);
          const bwM = l.match(/BANDWIDTH=(\d+)/);
          const next = (lines[i + 1] || '').trim();
          if (next && !next.startsWith('#')) {
            variants.push({
              url: new URL(next, playlistUrl).toString(),
              height: resM ? Number(resM[1]) : 0,
              bw: bwM ? Number(bwM[1]) : 0,
            });
          }
        }
      }
      if (variants.length > 0) {
        variants.sort((a, b) => a.height - b.height || a.bw - b.bw);
        let chosen = variants[variants.length - 1];
        if (preferredHeight > 0) {
          chosen = variants.reduce((best, cur) =>
            Math.abs(cur.height - preferredHeight) < Math.abs(best.height - preferredHeight) ? cur : best
          );
        }
        playlistUrl = chosen.url;
        playlistText = (await nodeHttpFetch(playlistUrl, { referer, timeoutMs: 15000 })).buffer.toString('utf8');
      }
    }

    let initMapUrl = null;
    let currentKeyUrl = null;
    let currentKeyIv = null;
    const segments = [];
    let seqIndex = 0;
    const plLines = playlistText.split(/\r?\n/);
    for (let i = 0; i < plLines.length; i++) {
      const l = plLines[i].trim();
      if (!l) continue;
      if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
        seqIndex = parseInt(l.split(':')[1], 10) || 0;
      } else if (l.startsWith('#EXT-X-MAP:') && l.includes('URI="')) {
        const u = l.match(/URI="([^"]+)"/)?.[1];
        if (u) initMapUrl = new URL(u, playlistUrl).toString();
      } else if (l.startsWith('#EXT-X-KEY:')) {
        const methodM = l.match(/METHOD=([^,\s]+)/);
        const method = methodM ? methodM[1] : 'NONE';
        if (method === 'AES-128') {
          const u = l.match(/URI="([^"]+)"/)?.[1];
          currentKeyUrl = u ? new URL(u, playlistUrl).toString() : null;
          const ivM = l.match(/IV=0x([0-9a-fA-F]+)/);
          currentKeyIv = ivM ? ivM[1].padStart(32, '0') : null;
        } else {
          currentKeyUrl = null;
          currentKeyIv = null;
        }
      } else if (!l.startsWith('#')) {
        segments.push({
          url: new URL(l, playlistUrl).toString(),
          keyUrl: currentKeyUrl,
          ivHex: currentKeyIv,
          seq: seqIndex++,
        });
      }
    }

    if (segments.length === 0) throw new Error('Empty HLS playlist');
    fs.mkdirSync(segDir, { recursive: true });

    let initBytes = null;
    if (initMapUrl) {
      initBytes = (await nodeHttpFetch(initMapUrl, { referer, timeoutMs: 15000 })).buffer;
    }

    const keyCache = new Map();
    let doneCount = 0;
    let bytesTotal = initBytes ? initBytes.length : 0;
    let cursor = 0;

    async function worker() {
      while (cursor < segments.length) {
        if (cancelledDownloads.has(taskId)) return;
        const idx = cursor++;
        const seg = segments[idx];
        const segPath = path.join(segDir, `seg_${String(idx).padStart(5, '0')}.bin`);
        if (fs.existsSync(segPath) && fs.statSync(segPath).size > 0) {
          bytesTotal += fs.statSync(segPath).size;
          doneCount++;
          emitProgress((doneCount * 96) / segments.length, 'downloading', null, bytesTotal, 0);
          continue;
        }
        let raw = (await nodeHttpFetch(seg.url, { referer, timeoutMs: 15000 })).buffer;
        if (seg.keyUrl) {
          let keyBuf = keyCache.get(seg.keyUrl);
          if (!keyBuf) {
            keyBuf = (await nodeHttpFetch(seg.keyUrl, { referer, timeoutMs: 12000 })).buffer;
            keyCache.set(seg.keyUrl, keyBuf);
          }
          const ivBuf = seg.ivHex
            ? Buffer.from(seg.ivHex.slice(0, 32), 'hex')
            : (() => {
                const b = Buffer.alloc(16, 0);
                b.writeUInt32BE(seg.seq, 12);
                return b;
              })();
          const dec = crypto.createDecipheriv('aes-128-cbc', keyBuf, ivBuf);
          raw = Buffer.concat([dec.update(raw), dec.final()]);
        }
        fs.writeFileSync(segPath, raw);
        bytesTotal += raw.length;
        doneCount++;
        emitProgress((doneCount * 96) / segments.length, 'downloading', null, bytesTotal, 0);
      }
    }

    await Promise.all([worker(), worker(), worker(), worker()]);

    if (cancelledDownloads.has(taskId)) {
      fs.rmSync(segDir, { recursive: true, force: true });
      emitProgress(0, 'cancelled');
      return;
    }

    const outFile = path.join(dir, initMapUrl ? `${safeBase}.mp4` : `${safeBase}.ts`);
    const outStream = fs.createWriteStream(partFile);
    if (initBytes) outStream.write(initBytes);
    for (let i = 0; i < segments.length; i++) {
      const segPath = path.join(segDir, `seg_${String(i).padStart(5, '0')}.bin`);
      outStream.write(fs.readFileSync(segPath));
    }
    await new Promise((r) => outStream.end(r));
    if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
    fs.renameSync(partFile, outFile);
    fs.rmSync(segDir, { recursive: true, force: true });
    const finalSize = fs.statSync(outFile).size;
    emitProgress(100, 'completed', outFile, finalSize, finalSize);
  } catch (err) {
    if (cancelledDownloads.has(taskId)) {
      try { fs.rmSync(segDir, { recursive: true, force: true }); } catch (_) {}
      emitProgress(0, 'cancelled');
      return;
    }
    emitProgress(0, 'error', null, 0, 0, String(err?.message || 'Download failed'));
  }
}

app.whenReady().then(async () => {
  await startLocalMediaServer();
  setupAppProtocol();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (mediaServer) {
    try { mediaServer.close(); } catch (_) {}
  }
  if (process.platform !== 'darwin') app.quit();
});
