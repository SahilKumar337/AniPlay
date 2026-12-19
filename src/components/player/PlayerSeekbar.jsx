import React, { useState, useEffect, useMemo, useCallback, useRef, memo } from 'react';
import { View, Text, StyleSheet, Platform } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  useAnimatedReaction,
  withSpring,
} from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import { FONTS, TYPE, hexToRgba } from '../../constants/theme.js';
import { hapticWorklet } from '../../utils/haptics.js';
import PlayerGlassSurface from './PlayerGlassSurface.jsx';
import { formatTime, SEEK_PAD_H } from './playerUtils.js';

export const PlayerSeekbarSection = memo(function PlayerSeekbarSection({
  clockStore,
  resolvedDuration,
  introRange,
  outroRange,
  skipTimes,
  accentColor,
  onSeekStart,
  onSeekPreview,
  onSeekCommit,
  onSeekCancel,
}) {
  const [bufferedPctBucket, setBufferedPctBucket] = useState(0);
  const [scrubChapterLabel, setScrubChapterLabel] = useState(null);
  const trackWidthSV = useSharedValue(240);
  const livePctSV = useSharedValue(0);
  const scrubActiveSV = useSharedValue(0);
  const scrubExpandSV = useSharedValue(0);
  const scrubPctSV = useSharedValue(0);
  const lastScrubBucketSV = useSharedValue(-1);
  const inChapterSV = useSharedValue(0);

  useAnimatedReaction(
    () => scrubActiveSV.value > 0.5,
    (active, prev) => {
      if (active !== prev) {
        scrubExpandSV.value = withSpring(active ? 1 : 0, {
          damping: 22,
          stiffness: 240,
          mass: 0.88,
        });
      }
    },
    [scrubActiveSV, scrubExpandSV]
  );

  useEffect(() => {
    const syncSnap = (st) => {
      const nextDur = st.duration > 0 ? st.duration : resolvedDuration;
      const pct = nextDur > 0 ? Math.min(1, Math.max(0, st.currentTime / nextDur)) : 0;
      livePctSV.value = pct;
      const nextBufPct = nextDur > 0 ? Math.min(1, Math.max(pct, st.bufferedTime / nextDur)) : 0;
      const nextBucket = Math.round(nextBufPct * 200);
      setBufferedPctBucket((prev) => (Math.abs(prev - nextBucket) >= 1 ? nextBucket : prev));

      let nextChapter = null;
      if (st.seekPreviewTime !== null && nextDur > 30) {
        const t = st.seekPreviewTime;
        if (skipTimes?.intro && t >= skipTimes.intro.start && t <= skipTimes.intro.end) {
          nextChapter = `Intro · ${formatTime(t)}`;
        } else if (skipTimes?.outro && t >= skipTimes.outro.start && t <= skipTimes.outro.end) {
          nextChapter = `Outro · ${formatTime(t)}`;
        }
      }
      setScrubChapterLabel((prev) => (prev === nextChapter ? prev : nextChapter));
    };
    syncSnap(clockStore.get());
    return clockStore.subscribe(syncSnap);
  }, [clockStore, resolvedDuration, livePctSV, skipTimes?.intro, skipTimes?.outro]);

  const bufferedPct = bufferedPctBucket / 200;

  const trackDomRef = useRef(null);
  const dragCleanupRef = useRef(null);
  useEffect(() => () => dragCleanupRef.current?.(), []);

  const handleTrackLayout = useCallback(
    (e) => {
      const w = e.nativeEvent.layout.width;
      if (typeof w === 'number' && w > 24) {
        trackWidthSV.value = w;
      }
    },
    [trackWidthSV]
  );

  const calcWebPct = useCallback((clientX) => {
    const rect = trackDomRef.current?.getBoundingClientRect?.();
    if (!rect || rect.width <= 1) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  }, []);

  const handleWebPointerDown = useCallback(
    (e) => {
      if (Platform.OS !== 'web') return;
      const nativeEv = e?.nativeEvent || e;
      if (typeof nativeEv?.button === 'number' && nativeEv.button !== 0) return;
      nativeEv?.preventDefault?.();
      nativeEv?.stopPropagation?.();
      dragCleanupRef.current?.();

      const rect = trackDomRef.current?.getBoundingClientRect?.();
      if (rect && rect.width > 24) {
        trackWidthSV.value = rect.width;
      }

      const startPct = calcWebPct(nativeEv.clientX);
      scrubActiveSV.value = 1;
      scrubPctSV.value = startPct;
      onSeekStart?.(startPct);

      const onMove = (ev) => {
        const nextPct = calcWebPct(ev.clientX);
        scrubPctSV.value = nextPct;
        onSeekPreview?.(nextPct);
      };
      const onEnd = (ev) => {
        cleanup();
        const finalPct = calcWebPct(ev.clientX);
        livePctSV.value = finalPct;
        scrubPctSV.value = finalPct;
        scrubActiveSV.value = 0;
        onSeekCommit?.(finalPct);
      };
      const cleanup = () => {
        if (typeof window !== 'undefined') {
          window.removeEventListener('pointermove', onMove, true);
          window.removeEventListener('pointerup', onEnd, true);
          window.removeEventListener('pointercancel', onEnd, true);
        }
        dragCleanupRef.current = null;
      };
      dragCleanupRef.current = cleanup;
      if (typeof window !== 'undefined') {
        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onEnd, true);
        window.addEventListener('pointercancel', onEnd, true);
      }
    },
    [calcWebPct, trackWidthSV, scrubActiveSV, scrubPctSV, livePctSV, onSeekStart, onSeekPreview, onSeekCommit]
  );

  const introStartPct = introRange?.leftPct ?? -1;
  const introEndPct = introRange ? introRange.leftPct + introRange.widthPct : -1;
  const outroStartPct = outroRange?.leftPct ?? -1;
  const outroEndPct = outroRange ? outroRange.leftPct + outroRange.widthPct : -1;

  const seekGesture = useMemo(() => {
    const pan = Gesture.Pan()
      .minDistance(3)
      .hitSlop({ top: 14, bottom: 14 })
      .shouldCancelWhenOutside(false)
      .onStart((e) => {
        'worklet';
        const w = trackWidthSV.value || 1;
        const pct = Math.max(0, Math.min(1, (e.x - SEEK_PAD_H) / w));
        scrubActiveSV.value = 1;
        scrubPctSV.value = pct;
        lastScrubBucketSV.value = Math.round(pct * 24);
        const inChapter =
          (introStartPct >= 0 && pct >= introStartPct && pct <= introEndPct) ||
          (outroStartPct >= 0 && pct >= outroStartPct && pct <= outroEndPct);
        inChapterSV.value = inChapter ? 1 : 0;
        hapticWorklet.light();
        scheduleOnRN(onSeekStart, pct);
      })
      .onUpdate((e) => {
        'worklet';
        const w = trackWidthSV.value || 1;
        const pct = Math.max(0, Math.min(1, (e.x - SEEK_PAD_H) / w));
        scrubPctSV.value = pct;
        const inChapter =
          (introStartPct >= 0 && pct >= introStartPct && pct <= introEndPct) ||
          (outroStartPct >= 0 && pct >= outroStartPct && pct <= outroEndPct)
            ? 1
            : 0;
        if (inChapter !== inChapterSV.value) {
          inChapterSV.value = inChapter;
          hapticWorklet.boundary();
        } else {
          const bucket = Math.round(pct * 24);
          if (bucket !== lastScrubBucketSV.value) {
            lastScrubBucketSV.value = bucket;
            hapticWorklet.tick();
          }
        }
        scheduleOnRN(onSeekPreview, pct);
      })
      .onEnd((e) => {
        'worklet';
        const w = trackWidthSV.value || 1;
        const pct = Math.max(0, Math.min(1, (e.x - SEEK_PAD_H) / w));
        // Latch livePctSV immediately on the UI thread so releasing the thumb never snaps backwards for 1 frame
        livePctSV.value = pct;
        scrubPctSV.value = pct;
        scrubActiveSV.value = 0;
        hapticWorklet.selection();
        scheduleOnRN(onSeekCommit, pct);
      })
      .onFinalize((_, success) => {
        'worklet';
        if (!success) {
          scrubActiveSV.value = 0;
          scheduleOnRN(onSeekCancel);
        }
      });

    const tap = Gesture.Tap()
      .maxDuration(260)
      .maxDistance(12)
      .hitSlop({ top: 14, bottom: 14 })
      .onEnd((e, success) => {
        'worklet';
        if (success) {
          const w = trackWidthSV.value || 1;
          const pct = Math.max(0, Math.min(1, (e.x - SEEK_PAD_H) / w));
          livePctSV.value = pct;
          scrubPctSV.value = pct;
          hapticWorklet.selection();
          scheduleOnRN(onSeekCommit, pct);
        }
      });

    return Gesture.Exclusive(pan, tap);
  }, [
    trackWidthSV,
    livePctSV,
    scrubActiveSV,
    scrubPctSV,
    lastScrubBucketSV,
    inChapterSV,
    introStartPct,
    introEndPct,
    outroStartPct,
    outroEndPct,
    onSeekStart,
    onSeekPreview,
    onSeekCommit,
    onSeekCancel,
  ]);

  const fillAnimStyle = useAnimatedStyle(() => {
    const w = trackWidthSV.value;
    const p = scrubActiveSV.value > 0.5 ? scrubPctSV.value : livePctSV.value;
    return {
      transform: [
        { translateX: ((p - 1) * w) / 2 },
        { scaleX: w > 0 ? p : 0 },
      ],
    };
  });

  const trackExpandStyle = useAnimatedStyle(() => ({
    transform: [{ scaleY: 1 + scrubExpandSV.value * 0.55 }],
  }));

  const thumbAnimStyle = useAnimatedStyle(() => {
    const w = trackWidthSV.value;
    const p = scrubActiveSV.value > 0.5 ? scrubPctSV.value : livePctSV.value;
    return {
      transform: [{ translateX: p * w }, { scale: 1 + scrubExpandSV.value * 0.52 }],
    };
  });

  return (
    <>
      {scrubChapterLabel ? (
        <View style={styles.scrubChapterRow} pointerEvents="none">
          <PlayerGlassSurface
            borderRadius={999}
            blurRadius={14}
            tintColor="rgba(14, 16, 28, 0.38)"
            highlightAlpha={0.20}
            rimColors={['rgba(250, 204, 21, 0.56)', 'rgba(250, 204, 21, 0.24)', 'rgba(255, 255, 255, 0.10)']}
            specularInset={10}
            innerStyle={styles.scrubChapterPill}
          >
            <View style={styles.scrubChapterDot} />
            <Text style={styles.scrubChapterText}>{scrubChapterLabel}</Text>
          </PlayerGlassSurface>
        </View>
      ) : null}

      {Platform.OS === 'web' ? (
        <View
          collapsable={false}
          onPointerDown={handleWebPointerDown}
          style={[styles.seekTouchArea, { cursor: 'pointer', userSelect: 'none' }]}
        >
          <View ref={trackDomRef} onLayout={handleTrackLayout} style={styles.seekTrackInner}>
            <Animated.View style={[styles.seekTrackBg, trackExpandStyle]}>
              <View style={[styles.seekTrackBuf, { width: `${bufferedPct * 100}%`, backgroundColor: hexToRgba(accentColor, 0.34) }]} />
              {introRange ? (
                <View
                  style={[
                    styles.seekChapterMark,
                    {
                      left: `${introRange.leftPct * 100}%`,
                      width: `${introRange.widthPct * 100}%`,
                    },
                  ]}
                />
              ) : null}
              {outroRange ? (
                <View
                  style={[
                    styles.seekChapterMark,
                    {
                      left: `${outroRange.leftPct * 100}%`,
                      width: `${outroRange.widthPct * 100}%`,
                    },
                  ]}
                />
              ) : null}
              <Animated.View style={[styles.seekTrackFill, { width: '100%', backgroundColor: accentColor }, fillAnimStyle]} />
            </Animated.View>
            <Animated.View style={[styles.seekThumb, { left: 0, backgroundColor: accentColor }, thumbAnimStyle]} />
          </View>
        </View>
      ) : (
        <GestureDetector gesture={seekGesture}>
          <View collapsable={false} style={styles.seekTouchArea}>
            <View onLayout={handleTrackLayout} style={styles.seekTrackInner}>
              <Animated.View style={[styles.seekTrackBg, trackExpandStyle]}>
                <View style={[styles.seekTrackBuf, { width: `${bufferedPct * 100}%`, backgroundColor: hexToRgba(accentColor, 0.34) }]} />
                {introRange ? (
                  <View
                    style={[
                      styles.seekChapterMark,
                      {
                        left: `${introRange.leftPct * 100}%`,
                        width: `${introRange.widthPct * 100}%`,
                      },
                    ]}
                  />
                ) : null}
                {outroRange ? (
                  <View
                    style={[
                      styles.seekChapterMark,
                      {
                        left: `${outroRange.leftPct * 100}%`,
                        width: `${outroRange.widthPct * 100}%`,
                      },
                    ]}
                  />
                ) : null}
                <Animated.View style={[styles.seekTrackFill, { width: '100%', backgroundColor: accentColor }, fillAnimStyle]} />
              </Animated.View>
              <Animated.View style={[styles.seekThumb, { left: 0, backgroundColor: accentColor }, thumbAnimStyle]} />
            </View>
          </View>
        </GestureDetector>
      )}
    </>
  );
});

export const PlayerTimecode = memo(function PlayerTimecode({ clockStore, resolvedDuration, compact }) {
  const [timeState, setTimeState] = useState(() => {
    const st = clockStore.get();
    return {
      cur: Math.floor(st.seekPreviewTime !== null ? st.seekPreviewTime : st.currentTime),
      dur: Math.floor(st.duration > 0 ? st.duration : resolvedDuration),
    };
  });

  useEffect(() => {
    const sync = (st) => {
      const shown = st.seekPreviewTime !== null ? st.seekPreviewTime : st.currentTime;
      const cur = Math.floor(Math.max(0, shown || 0));
      const dur = Math.floor(Math.max(0, (st.duration > 0 ? st.duration : resolvedDuration) || 0));
      setTimeState((prev) => (prev.cur === cur && prev.dur === dur ? prev : { cur, dur }));
    };
    sync(clockStore.get());
    return clockStore.subscribe(sync);
  }, [clockStore, resolvedDuration]);

  return (
    <Text style={[styles.timeCode, compact && { fontSize: 10.5 }]} numberOfLines={1}>
      {formatTime(timeState.cur)} / {formatTime(timeState.dur)}
    </Text>
  );
});

const styles = StyleSheet.create({
  scrubChapterRow: {
    alignItems: 'center',
    marginBottom: 2,
  },
  scrubChapterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 3.5,
  },
  scrubChapterDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#facc15',
  },
  scrubChapterText: {
    ...TYPE.badge,
    color: '#fef08a',
    fontSize: 10.5,
  },
  seekTouchArea: {
    height: 24,
    paddingHorizontal: 6,
    justifyContent: 'center',
  },
  seekTrackInner: {
    width: '100%',
    height: 18,
    justifyContent: 'center',
    position: 'relative',
  },
  seekTrackBg: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.22)',
    overflow: 'hidden',
    position: 'relative',
  },
  seekTrackBuf: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    borderRadius: 2,
    zIndex: 1,
  },
  seekChapterMark: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    backgroundColor: '#facc15',
    zIndex: 2,
  },
  seekTrackFill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    borderRadius: 2,
    zIndex: 3,
  },
  seekThumb: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 6,
    marginLeft: -6,
    borderWidth: 2,
    borderColor: '#fff',
    zIndex: 4,
  },
  timeCode: {
    ...TYPE.numeric,
    fontFamily: FONTS.sansBold,
    color: '#fff',
    fontSize: 11.5,
  },
});
