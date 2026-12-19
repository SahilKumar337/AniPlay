import React, { memo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Animated from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import {
  Play,
  Pause,
  SkipForward,
  SkipBack,
  ArrowLeft,
  Maximize,
  Minimize,
  Settings,
  Subtitles,
  Clock,
  RectangleHorizontal,
  ZoomIn,
  MoveHorizontal,
  Lock,
  Unlock,
  PictureInPicture2,
} from 'lucide-react-native';
import { SpringPressable } from '../MotionPrimitives.jsx';
import { PlayerSeekbarSection, PlayerTimecode } from './PlayerSeekbar.jsx';
import PlayerGlassSurface from './PlayerGlassSurface.jsx';
import { RADIUS, FONTS, TYPE, hexToRgba } from '../../constants/theme.js';

function HudGlassCircleButton({
  size,
  blurRadius = 16,
  tintColor = 'rgba(14, 16, 28, 0.34)',
  highlightAlpha = 0.22,
  active = false,
  accentColor = null,
  disabled = false,
  scaleTo = 0.94,
  hitSlop = 8,
  accessibilityLabel,
  onPress,
  style,
  children,
}) {
  return (
    <SpringPressable
      scaleTo={scaleTo}
      hitSlop={hitSlop}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          opacity: disabled ? 0.32 : 1,
        },
        style,
      ]}
    >
      <PlayerGlassSurface
        fill
        borderRadius={size / 2}
        blurRadius={blurRadius}
        tintColor={tintColor}
        highlightAlpha={highlightAlpha}
        active={active}
        accentColor={accentColor}
        specularInset={Math.max(6, Math.round(size * 0.22))}
        innerStyle={styles.glassCircleInner}
      >
        {children}
      </PlayerGlassSurface>
    </SpringPressable>
  );
}

const PlayerControlsOverlay = memo(function PlayerControlsOverlay({
  controlsVisible,
  touchLocked,
  controlsAnimStyle,
  fullscreen,
  insets,
  title,
  subDelay,
  panelMode,
  showLoadingVeil,
  showBufferingSpinner,
  hasPrevEpisode,
  hasNextEpisode,
  isPlaying,
  clockStore,
  duration,
  introRange,
  outroRange,
  skipTimes,
  accentColor,
  boxWidth,
  selectedSubIdx,
  subtitlesLength,
  selectedQuality,
  activeVideoRes,
  playbackSpeed,
  fitMode,
  canUsePiP,
  onBackPress,
  onUnlockTouch,
  onToggleLock,
  onEnterPiP,
  onOpenPanel,
  onPrevEpisode,
  onNextEpisode,
  onTogglePlay,
  onSeekStart,
  onSeekPreview,
  onSeekCommit,
  onSeekCancel,
  onCycleFitMode,
  onToggleFullscreen,
}) {
  if (touchLocked && fullscreen) {
    return (
      <Animated.View
        pointerEvents={controlsVisible ? 'box-none' : 'none'}
        style={[styles.lockOverlay, controlsAnimStyle]}
      >
        <SpringPressable
          scaleTo={0.95}
          accessibilityRole="button"
          accessibilityLabel="Unlock player controls"
          onPress={onUnlockTouch}
          style={[
            styles.unlockWrap,
            { marginBottom: Math.max(insets.bottom, 16) },
          ]}
        >
          <PlayerGlassSurface
            borderRadius={RADIUS.pill}
            blurRadius={18}
            tintColor="rgba(14, 16, 28, 0.38)"
            highlightAlpha={0.22}
            specularInset={18}
            innerStyle={styles.unlockInner}
          >
            <Unlock size={14} color="#fff" />
            <Text style={styles.unlockText}>Screen Locked · Tap to Unlock</Text>
          </PlayerGlassSurface>
        </SpringPressable>
      </Animated.View>
    );
  }

  const compact = !fullscreen && boxWidth < 365;
  const topCircleSize = fullscreen ? 36 : 32;
  const stepBtnSize = fullscreen ? 46 : 38;
  const playBtnSize = fullscreen ? 60 : 50;
  const qualityActive = selectedQuality !== 'auto' || panelMode === 'quality';
  const speedActive = playbackSpeed !== 1 || panelMode === 'speed';

  return (
    <Animated.View
      pointerEvents={controlsVisible ? 'box-none' : 'none'}
      style={[styles.controlsOverlay, controlsAnimStyle]}
    >
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(0,0,0,0.44)', 'transparent', 'transparent', 'rgba(0,0,0,0.56)']}
        locations={[0, 0.28, 0.64, 1]}
        style={StyleSheet.absoluteFill}
      />

      {/* Top Row: [<- Back] Title [PiP?] [Lock (fullscreen only)] [Sub Sync] */}
      <View
        pointerEvents="box-none"
        style={[
          styles.topRow,
          fullscreen && {
            paddingLeft: Math.max(insets.left, 14),
            paddingRight: Math.max(insets.right, 14),
            paddingTop: Math.max(insets.top, 6),
          },
        ]}
      >
        <HudGlassCircleButton
          size={topCircleSize}
          scaleTo={0.95}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityLabel="Exit player or fullscreen"
          onPress={onBackPress}
        >
          <ArrowLeft size={fullscreen ? 19 : 17} color="#fff" />
        </HudGlassCircleButton>

        <Text style={[styles.pTitle, !fullscreen && { fontSize: 12.5 }]} numberOfLines={1}>
          {title}
        </Text>

        <PlayerGlassSurface
          useNativeBlur
          borderRadius={999}
          blurRadius={18}
          tintColor="rgba(14, 16, 28, 0.78)"
          highlightAlpha={0.20}
          specularInset={16}
          innerStyle={[
            styles.topCapsuleInner,
            !fullscreen && styles.topCapsuleInnerCompact,
          ]}
        >
          {canUsePiP ? (
            <>
              <SpringPressable
                scaleTo={0.93}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="Picture in Picture"
                onPress={onEnterPiP}
                style={[styles.topCapIconBtn, fullscreen && styles.topCapIconBtnFs]}
              >
                <PictureInPicture2 size={fullscreen ? 16 : 14} color="#fff" />
              </SpringPressable>
              <View style={styles.capsuleDivider} />
            </>
          ) : null}

          {fullscreen ? (
            <>
              <SpringPressable
                scaleTo={0.93}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="Lock touch controls"
                onPress={onToggleLock}
                style={[styles.topCapIconBtn, styles.topCapIconBtnFs]}
              >
                <Lock size={15} color="#fff" />
              </SpringPressable>
              <View style={styles.capsuleDivider} />
            </>
          ) : null}

          <SpringPressable
            scaleTo={0.94}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Subtitle sync"
            onPress={() => onOpenPanel('sync')}
            style={[
              styles.subSyncCapsuleBtn,
              !fullscreen && { paddingHorizontal: 8, paddingVertical: 4.5 },
              (subDelay !== 0 || panelMode === 'sync') && {
                backgroundColor: hexToRgba(accentColor, 0.36),
                borderWidth: 1,
                borderColor: hexToRgba(accentColor, 0.72),
              },
            ]}
          >
            <Clock size={fullscreen ? 14 : 12} color="#fff" />
            <Text style={[styles.subSyncText, !fullscreen && { fontSize: 10.5 }]}>Sub Sync</Text>
            {subDelay !== 0 ? (
              <View style={[styles.subSyncBadge, { backgroundColor: 'rgba(255,255,255,0.22)' }]}>
                <Text style={styles.subSyncBadgeText}>
                  {subDelay > 0 ? `+${subDelay.toFixed(1)}s` : `${subDelay.toFixed(1)}s`}
                </Text>
              </View>
            ) : null}
          </SpringPressable>
        </PlayerGlassSurface>
      </View>

      {/* Center Row: [Prev Ep] [Play/Pause] [Next Ep] */}
      {!panelMode && !showLoadingVeil && !showBufferingSpinner ? (
        <View pointerEvents="box-none" style={[styles.centerControls, fullscreen && { gap: 30 }]}>
          <HudGlassCircleButton
            size={stepBtnSize}
            scaleTo={0.92}
            disabled={!hasPrevEpisode}
            accessibilityLabel="Previous episode"
            onPress={onPrevEpisode}
          >
            <SkipBack size={fullscreen ? 20 : 17} color="#fff" fill="#fff" />
          </HudGlassCircleButton>

          <HudGlassCircleButton
            size={playBtnSize}
            blurRadius={18}
            tintColor="rgba(14, 16, 28, 0.36)"
            highlightAlpha={0.24}
            scaleTo={0.92}
            accessibilityLabel={isPlaying ? 'Pause' : 'Play'}
            onPress={onTogglePlay}
          >
            {isPlaying ? (
              <Pause size={fullscreen ? 28 : 22} color="#fff" fill="#fff" />
            ) : (
              <Play size={fullscreen ? 28 : 22} color="#fff" fill="#fff" style={{ marginLeft: 2 }} />
            )}
          </HudGlassCircleButton>

          <HudGlassCircleButton
            size={stepBtnSize}
            scaleTo={0.92}
            disabled={!hasNextEpisode}
            accessibilityLabel="Next episode"
            onPress={onNextEpisode}
          >
            <SkipForward size={fullscreen ? 20 : 17} color="#fff" fill="#fff" />
          </HudGlassCircleButton>
        </View>
      ) : (
        <View />
      )}

      {/* Bottom Group */}
      <View
        pointerEvents="box-none"
        style={[
          styles.bottomGroup,
          fullscreen && {
            paddingLeft: Math.max(insets.left, 14),
            paddingRight: Math.max(insets.right, 14),
            paddingBottom: Math.max(insets.bottom, 8),
          },
        ]}
      >
        <PlayerSeekbarSection
          clockStore={clockStore}
          resolvedDuration={duration}
          introRange={introRange}
          outroRange={outroRange}
          skipTimes={skipTimes}
          accentColor={accentColor}
          onSeekStart={onSeekStart}
          onSeekPreview={onSeekPreview}
          onSeekCommit={onSeekCommit}
          onSeekCancel={onSeekCancel}
        />

        <View
          style={[
            styles.bottomBarRow,
            fullscreen && styles.bottomBarRowFs,
          ]}
        >
          <View style={[styles.clusterLeft, compact && { gap: 4, flexShrink: 1 }]}>
            <SpringPressable
              scaleTo={0.92}
              hitSlop={8}
              accessibilityLabel={isPlaying ? 'Pause' : 'Play'}
              onPress={onTogglePlay}
              style={[styles.barIconBtn, compact && styles.barIconBtnCompact]}
            >
              {isPlaying ? (
                <Pause size={fullscreen ? 17 : 15} color="#fff" fill="#fff" />
              ) : (
                <Play size={fullscreen ? 17 : 15} color="#fff" fill="#fff" style={{ marginLeft: 1 }} />
              )}
            </SpringPressable>
            <PlayerTimecode clockStore={clockStore} resolvedDuration={duration} compact={compact} />
          </View>

          <View style={[styles.clusterRight, compact && { gap: 4, flexShrink: 0 }]}>
            <SpringPressable
              scaleTo={0.92}
              hitSlop={6}
              accessibilityLabel="Subtitles"
              onPress={() => onOpenPanel('subtitles')}
              style={[
                styles.ccBarBtn,
                fullscreen && styles.ccBarBtnFs,
                panelMode === 'subtitles' && {
                  borderRadius: 999,
                  backgroundColor: hexToRgba(accentColor, 0.34),
                  borderWidth: 1,
                  borderColor: hexToRgba(accentColor, 0.65),
                },
              ]}
            >
              <Subtitles size={compact ? 15 : 16} color="#ffffff" />
              {selectedSubIdx >= 0 && subtitlesLength > 0 ? (
                <View style={[styles.ccActiveBar, { backgroundColor: '#ffffff' }]} />
              ) : null}
            </SpringPressable>

            <SpringPressable
              scaleTo={0.93}
              hitSlop={6}
              accessibilityLabel="Video quality"
              onPress={() => onOpenPanel('quality')}
              style={[
                styles.barPillBtn,
                styles.badgeCtrlInner,
                compact && { paddingHorizontal: 7.5, paddingVertical: 3.5 },
                qualityActive && {
                  backgroundColor: hexToRgba(accentColor, 0.34),
                  borderColor: hexToRgba(accentColor, 0.65),
                },
              ]}
            >
              <Settings size={compact ? 12.5 : 13.5} color="#fff" />
              <Text style={styles.ctrlBadgeText}>
                {selectedQuality === 'auto'
                  ? (fullscreen && activeVideoRes ? `Auto · ${activeVideoRes}` : 'Auto')
                  : selectedQuality}
              </Text>
            </SpringPressable>

            <SpringPressable
              scaleTo={0.93}
              hitSlop={6}
              accessibilityLabel="Playback speed"
              onPress={() => onOpenPanel('speed')}
              style={[
                styles.barPillBtn,
                styles.badgeCtrlInner,
                compact && { paddingHorizontal: 7, paddingVertical: 3.5 },
                speedActive && {
                  backgroundColor: hexToRgba(accentColor, 0.34),
                  borderColor: hexToRgba(accentColor, 0.65),
                },
              ]}
            >
              <Text style={styles.speedBadgeText}>
                {playbackSpeed === 1 ? '1×' : `${playbackSpeed}×`}
              </Text>
            </SpringPressable>

            <SpringPressable
              scaleTo={0.92}
              hitSlop={6}
              accessibilityLabel="Cycle video fit mode"
              onPress={onCycleFitMode}
              onLongPress={() => onOpenPanel('fit')}
              style={[
                styles.barSquareBtn,
                fullscreen && styles.barSquareBtnFs,
                (fitMode !== 'contain' || panelMode === 'fit') && {
                  borderRadius: 999,
                  backgroundColor: hexToRgba(accentColor, 0.34),
                  borderWidth: 1,
                  borderColor: hexToRgba(accentColor, 0.65),
                },
              ]}
            >
              {fitMode === 'cover' ? (
                <ZoomIn size={fullscreen ? 16 : 15} color="#fff" />
              ) : fitMode === 'fill' ? (
                <MoveHorizontal size={fullscreen ? 16 : 15} color="#fff" />
              ) : (
                <RectangleHorizontal size={fullscreen ? 16 : 15} color="#fff" />
              )}
            </SpringPressable>

            <SpringPressable
              scaleTo={0.92}
              hitSlop={6}
              accessibilityLabel={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              onPress={onToggleFullscreen}
              style={[styles.barIconBtn, fullscreen && styles.barIconBtnFs]}
            >
              {fullscreen ? (
                <Minimize size={fullscreen ? 17 : 16} color="#fff" />
              ) : (
                <Maximize size={fullscreen ? 17 : 16} color="#fff" />
              )}
            </SpringPressable>
          </View>
        </View>
      </View>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  controlsOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 8,
    zIndex: 8,
  },
  glassCircleInner: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 20,
    alignItems: 'center',
    zIndex: 10,
  },
  unlockWrap: {
    borderRadius: RADIUS.pill,
  },
  unlockInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  unlockText: {
    ...TYPE.buttonCompact,
    color: '#fff',
    fontSize: 12.5,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pTitle: {
    ...TYPE.rowTitle,
    flex: 1,
    color: '#fff',
    fontSize: 13.5,
  },
  topCapsuleInner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 3,
    paddingVertical: 2.5,
  },
  topCapsuleInnerCompact: {
    paddingHorizontal: 2,
    paddingVertical: 2,
  },
  topCapIconBtn: {
    width: 28,
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 13,
  },
  topCapIconBtnFs: {
    width: 32,
    height: 28,
    borderRadius: 14,
  },
  capsuleDivider: {
    width: 1,
    height: 14,
    backgroundColor: 'rgba(255,255,255,0.16)',
    marginHorizontal: 2,
  },
  subSyncCapsuleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4.5,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  subSyncText: {
    ...TYPE.label,
    fontFamily: FONTS.sansBold,
    color: '#fff',
    fontSize: 11,
  },
  subSyncBadge: { borderRadius: 999, paddingHorizontal: 5, paddingVertical: 1 },
  subSyncBadgeText: {
    ...TYPE.numeric,
    fontFamily: FONTS.sansBold,
    color: '#fff',
    fontSize: 9.5,
  },
  centerControls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 24,
  },
  bottomGroup: { gap: 4 },
  bottomBarRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
    paddingTop: 2,
    paddingBottom: 1,
  },
  bottomBarRowFs: {
    paddingHorizontal: 4,
    paddingTop: 4,
    paddingBottom: 2,
  },
  clusterLeft: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  clusterRight: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  barIconBtn: {
    width: 30,
    height: 28,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  barIconBtnCompact: { width: 26, height: 25 },
  barIconBtnFs: { width: 34, height: 32, borderRadius: 17 },
  barPillBtn: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.20)',
    backgroundColor: 'rgba(14, 16, 28, 0.52)',
  },
  barSquareBtn: {
    width: 27,
    height: 25,
    alignItems: 'center',
    justifyContent: 'center',
  },
  barSquareBtnFs: { width: 32, height: 29 },
  ccBarBtn: { width: 28, height: 25, alignItems: 'center', justifyContent: 'center' },
  ccBarBtnFs: { width: 34, height: 29 },
  ccActiveBar: { width: 12, height: 2, borderRadius: 2, marginTop: 1 },
  badgeCtrlInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4.5,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  ctrlBadgeText: {
    ...TYPE.numeric,
    fontFamily: FONTS.sansBold,
    color: '#fff',
    fontSize: 10.5,
  },
  speedBadgeText: {
    ...TYPE.numeric,
    fontFamily: FONTS.sansBold,
    color: '#fff',
    fontSize: 11,
  },
});

export default PlayerControlsOverlay;
