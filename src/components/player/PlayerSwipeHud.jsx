import React, { useState, useEffect, memo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { VolumeX, Volume1, Volume2, Sun, SunDim } from 'lucide-react-native';
import PlayerGlassSurface from './PlayerGlassSurface.jsx';
import { FONTS, TYPE, hexToRgba, shiftHexColor } from '../../constants/theme.js';
import { SWIPE_TRACK_H } from './playerUtils.js';

const BRIGHT_RIM = [
  'rgba(253, 224, 71, 0.38)',
  'rgba(255, 255, 255, 0.16)',
  'rgba(255, 255, 255, 0.06)',
];

const PlayerSwipeHud = memo(function PlayerSwipeHud({
  hudModeSV,
  hudPctSV,
  brightPctSV,
  volPctSV,
  hudOpacitySV,
  hudPctStore,
  fullscreen,
  insets,
  accentColor = '#6C63FF',
}) {
  const [pctText, setPctText] = useState(() => hudPctStore.get());

  useEffect(() => {
    setPctText(hudPctStore.get());
    return hudPctStore.subscribe(setPctText);
  }, [hudPctStore]);

  const pctNum = Math.max(0, Math.min(100, Number(pctText) || 0));
  const isMuted = pctNum <= 0;

  const leftCardStyle = useAnimatedStyle(() => {
    const active = hudModeSV.value === 1 ? hudOpacitySV.value : 0;
    return {
      opacity: active,
      transform: [
        { translateX: (1 - active) * -10 },
        { scale: 0.92 + active * 0.08 },
      ],
    };
  });

  const rightCardStyle = useAnimatedStyle(() => {
    const active = hudModeSV.value === 2 ? hudOpacitySV.value : 0;
    return {
      opacity: active,
      transform: [
        { translateX: (1 - active) * 10 },
        { scale: 0.92 + active * 0.08 },
      ],
    };
  });

  const brightFillBarStyle = useAnimatedStyle(() => {
    const src = brightPctSV ? brightPctSV.value : hudPctSV.value;
    const p = Math.max(0, Math.min(1, src));
    return {
      transform: [
        { translateY: ((1 - p) * SWIPE_TRACK_H) / 2 },
        { scaleY: p },
      ],
    };
  });

  const volFillBarStyle = useAnimatedStyle(() => {
    const src = volPctSV ? volPctSV.value : hudPctSV.value;
    const p = Math.max(0, Math.min(1, src));
    return {
      transform: [
        { translateY: ((1 - p) * SWIPE_TRACK_H) / 2 },
        { scaleY: p },
      ],
    };
  });

  const volColor = isMuted ? '#FB7185' : accentColor;
  const volHi = isMuted ? '#FDA4AF' : shiftHexColor(accentColor, 0.32);
  const volRim = [
    isMuted ? 'rgba(251, 113, 133, 0.44)' : hexToRgba(shiftHexColor(accentColor, 0.36), 0.56),
    'rgba(255, 255, 255, 0.16)',
    'rgba(255, 255, 255, 0.06)',
  ];

  const leftEdge = fullscreen ? Math.max(insets.left, 16) + 6 : 12;
  const rightEdge = fullscreen ? Math.max(insets.right, 16) + 6 : 12;

  return (
    <>
      <View pointerEvents="none" style={[styles.slotLeft, { left: leftEdge }]}>
        <Animated.View style={[styles.cardShadow, leftCardStyle]}>
          <PlayerGlassSurface
            borderRadius={24}
            blurRadius={18}
            tintColor="rgba(14, 16, 28, 0.36)"
            highlightAlpha={0.22}
            rimColors={BRIGHT_RIM}
            specularInset={14}
            innerStyle={styles.capsuleInner}
          >
            <View style={[styles.iconWell, styles.brightWell]}>
              {pctNum >= 50 ? (
                <Sun size={14} color="#FBBF24" />
              ) : (
                <SunDim size={15} color="#FDE68A" />
              )}
            </View>

            <View style={styles.trackOuter}>
              <Animated.View style={[styles.fillWrap, { height: SWIPE_TRACK_H }, brightFillBarStyle]}>
                <LinearGradient
                  colors={['#FEF08A', '#FBBF24', '#F59E0B']}
                  start={{ x: 0.5, y: 0 }}
                  end={{ x: 0.5, y: 1 }}
                  style={StyleSheet.absoluteFill}
                />
                <View style={styles.fillCap} />
              </Animated.View>
            </View>

            <View style={styles.readoutCol}>
              <Text style={styles.pctText}>{pctNum}%</Text>
              <Text style={styles.labelText}>BRI</Text>
            </View>
          </PlayerGlassSurface>
        </Animated.View>
      </View>

      <View pointerEvents="none" style={[styles.slotRight, { right: rightEdge }]}>
        <Animated.View style={[styles.cardShadow, rightCardStyle]}>
          <PlayerGlassSurface
            borderRadius={24}
            blurRadius={18}
            tintColor="rgba(14, 16, 28, 0.36)"
            highlightAlpha={0.22}
            rimColors={volRim}
            specularInset={14}
            innerStyle={styles.capsuleInner}
          >
            <View
              style={[
                styles.iconWell,
                {
                  backgroundColor: hexToRgba(volColor, 0.18),
                  borderColor: hexToRgba(volColor, 0.38),
                },
              ]}
            >
              {isMuted ? (
                <VolumeX size={14} color="#FB7185" />
              ) : pctNum < 50 ? (
                <Volume1 size={14} color={volHi} />
              ) : (
                <Volume2 size={14} color={volHi} />
              )}
            </View>

            <View style={styles.trackOuter}>
              <Animated.View style={[styles.fillWrap, { height: SWIPE_TRACK_H }, volFillBarStyle]}>
                <LinearGradient
                  colors={[volHi, volColor]}
                  start={{ x: 0.5, y: 0 }}
                  end={{ x: 0.5, y: 1 }}
                  style={StyleSheet.absoluteFill}
                />
                <View style={styles.fillCap} />
              </Animated.View>
            </View>

            <View style={styles.readoutCol}>
              <Text style={[styles.pctText, isMuted && { color: '#FDA4AF' }]}>
                {isMuted ? 'Mute' : `${pctNum}%`}
              </Text>
              <Text style={styles.labelText}>VOL</Text>
            </View>
          </PlayerGlassSurface>
        </Animated.View>
      </View>
    </>
  );
});

const styles = StyleSheet.create({
  slotLeft: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    justifyContent: 'center',
    zIndex: 12,
  },
  slotRight: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    justifyContent: 'center',
    zIndex: 12,
  },
  cardShadow: {
    borderRadius: 24,
  },
  capsuleInner: {
    width: 48,
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 8,
    gap: 8,
  },
  iconWell: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brightWell: {
    backgroundColor: 'rgba(251, 191, 36, 0.16)',
    borderColor: 'rgba(251, 191, 36, 0.36)',
  },
  trackOuter: {
    width: 9,
    height: SWIPE_TRACK_H,
    borderRadius: 99,
    backgroundColor: 'rgba(255, 255, 255, 0.13)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    overflow: 'hidden',
    justifyContent: 'flex-end',
  },
  fillWrap: {
    width: '100%',
    borderRadius: 99,
    overflow: 'hidden',
  },
  fillCap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 3,
    backgroundColor: 'rgba(255, 255, 255, 0.85)',
  },
  readoutCol: {
    alignItems: 'center',
    gap: 1,
  },
  pctText: {
    ...TYPE.numeric,
    fontFamily: FONTS.sansBold,
    color: '#FFFFFF',
    fontSize: 10,
    lineHeight: 12,
  },
  labelText: {
    ...TYPE.overline,
    color: 'rgba(255, 255, 255, 0.50)',
    fontSize: 8,
    lineHeight: 10,
    letterSpacing: 0.6,
  },
});

export default PlayerSwipeHud;
