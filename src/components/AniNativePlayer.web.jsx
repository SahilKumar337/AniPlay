import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Dimensions,
  ActivityIndicator,
  Pressable,
} from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  cancelAnimation,
} from 'react-native-reanimated';
import Hls from 'hls.js';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getAniPlayNative, CapacitorHttp } from '../utils/nativeHttp.js';
import { resetPlaybackBufferState, updatePlaybackBufferState } from '../utils/playbackBandwidthGate.js';
import { normalizeResolutionLabel } from '../utils/animeStreamUtils.js';
import { fetchAccurateSkipTimes, sanitizeSkipInterval } from '../api/skipTimes.js';
import { HERO_SHIFT_EASE } from './MotionPrimitives.jsx';
import { COLORS, FONTS, TYPE } from '../constants/theme.js';
import {
  createHudPctStore,
  createPlayerClockStore,
  findDefaultEnglishSubtitleIndex,
  parseSubtitles,
  subtitleCueCache,
  SUBTITLE_CACHE_MAX,
  resolveSubtitleFontSize,
} from './player/playerUtils.js';
import PlayerGlassSurface from './player/PlayerGlassSurface.jsx';
import PlayerSubtitleOverlay from './player/PlayerSubtitleOverlay.jsx';
import PlayerSkipOverlay from './player/PlayerSkipOverlay.jsx';
import PlayerSwipeHud from './player/PlayerSwipeHud.jsx';
import PlayerUpNextOverlay from './player/PlayerUpNextOverlay.jsx';
import PlayerSettingsModal from './player/PlayerSettingsModal.jsx';
import PlayerControlsOverlay from './player/PlayerControlsOverlay.jsx';

export default function AniNativePlayer({
  streamUrl,
  headers = {},
  audioTrack = 'sub',
  title = 'Anime Episode',
  loading = false,
  isOffline = false,
  fullscreen = false,
  transitioningOut = false,
  surfaceReady = true,
  closing = false,
  viewportWidth = 0,
  viewportHeight = 0,
  onFullscreenChange,
  savedResumeTime = 0,
  onProgress,
  onBack,
  onNextEpisode,
  onPrevEpisode,
  hasNextEpisode = false,
  hasPrevEpisode = false,
  nextEpisodeInfo = null,
  onPrepareNextEpisode = null,
  onPictureInPictureChange = null,
  subtitles = [],
  localSubtitlePath = null,
  animeInfo = null,
  episode = null,
  introInterval = null,
  outroInterval = null,
  onShowToast = null,
  onStreamError = null,
  onTokenExpired = null,
  onStreamQoE = null,
  standbyStream = null,
  onUpdateSubtitleSetting = null,
  settings = {},
  accentColor = COLORS.accent,
}) {
  const insets = useSafeAreaInsets();
  const initialWin = Dimensions.get('window');
  const effViewportW = viewportWidth > 0 ? viewportWidth : initialWin.width;
  const effViewportH = viewportHeight > 0 ? viewportHeight : initialWin.height;
  const [boxSize, setBoxSize] = useState(() => ({
    width: effViewportW,
    height: fullscreen ? effViewportH : Math.min(Math.round(effViewportH * 0.52), 520),
  }));

  const [controlsVisible, setControlsVisible] = useState(true);
  const controlsVisibleRef = useRef(controlsVisible);
  controlsVisibleRef.current = controlsVisible;
  const [touchLocked, setTouchLocked] = useState(false);
  const [isPlaying, setIsPlaying] = useState(settings?.autoPlay !== false);
  const [duration, setDuration] = useState(0);
  const [isBuffering, setIsBuffering] = useState(Boolean(streamUrl));
  const [isSeeking, setIsSeeking] = useState(false);
  const [waitingFirstFrame, setWaitingFirstFrame] = useState(Boolean(streamUrl));
  const [upNextVisible, setUpNextVisible] = useState(false);
  const [fitMode, setFitMode] = useState('contain');
  const [fitToast, setFitToast] = useState(null);
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0);
  const [subDelay, setSubDelay] = useState(0);
  const [panelMode, setPanelMode] = useState(null);
  const lastPanelModeRef = useRef('quality');
  if (panelMode) lastPanelModeRef.current = panelMode;
  const activePanel = panelMode || lastPanelModeRef.current;

  const [videoQualities, setVideoQualities] = useState([]);
  const videoQualitiesRef = useRef([]);
  videoQualitiesRef.current = videoQualities;
  const [selectedQuality, setSelectedQuality] = useState('auto');
  const [activeVideoRes, setActiveVideoRes] = useState('');
  const [doubleTapFeedback, setDoubleTapFeedback] = useState(null);
  const [selectedSubIdx, setSelectedSubIdx] = useState(() =>
    localSubtitlePath ? 0 : findDefaultEnglishSubtitleIndex(subtitles)
  );
  const manualSubPickRef = useRef(false);
  const [subCues, setSubCues] = useState([]);
  const [skipTimes, setSkipTimes] = useState({ intro: null, outro: null, source: 'none' });
  const skipReqIdRef = useRef(0);

  const [resolvedPlayableUrl, setResolvedPlayableUrl] = useState('');
  const videoElRef = useRef(null);
  const hlsRef = useRef(null);

  const clockStoreRef = useRef(null);
  if (!clockStoreRef.current) clockStoreRef.current = createPlayerClockStore();
  const clockStore = clockStoreRef.current;

  const hudPctStoreRef = useRef(null);
  if (!hudPctStoreRef.current) hudPctStoreRef.current = createHudPctStore();
  const hudPctStore = hudPctStoreRef.current;

  const hideTimerRef = useRef(null);
  const hoverLeaveTimerRef = useRef(null);
  const lastMouseWakeRef = useRef(0);
  const isSeekingRef = useRef(false);
  isSeekingRef.current = isSeeking;
  const fitToastTimerRef = useRef(null);
  const dtTimerRef = useRef(null);
  const resumeAppliedRef = useRef(false);
  const lastProgressSentRef = useRef(0);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const userPausedRef = useRef(settings?.autoPlay === false);
  const streamErrorFiredRef = useRef(false);

  const streamUrlRef = useRef(streamUrl || '');
  streamUrlRef.current = streamUrl || '';
  const headersRef = useRef(headers);
  headersRef.current = headers;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const savedResumeTimeRef = useRef(savedResumeTime);
  savedResumeTimeRef.current = savedResumeTime;
  const playbackSpeedRef = useRef(playbackSpeed);
  playbackSpeedRef.current = playbackSpeed;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const hasNextEpisodeRef = useRef(hasNextEpisode);
  hasNextEpisodeRef.current = hasNextEpisode;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onNextEpisodeRef = useRef(onNextEpisode);
  onNextEpisodeRef.current = onNextEpisode;
  const onPrepareNextEpisodeRef = useRef(onPrepareNextEpisode);
  onPrepareNextEpisodeRef.current = onPrepareNextEpisode;
  const audioTrackRef = useRef(audioTrack || 'sub');
  audioTrackRef.current = audioTrack || 'sub';
  const onStreamErrorRef = useRef(onStreamError);
  onStreamErrorRef.current = onStreamError;
  const onTokenExpiredRef = useRef(onTokenExpired);
  onTokenExpiredRef.current = onTokenExpired;
  const onStreamQoERef = useRef(onStreamQoE);
  onStreamQoERef.current = onStreamQoE;
  const qoeSessionRef = useRef({ streamUrl: '', startedAt: 0, firstFrameAt: 0, rebufferCount: 0, fatal: false, reported: false });
  const onFullscreenChangeRef = useRef(onFullscreenChange);
  onFullscreenChangeRef.current = onFullscreenChange;
  const onShowToastRef = useRef(onShowToast);
  onShowToastRef.current = onShowToast;

  const hudModeSV = useSharedValue(0);
  const hudPctSV = useSharedValue(0.6);
  const hudOpacitySV = useSharedValue(0);
  const liveBrightnessSV = useSharedValue(1);
  const liveVolumeSV = useSharedValue(1);
  const ctrlOpacity = useSharedValue(1);
  const veilOpacity = useSharedValue(loading || !streamUrl ? 1 : 0);

  const veilAnimStyle = useAnimatedStyle(() => ({ opacity: veilOpacity.value }));
  const controlsAnimStyle = useAnimatedStyle(() => ({ opacity: ctrlOpacity.value }));

  const skipSec = settings?.skipTimeSec || 10;
  const subFontSize = resolveSubtitleFontSize(settings?.subtitleFontSize ?? settings?.subtitleSize);

  const introRange = useMemo(() => {
    const seg = skipTimes?.intro;
    return seg && seg.end > seg.start ? { start: seg.start, end: seg.end } : null;
  }, [skipTimes]);

  const outroRange = useMemo(() => {
    const seg = skipTimes?.outro;
    return seg && seg.end > seg.start ? { start: seg.start, end: seg.end } : null;
  }, [skipTimes]);

  const showLoadingVeil = Boolean(loading || !streamUrl || waitingFirstFrame || upNextVisible);
  const showBufferingSpinner = Boolean(
    !upNextVisible && (loading || !streamUrl || waitingFirstFrame || isBuffering || isSeeking)
  );

  useEffect(() => {
    cancelAnimation(veilOpacity);
    veilOpacity.value = withTiming(showLoadingVeil ? 1 : 0, {
      duration: showLoadingVeil ? 120 : 220,
      easing: HERO_SHIFT_EASE,
    });
  }, [showLoadingVeil, veilOpacity]);

  useEffect(() => {
    cancelAnimation(ctrlOpacity);
    ctrlOpacity.value = withTiming(controlsVisible ? 1 : 0, {
      duration: controlsVisible ? 160 : 200,
      easing: HERO_SHIFT_EASE,
    });
  }, [controlsVisible, ctrlOpacity]);

  const resetHideTimer = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    if (!isPlayingRef.current || panelMode) return;
    hideTimerRef.current = setTimeout(() => {
      setControlsVisible(false);
    }, 3400);
  }, [panelMode]);

  useEffect(() => {
    if (controlsVisible) resetHideTimer();
    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
    };
  }, [controlsVisible, isPlaying, panelMode, resetHideTimer]);

  const handleStageMouseMove = useCallback(() => {
    if (hoverLeaveTimerRef.current) {
      clearTimeout(hoverLeaveTimerRef.current);
      hoverLeaveTimerRef.current = null;
    }
    if (!controlsVisibleRef.current) {
      setControlsVisible(true);
      lastMouseWakeRef.current = Date.now();
      resetHideTimer();
      return;
    }
    const now = Date.now();
    if (now - lastMouseWakeRef.current >= 150) {
      lastMouseWakeRef.current = now;
      resetHideTimer();
    }
  }, [resetHideTimer]);

  const handleStageMouseLeave = useCallback(() => {
    if (hoverLeaveTimerRef.current) clearTimeout(hoverLeaveTimerRef.current);
    if (!isPlayingRef.current || panelMode || isSeekingRef.current) return;
    hoverLeaveTimerRef.current = setTimeout(() => {
      if (isPlayingRef.current && !isSeekingRef.current) {
        setControlsVisible(false);
      }
    }, 350);
  }, [panelMode]);

  // Sync window fullscreen with Electron BrowserWindow
  const prevFsRef = useRef(false);
  useEffect(() => {
    const Native = getAniPlayNative();
    if (prevFsRef.current !== Boolean(fullscreen)) {
      prevFsRef.current = Boolean(fullscreen);
      Native?.setPlayerWindowMode?.(Boolean(fullscreen))?.catch?.(() => {});
    }
    return () => {
      if (prevFsRef.current) {
        prevFsRef.current = false;
        Native?.setPlayerWindowMode?.(false)?.catch?.(() => {});
      }
    };
  }, [fullscreen]);

  // Resolve remote/local URL through desktop local media proxy so Referer & local files play seamlessly
  const headersKey = useMemo(() => JSON.stringify(headers || {}), [headers]);
  useEffect(() => {
    let cancelled = false;
    streamErrorFiredRef.current = false;
    resumeAppliedRef.current = false;
    setVideoQualities([]);
    setSelectedQuality('auto');
    setActiveVideoRes('');
    setUpNextVisible(false);

    if (!streamUrl) {
      setResolvedPlayableUrl('');
      setWaitingFirstFrame(false);
      setIsBuffering(false);
      return undefined;
    }

    qoeSessionRef.current = {
      streamUrl: streamUrl || '',
      startedAt: Date.now(),
      firstFrameAt: 0,
      rebufferCount: 0,
      fatal: false,
      reported: false,
    };
    setWaitingFirstFrame(true);
    setIsBuffering(true);
    clockStore.reset();
    currentTimeRef.current = 0;
    durationRef.current = 0;

    (async () => {
      const Native = getAniPlayNative();
      const hdrs = headersRef.current || {};
      const refStr =
        typeof hdrs === 'string' ? hdrs : hdrs.Referer || hdrs.referer || '';
      const isLocal = Boolean(
        isOffline ||
          streamUrl.startsWith('file://') ||
          /^[a-zA-Z]:[\\/]/.test(streamUrl)
      );
      if (typeof Native?.getPlayableStreamUrl === 'function') {
        const prefAudio = audioTrackRef.current === 'dub' ? 'en' : 'ja';
        const proxied = await Native.getPlayableStreamUrl(streamUrl, refStr, isLocal, prefAudio).catch(
          () => streamUrl
        );
        if (!cancelled) setResolvedPlayableUrl(proxied || streamUrl);
      } else if (!cancelled) {
        setResolvedPlayableUrl(streamUrl);
      }
    })();

    return () => {
      cancelled = true;
      const q = qoeSessionRef.current;
      if (q && q.streamUrl && !q.reported && !isOffline) {
        const watched = currentTimeRef.current || 0;
        if (q.fatal || q.rebufferCount > 0 || (q.firstFrameAt > 0 && watched >= 5)) {
          q.reported = true;
          onStreamQoERef.current?.({
            streamUrl: q.streamUrl,
            ttfbMs: q.firstFrameAt > q.startedAt ? q.firstFrameAt - q.startedAt : 0,
            rebufferCount: q.rebufferCount,
            fatal: q.fatal,
            durationSec: watched,
          });
        }
      }
    };
  }, [streamUrl, headersKey, isOffline, clockStore]);

  // Register standby CDN stream cleanly without resetting active playback
  useEffect(() => {
    if (!streamUrl || !standbyStream?.url) return;
    if (standbyStream.primaryUrl && standbyStream.primaryUrl !== streamUrl) return;
    getAniPlayNative()?.setStandbyStream?.(streamUrl, standbyStream.url, standbyStream.referer || '');
  }, [streamUrl, standbyStream?.url, standbyStream?.referer, standbyStream?.primaryUrl]);

  // Switch multi-audio track seamlessly on desktop Hls.js when audioTrack toggles
  useEffect(() => {
    const hls = hlsRef.current;
    const tracks = hls?.audioTracks;
    if (!hls || !Array.isArray(tracks) || tracks.length <= 1) return;
    const wantDub = audioTrack === 'dub';
    const matchIdx = tracks.findIndex((t) => {
      const lang = String(t.lang || '').toLowerCase();
      const name = String(t.name || '').toLowerCase();
      return wantDub
        ? (lang === 'en' || lang === 'eng' || lang.startsWith('en-') || name.includes('english') || name === 'dub')
        : (lang === 'ja' || lang === 'jp' || lang === 'jpn' || lang.startsWith('ja-') || name.includes('japanese'));
    });
    if (matchIdx >= 0 && hls.audioTrack !== matchIdx) {
      hls.audioTrack = matchIdx;
    }
  }, [audioTrack]);

  const handlePlayUpNextNow = useCallback(() => {
    cancelAnimation(veilOpacity);
    veilOpacity.value = 1;
    qoeSessionRef.current = {
      streamUrl: streamUrl || '',
      startedAt: Date.now(),
      firstFrameAt: 0,
      rebufferCount: 0,
      fatal: false,
      reported: false,
    };
    setWaitingFirstFrame(true);
    setUpNextVisible(false);
    onPrepareNextEpisodeRef.current?.();
    onNextEpisodeRef.current?.();
  }, [veilOpacity]);

  const handleCancelUpNext = useCallback(() => {
    setUpNextVisible(false);
    setWaitingFirstFrame(false);
    setIsBuffering(false);
    setIsSeeking(false);
    setControlsVisible(true);
  }, []);

  const triggerUpNext = useCallback(() => {
    if (!hasNextEpisodeRef.current || !onNextEpisodeRef.current) return;
    try { videoElRef.current?.pause(); } catch (_) {}
    onPrepareNextEpisodeRef.current?.();
    setControlsVisible(false);
    setPanelMode(null);
    setUpNextVisible(true);
  }, []);

  // Attach hls.js or native <video> source cleanly
  useEffect(() => {
    const video = videoElRef.current;
    if (!video || !resolvedPlayableUrl || !surfaceReady || closing) {
      resetPlaybackBufferState();
      if (hlsRef.current) {
        try { hlsRef.current.destroy(); } catch (_) {}
        hlsRef.current = null;
      }
      if (video) {
        try {
          video.pause();
          video.removeAttribute('src');
          video.load();
        } catch (_) {}
      }
      return undefined;
    }

    updatePlaybackBufferState({ bufferedAheadSec: 0, isBuffering: true, hasActiveUrl: true });

    if (hlsRef.current) {
      try { hlsRef.current.destroy(); } catch (_) {}
      hlsRef.current = null;
    }

    const applyPlaybackProps = () => {
      try {
        const rate = playbackSpeedRef.current || 1.0;
        video.preservesPitch = true;
        video.mozPreservesPitch = true;
        video.webkitPreservesPitch = true;
        video.playbackRate = rate;
      } catch (_) {}
    };

    const isHlsSource =
      resolvedPlayableUrl.includes('.m3u8') ||
      resolvedPlayableUrl.includes('/local-hls.m3u8') ||
      resolvedPlayableUrl.includes('/stream?');

    if (isHlsSource && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: 45,
        maxMaxBufferLength: 90,
        backBufferLength: 30,
        nudgeOffset: 0.15,
        nudgeMaxRetry: 5,
        fragLoadingTimeOut: 16000,
        fragLoadingMaxRetry: 4,
        fragLoadingRetryDelay: 700,
        manifestLoadingTimeOut: 12000,
        manifestLoadingMaxRetry: 4,
        levelLoadingTimeOut: 12000,
        levelLoadingMaxRetry: 4,
        abrEwmaDefaultEstimate: 1200000,
        abrBandWidthFactor: 0.75,
        abrBandWidthUpFactor: 0.65,
      });
      hlsRef.current = hls;
      hls.loadSource(resolvedPlayableUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
        const levels = Array.isArray(data?.levels) ? data.levels : [];
        const byLabel = new Map();
        levels.forEach((lvl, idx) => {
          const w = lvl.width || 0;
          const h = lvl.height || 0;
          const label = normalizeResolutionLabel(w, h) || (h > 0 ? `${h}p` : `Level ${idx + 1}`);
          const prevItem = byLabel.get(label);
          if (!prevItem || (lvl.bitrate || 0) > prevItem.bitrate) {
            byLabel.set(label, {
              key: label,
              label,
              width: w,
              height: h || parseInt(label, 10) || 0,
              levelIdx: idx,
              bitrate: lvl.bitrate || 0,
            });
          }
        });
        const qs = Array.from(byLabel.values()).sort((a, b) => (b.height || 0) - (a.height || 0));
        videoQualitiesRef.current = qs;
        setVideoQualities(qs);

        const defQ = settingsRef.current?.defaultQuality || 'Auto';
        if (defQ && defQ !== 'Auto') {
          const reqH = parseInt(defQ, 10) || 0;
          const asc = [...qs].filter((q) => q.height > 0).sort((a, b) => a.height - b.height);
          const match = qs.find((q) => q.key === defQ)
            || (reqH > 0 ? (asc.find((q) => q.height === reqH) || asc.filter((q) => q.height <= reqH).pop() || asc[0]) : null);
          if (match && Number.isFinite(match.levelIdx)) {
            hls.nextLevel = match.levelIdx;
            hls.currentLevel = match.levelIdx;
            setSelectedQuality(match.key);
            setActiveVideoRes(match.label);
          }
        }

        applyPlaybackProps();
        if (!userPausedRef.current) {
          video.play().catch(() => {});
        }
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_evt, data) => {
        const lvl = hls.levels?.[data?.level];
        if (!lvl) return;
        const lbl = normalizeResolutionLabel(lvl.width, lvl.height) || (lvl.height ? `${lvl.height}p` : '');
        if (lbl) setActiveVideoRes(lbl);
      });

      let recoverAttempts = 0;
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        const httpStatus = Number(data?.response?.code || 0);
        if ((httpStatus === 401 || httpStatus === 403 || httpStatus === 410) && onTokenExpiredRef.current && !streamErrorFiredRef.current) {
          streamErrorFiredRef.current = true;
          onTokenExpiredRef.current({
            reason: 'token_expired',
            status: httpStatus,
            time: currentTimeRef.current || savedResumeTimeRef.current || 0,
          });
          return;
        }
        if (!data?.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && recoverAttempts < 2) {
          recoverAttempts += 1;
          hls.recoverMediaError();
          return;
        }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && recoverAttempts < 1) {
          recoverAttempts += 1;
          hls.startLoad();
          return;
        }
        if (!streamErrorFiredRef.current) {
          streamErrorFiredRef.current = true;
          onStreamErrorRef.current?.(data?.details || 'Stream playback failed');
        }
      });
    } else {
      video.src = resolvedPlayableUrl;
      applyPlaybackProps();
      if (!userPausedRef.current) {
        video.play().catch(() => {});
      }
    }

    const onLoadedMetadata = () => {
      const d = Number(video.duration);
      if (Number.isFinite(d) && d > 0) {
        durationRef.current = d;
        setDuration(d);
        clockStore.update({ duration: d });
      }
      if (!resumeAppliedRef.current && savedResumeTimeRef.current > 3 && Number.isFinite(d) && savedResumeTimeRef.current < d - 5) {
        resumeAppliedRef.current = true;
        try {
          video.currentTime = savedResumeTimeRef.current;
        } catch (_) {}
      }
      applyPlaybackProps();
    };

    const onPlaying = () => {
      setWaitingFirstFrame(false);
      setIsBuffering(false);
      setIsSeeking(false);
      isPlayingRef.current = true;
      setIsPlaying(true);
      if (qoeSessionRef.current.firstFrameAt <= 0 && qoeSessionRef.current.streamUrl) {
        qoeSessionRef.current.firstFrameAt = Date.now();
      }
      updatePlaybackBufferState({ isBuffering: false, hasActiveUrl: true });
      applyPlaybackProps();
    };

    const onPause = () => {
      isPlayingRef.current = false;
      setIsPlaying(false);
      if (onProgressRef.current && streamUrlRef.current && currentTimeRef.current > 2) {
        onProgressRef.current(currentTimeRef.current, durationRef.current || 0);
      }
    };

    const onWaiting = () => {
      setIsBuffering(true);
      if (qoeSessionRef.current.firstFrameAt > 0 && !isSeekingRef.current) {
        qoeSessionRef.current.rebufferCount += 1;
      }
      updatePlaybackBufferState({ isBuffering: true, hasActiveUrl: true });
    };
    const onCanPlay = () => {
      setWaitingFirstFrame(false);
      setIsBuffering(false);
      setIsSeeking(false);
      updatePlaybackBufferState({ isBuffering: false, hasActiveUrl: true });
    };

    const onTimeUpdate = () => {
      const cur = Number(video.currentTime || 0);
      const dur = Number(video.duration || durationRef.current || 0);
      currentTimeRef.current = cur;
      if (dur > 0 && Math.abs(dur - durationRef.current) > 0.5) {
        durationRef.current = dur;
        setDuration(dur);
      }
      let bufEnd = cur;
      try {
        if (video.buffered && video.buffered.length > 0) {
          bufEnd = video.buffered.end(video.buffered.length - 1);
        }
      } catch (_) {}
      clockStore.update({ currentTime: cur, bufferedTime: bufEnd, duration: dur || durationRef.current });
      updatePlaybackBufferState({
        bufferedAheadSec: Math.max(0, bufEnd - cur),
        hasActiveUrl: true,
      });

      const now = Date.now();
      if (onProgressRef.current && streamUrlRef.current && cur > 2 && now - lastProgressSentRef.current >= 10000) {
        lastProgressSentRef.current = now;
        onProgressRef.current(cur, dur || 0);
      }
    };

    const onEnded = () => {
      if (onProgressRef.current && streamUrlRef.current && durationRef.current > 2) {
        onProgressRef.current(durationRef.current, durationRef.current);
      }
      triggerUpNext();
    };

    const onError = () => {
      if (!isHlsSource && !streamErrorFiredRef.current) {
        streamErrorFiredRef.current = true;
        onStreamErrorRef.current?.('Video playback failed');
      }
    };

    const onLeavePiP = () => {
      onPictureInPictureChange?.(false);
    };

    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('durationchange', onLoadedMetadata);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('pause', onPause);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('ended', onEnded);
    video.addEventListener('error', onError);
    video.addEventListener('leavepictureinpicture', onLeavePiP);

    return () => {
      resetPlaybackBufferState();
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('durationchange', onLoadedMetadata);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('error', onError);
      video.removeEventListener('leavepictureinpicture', onLeavePiP);
      if (onProgressRef.current && streamUrlRef.current && currentTimeRef.current > 2) {
        onProgressRef.current(currentTimeRef.current, durationRef.current || 0);
      }
      if (hlsRef.current) {
        try { hlsRef.current.destroy(); } catch (_) {}
        hlsRef.current = null;
      }
    };
  }, [resolvedPlayableUrl, surfaceReady, closing, clockStore, triggerUpNext, onPictureInPictureChange]);

  // Intro & outro skip intervals
  useEffect(() => {
    const reqId = ++skipReqIdRef.current;
    const immediateIntro = sanitizeSkipInterval(introInterval, 'intro', duration);
    const immediateOutro = sanitizeSkipInterval(outroInterval, 'outro', duration);
    if (immediateIntro || immediateOutro) {
      setSkipTimes({
        intro: immediateIntro,
        outro: immediateIntro && immediateOutro && immediateIntro.end > immediateOutro.start ? null : immediateOutro,
        source: 'stream',
      });
    }
    if (!streamUrl || duration < 60) return undefined;
    let cancelled = false;
    fetchAccurateSkipTimes({
      anime: animeInfo,
      episode,
      duration,
      streamIntro: introInterval,
      streamOutro: outroInterval,
    })
      .then((res) => {
        if (!cancelled && reqId === skipReqIdRef.current) setSkipTimes(res);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [streamUrl, animeInfo?.id, animeInfo?.idMal, episode, duration, introInterval?.start, introInterval?.end, outroInterval?.start, outroInterval?.end]);

  // Default English subtitle track selection + loading
  useEffect(() => {
    if (manualSubPickRef.current) return;
    if (localSubtitlePath) {
      setSelectedSubIdx(0);
      return;
    }
    const nextIdx = findDefaultEnglishSubtitleIndex(subtitles);
    setSelectedSubIdx((prev) => (prev === nextIdx ? prev : nextIdx));
  }, [subtitles, localSubtitlePath]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (selectedSubIdx === -1) {
        setSubCues([]);
        return;
      }
      const Native = getAniPlayNative();
      if (localSubtitlePath && selectedSubIdx === 0 && Native?.readTextFile) {
        const text = await Native.readTextFile(localSubtitlePath).catch(() => '');
        if (!cancelled && text) {
          setSubCues(parseSubtitles(text));
          return;
        }
      }
      const track = subtitles?.[selectedSubIdx];
      if (!track?.file) {
        setSubCues([]);
        return;
      }
      const cacheKey = track.file;
      if (subtitleCueCache.has(cacheKey)) {
        if (!cancelled) setSubCues(subtitleCueCache.get(cacheKey));
        return;
      }
      try {
        const resp = await CapacitorHttp.get({
          url: track.file,
          headers: track.referer ? { Referer: track.referer } : (headersRef.current || {}),
          connectTimeout: 8000,
          readTimeout: 8000,
        });
        if (!cancelled && typeof resp?.data === 'string') {
          const parsed = parseSubtitles(resp.data);
          if (subtitleCueCache.size >= SUBTITLE_CACHE_MAX) {
            const oldestKey = subtitleCueCache.keys().next().value;
            if (oldestKey) subtitleCueCache.delete(oldestKey);
          }
          subtitleCueCache.set(cacheKey, parsed);
          setSubCues(parsed);
        }
      } catch {
        if (!cancelled) setSubCues([]);
      }
    })();
    return () => { cancelled = true; };
  }, [subtitles, selectedSubIdx, localSubtitlePath, headersKey]);

  const togglePlay = useCallback(() => {
    const v = videoElRef.current;
    if (!v) return;
    if (v.paused) {
      userPausedRef.current = false;
      v.play().catch(() => {});
    } else {
      userPausedRef.current = true;
      v.pause();
    }
    setControlsVisible(true);
    resetHideTimer();
  }, [resetHideTimer]);

  const seekBy = useCallback(
    (deltaSec) => {
      const v = videoElRef.current;
      if (!v) return;
      const dur = Number(v.duration || durationRef.current || 0);
      const next = Math.max(0, Math.min(dur > 0 ? dur : Infinity, (v.currentTime || 0) + deltaSec));
      v.currentTime = next;
      clockStore.update({ currentTime: next });
      setDoubleTapFeedback({
        side: deltaSec < 0 ? 'left' : 'right',
        label: deltaSec < 0 ? `${deltaSec}s` : `+${deltaSec}s`,
      });
      if (dtTimerRef.current) clearTimeout(dtTimerRef.current);
      dtTimerRef.current = setTimeout(() => setDoubleTapFeedback(null), 650);
    },
    [clockStore]
  );

  // Desktop keyboard shortcuts
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      if (e.code === 'Space' || e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowLeft' || e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        seekBy(-skipSec);
      } else if (e.key === 'ArrowRight' || e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        seekBy(skipSec);
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        onFullscreenChangeRef.current?.(!fullscreen);
      } else if (e.key === 'm' || e.key === 'M') {
        const v = videoElRef.current;
        if (v) v.muted = !v.muted;
      } else if (e.key === 'Escape' && fullscreen) {
        e.preventDefault();
        onFullscreenChangeRef.current?.(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlay, seekBy, skipSec, fullscreen]);

  const handleSeekStart = useCallback(
    (pct) => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      const dur = Number(videoElRef.current?.duration || durationRef.current || 0);
      const sec = Math.max(0, Math.min(dur, (pct || 0) * dur));
      setIsSeeking(true);
      setControlsVisible(true);
      clockStore.update({ seekPreviewTime: sec });
    },
    [clockStore]
  );

  const handleSeekPreview = useCallback(
    (pct) => {
      const dur = Number(videoElRef.current?.duration || durationRef.current || 0);
      const sec = Math.max(0, Math.min(dur, (pct || 0) * dur));
      clockStore.update({ seekPreviewTime: sec });
    },
    [clockStore]
  );

  const handleSeekCommit = useCallback(
    (pct) => {
      const v = videoElRef.current;
      const dur = Number(v?.duration || durationRef.current || 0);
      const targetSec = Math.max(0, Math.min(dur, (pct || 0) * dur));
      clockStore.update({ seekPreviewTime: null, currentTime: targetSec });
      if (v && dur > 0) {
        try { v.currentTime = targetSec; } catch (_) {}
        currentTimeRef.current = targetSec;
      }
      if (onProgressRef.current && streamUrlRef.current && targetSec > 1.5 && dur > 0) {
        onProgressRef.current(targetSec, dur);
      }
      setIsSeeking(false);
      resetHideTimer();
    },
    [clockStore, resetHideTimer]
  );

  const handleSeekCancel = useCallback(() => {
    clockStore.update({ seekPreviewTime: null });
    setIsSeeking(false);
    resetHideTimer();
  }, [clockStore, resetHideTimer]);

  const handleSkipSegment = useCallback(
    (seg) => {
      const dur = Number(videoElRef.current?.duration || durationRef.current || 0);
      if (!seg?.end || dur <= 0) return;
      handleSeekCommit(seg.end / dur);
    },
    [handleSeekCommit]
  );

  const handleSelectQuality = useCallback((qKey) => {
    const nextKey = qKey || 'auto';
    const hls = hlsRef.current;
    if (nextKey === 'auto') {
      setSelectedQuality('auto');
      if (hls) {
        hls.nextLevel = -1;
        hls.loadLevel = -1;
        hls.currentLevel = -1;
        const curLvl = hls.levels?.[hls.currentLevel];
        const lbl = curLvl ? (normalizeResolutionLabel(curLvl.width, curLvl.height) || (curLvl.height ? `${curLvl.height}p` : '')) : '';
        if (lbl) setActiveVideoRes(lbl);
      }
      onShowToastRef.current?.('Quality: Auto');
    } else {
      const list = videoQualitiesRef.current || [];
      const reqH = parseInt(nextKey, 10) || 0;
      const asc = [...list].filter((q) => q.height > 0).sort((a, b) => a.height - b.height);
      const match = list.find((q) => q.key === nextKey)
        || (reqH > 0 ? (asc.find((q) => q.height === reqH) || asc.filter((q) => q.height <= reqH).pop() || asc[0]) : null);
      const finalKey = match?.key || nextKey;
      setSelectedQuality(finalKey);
      if (hls && match && Number.isFinite(match.levelIdx)) {
        hls.nextLevel = match.levelIdx;
        hls.currentLevel = match.levelIdx;
        if (!userPausedRef.current && videoElRef.current && !videoElRef.current.paused) {
          try { hls.startLoad(-1); } catch (_) {}
        }
      }
      if (match?.label) setActiveVideoRes(match.label);
      onShowToastRef.current?.(`Quality: ${match?.label || finalKey}`);
    }
    setPanelMode(null);
    resetHideTimer();
  }, [resetHideTimer]);

  const handleSelectSpeed = useCallback((sp, opts = {}) => {
    const safeSp = Math.round(Math.min(2.5, Math.max(0.25, Number(sp) || 1.0)) * 100) / 100;
    setPlaybackSpeed(safeSp);
    const v = videoElRef.current;
    if (v) {
      try {
        v.preservesPitch = true;
        if (Math.abs((v.playbackRate || 1.0) - safeSp) > 0.005) {
          v.playbackRate = safeSp;
        }
      } catch (_) {}
    }
    if (opts?.keepOpen) {
      resetHideTimer();
    } else {
      setPanelMode(null);
    }
  }, [resetHideTimer]);

  const cycleFitMode = useCallback(() => {
    const order = ['contain', 'cover', 'fill'];
    const labels = { contain: 'Fit', cover: 'Zoom', fill: 'Stretch' };
    setFitMode((prev) => {
      const next = order[(order.indexOf(prev) + 1) % order.length];
      setFitToast(labels[next]);
      if (fitToastTimerRef.current) clearTimeout(fitToastTimerRef.current);
      fitToastTimerRef.current = setTimeout(() => setFitToast(null), 1100);
      return next;
    });
  }, []);

  const handleEnterPiP = useCallback(() => {
    const v = videoElRef.current;
    if (!v || typeof v.requestPictureInPicture !== 'function') return;
    v.requestPictureInPicture()
      .then(() => onPictureInPictureChange?.(true))
      .catch(() => onShowToastRef.current?.('Picture-in-Picture unavailable'));
  }, [onPictureInPictureChange]);

  const canUsePiP = typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled && streamUrl);

  return (
    <View
      style={styles.root}
      onMouseMove={handleStageMouseMove}
      onMouseLeave={handleStageMouseLeave}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        if (width > 0 && height > 0) {
          setBoxSize((prev) =>
            Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
              ? prev
              : { width, height }
          );
        }
      }}
    >
      {resolvedPlayableUrl && surfaceReady && !closing ? (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: '#000' }]}>
          {React.createElement('video', {
            ref: videoElRef,
            playsInline: true,
            autoPlay: settings?.autoPlay !== false,
            style: {
              width: '100%',
              height: '100%',
              objectFit: fitMode === 'cover' ? 'cover' : fitMode === 'fill' ? 'fill' : 'contain',
              backgroundColor: '#000',
              display: 'block',
            },
          })}
        </View>
      ) : null}

      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={() => {
          setControlsVisible((v) => !v);
        }}
      />

      <PlayerSubtitleOverlay
        clockStore={clockStore}
        subCues={subCues}
        selectedSubIdx={selectedSubIdx}
        subDelay={subDelay}
        subtitlePosition={settings?.subtitlePosition}
        subtitleBgOpacity={settings?.subtitleBgOpacity}
        subtitleColor={settings?.subtitleColor}
        subFontSize={subFontSize}
        fullscreen={fullscreen}
        controlsVisible={controlsVisible}
        insets={insets}
      />

      {fitToast ? (
        <View style={styles.fitToastPillWrap} pointerEvents="none">
          <PlayerGlassSurface
            borderRadius={999}
            blurRadius={16}
            tintColor="rgba(14, 16, 28, 0.38)"
            highlightAlpha={0.22}
            specularInset={14}
            innerStyle={styles.fitToastPill}
          >
            <Text style={styles.fitToastText}>{fitToast}</Text>
          </PlayerGlassSurface>
        </View>
      ) : null}

      <PlayerSkipOverlay
        clockStore={clockStore}
        loading={loading}
        streamUrl={streamUrl}
        duration={duration}
        skipTimes={skipTimes}
        fullscreen={fullscreen}
        controlsVisible={controlsVisible}
        insets={insets}
        onSkipSegment={handleSkipSegment}
      />

      <Animated.View
        pointerEvents="none"
        style={[styles.bufferOverlay, { backgroundColor: '#000000' }, veilAnimStyle]}
      />

      {showBufferingSpinner ? (
        <View pointerEvents="none" style={styles.spinnerOverlay}>
          <View style={styles.spinnerBackdrop}>
            <ActivityIndicator size="large" color="#ffffff" />
          </View>
        </View>
      ) : null}

      <PlayerSwipeHud
        hudModeSV={hudModeSV}
        hudPctSV={hudPctSV}
        brightPctSV={liveBrightnessSV}
        volPctSV={liveVolumeSV}
        hudOpacitySV={hudOpacitySV}
        hudPctStore={hudPctStore}
        fullscreen={fullscreen}
        insets={insets}
        accentColor={accentColor}
      />

      {doubleTapFeedback ? (
        <View
          pointerEvents="none"
          style={[
            styles.dtFeedbackWrap,
            doubleTapFeedback.side === 'left' ? { left: 28 } : { right: 28 },
          ]}
        >
          <PlayerGlassSurface
            borderRadius={999}
            blurRadius={16}
            tintColor="rgba(14, 16, 28, 0.38)"
            highlightAlpha={0.22}
            specularInset={14}
            innerStyle={styles.dtFeedback}
          >
            <Text style={styles.dtText}>{doubleTapFeedback.label}</Text>
          </PlayerGlassSurface>
        </View>
      ) : null}

      <PlayerControlsOverlay
        controlsVisible={controlsVisible}
        touchLocked={touchLocked}
        controlsAnimStyle={controlsAnimStyle}
        fullscreen={fullscreen}
        insets={insets}
        title={title}
        subDelay={subDelay}
        panelMode={panelMode}
        showLoadingVeil={showLoadingVeil}
        showBufferingSpinner={showBufferingSpinner}
        hasPrevEpisode={hasPrevEpisode}
        hasNextEpisode={hasNextEpisode}
        isPlaying={isPlaying}
        clockStore={clockStore}
        duration={duration}
        introRange={introRange}
        outroRange={outroRange}
        skipTimes={skipTimes}
        accentColor={accentColor}
        boxWidth={boxSize.width || effViewportW}
        selectedSubIdx={selectedSubIdx}
        subtitlesLength={subtitles.length}
        selectedQuality={selectedQuality}
        activeVideoRes={activeVideoRes}
        playbackSpeed={playbackSpeed}
        fitMode={fitMode}
        canUsePiP={canUsePiP}
        onBackPress={onBack}
        onUnlockTouch={() => setTouchLocked(false)}
        onToggleLock={() => setTouchLocked((l) => !l)}
        onEnterPiP={handleEnterPiP}
        onOpenPanel={(mode) => {
          resetHideTimer();
          setPanelMode(mode);
        }}
        onPrevEpisode={() => onPrevEpisode?.()}
        onNextEpisode={() => onNextEpisode?.()}
        onTogglePlay={togglePlay}
        onSeekStart={handleSeekStart}
        onSeekPreview={handleSeekPreview}
        onSeekCommit={handleSeekCommit}
        onSeekCancel={handleSeekCancel}
        onCycleFitMode={cycleFitMode}
        onToggleFullscreen={() => onFullscreenChange?.(!fullscreen)}
      />

      <PlayerSettingsModal
        visible={Boolean(panelMode)}
        activePanel={activePanel}
        accentColor={accentColor}
        fullscreen={fullscreen}
        stageWidth={boxSize.width || effViewportW}
        stageHeight={boxSize.height || effViewportH}
        subDelay={subDelay}
        onAdjustSubDelay={(step) => setSubDelay((d) => Math.round((d + step) * 10) / 10)}
        onResetSubDelay={() => setSubDelay(0)}
        subtitles={subtitles}
        selectedSubIdx={selectedSubIdx}
        onSelectSubTrack={(idx) => {
          manualSubPickRef.current = true;
          setSelectedSubIdx(idx);
          setPanelMode(null);
        }}
        subFontSize={subFontSize}
        subtitlePosition={settings?.subtitlePosition}
        onUpdateSubtitleSetting={onUpdateSubtitleSetting}
        videoQualities={videoQualities}
        selectedQuality={selectedQuality}
        activeVideoRes={activeVideoRes}
        onSelectQuality={handleSelectQuality}
        playbackSpeed={playbackSpeed}
        onSelectSpeed={handleSelectSpeed}
        fitMode={fitMode}
        onSelectFitMode={(fm) => {
          setFitMode(fm);
          setPanelMode(null);
        }}
        onClose={() => setPanelMode(null)}
      />

      <PlayerUpNextOverlay
        visible={upNextVisible}
        nextEpisodeInfo={nextEpisodeInfo}
        fullscreen={fullscreen}
        insets={insets}
        stageWidth={Math.max(240, boxSize.width || effViewportW)}
        stageHeight={Math.max(160, boxSize.height || effViewportH)}
        onPlayNow={handlePlayUpNextNow}
        onCancel={handleCancelUpNext}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    width: '100%',
    height: '100%',
    backgroundColor: '#000',
    position: 'relative',
    overflow: 'hidden',
  },
  bufferOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 4,
  },
  spinnerOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 12,
  },
  spinnerBackdrop: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: 'rgba(14, 16, 28, 0.56)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.20)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fitToastPillWrap: {
    position: 'absolute',
    alignSelf: 'center',
    top: '15%',
    zIndex: 10,
  },
  fitToastPill: {
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  fitToastText: {
    ...TYPE.label,
    fontFamily: FONTS.sansBold,
    color: '#fff',
    fontSize: 11.5,
    letterSpacing: 0.3,
  },
  dtFeedbackWrap: {
    position: 'absolute',
    top: '43%',
    zIndex: 6,
  },
  dtFeedback: {
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  dtText: {
    ...TYPE.numericBold,
    color: '#fff',
    fontSize: 15,
  },
});
