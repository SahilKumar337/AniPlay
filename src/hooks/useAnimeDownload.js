import { useState, useRef, useCallback, useEffect } from 'react';
import {
  getAniNekoServers,
  getCachedServers,
  resolvePlaceholderServer,
  resolveSingleServer,
  getEpisodeSubtitles,
  fetchSubtitlesForEpisode,
} from '../api/stream.js';
import { scrapeEmbedNative, scrapeEmbedDirectly } from '../api/embedScraper.js';
import { downloadManager } from '../utils/DownloadManager.js';
import {
  isDownloadable,
  enrichDubSubtitles,
  sortServers,
  parseMasterPlaylistQualities,
  checkAnimeDubFromCache,
  saveStoredAnimeDubStatus,
  buildDualDownloadSubtitles,
} from '../utils/animeStreamUtils.js';
import { ensureStoragePermission } from '../api/permissions.js';

const isDirectStreamUrl = (url) => {
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase();
  if (lower.startsWith('/api/proxy') || lower.includes('/api/proxy?') || lower.includes('/api/stream/proxy?')) return false;
  if (lower.includes('/e/') || lower.includes('/embed/') || lower.includes('/player/') || lower.includes('vidplay.online/e/')) return false;
  if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.php')) return false;
  return (
    lower.includes('.m3u8') ||
    lower.includes('.mp4') ||
    lower.includes('.mkv') ||
    lower.includes('.webm') ||
    lower.includes('/stream/') ||
    lower.includes('/hls/') ||
    lower.includes('/sora/') ||
    lower.includes('master') ||
    lower.includes('manifest')
  );
};

export function useAnimeDownload(anime, showToast) {
  const [downloadModalOpen, setDownloadModalOpen] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState({});
  const [downloadAudioTrack, setDownloadAudioTrackState] = useState(() => {
    const pref = (typeof localStorage !== 'undefined' && localStorage.getItem('anilab_download_audio_track')) || 'sub';
    if (anime?.id) {
      const dubStatus = checkAnimeDubFromCache(anime, 1);
      if (dubStatus === false && pref === 'dub') return 'sub';
    }
    return pref === 'dub' ? 'dub' : 'sub';
  });

  const setDownloadAudioTrack = useCallback((track) => {
    if (anime?.id) {
      const dubStatus = checkAnimeDubFromCache(anime, 1);
      if (dubStatus === false && track === 'dub') {
        setDownloadAudioTrackState('sub');
        return;
      }
    }
    try { localStorage.setItem('anilab_download_audio_track', track); } catch (_) {}
    setDownloadAudioTrackState(track);
  }, [anime]);

  useEffect(() => {
    if (anime?.id) {
      const dubStatus = checkAnimeDubFromCache(anime, 1);
      if (dubStatus === false && downloadAudioTrack === 'dub') {
        setDownloadAudioTrackState('sub');
      }
    }
  }, [anime, downloadAudioTrack]);

  const [serverPickerData, setServerPickerData] = useState(null);
  const [qualityPickerData, setQualityPickerData] = useState(null);
  const [downloadedSet, setDownloadedSet] = useState(new Set());
  const [failedSet, setFailedSet] = useState(new Set());

  useEffect(() => {
    const syncDownloads = () => {
      const list = downloadManager.getDownloadsList?.() || [];
      const next = new Set();
      const nextFailed = new Set();
      const finishedKeys = new Set();
      list.forEach(item => {
        if (item && String(item.animeId) === String(anime?.id)) {
          const trk = item.track || 'sub';
          const key = `${item.episode}_${trk}`;
          const taskKey = `${item.animeId}_${item.episode}_${trk}`;
          if (item.status === 'completed') {
            next.add(key);
            next.add(taskKey);
            finishedKeys.add(key);
            finishedKeys.add(taskKey);
          } else if (item.status === 'error' || item.status === 'failed') {
            nextFailed.add(key);
            nextFailed.add(taskKey);
            finishedKeys.add(key);
            finishedKeys.add(taskKey);
          }
        }
      });
      setDownloadedSet(next);
      setFailedSet(nextFailed);

      if (finishedKeys.size > 0) {
        setDownloadProgress(prev => {
          let changed = false;
          const updated = { ...prev };
          for (const k of finishedKeys) {
            if (k in updated) { delete updated[k]; changed = true; }
          }
          return changed ? updated : prev;
        });
      }
    };

    syncDownloads();
    return downloadManager.subscribe((data) => {
      if (!data || data.status !== 'downloading') {
        syncDownloads();
      }
    });
  }, [anime?.id]);

  const downloadCancelledRef = useRef(false);
  const abortControllerRef = useRef(null);

  const cancelActiveDownload = useCallback((epNum = null) => {
    downloadCancelledRef.current = true;
    if (abortControllerRef.current) {
      try { abortControllerRef.current.abort(); } catch (_) {}
      abortControllerRef.current = null;
    }
    setQualityPickerData(null);
    if (anime?.id && epNum) {
      downloadManager.cancelDownload(anime.id, epNum, downloadAudioTrack);
    }
  }, [anime?.id, downloadAudioTrack]);

  const handleDownloadClick = useCallback(async (epNum) => {
    const hasPerm = await ensureStoragePermission();
    if (!hasPerm) {
      showToast?.('Storage permission required to download episodes.');
      return;
    }

    const cached = getCachedServers(anime, epNum);
    if (cached?.servers?.length > 0) {
      const enriched = enrichDubSubtitles(cached.servers);
      const downloadable = sortServers(enriched.filter(isDownloadable));
      const hasPreferredTrack = downloadable.some(s =>
        downloadAudioTrack === 'dub' ? s.type === 'dub' : (s.type || 'sub') === 'sub'
      );
      if (downloadable.length > 0) {
        setServerPickerData({
          episode: epNum,
          servers: downloadable,
          loading: Boolean(cached.isPartial || !hasPreferredTrack),
        });
        if (!cached.isPartial && hasPreferredTrack) return;
      }
    } else {
      setServerPickerData({ episode: epNum, servers: [], loading: true });
    }

    try {
      const result = await getAniNekoServers(
        anime,
        epNum,
        (partialServers) => {
          if (!partialServers?.length) return;
          const enriched = enrichDubSubtitles(partialServers);
          const downloadable = sortServers(enriched.filter(isDownloadable));
          if (downloadable.length > 0) {
            setServerPickerData(prev => {
              if (prev && prev.episode !== epNum) return prev;
              return { episode: epNum, servers: downloadable, loading: false };
            });
          }
        },
        false
      );

      if (result?.servers?.length > 0) {
        const enriched = enrichDubSubtitles(result.servers);
        const downloadable = sortServers(enriched.filter(isDownloadable));
        if (anime?.id) {
          const hasDub = result.servers.some(s => s.type === 'dub' || (s.name || '').toLowerCase().includes('dub'));
          saveStoredAnimeDubStatus(anime.id, hasDub);
          if (!hasDub && downloadAudioTrack === 'dub') setDownloadAudioTrackState('sub');
        }
        if (downloadable.length === 0) {
          showToast?.('No downloadable servers found for this episode.');
          setServerPickerData(null);
          return;
        }
        setServerPickerData({ episode: epNum, servers: downloadable, loading: false });
      } else {
        setServerPickerData(prev => {
          if (prev && prev.servers?.length > 0) return { ...prev, loading: false };
          showToast?.('No servers available for download.');
          return null;
        });
      }
    } catch (e) {
      setServerPickerData(prev => {
        if (prev && prev.servers?.length > 0) return { ...prev, loading: false };
        showToast?.('Failed to find servers. Please try again.');
        return null;
      });
    }
  }, [anime, downloadAudioTrack, showToast]);

  const startDownload = useCallback(async (epNum, selectedServer, allServers = null) => {
    setServerPickerData(null);
    if (!anime?.id || !epNum || !selectedServer) return;
    downloadCancelledRef.current = false;
    abortControllerRef.current = new AbortController();
    const isCancelled = () => downloadCancelledRef.current || abortControllerRef.current?.signal?.aborted;

    setQualityPickerData({
      episode: epNum,
      loading: true,
      variants: [],
      onSelect: () => {},
      onCancel: (ep) => cancelActiveDownload(ep ?? epNum),
    });

    const chosenTrack = selectedServer?.type === 'dub' ? 'dub' : (downloadAudioTrack === 'dub' ? 'dub' : 'sub');
    const taskId = `${anime.id}_${epNum}_${chosenTrack}`;
    const epKey = `${epNum}_${chosenTrack}`;

    const serverQueue = [
      selectedServer,
      ...(allServers || []).filter(s => {
        if (!isDownloadable(s) || s.name === selectedServer.name) return false;
        return selectedServer.type === 'dub' ? s.type === 'dub' : (s.type || 'sub') === 'sub';
      }),
    ];

    let lastError = null;
    for (let attempt = 0; attempt < serverQueue.length; attempt++) {
      if (isCancelled()) { setQualityPickerData(null); return; }
      const srv = serverQueue[attempt];
      try {
        let finalUrl = srv.videoUrl;
        let referer = srv.referer || '';
        let subtitles = srv.subtitles || [];
        let srvQualities = srv.qualities || [];

        if (!finalUrl || !isDirectStreamUrl(finalUrl) || !srv.isHLS) {
          try {
            const resolved = await resolveSingleServer(srv, anime, epNum);
            if (resolved?.videoUrl && isDirectStreamUrl(resolved.videoUrl)) {
              finalUrl = resolved.videoUrl;
              referer = resolved.referer || referer;
              if (resolved.subtitles?.length) subtitles = resolved.subtitles;
              if (resolved.qualities?.length) srvQualities = resolved.qualities;
            }
          } catch (_) {}
        }

        if (srv.isPlaceholder && (!finalUrl || !finalUrl.includes('.m3u8'))) {
          const resolved = await resolvePlaceholderServer(anime, epNum, srv.name, srv.type);
          if (resolved) {
            finalUrl = resolved.videoUrl;
            referer = resolved.referer || referer;
            if (resolved.subtitles?.length) subtitles = resolved.subtitles;
          }
        }

        if ((!finalUrl || !finalUrl.includes('.m3u8')) && srv.embedUrl) {
          let embedOrigin = referer;
          try { embedOrigin = new URL(srv.embedUrl).origin + '/'; } catch (_) {}
          try {
            const direct = await scrapeEmbedDirectly(srv.embedUrl, embedOrigin);
            const dUrl = typeof direct === 'object' ? (direct.streamUrl || direct.videoUrl || direct.url) : direct;
            if (dUrl) finalUrl = dUrl;
            if (direct?.referer) referer = direct.referer;
            if (direct?.subtitles?.length) subtitles = direct.subtitles;
          } catch (_) {}

          if (!finalUrl || !finalUrl.includes('.m3u8')) {
            try {
              const scraped = await scrapeEmbedNative(srv.embedUrl, embedOrigin);
              const sUrl = typeof scraped === 'object' ? (scraped.streamUrl || scraped.videoUrl || scraped.url) : scraped;
              if (sUrl) finalUrl = sUrl;
              if (scraped?.referer) referer = scraped.referer;
              if (scraped?.subtitles?.length) subtitles = scraped.subtitles;
            } catch (_) {}
          }
        }

        if (!finalUrl || !isDirectStreamUrl(finalUrl)) {
          lastError = new Error(`Server ${srv.name} returned non-stream URL`);
          continue;
        }

        if (srv.embedUrl?.includes('vidmoly')) referer = 'https://vidmoly.to/';
        else if (srv.embedUrl?.includes('otakuhg')) referer = 'https://otakuhg.site/';
        else if (srv.embedUrl?.includes('otakuvid')) referer = 'https://otakuvid.online/';
        else if (srv.embedUrl?.includes('bibiemb')) referer = 'https://bibiemb.xyz/';
        else if (srv.embedUrl && (srv.embedUrl.includes('megaplay') || srv.embedUrl.includes('megacloud') || srv.embedUrl.includes('anineko'))) {
          referer = 'https://megaplay.buzz/';
        } else if (!referer && srv.embedUrl) {
          try { referer = new URL(srv.embedUrl).origin + '/'; } catch (_) {}
        }

        let qualities = [];
        try {
          qualities = await Promise.race([
            parseMasterPlaylistQualities(finalUrl, null, referer),
            new Promise(res => setTimeout(() => res([]), 3200)),
          ]);
        } catch (_) {}

        if (isCancelled()) return;

        let variants;
        if (qualities.length > 0) {
          variants = qualities.map(q => ({
            label: q.name,
            url: q.url,
            masterUrl: q.masterUrl || finalUrl,
            hasSeparateAudio: Boolean(q.hasSeparateAudio),
          }));
        } else if (srvQualities.length > 0) {
          variants = srvQualities.map(q => ({
            label: q.label || 'HD',
            url: q.url,
            masterUrl: finalUrl,
            hasSeparateAudio: false,
          }));
        } else if (finalUrl.includes('.m3u8')) {
          variants = [{ label: 'HD (Auto)', url: finalUrl, masterUrl: finalUrl, hasSeparateAudio: false }];
        } else {
          variants = [{ label: 'Default HD', url: finalUrl, masterUrl: finalUrl, hasSeparateAudio: false }];
        }

        setQualityPickerData({
          episode: epNum,
          loading: false,
          variants,
          onSelect: async (chosenVariant) => {
            if (isCancelled()) return;
            setQualityPickerData(null);
            setDownloadProgress(prev => ({ ...prev, [taskId]: 0, [epKey]: 0 }));
            showToast?.(`Starting download for Ep ${epNum}...`);
            try {
              // When the master playlist uses separated #EXT-X-MEDIA:TYPE=AUDIO tracks, pass the master URL
              // (with chosenVariant.label -> preferredHeight) so native downloads BOTH video AND audio streams!
              const targetDownloadUrl = (chosenVariant.hasSeparateAudio && chosenVariant.masterUrl)
                ? chosenVariant.masterUrl
                : chosenVariant.url;
              const isHls = targetDownloadUrl.includes('.m3u8') ||
                (!targetDownloadUrl.toLowerCase().includes('.mp4') && srv.isHLS !== false);

              let effectiveSubs = subtitles.length > 0 ? subtitles : (srv.subtitles || []);
              let cachedSubs = getEpisodeSubtitles(anime?.id, epNum);
              if (effectiveSubs.length === 0 && (!cachedSubs || cachedSubs.length === 0)) {
                try {
                  const fetchedSubs = await Promise.race([
                    fetchSubtitlesForEpisode(anime, epNum, srv),
                    new Promise((res) => setTimeout(() => res([]), 4500)),
                  ]);
                  if (Array.isArray(fetchedSubs) && fetchedSubs.length > 0) {
                    cachedSubs = fetchedSubs;
                  }
                } catch (_) {}
              }

              const dualSubtitles = buildDualDownloadSubtitles({
                currentSubtitles: effectiveSubs,
                currentServer: srv,
                allServers: allServers || [],
                cachedSubtitles: cachedSubs,
              });

              await downloadManager.startDownload({
                anime,
                episode: epNum,
                streamUrl: targetDownloadUrl,
                referer,
                subtitles: dualSubtitles,
                audioTrack: chosenTrack,
                quality: chosenVariant.label,
                isHls,
                onProgress: (p, status) => {
                  if (status === 'completed' || status === 'error' || status === 'cancelled') {
                    setDownloadProgress(prev => {
                      if (!(taskId in prev) && !(epKey in prev)) return prev;
                      const next = { ...prev };
                      delete next[taskId];
                      delete next[epKey];
                      return next;
                    });
                  } else {
                    setDownloadProgress(prev => ({ ...prev, [taskId]: p, [epKey]: p }));
                  }
                },
              });
              showToast?.(`Episode ${epNum} download queued!`);
            } catch (err) {
              showToast?.(`Download failed: ${err.message}`);
            }
          },
          onCancel: (ep) => cancelActiveDownload(ep ?? epNum),
        });
        return;
      } catch (err) {
        lastError = err;
      }
    }

    if (!isCancelled()) {
      setQualityPickerData(null);
      showToast?.(`Failed to start download: ${lastError?.message || 'Unknown error'}`);
    }
  }, [anime, downloadAudioTrack, showToast, cancelActiveDownload]);

  return {
    downloadModalOpen,
    setDownloadModalOpen,
    downloadProgress,
    downloadAudioTrack,
    setDownloadAudioTrack,
    downloadedSet,
    failedSet,
    serverPickerData,
    setServerPickerData,
    qualityPickerData,
    setQualityPickerData,
    handleDownloadClick,
    startDownload,
    cancelActiveDownload,
  };
}
