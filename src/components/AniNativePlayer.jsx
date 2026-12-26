import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  AppState,
  View,
  Text,
  StyleSheet,
  Dimensions,
  ActivityIndicator,
  DeviceEventEmitter,
} from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withDelay,
  withTiming,
  cancelAnimation,
} from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import { useVideoPlayer, VideoView, isPictureInPictureSupported } from 'expo-video';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getAniPlayNative, CapacitorHttp } from '../utils/nativeHttp.js';
import {
  subscribePlaybackBufferGate,
  updatePlaybackBufferState,
} from '../utils/playbackBandwidthGate.js';
import { normalizeResolutionLabel, parseMasterPlaylistQualities } from '../utils/animeStreamUtils.js';
import { getCachedPlaylistText } from '../api/stream.js';
import { fetchAccurateSkipTimes, sanitizeSkipInterval } from '../api/skipTimes.js';
import { HERO_SHIFT_EASE } from './MotionPrimitives.jsx';
import { COLORS, FONTS, TYPE } from '../constants/theme.js';
import { haptic, hapticWorklet } from '../utils/haptics.js';
import {
  createHudPctStore,
  createPlayerClockStore,
  findDefaultEnglishSubtitleIndex,
  parseSubtitles,
  subtitleCueCache,
  SUBTITLE_CACHE_MAX,
  resolveSubtitleFontSize,
  isPlayerReleased,
  isVideoPlayerAlive,
  markPlayerReleased,
  readPlayerProp,
  writePlayerProp,
  invokePlayerMethod,
  seekPlayerSafe,
  addPlayerListenerSafe,
} from './player/playerUtils.js';
import PlayerGlassSurface from './player/PlayerGlassSurface.jsx';
import PlayerSubtitleOverlay from './player/PlayerSubtitleOverlay.jsx';
import PlayerSkipOverlay from './player/PlayerSkipOverlay.jsx';
import PlayerSwipeHud from './player/PlayerSwipeHud.jsx';
import PlayerUpNextOverlay from './player/PlayerUpNextOverlay.jsx';
import PlayerSettingsModal from './player/PlayerSettingsModal.jsx';
import PlayerControlsOverlay from './player/PlayerControlsOverlay.jsx';

const DEVICE_PIP_SUPPORTED =
  typeof isPictureInPictureSupported === 'function' ? Boolean(isPictureInPictureSupported()) : false;

function applyPlayerResolutionCaps(targetPlayer, lockedHeight, maxHeight = lockedHeight, guardRef = null) {
  if (!isVideoPlayerAlive(targetPlayer, guardRef)) return;
  writePlayerProp(targetPlayer, 'lockedResolutionHeight', lockedHeight > 0 ? lockedHeight : null, guardRef);
  if (maxHeight !== undefined) {
    writePlayerProp(
      targetPlayer,
      'maxResolution',
      maxHeight > 0 ? { width: 8192, height: maxHeight } : null,
      guardRef
    );
  }
}

const AniNativePlayer = React.memo(function AniNativePlayer({
  streamUrl,
  headers = {},
  audioTrack = 'sub',
  title = 'Anime Episode',
  loading = false,
  isOffline = false,
  fullscreen = false,
  orientationTarget = null,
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
  onStreamStall = null,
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
    height: fullscreen ? effViewportH : Math.round(effViewportW * (9 / 16) * 1.16),
  }));
  const [controlsVisible, setControlsVisible] = useState(true);
  const controlsVisibleRef = useRef(controlsVisible);
  controlsVisibleRef.current = controlsVisible;
  const [touchLocked, setTouchLocked] = useState(false);
  const [isPlaying, setIsPlaying] = useState(settings?.autoPlay !== false);
  const [duration, setDuration] = useState(0);
  const [isBuffering, setIsBuffering] = useState(true);
  const [isSeeking, setIsSeeking] = useState(false);
  const [waitingFirstFrame, setWaitingFirstFrame] = useState(Boolean(streamUrl));
  const [inPip, setInPip] = useState(false);
  const [upNextVisible, setUpNextVisible] = useState(false);
  const clockStoreRef = useRef(null);
  if (!clockStoreRef.current) clockStoreRef.current = createPlayerClockStore();
  const clockStore = clockStoreRef.current;
  const videoViewRef = useRef(null);
  const isComponentActiveRef = useRef(true);
  const closingRef = useRef(Boolean(closing));
  closingRef.current = Boolean(closing);
  const canUsePlayerRef = useRef(false);
  const [fitMode, setFitMode] = useState('contain');
  const [fitToast, setFitToast] = useState(null);
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0);
  const [subDelay, setSubDelay] = useState(0);
  const [panelMode, setPanelMode] = useState(null); // null | 'subtitles' | 'quality' | 'speed' | 'sync' | 'fit'
  const lastPanelModeRef = useRef('quality');
  if (panelMode) lastPanelModeRef.current = panelMode;
  const activePanel = panelMode || lastPanelModeRef.current;

  // Video quality tracks (from ExoPlayer VideoTrack API + HLS master playlist variants)
  const [videoQualities, setVideoQualities] = useState([]);
  const [selectedQuality, setSelectedQuality] = useState('auto');
  const [activeVideoRes, setActiveVideoRes] = useState('');
  const [lockedVariantUrl, setLockedVariantUrl] = useState(null);
  const videoQualitiesRef = useRef([]);
  videoQualitiesRef.current = videoQualities;
  const activeVideoResRef = useRef('');
  activeVideoResRef.current = activeVideoRes;

  // Gesture HUD states & UI-thread SharedValues
  const hudPctStoreRef = useRef(null);
  if (!hudPctStoreRef.current) hudPctStoreRef.current = createHudPctStore();
  const hudPctStore = hudPctStoreRef.current;
  const [doubleTapFeedback, setDoubleTapFeedback] = useState(null);
  const fitToastTimerRef = useRef(null);
  const dtTimerRef = useRef(null);

  // Subtitles state — always prefer English by default regardless of track index
  const [selectedSubIdx, setSelectedSubIdx] = useState(() =>
    localSubtitlePath ? 0 : findDefaultEnglishSubtitleIndex(subtitles)
  );
  const manualSubPickRef = useRef(false);
  const [subCues, setSubCues] = useState([]);

  // Accurate Intro / Outro state
  const [skipTimes, setSkipTimes] = useState({ intro: null, outro: null, source: 'none' });
  const skipTimesRef = useRef(skipTimes);
  skipTimesRef.current = skipTimes;
  const lastActiveSkipRef = useRef(null);
  const autoSkippedRef = useRef({ key: '', intro: false, outro: false });
  const skipReqIdRef = useRef(0);

  const skipSec = settings?.skipTimeSec || 10;
  const hideTimerRef = useRef(null);
  const lastDoubleTapAtRef = useRef(0);
  const skipAccumRef = useRef(0);
  const skipAccumSideRef = useRef(null);
  const resumeAppliedRef = useRef(false);
  const lastProgressSentRef = useRef(0);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const startBrightnessRef = useRef(0.6);
  const startVolumeRef = useRef(0.7);
  const lastAppliedBrightRef = useRef(-1);
  const lastAppliedVolRef = useRef(-1);
  const lastPreviewUiAtRef = useRef(0);
  const boxWidthRef = useRef(boxSize.width || effViewportW || 360);
  const surfaceWidthSV = useSharedValue(boxSize.width || effViewportW || 360);
  const hudModeSV = useSharedValue(0);
  const hudPctSV = useSharedValue(0.6);
  const hudOpacitySV = useSharedValue(0);
  const swipeStartValSV = useSharedValue(0.6);
  const swipeIsLeftSV = useSharedValue(1);
  const swipeDetentSV = useSharedValue(-1);
  const swipeEdgeSV = useSharedValue(0);
  const liveBrightnessSV = useSharedValue(0.6);
  const liveVolumeSV = useSharedValue(0.7);
  const ctrlOpacity = useSharedValue(1);
  const hudRotateOpacity = useSharedValue(1);
  const isFirstFsMountRef = useRef(true);
  const prevFullscreenRef = useRef(fullscreen);
  const veilOpacity = useSharedValue(loading || !streamUrl ? 1 : 0);
  const streamUrlRef = useRef(streamUrl || '');
  streamUrlRef.current = streamUrl || '';
  const activeStreamUrlRef = useRef(lockedVariantUrl || streamUrl || '');
  activeStreamUrlRef.current = lockedVariantUrl || streamUrl || '';
  const lockedVariantUrlRef = useRef(lockedVariantUrl);
  lockedVariantUrlRef.current = lockedVariantUrl;
  const headersRef = useRef(headers);
  headersRef.current = headers;
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const savedResumeTimeRef = useRef(savedResumeTime);
  savedResumeTimeRef.current = savedResumeTime;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const playbackSpeedRef = useRef(playbackSpeed);
  playbackSpeedRef.current = playbackSpeed;
  const appliedRateRef = useRef(1.0);
  const appliedPitchRef = useRef(false);
  const appliedBufferBucketRef = useRef('normal');
  const appliedSourceSpeedRef = useRef(false);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const hasNextEpisodeRef = useRef(hasNextEpisode);
  hasNextEpisodeRef.current = hasNextEpisode;
  const onNextEpisodeRef = useRef(onNextEpisode);
  onNextEpisodeRef.current = onNextEpisode;
  const onPrepareNextEpisodeRef = useRef(onPrepareNextEpisode);
  onPrepareNextEpisodeRef.current = onPrepareNextEpisode;
  const upNextPrefetchUrlRef = useRef('');
  const playbackThreadsPinnedRef = useRef(false);
  const inPipRef = useRef(false);
  const pipCloseTimerRef = useRef(null);
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onPipChangeRef = useRef(onPictureInPictureChange);
  onPipChangeRef.current = onPictureInPictureChange;
  const onShowToastRef = useRef(onShowToast);
  onShowToastRef.current = onShowToast;
  const onStreamErrorRef = useRef(onStreamError);
  onStreamErrorRef.current = onStreamError;
  const onStreamStallRef = useRef(onStreamStall);
  onStreamStallRef.current = onStreamStall;
  const onTokenExpiredRef = useRef(onTokenExpired);
  onTokenExpiredRef.current = onTokenExpired;
  const onStreamQoERef = useRef(onStreamQoE);
  onStreamQoERef.current = onStreamQoE;
  const qoeSessionRef = useRef({ streamUrl: '', startedAt: 0, firstFrameAt: 0, rebufferCount: 0, fatal: false, reported: false });
  const animeInfoRef = useRef(animeInfo);
  animeInfoRef.current = animeInfo;
  const episodeRef = useRef(episode);
  episodeRef.current = episode;
  const audioTrackPropRef = useRef(audioTrack || 'sub');
  audioTrackPropRef.current = audioTrack || 'sub';
  const seekPreviewTimeRef = useRef(null);
  const hasStartedPlaybackRef = useRef(false);
  const sourceLoadedAtRef = useRef(0);
  const autoPlayedUrlRef = useRef('');
  const autoNextFiredUrlRef = useRef('');
  const manualQualityUrlRef = useRef('');
  const manualQualitySwitchRef = useRef({ active: false, at: 0, targetKey: '', fallbackDone: false });
  const applyQualitySelectionRef = useRef(null);
  const selectedQualityRef = useRef(selectedQuality);
  selectedQualityRef.current = selectedQuality;
  const qualitySeekRestoreRef = useRef(null);
  const failedVariantUrlsRef = useRef(new Set());
  const hasSeparateAudioRef = useRef(false);
  const isBufferingRef = useRef(isBuffering);
  isBufferingRef.current = isBuffering;
  const isSeekingRef = useRef(isSeeking);
  isSeekingRef.current = isSeeking;
  const lastSeekAtRef = useRef(0);
  const lastSeekTargetRef = useRef(0);
  const seekSafetyTimerRef = useRef(null);
  const seekSpinnerTimerRef = useRef(null);
  const firstFrameRenderedRef = useRef(false);
  const userPausedRef = useRef(settings?.autoPlay === false);
  const bufferingStartedAtRef = useRef(0);
  const lastAdvancedPosRef = useRef({ time: 0, at: 0 });
  const stallReportedUrlRef = useRef('');
  const errorReportedUrlRef = useRef('');
  const bufferingDebounceTimerRef = useRef(null);
  const isNetworkConnectedRef = useRef(true);
  const lastTransportRef = useRef('unknown');
  const lastNetTransitionAtRef = useRef(0);
  const inPlaceRecoveryCountRef = useRef(0);
  const lastRecoveryAtRef = useRef(0);
  const pendingNetRecoveryRef = useRef(false);
  const netRecoveryTimerRef = useRef(null);
  const waitingFirstFrameRef = useRef(waitingFirstFrame);
  waitingFirstFrameRef.current = waitingFirstFrame;
  const upNextVisibleRef = useRef(upNextVisible);
  upNextVisibleRef.current = upNextVisible;
  const stallWatchTimersRef = useRef({ handoff: null, fatal: null });
  const handleFirstFrameRenderRef = useRef(null);

  useEffect(() => {
    const nextW = fullscreen ? effViewportW : (boxSize.width || effViewportW);
    boxWidthRef.current = nextW;
    surfaceWidthSV.value = nextW;
  }, [fullscreen, effViewportW, boxSize.width, surfaceWidthSV]);

  // Unlock touch controls cleanly if fullscreen closes
  useEffect(() => {
    if (!fullscreen && touchLocked) {
      setTouchLocked(false);
    }
  }, [fullscreen, touchLocked]);

  // Smoothly animate controls fade on UI thread
  useEffect(() => {
    ctrlOpacity.value = withTiming(controlsVisible ? 1 : 0, {
      duration: 280,
      easing: HERO_SHIFT_EASE,
    });
  }, [controlsVisible, ctrlOpacity]);

  const effectiveLandscape = orientationTarget ? orientationTarget === 'landscape' : Boolean(fullscreen);
  const isExitingToPortrait = Boolean(transitioningOut);

  const showLoadingVeil = Boolean(loading || !streamUrl || waitingFirstFrame);
  const shouldShowVeil = Boolean(showLoadingVeil || isExitingToPortrait || upNextVisible);
  const showBufferingSpinner = Boolean(isBuffering || isSeeking || loading || !streamUrl || waitingFirstFrame);
  useEffect(() => {
    cancelAnimation(veilOpacity);
    if (shouldShowVeil) {
      veilOpacity.value = 1;
    } else {
      veilOpacity.value = withTiming(0, { duration: 240, easing: HERO_SHIFT_EASE });
    }
  }, [shouldShowVeil, veilOpacity]);

  useEffect(() => {
    if (!player || !closing) return;
    writePlayerProp(player, 'muted', true, isComponentActiveRef);
    invokePlayerMethod(player, 'pause', [], isComponentActiveRef);
  }, [player, closing]);

  // Keep ExoPlayer audio silent whenever the video hasn't rendered its first real frame or is hard-loading
  useEffect(() => {
    if (!isVideoPlayerAlive(player, isComponentActiveRef)) return undefined;
    const shouldMuteForLoad = Boolean(closing || !surfaceReady || loading || !streamUrl || waitingFirstFrame || upNextVisible);
    writePlayerProp(player, 'muted', shouldMuteForLoad, isComponentActiveRef);

    if (waitingFirstFrame && streamUrl && !loading && !upNextVisible && !closing) {
      const isLocalSrc =
        Boolean(isOffline) ||
        streamUrl.startsWith('file://') ||
        streamUrl.startsWith('content://') ||
        streamUrl.startsWith('/');
      // Event-driven promotion happens inside subTime/subPlaying; keep only a one-shot safety check.
      const fallbackTimer = setTimeout(() => {
        if (!streamUrlRef.current || loadingRef.current || firstFrameRenderedRef.current) return;
        if (!isVideoPlayerAlive(player, canUsePlayerRef)) return;
        const liveT = currentTimeRef.current || 0;
        const pStatus = readPlayerProp(player, 'status', null, canUsePlayerRef);
        const pPlaying = readPlayerProp(player, 'playing', false, canUsePlayerRef);
        const pTrack = readPlayerProp(player, 'videoTrack', null, canUsePlayerRef);
        const readyLocal = isLocalSrc && pStatus === 'readyToPlay' && liveT >= 0;
        const readyNet = pStatus === 'readyToPlay' && pPlaying && pTrack != null && liveT > 0.25;
        if (readyLocal || readyNet) {
          handleFirstFrameRenderRef.current?.();
        }
      }, isLocalSrc ? 160 : 750);
      return () => clearTimeout(fallbackTimer);
    }
    return undefined;
  }, [player, closing, surfaceReady, streamUrl, loading, waitingFirstFrame, upNextVisible]);

  const flushQoeSession = useCallback((isFatal = false) => {
    const q = qoeSessionRef.current;
    if (!q || !q.streamUrl || q.reported || q.streamUrl.startsWith('file://')) return;
    if (isFatal) q.fatal = true;
    const watched = currentTimeRef.current || 0;
    if (!q.fatal && q.rebufferCount === 0 && (q.firstFrameAt <= 0 || watched < 5)) return;
    q.reported = true;
    const ttfbMs = q.firstFrameAt > q.startedAt ? (q.firstFrameAt - q.startedAt) : 0;
    onStreamQoERef.current?.({
      streamUrl: q.streamUrl,
      ttfbMs,
      rebufferCount: q.rebufferCount,
      fatal: q.fatal,
      durationSec: watched,
    });
  }, []);

  const handleFirstFrameRender = useCallback(() => {
    if (!streamUrlRef.current || loadingRef.current || !isVideoPlayerAlive(player, canUsePlayerRef)) return;
    firstFrameRenderedRef.current = true;
    if (qoeSessionRef.current.streamUrl === streamUrlRef.current && qoeSessionRef.current.firstFrameAt <= 0) {
      qoeSessionRef.current.firstFrameAt = Date.now();
    }
    if (!hasStartedPlaybackRef.current) {
      const targetStart = resumeAppliedRef.current ? (savedResumeTimeRef.current || 0) : 0;
      const liveCur = readPlayerProp(player, 'currentTime', currentTimeRef.current || 0, canUsePlayerRef);
      const curPos = Number(liveCur || 0);
      if (Math.abs(curPos - targetStart) > 0.9 && curPos < targetStart + 6) {
        if (seekPlayerSafe(player, targetStart, canUsePlayerRef)) {
          currentTimeRef.current = targetStart;
          clockStore.update({ currentTime: targetStart });
        }
      }
    }
    setWaitingFirstFrame(false);
    setIsBuffering(false);
    isSeekingRef.current = false;
    setIsSeeking(false);
    writePlayerProp(player, 'muted', Boolean(upNextVisibleRef.current), canUsePlayerRef);
  }, [player, clockStore]);
  handleFirstFrameRenderRef.current = handleFirstFrameRender;

  const triggerUpNextRef = useRef(null);

  const handlePlayUpNextNow = useCallback(() => {
    cancelAnimation(veilOpacity);
    veilOpacity.value = 1;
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
    isSeekingRef.current = false;
    if (!loadingRef.current && streamUrlRef.current) {
      cancelAnimation(veilOpacity);
      veilOpacity.value = 0;
    }
    setControlsVisible(true);
  }, [veilOpacity]);

  triggerUpNextRef.current = () => {
    if (!hasNextEpisodeRef.current || !onNextEpisodeRef.current) return;
    invokePlayerMethod(player, 'pause', [], canUsePlayerRef);
    onPrepareNextEpisodeRef.current?.();
    cancelAnimation(veilOpacity);
    veilOpacity.value = 1;
    setControlsVisible(false);
    setPanelMode(null);
    setUpNextVisible(true);
  };

  // Coordinate orientation & immersive bars atomically via native module without leaving the black veil stuck
  useEffect(() => {
    const Native = getAniPlayNative();
    const applyWindowMode = (isFull) => {
      if (typeof Native?.setPlayerWindowMode === 'function') {
        Native.setPlayerWindowMode(Boolean(isFull))?.catch?.(() => { });
      } else {
        Native?.setImmersiveMode?.(Boolean(isFull))?.catch?.(() => { });
        Native?.setOrientation?.(isFull ? 'landscape' : 'portrait')?.catch?.(() => { });
      }
    };

    if (isFirstFsMountRef.current) {
      isFirstFsMountRef.current = false;
      prevFullscreenRef.current = fullscreen;
      if (fullscreen) {
        applyWindowMode(true);
      }
      return undefined;
    }

    if (isExitingToPortrait) {
      Native?.setOrientation?.('portrait')?.catch?.(() => { });
      cancelAnimation(hudRotateOpacity);
      hudRotateOpacity.value = withTiming(0, { duration: 130, easing: HERO_SHIFT_EASE });
      return undefined;
    }

    const fsChanged = prevFullscreenRef.current !== fullscreen;
    prevFullscreenRef.current = fullscreen;
    applyWindowMode(Boolean(fullscreen));

    if (!fsChanged) {
      hudRotateOpacity.value = withTiming(1, { duration: 240, easing: HERO_SHIFT_EASE });
      return undefined;
    }

    cancelAnimation(hudRotateOpacity);
    hudRotateOpacity.value = 0;

    const settleDelay = fullscreen ? 160 : 65;
    const rotTimer = setTimeout(() => {
      hudRotateOpacity.value = withTiming(1, {
        duration: 260,
        easing: HERO_SHIFT_EASE,
      });
    }, settleDelay);

    return () => {
      clearTimeout(rotTimer);
      hudRotateOpacity.value = 1;
    };
  }, [fullscreen, effectiveLandscape, isExitingToPortrait, hudRotateOpacity]);

  const veilAnimStyle = useAnimatedStyle(() => ({
    opacity: veilOpacity.value,
  }));

  const controlsAnimStyle = useAnimatedStyle(() => ({
    // Clamp to 1 so a stuck hudRotateOpacity never permanently blacks out the HUD
    opacity: Math.min(1, ctrlOpacity.value) * Math.min(1, hudRotateOpacity.value),
  }));

  useEffect(() => {
    const Native = getAniPlayNative();
    Native?.getBrightness?.()?.then?.(b => {
      if (typeof b === 'number' && !Number.isNaN(b)) {
        startBrightnessRef.current = b;
        liveBrightnessSV.value = b;
      }
    })?.catch?.(() => { });
    Native?.getVolume?.()?.then?.(v => {
      if (typeof v === 'number' && !Number.isNaN(v)) {
        startVolumeRef.current = v;
        liveVolumeSV.value = v;
      }
    })?.catch?.(() => { });
    return () => {
      if (prevFullscreenRef.current) {
        if (typeof Native?.setPlayerWindowMode === 'function') {
          Native.setPlayerWindowMode(false)?.catch?.(() => { });
        } else {
          Native?.setImmersiveMode?.(false)?.catch?.(() => { });
          Native?.setOrientation?.('portrait')?.catch?.(() => { });
        }
      }
      if (typeof Native?.setBrightnessFast === 'function') Native.setBrightnessFast(-1);
      else Native?.setBrightness?.(-1)?.catch?.(() => { });
    };
  }, [liveBrightnessSV, liveVolumeSV]);

  const headersKey = useMemo(() => JSON.stringify(headers || {}), [headers]);
  activeStreamUrlRef.current = lockedVariantUrl || streamUrl || '';
  const effectiveStreamUrl = lockedVariantUrl || streamUrl || '';

  const videoSource = useMemo(() => {
    if (!effectiveStreamUrl) return null;
    const isLocal =
      effectiveStreamUrl.startsWith('file://') ||
      effectiveStreamUrl.startsWith('content://') ||
      effectiveStreamUrl.startsWith('/');
    const isHls = !isLocal && (effectiveStreamUrl.includes('.m3u8') || effectiveStreamUrl.includes('/hls/') || effectiveStreamUrl.includes('/master.txt'));
    const hdrs = { ...(headersRef.current || {}) };
    if (!isLocal && isHls) {
      hdrs['X-AniPlay-Preferred-Audio'] = audioTrackPropRef.current === 'dub' ? 'en' : 'ja';
    }
    return {
      uri: effectiveStreamUrl,
      ...(Object.keys(hdrs).length > 0 && !isLocal ? { headers: hdrs } : {}),
      ...(isHls ? { contentType: 'hls', useCaching: true } : {}),
    };
  }, [effectiveStreamUrl, headersKey]);
  const videoSourceRef = useRef(videoSource);
  videoSourceRef.current = videoSource;

  const player = useVideoPlayer(videoSource, (p) => {
    if (!isComponentActiveRef.current || closingRef.current) return;
    writePlayerProp(p, 'loop', false, isComponentActiveRef);
    writePlayerProp(p, 'muted', true, isComponentActiveRef);
    writePlayerProp(p, 'preservesPitch', true, isComponentActiveRef);
    appliedPitchRef.current = true;
    const initSp = playbackSpeedRef.current
      ? Math.round(Math.min(2.5, Math.max(0.25, Number(playbackSpeedRef.current) || 1.0)) * 100) / 100
      : 1.0;
    if (Math.abs(initSp - 1.0) > 0.005) {
      writePlayerProp(p, 'playbackRate', initSp, isComponentActiveRef);
    }
    appliedRateRef.current = initSp;
    appliedBufferBucketRef.current = 'normal';
    writePlayerProp(p, 'timeUpdateEventInterval', 0.25, isComponentActiveRef);
    writePlayerProp(p, 'keepScreenOnWhilePlaying', true, isComponentActiveRef);
    writePlayerProp(p, 'staysActiveInBackground', false, isComponentActiveRef);
    writePlayerProp(p, 'showNowPlayingNotification', false, isComponentActiveRef);
    writePlayerProp(p, 'bufferOptions', {
      preferredForwardBufferDuration: 50,
      minBufferForPlayback: 0.7,
      minBufferAfterRebuffer: 4.5,
      backBufferDuration: 25,
      maxBufferBytes: 64 * 1024 * 1024,
      prioritizeTimeOverSizeThreshold: true,
    }, isComponentActiveRef);
    const initPrefQ = settingsRef.current?.defaultQuality || 'Auto';
    const initPrefH = initPrefQ !== 'Auto' ? parseInt(initPrefQ, 10) : 0;
    applyPlayerResolutionCaps(p, initPrefH, initPrefH, isComponentActiveRef);
    if (settingsRef.current?.autoPlay !== false && !closingRef.current) {
      invokePlayerMethod(p, 'play', [], isComponentActiveRef);
    }
  });
  canUsePlayerRef.current = Boolean(
    isComponentActiveRef.current &&
    !closingRef.current &&
    !isPlayerReleased(player)
  );

  const applyQualitySelection = (qKey, qualitiesList, { isUserAction = false } = {}) => {
    const masterUrl = streamUrlRef.current || '';
    if (isUserAction) {
      manualQualityUrlRef.current = masterUrl || '__manual__';
      if (qKey === 'auto') {
        manualQualitySwitchRef.current = { active: false, at: 0, targetKey: '', fallbackDone: false };
      } else {
        manualQualitySwitchRef.current = { active: true, at: Date.now(), targetKey: qKey, fallbackDone: false };
      }
    }
    const list = Array.isArray(qualitiesList) ? qualitiesList : [];
    const curLive = currentTimeRef.current > 0.5 ? currentTimeRef.current : (savedResumeTimeRef.current || 0);
    const wantPlay = isUserAction
      ? (isVideoPlayerAlive(player, canUsePlayerRef)
        ? (readPlayerProp(player, 'playing', isPlayingRef.current, canUsePlayerRef) || isPlayingRef.current)
        : isPlayingRef.current)
      : (settingsRef.current?.autoPlay !== false);
    const curSpeed = playbackSpeedRef.current || 1.0;

    if (qKey === 'auto') {
      setSelectedQuality('auto');
      applyPlayerResolutionCaps(player, null, null, canUsePlayerRef);
      if (lockedVariantUrlRef.current && masterUrl) {
        qualitySeekRestoreRef.current = {
          masterUrl,
          targetUri: masterUrl,
          time: curLive,
          playing: wantPlay,
          speed: curSpeed,
          targetLabel: '',
          isUserAction,
          targetHeight: 0,
        };
        setIsBuffering(true);
        setLockedVariantUrl(null);
      } else {
        const liveSize = readPlayerProp(player, 'videoTrack', null, canUsePlayerRef)?.size;
        const liveLbl = liveSize?.height ? normalizeResolutionLabel(liveSize.width, liveSize.height) : '';
        setActiveVideoRes(liveLbl);
        if (isUserAction) {
          onShowToastRef.current?.('Quality: Auto');
        }
      }
      return;
    }

    const reqH = parseInt(qKey, 10) || 0;
    const sortedAsc = [...list].filter(q => q.height > 0).sort((a, b) => a.height - b.height);
    const best = list.find(q => q.key === qKey)
      || (reqH > 0 ? (sortedAsc.find(q => q.height === reqH) || sortedAsc.filter(q => q.height <= reqH).pop() || sortedAsc[0]) : null);

    const targetKey = best?.key || qKey;
    const normLabel = best ? normalizeResolutionLabel(best.width, best.height) : null;
    const targetH = (normLabel ? parseInt(normLabel, 10) : 0) || best?.height || reqH;
    setSelectedQuality(targetKey);

    if (!isVideoPlayerAlive(player, canUsePlayerRef) || !masterUrl || masterUrl.startsWith('file://')) return;

    // Single playable quality (e.g. One Piece S1 = 1080p only): avoid tearing down or locking player unnecessarily
    const validRealQualities = list.filter(q => q.height > 0 && !(q.bitrate > 0 && q.bitrate < 120_000));
    if (validRealQualities.length <= 1) {
      applyPlayerResolutionCaps(player, null, null, canUsePlayerRef);
      manualQualitySwitchRef.current = { active: false, at: 0, targetKey: '', fallbackDone: false };
      if (isUserAction) {
        setActiveVideoRes(best?.label || targetKey);
        onShowToastRef.current?.(`Quality: ${best?.label || targetKey}`);
      }
      return;
    }

    const rawNativeTracks = readPlayerProp(player, 'availableVideoTracks', null, canUsePlayerRef);
    const nativeTracksCount = Array.isArray(rawNativeTracks) ? rawNativeTracks.length : 0;
    const canDirectVariantLock = Boolean(
      best?.url &&
      !best.hasSeparateAudio &&
      !hasSeparateAudioRef.current &&
      !failedVariantUrlsRef.current.has(best.url) &&
      nativeTracksCount <= 1 &&
      (masterUrl.includes('.m3u8') || masterUrl.includes('/hls/') || list.length > 1)
    );

    // Prefer deterministic native TrackSelectionOverride whenever Media3 exposes multiple tracks,
    // tracks use separate audio, or tracks are still parsing cleanly.
    if ((nativeTracksCount > 1 || hasSeparateAudioRef.current || best?.hasSeparateAudio || !canDirectVariantLock) && targetH > 0) {
      if (lockedVariantUrlRef.current && lockedVariantUrlRef.current !== masterUrl) {
        qualitySeekRestoreRef.current = {
          masterUrl,
          targetUri: masterUrl,
          time: curLive,
          playing: wantPlay,
          speed: curSpeed,
          targetLabel: best?.label || targetKey,
          isUserAction,
          targetHeight: targetH,
        };
        setLockedVariantUrl(null);
      }
      applyPlayerResolutionCaps(player, targetH, undefined, canUsePlayerRef);
      if (isUserAction) {
        setActiveVideoRes(best?.label || targetKey);
        onShowToastRef.current?.(`Quality: ${best?.label || targetKey}`);
      }
      return;
    }

    if (canDirectVariantLock) {
      if (activeStreamUrlRef.current === best.url) {
        applyPlayerResolutionCaps(player, null, null, canUsePlayerRef);
        setActiveVideoRes(best.label);
        if (isUserAction) {
          onShowToastRef.current?.(`Quality: ${best.label}`);
        }
        return;
      }
      applyPlayerResolutionCaps(player, null, null, canUsePlayerRef);
      qualitySeekRestoreRef.current = {
        masterUrl,
        targetUri: best.url,
        time: curLive,
        playing: wantPlay,
        speed: curSpeed,
        targetLabel: best.label,
        isUserAction,
        targetHeight: targetH,
      };
      setIsBuffering(true);
      setLockedVariantUrl(best.url);
      return;
    }

    if (lockedVariantUrlRef.current) {
      qualitySeekRestoreRef.current = {
        masterUrl,
        targetUri: masterUrl,
        time: curLive,
        playing: wantPlay,
        speed: curSpeed,
        targetLabel: best?.label || targetKey,
        isUserAction,
        targetHeight: targetH,
      };
      setLockedVariantUrl(null);
    }
    if (targetH > 0) {
      applyPlayerResolutionCaps(player, targetH, undefined, canUsePlayerRef);
      if (isUserAction) {
        setActiveVideoRes(best?.label || targetKey);
        onShowToastRef.current?.(`Quality: ${best?.label || targetKey}`);
      }
    }
  };
  applyQualitySelectionRef.current = applyQualitySelection;

  useEffect(() => {
    const now = Date.now();
    qoeSessionRef.current = {
      streamUrl: streamUrl || '',
      startedAt: now,
      firstFrameAt: 0,
      rebufferCount: 0,
      fatal: false,
      reported: false,
    };
    resumeAppliedRef.current = false;
    hasStartedPlaybackRef.current = false;
    firstFrameRenderedRef.current = false;
    sourceLoadedAtRef.current = streamUrl ? now : 0;
    autoPlayedUrlRef.current = '';
    autoNextFiredUrlRef.current = '';
    upNextPrefetchUrlRef.current = '';
    manualSubPickRef.current = false;
    appliedSourceSpeedRef.current = false;
    setUpNextVisible(false);
    setWaitingFirstFrame(Boolean(streamUrl));
    isSeekingRef.current = false;
    setIsSeeking(false);
    if (seekSafetyTimerRef.current) {
      clearTimeout(seekSafetyTimerRef.current);
      seekSafetyTimerRef.current = null;
    }
    if (seekSpinnerTimerRef.current) {
      clearTimeout(seekSpinnerTimerRef.current);
      seekSpinnerTimerRef.current = null;
    }
    writePlayerProp(player, 'muted', true, canUsePlayerRef);
    manualQualityUrlRef.current = '';
    manualQualitySwitchRef.current = { active: false, at: 0, targetKey: '', fallbackDone: false };
    qualitySeekRestoreRef.current = null;
    failedVariantUrlsRef.current.clear();
    hasSeparateAudioRef.current = false;
    userPausedRef.current = settingsRef.current?.autoPlay === false;
    bufferingStartedAtRef.current = 0;
    lastAdvancedPosRef.current = { time: 0, at: now };
    stallReportedUrlRef.current = '';
    errorReportedUrlRef.current = '';
    inPlaceRecoveryCountRef.current = 0;
    lastRecoveryAtRef.current = 0;
    pendingNetRecoveryRef.current = false;
    if (netRecoveryTimerRef.current) {
      clearTimeout(netRecoveryTimerRef.current);
      netRecoveryTimerRef.current = null;
    }
    if (bufferingDebounceTimerRef.current) {
      clearTimeout(bufferingDebounceTimerRef.current);
      bufferingDebounceTimerRef.current = null;
    }
    setLockedVariantUrl(null);
    clockStore.reset();
    setDuration(0);
    currentTimeRef.current = 0;
    durationRef.current = 0;
    setIsBuffering(Boolean(streamUrl));
    updatePlaybackBufferState({
      hasActiveUrl: Boolean(streamUrl),
      isBuffering: Boolean(streamUrl),
      bufferedAheadSec: 0,
      playbackRate: playbackSpeedRef.current || 1.0,
    });
    setVideoQualities([]);
    const prefQuality = settingsRef.current?.defaultQuality || 'Auto';
    setSelectedQuality(prefQuality === 'Auto' ? 'auto' : prefQuality);
    setActiveVideoRes('');
    setSkipTimes({ intro: null, outro: null, source: 'none' });
    lastActiveSkipRef.current = null;
    autoSkippedRef.current = {
      key: `${animeInfoRef.current?.id || '0'}_${episodeRef.current || '0'}`,
      intro: false,
      outro: false,
    };
    const prefH = prefQuality !== 'Auto' ? parseInt(prefQuality, 10) : 0;
    applyPlayerResolutionCaps(player, prefH, prefH, canUsePlayerRef);
  }, [streamUrl, player]);

  useEffect(() => {
    if (!isVideoPlayerAlive(player, canUsePlayerRef) || !streamUrl || streamUrl.startsWith('file://')) return;
    if (manualQualityUrlRef.current === streamUrl) return;
    const pref = settings?.defaultQuality || 'Auto';
    if (pref === 'Auto') {
      if (selectedQualityRef.current !== 'auto' || lockedVariantUrlRef.current) {
        applyQualitySelection('auto', videoQualities, { isUserAction: false });
      } else {
        applyPlayerResolutionCaps(player, null, null, canUsePlayerRef);
      }
      return;
    }
    const prefH = parseInt(pref, 10);
    if (!prefH || Number.isNaN(prefH)) return;
    if (videoQualities.length > 0) {
      applyQualitySelection(pref, videoQualities, { isUserAction: false });
    } else {
      setSelectedQuality(pref);
      applyPlayerResolutionCaps(player, prefH, prefH, canUsePlayerRef);
    }
  }, [streamUrl, videoQualities, player, settings?.defaultQuality]);

  const syncAudioLanguageTrack = (p, tracksList, desiredTrack) => {
    if (!isVideoPlayerAlive(p, canUsePlayerRef)) return;
    const fallbackTracks = readPlayerProp(p, 'availableAudioTracks', null, canUsePlayerRef);
    const tracks = Array.isArray(tracksList) && tracksList.length > 0
      ? tracksList
      : (Array.isArray(fallbackTracks) ? fallbackTracks : []);
    if (tracks.length === 1) {
      if (!readPlayerProp(p, 'audioTrack', null, canUsePlayerRef) && tracks[0]) {
        writePlayerProp(p, 'audioTrack', tracks[0], canUsePlayerRef);
      }
      return;
    }
    if (tracks.length <= 0) return;

    const wantDub = desiredTrack === 'dub';
    const target = tracks.find((t) => {
      const lang = (t?.language || '').toLowerCase();
      const lbl = `${t?.label || ''} ${t?.name || ''}`.toLowerCase();
      if (wantDub) {
        return lang === 'en' || lang === 'eng' || lang.startsWith('en-') || lbl.includes('english');
      }
      return lang === 'ja' || lang === 'jpn' || lang.startsWith('ja-') || lbl.includes('japanese');
    });

    const curAudioTrack = readPlayerProp(p, 'audioTrack', null, canUsePlayerRef);
    if (target && curAudioTrack?.id !== target.id) {
      writePlayerProp(p, 'audioTrack', target, canUsePlayerRef);
    }
  };

  const syncQualitiesFromTracks = (tracks) => {
    if (!Array.isArray(tracks) || tracks.length === 0) return;
    // Never wipe the multi-resolution quality menu while playing a locked single-variant sub-playlist
    if (lockedVariantUrlRef.current && tracks.length <= 1) {
      const only = tracks[0];
      if (only?.size?.height) {
        const lbl = normalizeResolutionLabel(only.size.width, only.size.height);
        if (lbl) setActiveVideoRes(lbl);
      }
      return;
    }
    const rawAudioTracks = readPlayerProp(player, 'availableAudioTracks', null, canUsePlayerRef);
    const audioCount = Array.isArray(rawAudioTracks) ? rawAudioTracks.length : 0;
    const sepAudio = hasSeparateAudioRef.current || audioCount > 1;
    if (audioCount > 1) hasSeparateAudioRef.current = true;

    const parsedFromTracks = [];
    tracks.forEach((t) => {
      if (t?.isSupported === false) return;
      const w = Number(t?.size?.width || 0);
      const h = Number(t?.size?.height || 0);
      const bps = Number(t?.peakBitrate || t?.bitrate || t?.averageBitrate || 0);
      const urlLow = String(t?.url || '').toLowerCase();
      // Ignore HLS trick-play / I-FRAME thumbnail tracks (e.g. iframes-f3-v1-a1.m3u8 @ 40 kbps -> "360p 0.0 Mbps")
      if (urlLow.includes('iframe') || urlLow.includes('trickplay') || urlLow.includes('thumbnail')) return;
      if (bps > 0 && bps < 120_000) return;
      let label = normalizeResolutionLabel(w, h);
      if (!label && bps > 0) {
        const kbps = Math.round(bps / 1000);
        if (kbps >= 4000) label = '1080p';
        else if (kbps >= 1800) label = '720p';
        else if (kbps >= 700) label = '480p';
        else if (kbps >= 250) label = '360p';
        else label = `${kbps}k`;
      }
      if (!label) return;
      const estH = h > 0 ? h : (parseInt(label, 10) || 0);
      const estW = w > 0 ? w : Math.round((estH * 16) / 9);
      parsedFromTracks.push({
        key: label,
        label,
        width: estW,
        height: estH,
        bitrate: bps,
        url: t.url || null,
        hasSeparateAudio: sepAudio,
      });
    });
    if (parsedFromTracks.length === 0) return;

    setVideoQualities((prev) => {
      const byLabel = new Map(prev.map(x => [x.key, { ...x, hasSeparateAudio: Boolean(x.hasSeparateAudio || sepAudio) }]));
      parsedFromTracks.forEach((item) => {
        const existing = byLabel.get(item.key);
        if (!existing) {
          byLabel.set(item.key, item);
        } else {
          byLabel.set(item.key, {
            ...existing,
            width: item.width || existing.width,
            height: item.height || existing.height,
            bitrate: Math.max(item.bitrate || 0, existing.bitrate || 0),
            url: existing.url || item.url || null,
            hasSeparateAudio: Boolean(existing.hasSeparateAudio || item.hasSeparateAudio),
          });
        }
      });
      return Array.from(byLabel.values()).sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));
    });
  };

  useEffect(() => {
    if (!streamUrl || (!streamUrl.includes('.m3u8') && !streamUrl.includes('/hls/'))) return;
    if (streamUrl.startsWith('file://')) return;
    let cancelled = false;
    const cachedMasterText = getCachedPlaylistText(streamUrl);
    // Use cached master playlist immediately (0ms) or wait briefly (120ms) so ExoPlayer knows single vs multi-variant before ABR checks fire
    const parseTimer = setTimeout(() => {
      if (cancelled) return;
      parseMasterPlaylistQualities(streamUrl, cachedMasterText || null, headersRef.current?.Referer || streamUrl)
        .then((parsed) => {
          if (cancelled || !Array.isArray(parsed) || parsed.length === 0) return;
          const sepAudio = Boolean(parsed.hasSeparateAudio || parsed.some(p => p.hasSeparateAudio));
          if (sepAudio) hasSeparateAudioRef.current = true;
          const RES_DIMS = {
            '2160p': { width: 3840, height: 2160 },
            '1440p': { width: 2560, height: 1440 },
            '1080p': { width: 1920, height: 1080 },
            '720p': { width: 1280, height: 720 },
            '480p': { width: 854, height: 480 },
            '360p': { width: 640, height: 360 },
          };
          setVideoQualities((prev) => {
            const byLabel = new Map(prev.map(x => [x.key, { ...x, hasSeparateAudio: Boolean(x.hasSeparateAudio || sepAudio) }]));
            parsed.forEach((p) => {
              const label = p.name;
              if (!label) return;
              const d = RES_DIMS[label] || { width: 1920, height: parseInt(label, 10) || 1080 };
              const existing = byLabel.get(label);
              byLabel.set(label, {
                key: label,
                label,
                width: p.width || existing?.width || d.width,
                height: p.height || existing?.height || d.height,
                bitrate: p.bitrate || existing?.bitrate || (d.height * 3000),
                url: p.url || existing?.url || null,
                hasSeparateAudio: Boolean(sepAudio || existing?.hasSeparateAudio),
              });
            });
            return Array.from(byLabel.values()).sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));
          });
        })
        .catch(() => { });
    }, cachedMasterText ? 0 : 120);
    return () => {
      cancelled = true;
      clearTimeout(parseTimer);
    };
  }, [streamUrl, headersKey]);

  const clearStallWatchdogs = useCallback(() => {
    const timers = stallWatchTimersRef.current;
    if (timers.handoff) { clearTimeout(timers.handoff); timers.handoff = null; }
    if (timers.fatal) { clearTimeout(timers.fatal); timers.fatal = null; }
  }, []);

  // Event-driven stall watchdog scheduled ONLY while ExoPlayer reports `loading` (zero idle interval during playback).
  // Quality switching in Auto mode is delegated strictly to Media3 AdaptiveTrackSelection so buffered chunks are preserved.
  const scheduleStallWatchdogs = useCallback(() => {
    clearStallWatchdogs();
    const curUrl = streamUrlRef.current;
    if (!player || !curUrl || curUrl.startsWith('file://') || loadingRef.current || userPausedRef.current) {
      return;
    }
    const timers = stallWatchTimersRef.current;

    timers.handoff = setTimeout(() => {
      timers.handoff = null;
      const now = Date.now();
      const bufStart = bufferingStartedAtRef.current;
      const urlNow = streamUrlRef.current;
      if (!urlNow || loadingRef.current || userPausedRef.current || bufStart <= 0) return;
      if (!isNetworkConnectedRef.current) {
        pendingNetRecoveryRef.current = true;
        bufferingStartedAtRef.current = now;
        if (!isBufferingRef.current) setIsBuffering(true);
        return;
      }
      if (now - bufStart >= 8_800 && now - lastNetTransitionAtRef.current < 8_000) {
        recoverPlaybackInPlaceRef.current?.('handoff_stall');
      }
    }, 9_000);

    const rawNativeTracks = readPlayerProp(player, 'availableVideoTracks', null, canUsePlayerRef);
    const nativeTracksCount = Array.isArray(rawNativeTracks) ? rawNativeTracks.length : 0;
    const parsedTiersCount = (videoQualitiesRef.current || []).filter((q) => q.height > 0).length;
    const isSingleVariant = nativeTracksCount === 1 || (parsedTiersCount === 1 && nativeTracksCount <= 1);
    const isManualQSwitchActive = Boolean(
      manualQualitySwitchRef.current.active &&
      !manualQualitySwitchRef.current.fallbackDone &&
      (Date.now() - manualQualitySwitchRef.current.at) < 25_000
    );
    const baseFatalMs = isManualQSwitchActive
      ? 8_500
      : (selectedQualityRef.current === 'auto'
        ? (isSingleVariant ? 7_000 : 9_000)
        : 11_000);
    const curSpd = Math.max(1.0, playbackSpeedRef.current || 1.0);
    const speedHeadroom = curSpd > 1.05 ? Math.min(1.6, Math.max(1.1, curSpd * 0.85)) : 1.0;
    const fatalTimeoutMs = Math.round(baseFatalMs * speedHeadroom);
    timers.fatal = setTimeout(() => {
      timers.fatal = null;
      const now = Date.now();
      const bufStart = bufferingStartedAtRef.current;
      const urlNow = streamUrlRef.current;
      if (!urlNow || loadingRef.current || userPausedRef.current || bufStart <= 0) return;
      if (!isNetworkConnectedRef.current) {
        pendingNetRecoveryRef.current = true;
        bufferingStartedAtRef.current = now;
        if (!isBufferingRef.current) setIsBuffering(true);
        return;
      }
      // If a manual quality jump (e.g. Auto -> 1080p) stalled, revert ONLY quality to Auto on the same server
      // instead of blacklisting the healthy server or triggering failover/language changes.
      if (
        manualQualitySwitchRef.current.active &&
        !manualQualitySwitchRef.current.fallbackDone &&
        (now - manualQualitySwitchRef.current.at) < 25_000
      ) {
        const failedLabel = manualQualitySwitchRef.current.targetKey || selectedQualityRef.current || 'HD';
        manualQualitySwitchRef.current = { active: false, at: 0, targetKey: '', fallbackDone: true };
        bufferingStartedAtRef.current = now;
        onShowToastRef.current?.(`Connection too slow for ${failedLabel} — switched back to Auto`);
        applyQualitySelectionRef.current?.('auto', videoQualitiesRef.current, { isUserAction: false });
        scheduleStallWatchdogs();
        return;
      }
      if (now - bufStart >= fatalTimeoutMs && stallReportedUrlRef.current !== urlNow) {
        stallReportedUrlRef.current = urlNow;
        bufferingStartedAtRef.current = 0;
        flushQoeSession(true);
        onStreamStallRef.current?.({
          reason: 'buffering_stall',
          time: currentTimeRef.current || 0,
        });
      }
    }, fatalTimeoutMs);
  }, [player, clockStore, clearStallWatchdogs]);

  useEffect(() => clearStallWatchdogs, [clearStallWatchdogs, streamUrl]);

  const applyPlayerSpeedSafe = useCallback(
    (targetPlayer, rawSpeed, { forceRate = false, fromUser = false } = {}) => {
      const safeSp = Math.round(Math.min(2.5, Math.max(0.25, Number(rawSpeed) || 1.0)) * 100) / 100;
      if (!isVideoPlayerAlive(targetPlayer, canUsePlayerRef)) return safeSp;

      const bucket = safeSp > 1.2 ? `fast_${Math.ceil(safeSp * 2)}` : 'normal';
      if (appliedBufferBucketRef.current !== bucket) {
        appliedBufferBucketRef.current = bucket;
        const bufferOptions = safeSp > 1.2
          ? {
              preferredForwardBufferDuration: Math.min(75, Math.round(50 * safeSp)),
              minBufferForPlayback: Math.min(2.5, Math.max(0.7, Math.round(0.7 * safeSp * 10) / 10)),
              minBufferAfterRebuffer: Math.min(8.0, Math.round(4.5 * safeSp * 10) / 10),
              backBufferDuration: 25,
              maxBufferBytes: 80 * 1024 * 1024,
              prioritizeTimeOverSizeThreshold: true,
            }
          : {
              preferredForwardBufferDuration: 50,
              minBufferForPlayback: 0.7,
              minBufferAfterRebuffer: 4.5,
              backBufferDuration: 25,
              maxBufferBytes: 64 * 1024 * 1024,
              prioritizeTimeOverSizeThreshold: true,
            };
        writePlayerProp(targetPlayer, 'bufferOptions', bufferOptions, canUsePlayerRef);
      }

      if (!appliedPitchRef.current) {
        appliedPitchRef.current = true;
        writePlayerProp(targetPlayer, 'preservesPitch', true, canUsePlayerRef);
      }

      if (forceRate || Math.abs((appliedRateRef.current || 1.0) - safeSp) > 0.005) {
        appliedRateRef.current = safeSp;
        writePlayerProp(targetPlayer, 'playbackRate', safeSp, canUsePlayerRef);
      }

      updatePlaybackBufferState({ playbackRate: safeSp });
      if (fromUser && bufferingStartedAtRef.current > 0) {
        bufferingStartedAtRef.current = Date.now();
        scheduleStallWatchdogs();
      }
      return safeSp;
    },
    [scheduleStallWatchdogs]
  );
  const applyPlayerSpeedSafeRef = useRef(applyPlayerSpeedSafe);
  applyPlayerSpeedSafeRef.current = applyPlayerSpeedSafe;

  const recoverPlaybackInPlace = useCallback(
    (_reason) => {
      const curUrl = streamUrlRef.current;
      const src = videoSourceRef.current;
      if (!isVideoPlayerAlive(player, canUsePlayerRef) || !curUrl || curUrl.startsWith('file://') || !src) return false;
      if (inPlaceRecoveryCountRef.current >= 2) return false;
      inPlaceRecoveryCountRef.current += 1;
      lastRecoveryAtRef.current = Date.now();
      pendingNetRecoveryRef.current = false;
      errorReportedUrlRef.current = '';
      stallReportedUrlRef.current = '';
      bufferingStartedAtRef.current = lastRecoveryAtRef.current;
      const resumeAt = currentTimeRef.current > 0.5 ? currentTimeRef.current : (savedResumeTimeRef.current || 0);
      qualitySeekRestoreRef.current = {
        masterUrl: curUrl,
        targetUri: activeStreamUrlRef.current,
        time: resumeAt,
        playing: !userPausedRef.current,
        speed: playbackSpeedRef.current || 1.0,
        targetLabel: '',
        isUserAction: false,
        targetHeight: selectedQualityRef.current === 'auto'
          ? 0
          : (parseInt(selectedQualityRef.current, 10) || 0),
      };
      setIsBuffering(true);
      return invokePlayerMethod(player, 'replace', [src], canUsePlayerRef).ok;
    },
    [player]
  );
  const recoverPlaybackInPlaceRef = useRef(recoverPlaybackInPlace);
  recoverPlaybackInPlaceRef.current = recoverPlaybackInPlace;

  useEffect(() => {
    return () => {
      flushQoeSession(false);
    };
  }, [streamUrl, flushQoeSession]);

  // Register warm standby CDN stream natively for aligned segment stitching
  useEffect(() => {
    if (!streamUrl || !standbyStream?.url) return;
    if (standbyStream.primaryUrl && standbyStream.primaryUrl !== streamUrl) return;
    getAniPlayNative()?.setStandbyStream?.(streamUrl, standbyStream.url, standbyStream.referer || '');
  }, [streamUrl, standbyStream?.url, standbyStream?.referer, standbyStream?.primaryUrl]);

  // Sync native ExpoVideoHlsPrefetcher Red/Green gate cleanly with JS PlaybackBandwidthGate
  useEffect(() => {
    const Native = getAniPlayNative();
    const unsub = subscribePlaybackBufferGate((healthy) => {
      Native?.setBackgroundPrefetchAllowed?.(Boolean(healthy));
    });
    return () => {
      unsub();
      Native?.setBackgroundPrefetchAllowed?.(true);
    };
  }, []);

  // Seamless network-switch & reconnect recovery via native ConnectivityManager events
  useEffect(() => {
    const Native = getAniPlayNative();
    let mounted = true;
    Native?.getNetworkState?.()?.then?.((snap) => {
      if (!mounted || !snap) return;
      isNetworkConnectedRef.current = snap.isConnected !== false;
      if (snap.transport && snap.transport !== 'none') {
        lastTransportRef.current = snap.transport;
      }
    })?.catch?.(() => { });

    const sub = DeviceEventEmitter.addListener('AniPlayNetworkChanged', (evt) => {
      if (!mounted || !evt) return;
      const connected = evt.isConnected !== false;
      const transport = String(evt.transport || 'unknown');
      const now = Date.now();
      const wasDisconnected = !isNetworkConnectedRef.current;
      const transportChanged = (
        lastTransportRef.current !== 'unknown' &&
        transport !== 'none' &&
        lastTransportRef.current !== transport
      );

      isNetworkConnectedRef.current = connected;
      lastNetTransitionAtRef.current = now;
      if (connected && transport !== 'none') {
        lastTransportRef.current = transport;
      }

      if (!connected) {
        return;
      }

      errorReportedUrlRef.current = '';
      stallReportedUrlRef.current = '';

      if (selectedQualityRef.current === 'auto' && transportChanged) {
        if (!lockedVariantUrlRef.current) {
          applyPlayerResolutionCaps(player, null, null, canUsePlayerRef);
        }
      }

      const needsRecover = (
        pendingNetRecoveryRef.current ||
        (wasDisconnected && readPlayerProp(player, 'status', null, canUsePlayerRef) === 'error') ||
        (
          (wasDisconnected || transportChanged) &&
          isBufferingRef.current &&
          bufferingStartedAtRef.current > 0 &&
          now - bufferingStartedAtRef.current > 3_500
        )
      );

      if (needsRecover) {
        if (netRecoveryTimerRef.current) {
          clearTimeout(netRecoveryTimerRef.current);
        }
        netRecoveryTimerRef.current = setTimeout(() => {
          netRecoveryTimerRef.current = null;
          if (!mounted || !isNetworkConnectedRef.current) return;
          recoverPlaybackInPlaceRef.current?.(wasDisconnected ? 'reconnected' : 'handoff');
        }, 280);
      }
    });

    return () => {
      mounted = false;
      sub?.remove?.();
      if (netRecoveryTimerRef.current) {
        clearTimeout(netRecoveryTimerRef.current);
        netRecoveryTimerRef.current = null;
      }
    };
  }, [player]);

  useEffect(() => {
    if (!isVideoPlayerAlive(player, canUsePlayerRef)) return undefined;
    let disposed = false;
    const listenerGuardRef = {
      get current() {
        return !disposed && canUsePlayerRef.current;
      },
    };
    const subStatus = addPlayerListenerSafe(player, 'statusChange', ({ status, error }) => {
      if (status === 'error' && lockedVariantUrlRef.current && streamUrlRef.current) {
        const failedUri = lockedVariantUrlRef.current;
        failedVariantUrlsRef.current.add(failedUri);
        const masterTarget = streamUrlRef.current;
        const prevRestore = qualitySeekRestoreRef.current;
        const failedLbl = manualQualitySwitchRef.current.targetKey || selectedQualityRef.current || 'HD';
        manualQualitySwitchRef.current = { active: false, at: 0, targetKey: '', fallbackDone: true };
        qualitySeekRestoreRef.current = {
          masterUrl: masterTarget,
          targetUri: masterTarget,
          time: prevRestore?.time > 0.5 ? prevRestore.time : (currentTimeRef.current || savedResumeTimeRef.current || 0),
          playing: prevRestore ? prevRestore.playing : (settingsRef.current?.autoPlay !== false),
          speed: playbackSpeedRef.current || 1.0,
          targetLabel: '',
          isUserAction: false,
          targetHeight: 0,
        };
        setSelectedQuality('auto');
        applyPlayerResolutionCaps(player, null, null, listenerGuardRef);
        onShowToastRef.current?.(`${failedLbl} unavailable — switched back to Auto`);
        setLockedVariantUrl(null);
        return;
      }

      if (
        status === 'error' &&
        streamUrlRef.current &&
        manualQualitySwitchRef.current.active &&
        !manualQualitySwitchRef.current.fallbackDone &&
        (Date.now() - manualQualitySwitchRef.current.at) < 20_000
      ) {
        const failedLbl = manualQualitySwitchRef.current.targetKey || selectedQualityRef.current || 'HD';
        manualQualitySwitchRef.current = { active: false, at: 0, targetKey: '', fallbackDone: true };
        bufferingStartedAtRef.current = Date.now();
        onShowToastRef.current?.(`${failedLbl} failed to load — switched back to Auto`);
        applyQualitySelectionRef.current?.('auto', videoQualitiesRef.current, { isUserAction: false });
        setIsBuffering(true);
        if (recoverPlaybackInPlaceRef.current) {
          recoverPlaybackInPlaceRef.current('quality_revert');
        }
        return;
      }

      if (status === 'error' && streamUrlRef.current && errorReportedUrlRef.current !== streamUrlRef.current) {
        const curUrl = streamUrlRef.current;
        const errMsg = String(error?.message || 'playback_error');
        const isAuthOrTokenExpired = /\b(401|403|410)\b|response code:\s*(?:401|403|410)|_token_expired/i.test(errMsg);
        if (isAuthOrTokenExpired && !curUrl.startsWith('file://') && onTokenExpiredRef.current) {
          errorReportedUrlRef.current = curUrl;
          bufferingStartedAtRef.current = 0;
          setIsBuffering(true);
          onTokenExpiredRef.current({
            reason: 'token_expired',
            time: currentTimeRef.current || savedResumeTimeRef.current || 0,
          });
          return;
        }
        const canRecoverInPlace = (
          !curUrl.startsWith('file://') &&
          Boolean(videoSourceRef.current) &&
          inPlaceRecoveryCountRef.current < 2
        );
        if (!isNetworkConnectedRef.current) {
          pendingNetRecoveryRef.current = true;
          if (bufferingDebounceTimerRef.current) {
            clearTimeout(bufferingDebounceTimerRef.current);
            bufferingDebounceTimerRef.current = null;
          }
          setIsBuffering(true);
          return;
        }

        const recentNetSwitch = Date.now() - lastNetTransitionAtRef.current < 8_000;
        const looksHardUnrecoverable =
          /_upstream_error|http_(?:404|500|502|503|504)|unknownhost|unable to resolve|failed to connect to.*\[::\]|failed to connect to.*0\.0\.0\.0|econnrefused|err_name_not_resolved|certpathvalidatorexception|trust anchor|sslhandshake|response code:\s*(403|404|410|500|502|503|504)|http\s*(403|404|410|500|502|503|504)/i.test(errMsg);
        const looksTransientNet = !looksHardUnrecoverable && /timeout|socket|reset|abort|connection|host|eof|ssl|network|resolve|http/i.test(errMsg);

        if (canRecoverInPlace && (recentNetSwitch || looksTransientNet)) {
          pendingNetRecoveryRef.current = false;
          setIsBuffering(true);
          if (netRecoveryTimerRef.current) clearTimeout(netRecoveryTimerRef.current);
          netRecoveryTimerRef.current = setTimeout(() => {
            netRecoveryTimerRef.current = null;
            if (streamUrlRef.current !== curUrl) return;
            recoverPlaybackInPlaceRef.current?.('transient_error');
          }, 380);
          return;
        }

        errorReportedUrlRef.current = curUrl;
        if (bufferingDebounceTimerRef.current) {
          clearTimeout(bufferingDebounceTimerRef.current);
          bufferingDebounceTimerRef.current = null;
        }
        if (seekSafetyTimerRef.current) {
          clearTimeout(seekSafetyTimerRef.current);
          seekSafetyTimerRef.current = null;
        }
        if (seekSpinnerTimerRef.current) {
          clearTimeout(seekSpinnerTimerRef.current);
          seekSpinnerTimerRef.current = null;
        }
        bufferingStartedAtRef.current = 0;
        isSeekingRef.current = false;
        setIsSeeking(false);
        setIsBuffering(false);
        setWaitingFirstFrame(false);
        flushQoeSession(true);
        onStreamErrorRef.current?.({
          reason: errMsg,
          time: currentTimeRef.current || savedResumeTimeRef.current || 0,
        });
        return;
      }

      if (status === 'loading') {
        const now = Date.now();
        if (!bufferingStartedAtRef.current && !userPausedRef.current) {
          bufferingStartedAtRef.current = now;
        }
        updatePlaybackBufferState({ hasActiveUrl: Boolean(streamUrlRef.current), isBuffering: true });
        if (!userPausedRef.current) {
          scheduleStallWatchdogs();
        }
        const recentSeek = isSeekingRef.current || (now - (lastSeekAtRef.current || 0) < 1500);
        if (hasStartedPlaybackRef.current && !loadingRef.current && !recentSeek) {
          if (qoeSessionRef.current.streamUrl === streamUrlRef.current) {
            qoeSessionRef.current.rebufferCount += 1;
          }
          // Quick 140ms debounce before displaying Loading Wheel on slow-network pauses
          if (!bufferingDebounceTimerRef.current) {
            bufferingDebounceTimerRef.current = setTimeout(() => {
              bufferingDebounceTimerRef.current = null;
              if (bufferingStartedAtRef.current > 0) {
                setIsBuffering(true);
              }
            }, 140);
          }
        } else {
          if (bufferingDebounceTimerRef.current) {
            clearTimeout(bufferingDebounceTimerRef.current);
            bufferingDebounceTimerRef.current = null;
          }
          setIsBuffering(true);
        }
      } else {
        clearStallWatchdogs();
        if (bufferingDebounceTimerRef.current) {
          clearTimeout(bufferingDebounceTimerRef.current);
          bufferingDebounceTimerRef.current = null;
        }
        if (status === 'readyToPlay') {
          if (manualQualitySwitchRef.current.active && (Date.now() - manualQualitySwitchRef.current.at) > 500) {
            manualQualitySwitchRef.current = { active: false, at: 0, targetKey: '', fallbackDone: false };
          }
          if (!playbackThreadsPinnedRef.current) {
            playbackThreadsPinnedRef.current = true;
            try { getAniPlayNative()?.pinPlaybackThreads?.(); } catch (_) { }
          }
          if (seekSafetyTimerRef.current) {
            clearTimeout(seekSafetyTimerRef.current);
            seekSafetyTimerRef.current = null;
          }
          if (seekSpinnerTimerRef.current) {
            clearTimeout(seekSpinnerTimerRef.current);
            seekSpinnerTimerRef.current = null;
          }
          bufferingStartedAtRef.current = 0;
          isSeekingRef.current = false;
          setIsSeeking(false);
          setIsBuffering(false);
          updatePlaybackBufferState({ hasActiveUrl: Boolean(streamUrlRef.current), isBuffering: false });
          const curUrl = streamUrlRef.current || '';
          const isLocalSrc =
            curUrl.startsWith('file://') || curUrl.startsWith('content://') || curUrl.startsWith('/');
          const pPlayingNow = readPlayerProp(player, 'playing', false, listenerGuardRef);
          const pTrackNow = readPlayerProp(player, 'videoTrack', null, listenerGuardRef);
          if (
            waitingFirstFrameRef.current &&
            (isLocalSrc || (pPlayingNow && pTrackNow != null && (currentTimeRef.current || 0) > 0.25))
          ) {
            handleFirstFrameRenderRef.current?.();
          }
        } else {
          setIsBuffering(false);
        }
      }
      if (status === 'readyToPlay' && streamUrlRef.current) {
        if (seekSafetyTimerRef.current) {
          clearTimeout(seekSafetyTimerRef.current);
          seekSafetyTimerRef.current = null;
        }
        if (seekSpinnerTimerRef.current) {
          clearTimeout(seekSpinnerTimerRef.current);
          seekSpinnerTimerRef.current = null;
        }
        isSeekingRef.current = false;
        setIsSeeking(false);
        setIsBuffering(false);
        if (!sourceLoadedAtRef.current) sourceLoadedAtRef.current = Date.now();
        const availVTracks = readPlayerProp(player, 'availableVideoTracks', null, listenerGuardRef);
        if (availVTracks?.length) {
          syncQualitiesFromTracks(availVTracks);
        }
        const availATracks = readPlayerProp(player, 'availableAudioTracks', null, listenerGuardRef);
        if (availATracks?.length) {
          if (availATracks.length > 1) hasSeparateAudioRef.current = true;
          syncAudioLanguageTrack(player, availATracks, audioTrackPropRef.current);
        }

        const restore = qualitySeekRestoreRef.current;
        const liveSize = readPlayerProp(player, 'videoTrack', null, listenerGuardRef)?.size;
        if (liveSize?.height) {
          const lbl = normalizeResolutionLabel(liveSize.width, liveSize.height);
          if (lbl) setActiveVideoRes(lbl);
        } else if (restore?.targetLabel && lockedVariantUrlRef.current) {
          setActiveVideoRes(restore.targetLabel);
        }

        const pDur = readPlayerProp(player, 'duration', 0, listenerGuardRef) || 0;
        if (pDur > 0 && Math.abs(pDur - durationRef.current) > 1) {
          setDuration(pDur);
          durationRef.current = pDur;
          clockStore.update({ duration: pDur });
        }

        if (restore && (!restore.targetUri || restore.targetUri === activeStreamUrlRef.current)) {
          qualitySeekRestoreRef.current = null;
          resumeAppliedRef.current = true;
          autoPlayedUrlRef.current = streamUrlRef.current;
          appliedSourceSpeedRef.current = true;
          if (restore.speed && restore.speed !== 1) {
            applyPlayerSpeedSafeRef.current?.(player, restore.speed);
          }
          if (restore.time > 0.5) {
            if (seekPlayerSafe(player, restore.time, listenerGuardRef)) {
              currentTimeRef.current = restore.time;
              clockStore.update({ currentTime: restore.time, duration: pDur || durationRef.current });
            }
          }
          const isCurrentlyPlaying = readPlayerProp(player, 'playing', false, listenerGuardRef);
          if (restore.playing) {
            userPausedRef.current = false;
            if (!isCurrentlyPlaying) {
              invokePlayerMethod(player, 'play', [], listenerGuardRef);
            }
          } else {
            userPausedRef.current = true;
            if (isCurrentlyPlaying) {
              invokePlayerMethod(player, 'pause', [], listenerGuardRef);
            }
          }
          if (restore.isUserAction && restore.targetLabel) {
            onShowToastRef.current?.(`Quality: ${restore.targetLabel}`);
          }
          return;
        }

        if (!appliedSourceSpeedRef.current) {
          appliedSourceSpeedRef.current = true;
          const spNow = playbackSpeedRef.current || 1.0;
          if (Math.abs(spNow - 1.0) > 0.005 || Math.abs((appliedRateRef.current || 1.0) - spNow) > 0.005) {
            applyPlayerSpeedSafeRef.current?.(player, spNow);
          }
        }

        const resumeAt = savedResumeTimeRef.current || 0;
        if (!resumeAppliedRef.current && resumeAt > 2 && pDur > 15 && resumeAt < pDur - 10) {
          resumeAppliedRef.current = true;
          if (seekPlayerSafe(player, resumeAt, listenerGuardRef)) {
            currentTimeRef.current = resumeAt;
            clockStore.update({ currentTime: resumeAt, duration: pDur || durationRef.current });
          }
        }
        if (!userPausedRef.current && settingsRef.current?.autoPlay !== false) {
          autoPlayedUrlRef.current = streamUrlRef.current;
          if (!readPlayerProp(player, 'playing', false, listenerGuardRef)) {
            invokePlayerMethod(player, 'play', [], listenerGuardRef);
          }
        }
      }
    }, listenerGuardRef);

    const subSourceLoad = addPlayerListenerSafe(player, 'sourceLoad', (payload) => {
      if (payload?.availableAudioTracks?.length) {
        if (payload.availableAudioTracks.length > 1) hasSeparateAudioRef.current = true;
        syncAudioLanguageTrack(player, payload.availableAudioTracks, audioTrackPropRef.current);
      }
      if (payload?.availableVideoTracks?.length) {
        syncQualitiesFromTracks(payload.availableVideoTracks);
      }
    }, listenerGuardRef);

    const subAudioTracks = addPlayerListenerSafe(player, 'availableAudioTracksChange', (payload) => {
      if (payload?.availableAudioTracks?.length) {
        if (payload.availableAudioTracks.length > 1) hasSeparateAudioRef.current = true;
        syncAudioLanguageTrack(player, payload.availableAudioTracks, audioTrackPropRef.current);
      }
    }, listenerGuardRef);

    const subVideoTrack = addPlayerListenerSafe(player, 'videoTrackChange', ({ videoTrack }) => {
      if (videoTrack?.size?.height) {
        const lbl = normalizeResolutionLabel(videoTrack.size.width, videoTrack.size.height);
        if (lbl) setActiveVideoRes(lbl);
      }
      const availVTracks = readPlayerProp(player, 'availableVideoTracks', null, listenerGuardRef);
      if (availVTracks?.length) {
        syncQualitiesFromTracks(availVTracks);
      }
    }, listenerGuardRef);

    const subPlaying = addPlayerListenerSafe(player, 'playingChange', ({ isPlaying: playing }) => {
      setIsPlaying(playing);
      if (playing && waitingFirstFrameRef.current && streamUrlRef.current && !loadingRef.current) {
        const curUrl = streamUrlRef.current || '';
        const isLocalSrc =
          curUrl.startsWith('file://') || curUrl.startsWith('content://') || curUrl.startsWith('/');
        if (firstFrameRenderedRef.current) {
          setWaitingFirstFrame(false);
          writePlayerProp(player, 'muted', Boolean(upNextVisibleRef.current), listenerGuardRef);
        } else if (
          readPlayerProp(player, 'status', null, listenerGuardRef) === 'readyToPlay' &&
          (isLocalSrc || (readPlayerProp(player, 'videoTrack', null, listenerGuardRef) != null && (currentTimeRef.current || 0) > 0.25))
        ) {
          handleFirstFrameRenderRef.current?.();
        }
      }
      if (!playing && onProgressRef.current && streamUrlRef.current && currentTimeRef.current > 1.5) {
        onProgressRef.current(
          currentTimeRef.current,
          durationRef.current || readPlayerProp(player, 'duration', 0, listenerGuardRef) || 0
        );
      }
    }, listenerGuardRef);

    const subTime = addPlayerListenerSafe(player, 'timeUpdate', ({ currentTime: t, bufferedPosition }) => {
      if (seekPreviewTimeRef.current !== null) return;
      const nowMs = Date.now();
      const pStatus = readPlayerProp(player, 'status', null, listenerGuardRef);
      const pDurRaw = readPlayerProp(player, 'duration', 0, listenerGuardRef) || 0;
      const pTrack = readPlayerProp(player, 'videoTrack', null, listenerGuardRef);
      const pPlaying = readPlayerProp(player, 'playing', false, listenerGuardRef);

      // Ignore stale pre-seek ExoPlayer timeUpdate ticks already in flight over the bridge
      if (
        isSeekingRef.current &&
        nowMs - (lastSeekAtRef.current || 0) < 650 &&
        Math.abs(t - (lastSeekTargetRef.current || 0)) > 2.5
      ) {
        return;
      }
      if (
        isSeekingRef.current &&
        (Math.abs(t - (lastSeekTargetRef.current || 0)) <= 2.5 || nowMs - (lastSeekAtRef.current || 0) >= 650)
      ) {
        if (seekSpinnerTimerRef.current) {
          clearTimeout(seekSpinnerTimerRef.current);
          seekSpinnerTimerRef.current = null;
        }
        if (seekSafetyTimerRef.current && pStatus === 'readyToPlay') {
          clearTimeout(seekSafetyTimerRef.current);
          seekSafetyTimerRef.current = null;
          isSeekingRef.current = false;
          setIsSeeking(false);
          setIsBuffering(false);
        }
      }
      currentTimeRef.current = t;
      const curDur = pDurRaw || durationRef.current || 0;
      if (pDurRaw > 0 && Math.abs(pDurRaw - durationRef.current) > 1) {
        durationRef.current = pDurRaw;
        setDuration(pDurRaw);
      }
      clockStore.update({
        currentTime: t,
        bufferedTime: (typeof bufferedPosition === 'number' && bufferedPosition >= 0) ? bufferedPosition : undefined,
        duration: curDur > 0 ? curDur : undefined,
      });
      if (typeof bufferedPosition === 'number' && bufferedPosition >= 0) {
        updatePlaybackBufferState({
          hasActiveUrl: Boolean(streamUrlRef.current),
          bufferedAheadSec: Math.max(0, bufferedPosition - t),
          isBuffering: isBufferingRef.current,
        });
      }
      if (streamUrlRef.current && !loadingRef.current && curDur > 5 && t > 1.5) {
        if (!hasStartedPlaybackRef.current && firstFrameRenderedRef.current) {
          hasStartedPlaybackRef.current = true;
        }
        if (
          curDur > 45 &&
          t >= curDur - 45 &&
          hasNextEpisodeRef.current &&
          upNextPrefetchUrlRef.current !== streamUrlRef.current
        ) {
          upNextPrefetchUrlRef.current = streamUrlRef.current;
          onPrepareNextEpisodeRef.current?.();
        }
      }
      if (Math.abs(t - lastAdvancedPosRef.current.time) >= 0.08) {
        if (isSeekingRef.current && pStatus === 'readyToPlay') {
          if (seekSafetyTimerRef.current) {
            clearTimeout(seekSafetyTimerRef.current);
            seekSafetyTimerRef.current = null;
          }
          isSeekingRef.current = false;
          setIsSeeking(false);
          setIsBuffering(false);
        }
      }
      if (Math.abs(t - lastAdvancedPosRef.current.time) >= 0.25) {
        lastAdvancedPosRef.current = { time: t, at: nowMs };
        if (bufferingStartedAtRef.current > 0) {
          bufferingStartedAtRef.current = 0;
          clearStallWatchdogs();
        }
        const curUrl = streamUrlRef.current || '';
        const isLocalSrc =
          curUrl.startsWith('file://') || curUrl.startsWith('content://') || curUrl.startsWith('/');
        if (
          waitingFirstFrameRef.current &&
          !firstFrameRenderedRef.current &&
          streamUrlRef.current &&
          !loadingRef.current &&
          pStatus === 'readyToPlay' &&
          (isLocalSrc || (t > 0.25 && pTrack != null))
        ) {
          handleFirstFrameRenderRef.current?.();
        }
        if (
          inPlaceRecoveryCountRef.current > 0 &&
          pPlaying &&
          nowMs - (lastRecoveryAtRef.current || 0) >= 8_000
        ) {
          inPlaceRecoveryCountRef.current = 0;
        }
      }
      // Quality adaptation in Auto mode is handled natively by Media3 AdaptiveTrackSelection + DefaultBandwidthMeter
      // at segment boundaries without discarding buffered media chunks.
      // Auto-skip verified intro/outro when user explicitly enabled Auto-Skip in Settings
      if (
        Boolean(settingsRef.current?.autoSkipIntro && settingsRef.current?.autoSkipExplicit) &&
        streamUrlRef.current &&
        !loadingRef.current &&
        curDur > 60
      ) {
        const epKey = `${animeInfoRef.current?.id || '0'}_${episodeRef.current || '0'}`;
        if (autoSkippedRef.current.key !== epKey) {
          autoSkippedRef.current = { key: epKey, intro: false, outro: false };
        }
        const curIntro = skipTimesRef.current?.intro;
        const curOutro = skipTimesRef.current?.outro;
        if (curIntro && !autoSkippedRef.current.intro && t >= curIntro.start + 0.25 && t < curIntro.end - 1.5) {
          autoSkippedRef.current.intro = true;
          const jumpTo = Math.min(curIntro.end, Math.max(0, curDur - 0.5));
          if (seekPlayerSafe(player, jumpTo, listenerGuardRef)) {
            currentTimeRef.current = jumpTo;
            clockStore.update({ currentTime: jumpTo });
            onShowToastRef.current?.('Skipped Intro');
          }
          return;
        }
        if (curOutro && !autoSkippedRef.current.outro && t >= curOutro.start + 0.25 && t < curOutro.end - 1.5) {
          autoSkippedRef.current.outro = true;
          onShowToastRef.current?.('Skipped Outro');
          if (curOutro.end >= curDur - 3 && hasNextEpisodeRef.current && onNextEpisodeRef.current) {
            if (settingsRef.current?.autoNext !== false) {
              triggerUpNextRef.current?.();
            } else {
              onNextEpisodeRef.current();
            }
          } else {
            const jumpTo = Math.min(curOutro.end, Math.max(0, curDur - 0.5));
            if (seekPlayerSafe(player, jumpTo, listenerGuardRef)) {
              currentTimeRef.current = jumpTo;
              clockStore.update({ currentTime: jumpTo });
            }
          }
          return;
        }
      }
      const now = Date.now();
      if (onProgressRef.current && streamUrlRef.current && !loadingRef.current && now - lastProgressSentRef.current >= 1500 && t > 1) {
        lastProgressSentRef.current = now;
        onProgressRef.current(t, curDur);
      }
    }, listenerGuardRef);

    const subEnd = addPlayerListenerSafe(player, 'playToEnd', () => {
      const url = streamUrlRef.current;
      const dur = durationRef.current || readPlayerProp(player, 'duration', 0, listenerGuardRef) || 0;
      const cur = currentTimeRef.current || 0;
      const sinceLoad = Date.now() - (sourceLoadedAtRef.current || 0);

      // Ignore spurious ExoPlayer STATE_ENDED emitted during clearMediaItems/replaceAsync(null) or failed loads
      if (
        !url ||
        loadingRef.current ||
        !hasStartedPlaybackRef.current ||
        sinceLoad < 2500 ||
        dur < 15 ||
        cur < Math.max(5, dur - 20)
      ) {
        return;
      }

      if (onProgressRef.current && dur > 0) {
        onProgressRef.current(dur, dur);
      }
      if (
        settingsRef.current?.autoNext !== false &&
        hasNextEpisodeRef.current &&
        onNextEpisodeRef.current &&
        autoNextFiredUrlRef.current !== url
      ) {
        autoNextFiredUrlRef.current = url;
        triggerUpNextRef.current?.();
      }
    }, listenerGuardRef);

    return () => {
      disposed = true;
      try { subStatus.remove(); } catch (_) { }
      try { subSourceLoad.remove(); } catch (_) { }
      try { subAudioTracks.remove(); } catch (_) { }
      try { subVideoTrack.remove(); } catch (_) { }
      try { subPlaying.remove(); } catch (_) { }
      try { subTime.remove(); } catch (_) { }
      try { subEnd.remove(); } catch (_) { }
      if (onProgressRef.current && streamUrlRef.current && currentTimeRef.current > 2) {
        onProgressRef.current(currentTimeRef.current, durationRef.current || 0);
      }
    };
  }, [player]);

  useEffect(() => {
    if (isVideoPlayerAlive(player, canUsePlayerRef) && streamUrl) {
      const tracks = readPlayerProp(player, 'availableAudioTracks', null, canUsePlayerRef);
      syncAudioLanguageTrack(player, tracks, audioTrack);
    }
  }, [player, audioTrack, streamUrl]);

  // Mark released/unmounted after preceding [player] effect cleanups run so deferred work never touches freed SharedObjects
  useEffect(() => {
    if (!player) return undefined;
    return () => {
      markPlayerReleased(player);
    };
  }, [player]);

  useEffect(() => {
    isComponentActiveRef.current = true;
    return () => {
      isComponentActiveRef.current = false;
      canUsePlayerRef.current = false;
    };
  }, []);

  // Resolve 100% accurate intro & outro intervals once real video duration is loaded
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
        if (cancelled || reqId !== skipReqIdRef.current) return;
        setSkipTimes(res);
      })
      .catch(() => { });

    return () => {
      cancelled = true;
    };
  }, [
    streamUrl,
    animeInfo?.id,
    animeInfo?.idMal,
    episode,
    duration,
    introInterval?.start,
    introInterval?.end,
    outroInterval?.start,
    outroInterval?.end,
  ]);

  // Default to English subtitle track across every anime regardless of index position
  useEffect(() => {
    if (manualSubPickRef.current) return;
    if (Array.isArray(subtitles) && subtitles.length > 0) {
      const nextIdx = findDefaultEnglishSubtitleIndex(subtitles);
      setSelectedSubIdx((prev) => (prev === nextIdx ? prev : nextIdx));
      return;
    }
    if (localSubtitlePath) {
      setSelectedSubIdx(0);
      return;
    }
    setSelectedSubIdx(-1);
  }, [subtitles, localSubtitlePath]);

  // Load selected subtitle file (preferring downloaded local VTT/SRT/ASS on ANY track index before network fallback)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (selectedSubIdx === -1) {
        setSubCues([]);
        return;
      }
      const Native = getAniPlayNative();
      const track = subtitles?.[selectedSubIdx];
      const trackFileStr = typeof track?.file === 'string' ? track.file : '';
      const localPathCandidate =
        track?.localPath ||
        (trackFileStr && /^(?:file:\/\/|\/)/i.test(trackFileStr) ? trackFileStr : null) ||
        (localSubtitlePath && (selectedSubIdx === 0 || isOffline) ? localSubtitlePath : null);

      if (localPathCandidate && Native?.readTextFile) {
        const cleanLocalPath = String(localPathCandidate).replace(/^file:\/\//i, '');
        const text = await Native.readTextFile(cleanLocalPath).catch(() => '');
        if (!cancelled && text) {
          const parsedLocal = parseSubtitles(text);
          if (parsedLocal.length > 0) {
            setSubCues(parsedLocal);
            return;
          }
        }
      }

      if (!trackFileStr || (!/^https?:\/\//i.test(trackFileStr) && !trackFileStr.startsWith('/'))) {
        if (!cancelled) setSubCues([]);
        return;
      }
      const cacheKey = trackFileStr;
      if (subtitleCueCache.has(cacheKey)) {
        if (!cancelled) setSubCues(subtitleCueCache.get(cacheKey));
        return;
      }
      try {
        const resp = await CapacitorHttp.get({
          url: trackFileStr,
          headers: track?.referer ? { Referer: track.referer } : (headersRef.current || {}),
          connectTimeout: 8000,
          readTimeout: 8000,
        });
        if (!cancelled && typeof resp?.data === 'string' && resp.status >= 200 && resp.status < 300) {
          const parsed = parseSubtitles(resp.data);
          if (subtitleCueCache.size >= SUBTITLE_CACHE_MAX) {
            const oldestKey = subtitleCueCache.keys().next().value;
            if (oldestKey) subtitleCueCache.delete(oldestKey);
          }
          subtitleCueCache.set(cacheKey, parsed);
          setSubCues(parsed);
        } else if (!cancelled) {
          setSubCues([]);
        }
      } catch {
        if (!cancelled) setSubCues([]);
      }
    })();
    return () => { cancelled = true; };
  }, [subtitles, selectedSubIdx, localSubtitlePath, isOffline, headersKey]);

  // Subtitles parsed & matched cleanly inside <PlayerSubtitleOverlay> without re-rendering player controls

  const resetHideTimer = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      if (!panelMode) setControlsVisible(false);
    }, touchLocked ? 2200 : 3600);
  }, [panelMode, touchLocked]);

  useEffect(() => {
    if (controlsVisible && (isPlaying || touchLocked) && !panelMode && !loading && !isBuffering && !isSeeking && streamUrl) {
      resetHideTimer();
    } else if (hideTimerRef.current && (loading || !streamUrl || (isBuffering && !isSeekingRef.current))) {
      clearTimeout(hideTimerRef.current);
      setControlsVisible(true);
    } else if (hideTimerRef.current && isSeeking) {
      // Keep controls hidden if double-tapping ±10s while controls were already hidden
      clearTimeout(hideTimerRef.current);
    }
    return () => { if (hideTimerRef.current) clearTimeout(hideTimerRef.current); };
  }, [controlsVisible, isPlaying, touchLocked, panelMode, loading, isBuffering, isSeeking, streamUrl, resetHideTimer]);

  useEffect(() => {
    return () => {
      if (dtTimerRef.current) clearTimeout(dtTimerRef.current);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      if (fitToastTimerRef.current) clearTimeout(fitToastTimerRef.current);
      if (seekSafetyTimerRef.current) clearTimeout(seekSafetyTimerRef.current);
      if (seekSpinnerTimerRef.current) clearTimeout(seekSpinnerTimerRef.current);
    };
  }, []);

  const handleSelectQuality = useCallback((qKey) => {
    applyQualitySelection(qKey, videoQualities, { isUserAction: true });
    setPanelMode(null);
    resetHideTimer();
  }, [videoQualities, resetHideTimer]);

  const cycleFitMode = useCallback(() => {
    const next = fitMode === 'contain' ? 'cover' : fitMode === 'cover' ? 'fill' : 'contain';
    setFitMode(next);
    const label = next === 'contain' ? 'Fit: Contain' : next === 'cover' ? 'Zoom: Cover' : 'Stretch: Fill';
    setFitToast(label);
    if (fitToastTimerRef.current) clearTimeout(fitToastTimerRef.current);
    fitToastTimerRef.current = setTimeout(() => setFitToast(null), 1200);
    resetHideTimer();
  }, [fitMode, resetHideTimer]);

  const togglePlay = useCallback(() => {
    if (!isVideoPlayerAlive(player, canUsePlayerRef)) return;
    haptic.light();
    if (isPlaying) {
      userPausedRef.current = true;
      bufferingStartedAtRef.current = 0;
      invokePlayerMethod(player, 'pause', [], canUsePlayerRef);
    } else {
      userPausedRef.current = false;
      const dur = durationRef.current || readPlayerProp(player, 'duration', 0, canUsePlayerRef) || 0;
      const cur = currentTimeRef.current || 0;
      if (dur > 10 && cur >= dur - 2) {
        if (seekPlayerSafe(player, 0, canUsePlayerRef)) {
          currentTimeRef.current = 0;
          clockStore.update({ currentTime: 0 });
        }
      }
      invokePlayerMethod(player, 'play', [], canUsePlayerRef);
    }
    resetHideTimer();
  }, [player, isPlaying, clockStore, resetHideTimer]);

  const beginSeekState = useCallback(
    (targetTimeSec) => {
      const now = Date.now();
      lastSeekAtRef.current = now;
      lastSeekTargetRef.current = targetTimeSec;
      bufferingStartedAtRef.current = 0;
      lastAdvancedPosRef.current = { time: targetTimeSec, at: now };
      isSeekingRef.current = true;
      if (seekSpinnerTimerRef.current) clearTimeout(seekSpinnerTimerRef.current);
      seekSpinnerTimerRef.current = setTimeout(() => {
        seekSpinnerTimerRef.current = null;
        if (isSeekingRef.current) {
          setIsSeeking(true);
        }
      }, 220);
      if (seekSafetyTimerRef.current) clearTimeout(seekSafetyTimerRef.current);
      seekSafetyTimerRef.current = setTimeout(() => {
        seekSafetyTimerRef.current = null;
        if (seekSpinnerTimerRef.current) {
          clearTimeout(seekSpinnerTimerRef.current);
          seekSpinnerTimerRef.current = null;
        }
        isSeekingRef.current = false;
        setIsSeeking(false);
        if (readPlayerProp(player, 'status', null, canUsePlayerRef) === 'readyToPlay') setIsBuffering(false);
      }, 2400);
    },
    [player]
  );

  const skipBy = useCallback((delta, displayTotal = delta) => {
    if (!isVideoPlayerAlive(player, canUsePlayerRef)) return;
    const next = Math.max(0, Math.min(durationRef.current || currentTimeRef.current + 999, currentTimeRef.current + delta));
    if (!seekPlayerSafe(player, next, canUsePlayerRef)) return;
    haptic.selection();
    beginSeekState(next);
    currentTimeRef.current = next;
    clockStore.update({ currentTime: next });
    if (!userPausedRef.current && !readPlayerProp(player, 'playing', false, canUsePlayerRef)) {
      invokePlayerMethod(player, 'play', [], canUsePlayerRef);
    }
    setDoubleTapFeedback({
      side: delta < 0 ? 'left' : 'right',
      label: `${displayTotal > 0 ? '+' : ''}${displayTotal}s`,
    });
    if (dtTimerRef.current) clearTimeout(dtTimerRef.current);
    dtTimerRef.current = setTimeout(() => {
      setDoubleTapFeedback(null);
      skipAccumRef.current = 0;
      skipAccumSideRef.current = null;
    }, 620);
  }, [player, clockStore, beginSeekState]);

  const handleDoubleTapSurface = useCallback(
    (tapX) => {
      if (touchLocked) return;
      const w = boxWidthRef.current || 360;
      const pctX = tapX / Math.max(1, w);
      const zone = pctX < 0.36 ? 'left' : pctX > 0.64 ? 'right' : 'center';
      lastDoubleTapAtRef.current = Date.now();
      if (zone === 'left') {
        skipAccumRef.current = (skipAccumSideRef.current === 'left' ? skipAccumRef.current : 0) - skipSec;
        skipAccumSideRef.current = 'left';
        skipBy(-skipSec, skipAccumRef.current);
      } else if (zone === 'right') {
        skipAccumRef.current = (skipAccumSideRef.current === 'right' ? skipAccumRef.current : 0) + skipSec;
        skipAccumSideRef.current = 'right';
        skipBy(skipSec, skipAccumRef.current);
      } else {
        togglePlay();
      }
    },
    [touchLocked, skipSec, skipBy, togglePlay]
  );

  const handleSingleTapSurface = useCallback(
    (tapX) => {
      if (!touchLocked && Date.now() - lastDoubleTapAtRef.current < 560 && skipAccumSideRef.current) {
        const w = boxWidthRef.current || 360;
        const pctX = tapX / Math.max(1, w);
        const zone = pctX < 0.36 ? 'left' : pctX > 0.64 ? 'right' : 'center';
        if (zone === skipAccumSideRef.current && zone !== 'center') {
          lastDoubleTapAtRef.current = Date.now();
          const delta = zone === 'left' ? -skipSec : skipSec;
          skipAccumRef.current += delta;
          skipBy(delta, skipAccumRef.current);
          return;
        }
      }
      const nextVisible = !controlsVisibleRef.current;
      controlsVisibleRef.current = nextVisible;
      setControlsVisible(nextVisible);
      if (nextVisible) resetHideTimer();
    },
    [touchLocked, skipSec, skipBy, resetHideTimer]
  );

  const lastHudIntRef = useRef(-1);
  const lastHudTextAtRef = useRef(0);

  const refreshSwipeHardwareLevels = useCallback(() => {
    const Native = getAniPlayNative();
    Native?.getBrightness?.()?.then?.(b => {
      if (typeof b === 'number' && !Number.isNaN(b)) {
        startBrightnessRef.current = b;
        liveBrightnessSV.value = b;
      }
    })?.catch?.(() => { });
    Native?.getVolume?.()?.then?.(v => {
      if (typeof v === 'number' && !Number.isNaN(v)) {
        startVolumeRef.current = v;
        liveVolumeSV.value = v;
      }
    })?.catch?.(() => { });
  }, [liveBrightnessSV, liveVolumeSV]);

  const applyFastSwipeHardware = useCallback(
    (isLeft, nextVal) => {
      const Native = getAniPlayNative();
      const nextInt = Math.round(nextVal * 100);
      const now = Date.now();
      if (nextInt !== lastHudIntRef.current && (now - lastHudTextAtRef.current >= 42 || nextInt <= 2 || nextInt >= 99)) {
        lastHudIntRef.current = nextInt;
        lastHudTextAtRef.current = now;
        hudPctStore.set(nextInt);
      }
      if (isLeft) {
        startBrightnessRef.current = nextVal;
        if (Math.abs(nextVal - lastAppliedBrightRef.current) >= 0.012) {
          lastAppliedBrightRef.current = nextVal;
          if (typeof Native?.setBrightnessFast === 'function') Native.setBrightnessFast(nextVal);
          else Native?.setBrightness?.(nextVal)?.catch?.(() => { });
        }
      } else {
        startVolumeRef.current = nextVal;
        if (Math.abs(nextVal - lastAppliedVolRef.current) >= 0.012) {
          lastAppliedVolRef.current = nextVal;
          if (typeof Native?.setVolumeFast === 'function') Native.setVolumeFast(nextVal);
          else Native?.setVolume?.(nextVal)?.catch?.(() => { });
        }
      }
    },
    [hudPctStore]
  );

  const syncSwipeHudStart = useCallback(
    (startVal) => {
      const initInt = Math.round(startVal * 100);
      lastHudIntRef.current = initInt;
      lastHudTextAtRef.current = Date.now();
      hudPctStore.set(initInt);
      refreshSwipeHardwareLevels();
    },
    [hudPctStore, refreshSwipeHardwareLevels]
  );

  // Layer 2 RNGH UI-thread surface gesture: double-tap seek without single-tap flicker + brightness/volume pan + touchLock
  const surfaceGesture = useMemo(() => {
    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .maxDuration(250)
      .maxDelay(240)
      .maxDistance(28)
      .onEnd((e, success) => {
        'worklet';
        if (success) {
          scheduleOnRN(handleDoubleTapSurface, e.x);
        }
      });

    const singleTap = Gesture.Tap()
      .numberOfTaps(1)
      .maxDuration(260)
      .maxDistance(22)
      .onEnd((e, success) => {
        'worklet';
        if (success) {
          scheduleOnRN(handleSingleTapSurface, e.x);
        }
      });

    if (touchLocked) {
      return singleTap;
    }

    const pan = Gesture.Pan()
      .activeOffsetY([-14, 14])
      .failOffsetX([-16, 16])
      .minDistance(14)
      .onStart((e) => {
        'worklet';
        cancelAnimation(hudOpacitySV);
        const w = surfaceWidthSV.value || 360;
        const isLeft = e.x < w * 0.48;
        swipeIsLeftSV.value = isLeft ? 1 : 0;
        const startVal = isLeft ? liveBrightnessSV.value : liveVolumeSV.value;
        swipeStartValSV.value = startVal;
        swipeDetentSV.value = Math.round(startVal * 10);
        swipeEdgeSV.value = 0;
        hudPctSV.value = startVal;
        hudModeSV.value = isLeft ? 1 : 2;
        hudOpacitySV.value = withTiming(1, { duration: 140, easing: HERO_SHIFT_EASE });
        hapticWorklet.soft();
        scheduleOnRN(syncSwipeHudStart, startVal);
      })
      .onUpdate((e) => {
        'worklet';
        const isLeft = swipeIsLeftSV.value === 1;
        const minVal = isLeft ? 0.02 : 0;
        const rawNext = swipeStartValSV.value - e.translationY / 200;
        const nextVal = rawNext < minVal ? minVal : rawNext > 1 ? 1 : rawNext;
        hudPctSV.value = nextVal;
        if (isLeft) liveBrightnessSV.value = nextVal;
        else liveVolumeSV.value = nextVal;
        const edge = nextVal >= 0.995 ? 1 : nextVal <= minVal + 0.005 ? -1 : 0;
        if (edge !== 0 && swipeEdgeSV.value !== edge) {
          swipeEdgeSV.value = edge;
          swipeDetentSV.value = Math.round(nextVal * 10);
          hapticWorklet.boundary();
        } else {
          if (edge === 0) swipeEdgeSV.value = 0;
          const step = Math.round(nextVal * 10);
          if (step !== swipeDetentSV.value) {
            swipeDetentSV.value = step;
            hapticWorklet.tick();
          }
        }
        scheduleOnRN(applyFastSwipeHardware, isLeft, nextVal);
      })
      .onFinalize(() => {
        'worklet';
        hudOpacitySV.value = withDelay(
          420,
          withTiming(0, { duration: 235, easing: HERO_SHIFT_EASE }, (finished) => {
            'worklet';
            if (finished) hudModeSV.value = 0;
          })
        );
      });

    return Gesture.Exclusive(pan, doubleTap, singleTap);
  }, [
    touchLocked,
    surfaceWidthSV,
    swipeIsLeftSV,
    swipeDetentSV,
    swipeEdgeSV,
    swipeStartValSV,
    liveBrightnessSV,
    liveVolumeSV,
    hudPctSV,
    hudModeSV,
    hudOpacitySV,
    refreshSwipeHardwareLevels,
    syncSwipeHudStart,
    applyFastSwipeHardware,
    handleDoubleTapSurface,
    handleSingleTapSurface,
  ]);

  const handleSeekStart = useCallback(
    (pct) => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      const prevT = pct * (durationRef.current || 0);
      seekPreviewTimeRef.current = prevT;
      lastPreviewUiAtRef.current = Date.now();
      clockStore.update({ seekPreviewTime: prevT });
    },
    [clockStore]
  );

  const handleSeekPreview = useCallback(
    (pct) => {
      const prevT = pct * (durationRef.current || 0);
      seekPreviewTimeRef.current = prevT;
      const now = Date.now();
      if (now - lastPreviewUiAtRef.current >= 48) {
        lastPreviewUiAtRef.current = now;
        clockStore.update({ seekPreviewTime: prevT });
      }
    },
    [clockStore]
  );

  const handleSeekCommit = useCallback(
    (pct) => {
      const dur = durationRef.current || 0;
      const target = pct * dur;
      seekPreviewTimeRef.current = null;
      clockStore.update({ seekPreviewTime: null });
      if (dur > 0 && seekPlayerSafe(player, target, canUsePlayerRef)) {
        beginSeekState(target);
        currentTimeRef.current = target;
        clockStore.update({ currentTime: target });
        if (!userPausedRef.current && !readPlayerProp(player, 'playing', false, canUsePlayerRef)) {
          invokePlayerMethod(player, 'play', [], canUsePlayerRef);
        }
        if (onProgressRef.current && streamUrlRef.current && target > 1.5) {
          onProgressRef.current(target, dur);
        }
      }
      resetHideTimer();
    },
    [player, clockStore, beginSeekState, resetHideTimer]
  );

  const handleSeekCancel = useCallback(() => {
    seekPreviewTimeRef.current = null;
    clockStore.update({ seekPreviewTime: null });
    resetHideTimer();
  }, [clockStore]);

  const introRange = useMemo(() => {
    const seg = skipTimes?.intro;
    if (!seg || duration <= 30) return null;
    const leftPct = Math.max(0, Math.min(1, seg.start / duration));
    const widthPct = Math.max(0.008, Math.min(1 - leftPct, (seg.end - seg.start) / duration));
    return { leftPct, widthPct, start: seg.start, end: seg.end };
  }, [skipTimes?.intro, duration]);

  const outroRange = useMemo(() => {
    const seg = skipTimes?.outro;
    if (!seg || duration <= 30) return null;
    const leftPct = Math.max(0, Math.min(1, seg.start / duration));
    const widthPct = Math.max(0.008, Math.min(1 - leftPct, (seg.end - seg.start) / duration));
    return { leftPct, widthPct, start: seg.start, end: seg.end };
  }, [skipTimes?.outro, duration]);

  const handleSkipSegment = useCallback((seg) => {
    if (!seg || !isVideoPlayerAlive(player, canUsePlayerRef)) return;
    const dur = durationRef.current || readPlayerProp(player, 'duration', 0, canUsePlayerRef) || 0;
    const epKey = `${animeInfoRef.current?.id || '0'}_${episodeRef.current || '0'}`;
    if (autoSkippedRef.current.key !== epKey) {
      autoSkippedRef.current = { key: epKey, intro: false, outro: false };
    }
    if (seg.kind === 'intro') autoSkippedRef.current.intro = true;
    if (seg.kind === 'outro') autoSkippedRef.current.outro = true;

    if (seg.kind === 'outro' && dur > 60 && seg.end >= dur - 3 && hasNextEpisodeRef.current && onNextEpisodeRef.current) {
      if (settingsRef.current?.autoNext !== false) {
        triggerUpNextRef.current?.();
      } else {
        onNextEpisodeRef.current();
      }
      return;
    }
    const target = dur > 5 ? Math.min(seg.end, Math.max(0, dur - 0.5)) : seg.end;
    if (seekPlayerSafe(player, target, canUsePlayerRef)) {
      currentTimeRef.current = target;
      clockStore.update({ currentTime: target });
      if (onProgressRef.current && streamUrlRef.current && target > 1.5) {
        onProgressRef.current(target, dur);
      }
    }
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      setControlsVisible(false);
    }, 3600);
  }, [player, clockStore]);

  const subFontSize = resolveSubtitleFontSize(settings?.subtitleFontSize);

  const handleBackPress = useCallback(() => {
    if (isExitingToPortrait) return;
    if (fullscreen) {
      onFullscreenChange?.(false);
    } else {
      onBack?.();
    }
  }, [isExitingToPortrait, fullscreen, onFullscreenChange, onBack]);

  const handleToggleLock = useCallback(() => {
    if (!fullscreen) return;
    haptic.selection();
    setTouchLocked(true);
    setPanelMode(null);
    setControlsVisible(true);
    resetHideTimer();
  }, [fullscreen, resetHideTimer]);

  const handleUnlockTouch = useCallback(() => {
    haptic.light();
    setTouchLocked(false);
    setControlsVisible(true);
    resetHideTimer();
  }, [resetHideTimer]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        if (pipCloseTimerRef.current) {
          clearTimeout(pipCloseTimerRef.current);
          pipCloseTimerRef.current = null;
        }
      } else if (state === 'background' && !inPipRef.current) {
        if (onProgressRef.current && streamUrlRef.current && currentTimeRef.current > 2) {
          onProgressRef.current(currentTimeRef.current, durationRef.current || 0);
        }
      }
    });
    return () => {
      sub.remove();
      if (pipCloseTimerRef.current) {
        clearTimeout(pipCloseTimerRef.current);
        pipCloseTimerRef.current = null;
      }
    };
  }, []);

  const handleEnterPiP = useCallback(() => {
    if (!isVideoPlayerAlive(player, canUsePlayerRef) || !videoViewRef.current?.startPictureInPicture) return;
    haptic.selection();
    setControlsVisible(false);
    videoViewRef.current.startPictureInPicture().catch(() => {
      onShowToastRef.current?.('Picture-in-Picture unavailable');
    });
  }, [player]);

  const handleOpenPanel = useCallback(
    (mode) => {
      resetHideTimer();
      setPanelMode(mode);
    },
    [resetHideTimer]
  );

  const handlePrevEpPress = useCallback(() => {
    haptic.selection();
    resetHideTimer();
    onPrevEpisode?.();
  }, [resetHideTimer, onPrevEpisode]);

  const handleNextEpPress = useCallback(() => {
    haptic.selection();
    resetHideTimer();
    onNextEpisode?.();
  }, [resetHideTimer, onNextEpisode]);

  const handleToggleFullscreenPress = useCallback(() => {
    if (isExitingToPortrait) return;
    haptic.selection();
    resetHideTimer();
    onFullscreenChange?.(!fullscreen);
  }, [isExitingToPortrait, resetHideTimer, onFullscreenChange, fullscreen]);

  const handleSelectSubTrack = useCallback((idx) => {
    manualSubPickRef.current = true;
    setSelectedSubIdx(idx);
    setPanelMode(null);
  }, []);

  const handleSelectSpeed = useCallback(
    (sp, opts = {}) => {
      const safeSp = Math.round(Math.min(2.5, Math.max(0.25, Number(sp) || 1.0)) * 100) / 100;
      setPlaybackSpeed(safeSp);
      playbackSpeedRef.current = safeSp;
      if (player) {
        applyPlayerSpeedSafeRef.current?.(player, safeSp, { fromUser: true });
      }
      if (opts?.keepOpen) {
        resetHideTimer();
      } else {
        setPanelMode(null);
      }
    },
    [player, resetHideTimer]
  );

  const handleSelectFitMode = useCallback((fm) => {
    setFitMode(fm);
    setPanelMode(null);
  }, []);

  const handleAdjustSubDelay = useCallback((step) => {
    setSubDelay((d) => Math.round((d + step) * 10) / 10);
  }, []);

  const handleResetSubDelay = useCallback(() => {
    setSubDelay(0);
  }, []);

  const handleClosePanel = useCallback(() => setPanelMode(null), []);

  const upNextStageW = Math.max(240, boxSize.width || effViewportW || 360);
  const upNextStageH = Math.max(160, boxSize.height || effViewportH || 220);

  const safeVideoViewPlayer = isVideoPlayerAlive(player, canUsePlayerRef) ? player : null;

  return (
    <View
      style={styles.root}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        if (width > 0 && height > 0) {
          boxWidthRef.current = width;
          surfaceWidthSV.value = width;
          setBoxSize((prev) => (Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1 ? prev : { width, height }));
        }
      }}
    >
      {/* Layer 1: Native Hardware SurfaceView Overlay (delayed slightly across open/close transitions so zero black hole tears) */}
      {safeVideoViewPlayer && surfaceReady && !closing ? (
        <View collapsable={false} style={[StyleSheet.absoluteFill, { backgroundColor: '#000' }]}>
          <VideoView
            ref={videoViewRef}
            player={safeVideoViewPlayer}
            style={StyleSheet.absoluteFill}
            surfaceType="surfaceView"
            useExoShutter
            nativeControls={false}
            contentFit={inPip ? 'contain' : fitMode}
            allowsFullscreen={false}
            allowsPictureInPicture={DEVICE_PIP_SUPPORTED}
            startsPictureInPictureAutomatically={Boolean(DEVICE_PIP_SUPPORTED && !isOffline && !upNextVisible && streamUrl)}
            onFirstFrameRender={handleFirstFrameRender}
            onPictureInPictureStart={() => {
              if (pipCloseTimerRef.current) {
                clearTimeout(pipCloseTimerRef.current);
                pipCloseTimerRef.current = null;
              }
              inPipRef.current = true;
              setInPip(true);
              setControlsVisible(false);
              setPanelMode(null);
              onPipChangeRef.current?.(true);
            }}
            onPictureInPictureStop={() => {
              inPipRef.current = false;
              setInPip(false);
              onPipChangeRef.current?.(false);
              if (pipCloseTimerRef.current) clearTimeout(pipCloseTimerRef.current);
              pipCloseTimerRef.current = setTimeout(() => {
                pipCloseTimerRef.current = null;
                if (AppState.currentState !== 'active') {
                  if (onProgressRef.current && streamUrlRef.current && currentTimeRef.current > 2) {
                    onProgressRef.current(currentTimeRef.current, durationRef.current || 0);
                  }
                  userPausedRef.current = true;
                  isPlayingRef.current = false;
                  setIsPlaying(false);
                  clockStore.update({ isPlaying: false });
                  invokePlayerMethod(player, 'pause', [], isComponentActiveRef);
                }
              }, 140);
            }}
          />
        </View>
      ) : null}

      {/* Layer 2: Dedicated Full-Area Touch/Swipe Gesture Surface (UI-thread RNGH) */}
      {!inPip ? (
        <GestureDetector gesture={surfaceGesture}>
          <Animated.View collapsable={false} style={StyleSheet.absoluteFill} />
        </GestureDetector>
      ) : null}

      {/* Layer 3: Isolated Custom Styled Subtitles */}
      {!inPip ? (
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
      ) : null}

      {!inPip && fitToast ? (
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

      {/* Isolated Floating Skip Intro / Skip Outro Button */}
      {!inPip ? (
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
      ) : null}

      {/* Solid black veil ONLY during initial episode load/switch */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.bufferOverlay,
          { backgroundColor: '#000000' },
          veilAnimStyle,
        ]}
      />

      {/* Decoupled Center Loading Wheel: always visible during mid-playback buffering, seeks & manual slow-network loads */}
      {showBufferingSpinner && !inPip ? (
        <View pointerEvents="none" style={styles.spinnerOverlay}>
          <View style={styles.spinnerBackdrop}>
            <ActivityIndicator size="large" color="#ffffff" />
          </View>
        </View>
      ) : null}

      {/* UI-Thread Brightness / Volume Swipe Bars */}
      {!inPip ? (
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
      ) : null}

      {!inPip && doubleTapFeedback ? (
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

      {/* Layer 4: Isolated Controls Overlay */}
      {!inPip ? (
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
          canUsePiP={DEVICE_PIP_SUPPORTED && Boolean(streamUrl)}
          onBackPress={handleBackPress}
          onUnlockTouch={handleUnlockTouch}
          onToggleLock={handleToggleLock}
          onEnterPiP={handleEnterPiP}
          onOpenPanel={handleOpenPanel}
          onPrevEpisode={handlePrevEpPress}
          onNextEpisode={handleNextEpPress}
          onTogglePlay={togglePlay}
          onSeekStart={handleSeekStart}
          onSeekPreview={handleSeekPreview}
          onSeekCommit={handleSeekCommit}
          onSeekCancel={handleSeekCancel}
          onCycleFitMode={cycleFitMode}
          onToggleFullscreen={handleToggleFullscreenPress}
        />
      ) : null}

      {/* In-Player Frosted Glass HUD Dialogs */}
      <PlayerSettingsModal
        visible={Boolean(panelMode)}
        activePanel={activePanel}
        accentColor={accentColor}
        fullscreen={fullscreen}
        stageWidth={boxSize.width || effViewportW}
        stageHeight={boxSize.height || (fullscreen ? effViewportH : Math.round(effViewportW * (9 / 16) * 1.16))}
        subDelay={subDelay}
        onAdjustSubDelay={handleAdjustSubDelay}
        onResetSubDelay={handleResetSubDelay}
        subtitles={subtitles}
        selectedSubIdx={selectedSubIdx}
        onSelectSubTrack={handleSelectSubTrack}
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
        onSelectFitMode={handleSelectFitMode}
        onClose={handleClosePanel}
      />

      {/* Isolated YouTube-style "Up next in 3" End Screen */}
      <PlayerUpNextOverlay
        visible={upNextVisible}
        nextEpisodeInfo={nextEpisodeInfo}
        fullscreen={fullscreen}
        insets={insets}
        stageWidth={upNextStageW}
        stageHeight={upNextStageH}
        onPlayNow={handlePlayUpNextNow}
        onCancel={handleCancelUpNext}
      />
    </View>
  );
});

export default AniNativePlayer;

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
