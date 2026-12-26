import { DeviceEventEmitter } from 'react-native';
import { getAniPlayNative } from './nativeHttp.js';
import { getTitle } from '../api/anilist.js';
import { normalizeResolutionLabel } from './animeStreamUtils.js';

const STORAGE_KEY = 'aniplay_downloads_v2';

class DownloadManager {
  constructor() {
    this.downloads = this._load();
    this.listeners = new Set();
    this._activeCallbacks = new Map();
    this._nativeSub = null;
    this._lastSavedProgress = new Map();
    this._attachNativeListener();
  }

  reloadFromStorage() {
    const hydrated = this._load();
    // Preserve any active tasks started in the current session
    const merged = { ...hydrated };
    Object.entries(this.downloads || {}).forEach(([k, v]) => {
      if (v && (v.status === 'downloading' || !merged[k])) {
        merged[k] = v;
      }
    });
    this.downloads = merged;
    this._emit(null);
    return this.downloads;
  }

  _load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      // Convert stale 'downloading' states left over from force-kill into 'error'
      Object.values(parsed).forEach(d => {
        if (d && d.status === 'downloading') {
          d.status = 'error';
          d.error = 'Interrupted by app restart';
        }
      });
      return parsed;
    } catch {
      return {};
    }
  }

  _save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.downloads));
    } catch (_) {}
  }

  _emit(payload = null) {
    this.listeners.forEach(cb => {
      try { cb(payload); } catch (_) {}
    });
  }

  _attachNativeListener() {
    if (this._nativeSub) return;
    this._nativeSub = DeviceEventEmitter.addListener('downloadProgress', (evt) => {
      if (!evt?.taskId) return;
      const item = this.downloads[evt.taskId];
      if (!item) return;

      item.progress = Number(evt.progress ?? item.progress ?? 0);
      item.status = evt.status || item.status;
      if (evt.downloadedBytes) item.downloadedBytes = evt.downloadedBytes;
      if (evt.totalBytes) item.totalBytes = evt.totalBytes;
      if (evt.filePath) item.filePath = evt.filePath;
      if (evt.subtitlePath) item.subtitlePath = evt.subtitlePath;
      if (evt.publicSubtitlePath) item.publicSubtitlePath = evt.publicSubtitlePath;
      if (evt.subtitlePathsJson && typeof evt.subtitlePathsJson === 'string') {
        try {
          const parsedPaths = JSON.parse(evt.subtitlePathsJson);
          if (Array.isArray(parsedPaths) && Array.isArray(item.subtitles)) {
            const nextSubs = item.subtitles.map((s) => (s ? { ...s } : s));
            parsedPaths.forEach((p) => {
              if (p && Number.isInteger(p.idx) && nextSubs[p.idx] && p.localPath) {
                nextSubs[p.idx].localPath = p.localPath;
              }
            });
            item.subtitles = nextSubs;
          }
        } catch (_) {}
      }
      if (evt.error) item.error = evt.error;
      if (typeof evt.statusText === 'string') item.statusText = evt.statusText;
      if (Number(evt.videoWidth) > 0 || Number(evt.videoHeight) > 0) {
        const realLabel = normalizeResolutionLabel(Number(evt.videoWidth) || 0, Number(evt.videoHeight) || 0);
        if (realLabel) item.quality = realLabel;
      }

      if (item.status === 'completed' || item.status === 'error' || item.status === 'cancelled') {
        item.statusText = '';
        this._lastSavedProgress.delete(evt.taskId);
        if (item.status === 'cancelled') {
          delete this.downloads[evt.taskId];
        }
        this._save();
        const cb = this._activeCallbacks.get(evt.taskId);
        if (cb) {
          cb(item.progress, item.status, item);
          this._activeCallbacks.delete(evt.taskId);
        }
        this._emit(item);
      } else {
        const lastPct = this._lastSavedProgress.get(evt.taskId) ?? -10;
        if (item.progress - lastPct >= 10) {
          this._lastSavedProgress.set(evt.taskId, item.progress);
          this._save();
        }
        const cb = this._activeCallbacks.get(evt.taskId);
        if (cb) cb(item.progress, 'downloading', item);
        this._emit(item);
      }
    });
  }

  resolvePlayableUri(filePath) {
    if (!filePath || typeof filePath !== 'string') return null;
    if (
      filePath.startsWith('content://') ||
      filePath.startsWith('file://') ||
      filePath.startsWith('http://') ||
      filePath.startsWith('https://')
    ) {
      return filePath;
    }
    return `file://${filePath}`;
  }

  subscribe(cb) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  getDownloadsList() {
    return Object.values(this.downloads).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  getDownload(animeId, episode, track = 'sub') {
    return this.downloads[`${animeId}_${episode}_${track}`] || null;
  }

  isDownloaded(animeId, episode, track = 'sub') {
    const d = this.getDownload(animeId, episode, track);
    return d?.status === 'completed' && Boolean(d.filePath);
  }

  getDownloadedEpisode(animeId, episode, track = null) {
    if (track) {
      const d = this.getDownload(animeId, episode, track);
      if (d?.status === 'completed' && d.filePath) return d;
    }
    const sub = this.getDownload(animeId, episode, 'sub');
    if (sub?.status === 'completed' && sub.filePath) return sub;
    const dub = this.getDownload(animeId, episode, 'dub');
    if (dub?.status === 'completed' && dub.filePath) return dub;
    return null;
  }

  async startDownload({
    anime,
    episode,
    streamUrl,
    referer = '',
    subtitles = [],
    audioTrack = 'sub',
    quality = 'HD',
    isHls = true,
    onProgress = null,
  }) {
    const Native = getAniPlayNative();
    if (!Native?.downloadEpisode) {
      throw new Error('Native download module unavailable');
    }

    const track = audioTrack === 'dub' ? 'dub' : 'sub';
    const taskId = `${anime.id}_${episode}_${track}`;
    const title = getTitle(anime);
    const safeTitle = title.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 48);
    const fileName = `${safeTitle}_ep${episode}_${track}_${anime.id}`;

    const validSubtitles = (subtitles || []).filter((s) => {
      const url = String(s?.file || s?.url || '').toLowerCase();
      const lbl = `${s?.label || ''} ${s?.lang || ''}`.toLowerCase();
      return Boolean(url) && !url.includes('thumbnails.vtt') && !lbl.includes('thumbnail') && !lbl.includes('sprite');
    });

    const entry = {
      id: taskId,
      taskId,
      animeId: anime.id,
      animeTitle: title,
      episode: Number(episode),
      track,
      quality,
      streamUrl,
      isHls: Boolean(isHls),
      coverImage: anime?.coverImage?.large || anime?.coverImage?.medium || '',
      bannerImage: anime?.bannerImage || anime?.coverImage?.extraLarge || '',
      format: anime?.format || 'TV',
      status: 'downloading',
      progress: 0,
      filePath: null,
      subtitlePath: null,
      publicSubtitlePath: null,
      subtitles: validSubtitles,
      referer,
      downloadedBytes: 0,
      totalBytes: 0,
      createdAt: Date.now(),
      error: null,
    };

    this.downloads[taskId] = entry;
    if (onProgress) this._activeCallbacks.set(taskId, onProgress);
    this._save();
    this._emit(entry);

    const engSub = validSubtitles.find(s =>
      (s.label || '').toLowerCase().includes('eng') && s.subType !== 'signs'
    ) || validSubtitles.find(s =>
      (s.label || '').toLowerCase().includes('eng') || s.default
    ) || validSubtitles[0];

    const subCandidates = validSubtitles
      .slice(0, 6)
      .map((s, idx) => ({
        idx,
        label: s?.label || s?.lang || `Sub ${idx + 1}`,
        url: s?.file || s?.url || '',
        referer: s?.referer || referer || '',
      }))
      .filter((s) => Boolean(s.url));

    const parsedPrefHeight = parseInt(String(quality || ''), 10);
    const preferredHeight = Number.isFinite(parsedPrefHeight) && parsedPrefHeight > 0 ? parsedPrefHeight : 0;

    await Native.downloadEpisode(
      taskId,
      streamUrl,
      referer || '',
      fileName,
      Boolean(isHls),
      engSub?.file || '',
      preferredHeight,
      track,
      engSub?.referer || referer || '',
      JSON.stringify(subCandidates)
    );
    return entry;
  }

  async cancelDownload(animeId, episode, track = 'sub') {
    const taskId = `${animeId}_${episode}_${track}`;
    const Native = getAniPlayNative();
    if (Native?.cancelDownload) {
      await Native.cancelDownload(taskId).catch(() => {});
    }
    this._activeCallbacks.delete(taskId);
    delete this.downloads[taskId];
    this._save();
    this._emit({ taskId, status: 'cancelled' });
  }

  async removeDownload(taskId) {
    const entry = this.downloads[taskId];
    const Native = getAniPlayNative();
    if (entry?.filePath && Native?.deleteLocalFile) {
      await Native.deleteLocalFile(entry.filePath).catch(() => {});
    }
    const pathsToDelete = new Set();
    if (entry?.subtitlePath) pathsToDelete.add(entry.subtitlePath);
    if (entry?.publicSubtitlePath) pathsToDelete.add(entry.publicSubtitlePath);
    if (Array.isArray(entry?.subtitles)) {
      entry.subtitles.forEach((s) => {
        if (s?.localPath) pathsToDelete.add(s.localPath);
      });
    }
    if (Native?.deleteLocalFile) {
      for (const p of pathsToDelete) {
        await Native.deleteLocalFile(p).catch(() => {});
      }
    }
    delete this.downloads[taskId];
    this._save();
    this._emit({ taskId, status: 'removed' });
  }
}

export const downloadManager = new DownloadManager();
