import React, { memo } from 'react';
import { View, Text, StyleSheet, ScrollView, useWindowDimensions } from 'react-native';
import { Check, Minus, Plus, RotateCcw, X } from 'lucide-react-native';
import { FastPopupModal, FloatingCircleButton, FrostedModalSurface, SpringPressable } from '../MotionPrimitives.jsx';
import { PremiumButton, PremiumPill } from '../PremiumUI.jsx';
import { FONTS, TYPE, hexToRgba, shiftHexColor } from '../../constants/theme.js';

const SUB_SIZES = [
  { id: 'S', label: 'S', px: 14 },
  { id: 'M', label: 'M', px: 17 },
  { id: 'L', label: 'L', px: 21 },
  { id: 'XL', label: 'XL', px: 25 },
];

const SPEED_PRESETS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];

const PlayerSettingsModal = memo(function PlayerSettingsModal({
  visible,
  activePanel,
  accentColor,
  fullscreen = false,
  stageWidth = 0,
  stageHeight = 0,
  subDelay,
  onAdjustSubDelay,
  onResetSubDelay,
  subtitles,
  selectedSubIdx,
  onSelectSubTrack,
  subFontSize,
  subtitlePosition,
  onUpdateSubtitleSetting,
  videoQualities,
  selectedQuality,
  activeVideoRes,
  onSelectQuality,
  playbackSpeed,
  onSelectSpeed,
  fitMode,
  onSelectFitMode,
  onClose,
}) {
  const { width: winW, height: winH } = useWindowDimensions();
  const maxCardW = fullscreen
    ? Math.min(416, Math.max(288, winW - 48))
    : Math.min(368, winW - 32);
  const maxScrollH = fullscreen
    ? Math.max(140, Math.min(240, Math.round(winH * 0.50)))
    : Math.max(152, Math.min(320, Math.round(winH * 0.44)));

  const speedVal = Number.isFinite(playbackSpeed) ? playbackSpeed : 1.0;
  const adjustSpeed = (delta) => {
    const next = Math.round(Math.min(2.5, Math.max(0.25, speedVal + delta)) * 100) / 100;
    onSelectSpeed?.(next, { keepOpen: true });
  };

  const optionActiveStyle = {
    borderColor: shiftHexColor(accentColor, 0.34),
    backgroundColor: hexToRgba(accentColor, 0.22),
  };

  const panelTitle =
    activePanel === 'sync'
      ? 'Subtitle Sync'
      : activePanel === 'subtitles'
        ? 'Subtitles'
        : activePanel === 'speed'
          ? 'Playback Speed'
          : activePanel === 'fit'
            ? 'Aspect Ratio Fit'
            : 'Quality';

  return (
    <FastPopupModal
      visible={visible}
      onRequestClose={onClose}
      backdropColor="rgba(0,0,0,0.34)"
      wrapStyle={{ padding: 18 }}
      contentStyle={{ width: '100%', maxWidth: maxCardW, alignItems: 'center' }}
    >
      <View style={[styles.cardShadow, { width: '100%', maxWidth: maxCardW }]}>
        <FrostedModalSurface
          variant="popup"
          isDarkMode
          borderRadius={22}
          accentColor={accentColor}
          innerStyle={styles.modalCardInner}
        >
          <View style={styles.modalHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={styles.modalTitle}>
                {panelTitle}
              </Text>
              {activePanel === 'quality' && activeVideoRes ? (
                <View
                  style={[
                    styles.liveResPill,
                    {
                      backgroundColor: hexToRgba(accentColor, 0.20),
                      borderColor: hexToRgba(accentColor, 0.45),
                    },
                  ]}
                >
                  <Text style={[styles.liveResText, { color: shiftHexColor(accentColor, 0.38) }]}>
                    {activeVideoRes}
                  </Text>
                </View>
              ) : null}
              {activePanel === 'speed' ? (
                <View
                  style={[
                    styles.liveResPill,
                    {
                      backgroundColor: hexToRgba(accentColor, 0.20),
                      borderColor: hexToRgba(accentColor, 0.45),
                    },
                  ]}
                >
                  <Text style={[styles.liveResText, { color: shiftHexColor(accentColor, 0.38) }]}>
                    {speedVal}×
                  </Text>
                </View>
              ) : null}
            </View>
            <FloatingCircleButton
              isDarkMode
              size={32}
              accentColor={accentColor}
              accessibilityLabel="Close player settings"
              onPress={onClose}
            >
              <X size={16} color="#fff" />
            </FloatingCircleButton>
          </View>

          {activePanel === 'sync' ? (
            <ScrollView
              style={{ maxHeight: maxScrollH }}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ gap: 10 }}
            >
              <Text style={styles.syncReadout}>
                {subDelay > 0 ? `+${subDelay.toFixed(1)}s` : `${subDelay.toFixed(1)}s`}
              </Text>
              <View style={styles.syncGrid}>
                {[-1.0, 1.0, -0.5, 0.5, -0.1, 0.1].map((step) => (
                  <SpringPressable
                    scrollFriendly
                    key={step}
                    scaleTo={0.96}
                    onPress={() => onAdjustSubDelay(step)}
                    style={styles.glassCellBtn}
                  >
                    <Text style={styles.syncBtnText}>
                      {step > 0 ? `+${step.toFixed(1)}s` : `${step.toFixed(1)}s`}
                    </Text>
                  </SpringPressable>
                ))}
              </View>
              <PremiumButton
                title="Reset (0.0s)"
                variant="subtle"
                size="sm"
                fullWidth
                isDarkMode
                accentColor={accentColor}
                onPress={onResetSubDelay}
              />
            </ScrollView>
          ) : activePanel === 'speed' ? (
            <ScrollView
              style={{ maxHeight: maxScrollH }}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ gap: 10 }}
            >
              <View style={styles.speedStepBar}>
                <SpringPressable
                  scrollFriendly
                  scaleTo={0.95}
                  disabled={speedVal <= 0.25}
                  onPress={() => adjustSpeed(-0.25)}
                  style={[styles.speedStepBtn, speedVal <= 0.25 && { opacity: 0.35 }]}
                >
                  <Minus size={14} color="#fff" />
                  <Text style={styles.speedStepLabel}>0.25×</Text>
                </SpringPressable>

                <SpringPressable
                  scrollFriendly
                  scaleTo={0.95}
                  onPress={() => onSelectSpeed(1.0)}
                  style={[
                    styles.speedResetBtn,
                    speedVal === 1.0 && {
                      borderColor: hexToRgba(accentColor, 0.50),
                      backgroundColor: hexToRgba(accentColor, 0.18),
                    },
                  ]}
                >
                  <RotateCcw size={12} color="#fff" />
                  <Text style={styles.speedResetText}>Normal</Text>
                </SpringPressable>

                <SpringPressable
                  scrollFriendly
                  scaleTo={0.95}
                  disabled={speedVal >= 2.5}
                  onPress={() => adjustSpeed(0.25)}
                  style={[styles.speedStepBtn, speedVal >= 2.5 && { opacity: 0.35 }]}
                >
                  <Plus size={14} color="#fff" />
                  <Text style={styles.speedStepLabel}>0.25×</Text>
                </SpringPressable>
              </View>

              <View style={styles.speedGrid}>
                {SPEED_PRESETS.map((sp) => {
                  const isSelected = Math.abs(speedVal - sp) < 0.01;
                  return (
                    <SpringPressable
                      scrollFriendly
                      key={sp}
                      scaleTo={0.95}
                      onPress={() => onSelectSpeed(sp)}
                      style={[
                        styles.speedChip,
                        isSelected && optionActiveStyle,
                      ]}
                    >
                      <Text
                        style={[
                          styles.speedChipText,
                          isSelected && { color: '#fff', fontFamily: FONTS.sansBold },
                        ]}
                      >
                        {sp}×
                      </Text>
                      {isSelected ? <Check size={13} color="#fff" /> : null}
                    </SpringPressable>
                  );
                })}
              </View>
            </ScrollView>
          ) : (
            <ScrollView
              style={{ maxHeight: maxScrollH }}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ gap: 7 }}
            >
              {activePanel === 'subtitles' ? (
                <>
                  {onUpdateSubtitleSetting ? (
                    <View style={styles.subQuickBox}>
                      <Text style={styles.subHead}>TEXT SIZE & POSITION</Text>
                      <View style={styles.quickChipRow}>
                        {SUB_SIZES.map((sz) => (
                          <PremiumPill
                            key={sz.id}
                            label={sz.label}
                            active={Math.abs((subFontSize || 17) - sz.px) <= 1}
                            size="sm"
                            isDarkMode
                            accentColor={accentColor}
                            onPress={() => onUpdateSubtitleSetting({ subtitleFontSize: sz.px })}
                          />
                        ))}
                        {['bottom', 'top'].map((pos) => (
                          <PremiumPill
                            key={pos}
                            label={pos === 'top' ? 'Top' : 'Bottom'}
                            active={(subtitlePosition || 'bottom') === pos}
                            size="sm"
                            isDarkMode
                            accentColor={accentColor}
                            onPress={() => onUpdateSubtitleSetting({ subtitlePosition: pos })}
                          />
                        ))}
                      </View>
                    </View>
                  ) : null}

                  <SpringPressable
                    scrollFriendly
                    scaleTo={0.97}
                    onPress={() => onSelectSubTrack(-1)}
                    style={[
                      styles.optionRow,
                      selectedSubIdx === -1 && optionActiveStyle,
                    ]}
                  >
                    <Text style={styles.optionText}>Off</Text>
                    {selectedSubIdx === -1 ? <Check size={16} color="#ffffff" /> : null}
                  </SpringPressable>
                  {subtitles.map((sub, idx) => (
                    <SpringPressable
                      scrollFriendly
                      scaleTo={0.97}
                      key={`${sub.label || 'sub'}_${idx}`}
                      onPress={() => onSelectSubTrack(idx)}
                      style={[
                        styles.optionRow,
                        selectedSubIdx === idx && optionActiveStyle,
                      ]}
                    >
                      <Text style={styles.optionText}>{sub.label || `Track ${idx + 1}`}</Text>
                      {selectedSubIdx === idx ? <Check size={16} color="#ffffff" /> : null}
                    </SpringPressable>
                  ))}
                </>
              ) : null}

              {activePanel === 'quality' ? (
                <>
                  <SpringPressable
                    scrollFriendly
                    scaleTo={0.97}
                    onPress={() => onSelectQuality('auto')}
                    style={[
                      styles.optionRow,
                      selectedQuality === 'auto' && optionActiveStyle,
                    ]}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Text style={styles.optionText}>Auto</Text>
                      <Text style={styles.optionSubText}>
                        {activeVideoRes ? `(${activeVideoRes})` : '(Recommended)'}
                      </Text>
                    </View>
                    {selectedQuality === 'auto' ? <Check size={16} color="#ffffff" /> : null}
                  </SpringPressable>

                  {videoQualities.map((q) => {
                    const isSelected = selectedQuality === q.key;
                    const kbps = q.bitrate > 0 ? `${(q.bitrate / 1000000).toFixed(1)} Mbps` : null;
                    return (
                      <SpringPressable
                        scrollFriendly
                        scaleTo={0.97}
                        key={q.key}
                        onPress={() => onSelectQuality(q.key)}
                        style={[
                          styles.optionRow,
                          isSelected && optionActiveStyle,
                        ]}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                          <Text style={styles.optionText}>{q.label}</Text>
                          {kbps ? <Text style={styles.optionSubText}>{kbps}</Text> : null}
                        </View>
                        {isSelected ? <Check size={16} color="#ffffff" /> : null}
                      </SpringPressable>
                    );
                  })}
                </>
              ) : null}

              {activePanel === 'fit' ? (
                [
                  { key: 'contain', label: 'Contain (Original Fit)' },
                  { key: 'cover', label: 'Cover (Zoomed Fill)' },
                  { key: 'fill', label: 'Fill (Stretched)' },
                ].map((fm) => (
                  <SpringPressable
                    scrollFriendly
                    scaleTo={0.97}
                    key={fm.key}
                    onPress={() => onSelectFitMode(fm.key)}
                    style={[
                      styles.optionRow,
                      fitMode === fm.key && optionActiveStyle,
                    ]}
                  >
                    <Text style={styles.optionText}>{fm.label}</Text>
                    {fitMode === fm.key ? <Check size={16} color="#ffffff" /> : null}
                  </SpringPressable>
                ))
              ) : null}
            </ScrollView>
          )}
        </FrostedModalSurface>
      </View>
    </FastPopupModal>
  );
});

const styles = StyleSheet.create({
  cardShadow: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.48,
    shadowRadius: 20,
    elevation: 14,
  },
  modalCardInner: {
    padding: 15,
    gap: 10,
  },
  modalCardInnerCompact: {
    padding: 11,
    gap: 8,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: {
    ...TYPE.modalTitle,
    color: '#fff',
    fontSize: 16,
  },
  liveResPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
  },
  liveResText: {
    ...TYPE.numeric,
    fontFamily: FONTS.sansBold,
    fontSize: 10.5,
  },
  subQuickBox: { gap: 6, marginBottom: 4 },
  subHead: {
    ...TYPE.overline,
    color: 'rgba(255,255,255,0.58)',
    letterSpacing: 0.7,
    fontSize: 10,
  },
  quickChipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  optionSubText: {
    ...TYPE.meta,
    color: 'rgba(255,255,255,0.58)',
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10.5,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.09)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  optionText: {
    ...TYPE.rowTitle,
    color: '#fff',
    fontSize: 13.5,
  },
  speedStepBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  speedStepBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 8,
    borderRadius: 11,
    backgroundColor: 'rgba(255,255,255,0.09)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  speedStepLabel: {
    ...TYPE.numeric,
    fontFamily: FONTS.sansBold,
    color: '#fff',
    fontSize: 12,
  },
  speedResetBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 8,
    borderRadius: 11,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.15)',
  },
  speedResetText: {
    ...TYPE.buttonCompact,
    color: '#fff',
    fontSize: 11.5,
  },
  speedGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
    justifyContent: 'space-between',
  },
  speedChip: {
    width: '31.5%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.09)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  speedChipText: {
    ...TYPE.numeric,
    fontFamily: FONTS.sansSemi,
    color: 'rgba(255,255,255,0.92)',
    fontSize: 13,
  },
  syncReadout: {
    ...TYPE.numericBold,
    color: '#ffffff',
    fontSize: 22,
    textAlign: 'center',
  },
  syncGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
    justifyContent: 'space-between',
  },
  glassCellBtn: {
    width: '48.5%',
    paddingVertical: 9.5,
    borderRadius: 11,
    backgroundColor: 'rgba(255,255,255,0.09)',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  syncBtnText: {
    ...TYPE.numeric,
    fontFamily: FONTS.sansBold,
    color: '#fff',
    fontSize: 12.5,
  },
});

export default PlayerSettingsModal;
