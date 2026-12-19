import React, { useState, useEffect, useRef, memo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { FONTS } from '../../constants/theme.js';

const PlayerSubtitleOverlay = memo(function PlayerSubtitleOverlay({
  clockStore,
  subCues,
  selectedSubIdx,
  subDelay,
  subtitlePosition,
  subtitleBgOpacity,
  subtitleColor,
  subFontSize,
  fullscreen,
  controlsVisible,
  insets,
}) {
  const [activeSubtitleText, setActiveSubtitleText] = useState('');
  const cueIdxRef = useRef(0);

  useEffect(() => {
    cueIdxRef.current = 0;
    const resolveAt = (t) => {
      if (!subCues.length || selectedSubIdx === -1) return '';
      const adjTime = t - subDelay;
      const idx = cueIdxRef.current;
      if (idx >= 0 && idx < subCues.length && adjTime >= subCues[idx].start && adjTime <= subCues[idx].end) {
        return subCues[idx].text;
      }
      if (idx + 1 < subCues.length && adjTime >= subCues[idx + 1].start && adjTime <= subCues[idx + 1].end) {
        cueIdxRef.current = idx + 1;
        return subCues[idx + 1].text;
      }
      for (let i = Math.max(0, idx - 1); i <= Math.min(subCues.length - 1, idx + 2); i++) {
        if (adjTime >= subCues[i].start && adjTime <= subCues[i].end) {
          cueIdxRef.current = i;
          return subCues[i].text;
        }
      }
      // Binary search for seek / random scrub jumps
      let lo = 0;
      let hi = subCues.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const cue = subCues[mid];
        if (adjTime < cue.start) {
          hi = mid - 1;
        } else if (adjTime > cue.end) {
          lo = mid + 1;
        } else {
          cueIdxRef.current = mid;
          return cue.text;
        }
      }
      return '';
    };
    setActiveSubtitleText(resolveAt(clockStore.get().currentTime));
    return clockStore.subscribe((st) => {
      const next = resolveAt(st.currentTime);
      setActiveSubtitleText((prev) => (prev === next ? prev : next));
    });
  }, [clockStore, subCues, selectedSubIdx, subDelay]);

  if (!activeSubtitleText) return null;

  return (
    <View
      pointerEvents="none"
      style={[
        styles.subWrap,
        subtitlePosition === 'top'
          ? { top: fullscreen ? Math.max(insets.top, 12) + 42 : 36 }
          : {
              bottom: controlsVisible
                ? (fullscreen ? Math.max(insets.bottom, 12) + 74 : 64)
                : (fullscreen ? Math.max(insets.bottom, 12) + 12 : 10),
            },
      ]}
    >
      <View
        style={[
          styles.subBg,
          !fullscreen && { paddingHorizontal: 10, paddingVertical: 3 },
          { backgroundColor: `rgba(0,0,0,${subtitleBgOpacity ?? 0.65})` },
        ]}
      >
        <Text
          style={{
            color: subtitleColor || '#FFFFFF',
            fontFamily: FONTS.sansBold,
            fontSize: fullscreen ? subFontSize : Math.max(10, Math.round(subFontSize * 0.68)),
            textAlign: 'center',
            textShadowColor: 'rgba(0,0,0,0.95)',
            textShadowOffset: { width: 0, height: 1 },
            textShadowRadius: 3,
          }}
        >
          {activeSubtitleText}
        </Text>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  subWrap: {
    position: 'absolute',
    left: 20,
    right: 20,
    alignItems: 'center',
    zIndex: 5,
  },
  subBg: { paddingHorizontal: 12, paddingVertical: 4, borderRadius: 6 },
});

export default PlayerSubtitleOverlay;
