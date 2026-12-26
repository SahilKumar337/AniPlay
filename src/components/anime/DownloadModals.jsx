import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { X, Download, Check, Wifi, RotateCcw } from 'lucide-react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { sortServers } from '../../utils/animeStreamUtils.js';
import { useThemeApp } from '../../context/AppContext.jsx';
import { SpringPressable, FloatingCircleButton, FastSheetModal, FrostedModalSurface } from '../MotionPrimitives.jsx';
import { PremiumPill } from '../PremiumUI.jsx';
import { getThemePalette, RADIUS, hexToRgba, shiftHexColor, FONTS, TYPE } from '../../constants/theme.js';

const EP_PAGE_SIZE = 100;

export function DownloadListModal({
  open,
  onOpenChange,
  anime,
  allEps = [],
  downloadAudioTrack = 'sub',
  onAudioTrackChange,
  downloadedSet = new Set(),
  downloadProgress = {},
  failedSet = new Set(),
  onDownloadEpisode,
  hasDub = false,
}) {
  const insets = useSafeAreaInsets();
  const { isDarkMode, accentColor } = useThemeApp();
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);

  const totalPages = Math.max(1, Math.ceil(allEps.length / EP_PAGE_SIZE));
  const [page, setPage] = useState(0);

  useEffect(() => {
    if (!hasDub && downloadAudioTrack === 'dub') onAudioTrackChange?.('sub');
  }, [hasDub, downloadAudioTrack, onAudioTrackChange]);

  const pagedEps = useMemo(() => {
    if (allEps.length <= EP_PAGE_SIZE) return allEps;
    return allEps.slice(page * EP_PAGE_SIZE, (page + 1) * EP_PAGE_SIZE);
  }, [allEps, page]);

  const listExtraData = useMemo(
    () => ({ downloadedSet, downloadProgress, failedSet, downloadAudioTrack, accentColor, isDarkMode }),
    [downloadedSet, downloadProgress, failedSet, downloadAudioTrack, accentColor, isDarkMode]
  );

  const renderEpisodeItem = useCallback(
    ({ item: ep }) => {
      const epKey = `${ep}_${downloadAudioTrack}`;
      const isDl = downloadedSet.has(epKey);
      const isFail = failedSet.has(epKey);
      const pct = downloadProgress[epKey];

      return (
        <SpringPressable
          scrollFriendly
          scaleTo={0.98}
          disabled={typeof pct === 'number'}
          onPress={() => onDownloadEpisode?.(ep)}
          style={[
            styles.epRow,
            {
              backgroundColor: isDarkMode ? 'rgba(255,255,255,0.07)' : 'rgba(255,255,255,0.60)',
              borderColor: isDarkMode ? 'rgba(255,255,255,0.14)' : theme.border,
            },
          ]}
        >
          <Text style={[styles.epLabel, { color: theme.textPrimary }]}>Episode {ep}</Text>
          {typeof pct === 'number' ? (
            <Text style={[TYPE.numeric, { color: accentColor, fontSize: 12.5, fontFamily: FONTS.sansBold }]}>{pct}%</Text>
          ) : isDl ? (
            <View style={styles.doneChip}>
              <Check size={14} color={theme.success} />
              <Text style={[TYPE.buttonCompact, { color: theme.success }]}>Saved</Text>
            </View>
          ) : isFail ? (
            <RotateCcw size={17} color={theme.danger} />
          ) : (
            <Download size={17} color={accentColor} />
          )}
        </SpringPressable>
      );
    },
    [downloadAudioTrack, downloadedSet, failedSet, downloadProgress, onDownloadEpisode, isDarkMode, theme, accentColor]
  );

  const keyExtractorEp = useCallback(
    (ep) => `dl_ep_${ep}_${downloadAudioTrack}`,
    [downloadAudioTrack]
  );

  return (
    <FastSheetModal visible={Boolean(open)} scrollable onRequestClose={() => onOpenChange?.(false)}>
        <FrostedModalSurface
          variant="sheet"
          isDarkMode={isDarkMode}
          accentColor={accentColor}
          borderRadius={26}
          blurRadius={24}
          innerStyle={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 32) + 12 }]}
        >
          <View style={styles.sheetHeader}>
            <View>
              <Text style={[styles.title, { color: theme.textPrimary }]}>Download Episodes</Text>
              <Text style={[TYPE.meta, { color: theme.textSecondary, fontSize: 12 }]}>Save for offline playback</Text>
            </View>
            <View style={styles.headerRight}>
              <View
                style={[
                  styles.trackToggle,
                  {
                    backgroundColor: isDarkMode ? 'rgba(255,255,255,0.08)' : theme.wellBg,
                    borderWidth: 1,
                    borderColor: isDarkMode ? 'rgba(255,255,255,0.14)' : theme.wellBorder,
                  },
                ]}
              >
                <SpringPressable
                  scaleTo={0.97}
                  onPress={() => onAudioTrackChange?.('sub')}
                  style={[styles.trackBtn, downloadAudioTrack === 'sub' && { overflow: 'hidden', backgroundColor: accentColor }]}
                >
                  {downloadAudioTrack === 'sub' ? (
                    <LinearGradient
                      colors={[shiftHexColor(accentColor, 0.16), accentColor, shiftHexColor(accentColor, -0.18)]}
                      start={{ x: 0.5, y: 0 }}
                      end={{ x: 0.5, y: 1 }}
                      style={StyleSheet.absoluteFill}
                      pointerEvents="none"
                    />
                  ) : null}
                  <Text style={[TYPE.badge, { color: downloadAudioTrack === 'sub' ? theme.onAccent : theme.textSecondary, fontSize: 10.5 }]}>SUB</Text>
                </SpringPressable>
                <SpringPressable
                  scaleTo={0.97}
                  disabled={!hasDub}
                  onPress={() => hasDub && onAudioTrackChange?.('dub')}
                  style={[
                    styles.trackBtn,
                    downloadAudioTrack === 'dub' && { overflow: 'hidden', backgroundColor: accentColor },
                    !hasDub && { opacity: 0.35 },
                  ]}
                >
                  {downloadAudioTrack === 'dub' ? (
                    <LinearGradient
                      colors={[shiftHexColor(accentColor, 0.16), accentColor, shiftHexColor(accentColor, -0.18)]}
                      start={{ x: 0.5, y: 0 }}
                      end={{ x: 0.5, y: 1 }}
                      style={StyleSheet.absoluteFill}
                      pointerEvents="none"
                    />
                  ) : null}
                  <Text style={[TYPE.badge, { color: downloadAudioTrack === 'dub' ? theme.onAccent : theme.textSecondary, fontSize: 10.5 }]}>DUB</Text>
                </SpringPressable>
              </View>
              <FloatingCircleButton
                isDarkMode={isDarkMode}
                size={34}
                accentColor={accentColor}
                accessibilityLabel="Close download list"
                onPress={() => onOpenChange?.(false)}
              >
                <X size={16} color={theme.textSecondary} />
              </FloatingCircleButton>
            </View>
          </View>

          {totalPages > 1 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 40 }} contentContainerStyle={{ gap: 7, alignItems: 'center' }}>
              {Array.from({ length: totalPages }, (_, i) => (
                <PremiumPill
                  key={i}
                  label={`${i * EP_PAGE_SIZE + 1}–${Math.min((i + 1) * EP_PAGE_SIZE, allEps.length)}`}
                  active={page === i}
                  size="sm"
                  isDarkMode={isDarkMode}
                  accentColor={accentColor}
                  textStyle={TYPE.numeric}
                  onPress={() => setPage(i)}
                />
              ))}
            </ScrollView>
          ) : null}

          <View style={{ height: Math.min(390, Math.max(180, pagedEps.length * 56 + 16)) }}>
            <FlashList
              data={pagedEps}
              extraData={listExtraData}
              keyExtractor={keyExtractorEp}
              drawDistance={320}
              contentContainerStyle={{ paddingVertical: 8 }}
              ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
              renderItem={renderEpisodeItem}
            />
          </View>
        </FrostedModalSurface>
    </FastSheetModal>
  );
}

export function DownloadServerSheet({ data, onSelectServer, onClose }) {
  const insets = useSafeAreaInsets();
  const { isDarkMode, accentColor } = useThemeApp();
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);
  const [track, setTrack] = useState('sub');
  const lastDataRef = useRef(data);
  if (data) lastDataRef.current = data;
  const viewData = data || lastDataRef.current;

  const all = viewData?.servers || [];
  const subList = sortServers(all.filter(s => (s.type || 'sub') === 'sub'));
  const dubList = sortServers(all.filter(s => s.type === 'dub'));
  const isLoaded = !viewData?.loading;
  const showSubToggle = !isLoaded || subList.length > 0 || dubList.length === 0;
  const showDubToggle = !isLoaded ? dubList.length > 0 : dubList.length > 0;
  const effectiveTrack = (track === 'dub' && dubList.length === 0 && subList.length > 0)
    ? 'sub'
    : ((track === 'sub' && subList.length === 0 && dubList.length > 0) ? 'dub' : track);
  const shown = effectiveTrack === 'dub' && dubList.length > 0 ? dubList : (subList.length > 0 ? subList : dubList);

  return (
    <FastSheetModal visible={Boolean(data)} onRequestClose={onClose}>
        <FrostedModalSurface
          variant="sheet"
          isDarkMode={isDarkMode}
          accentColor={accentColor}
          borderRadius={26}
          blurRadius={24}
          innerStyle={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 32) + 12 }]}
        >
          <View style={styles.sheetHeader}>
            <View>
              <Text style={[styles.title, { color: theme.textPrimary }]}>Choose Download Server</Text>
              <Text style={[TYPE.meta, { color: theme.textSecondary, fontSize: 12 }]}>Episode {viewData?.episode || ''}</Text>
            </View>
            <View style={styles.headerRight}>
              <View
                style={[
                  styles.trackToggle,
                  {
                    backgroundColor: isDarkMode ? 'rgba(255,255,255,0.08)' : theme.wellBg,
                    borderWidth: 1,
                    borderColor: isDarkMode ? 'rgba(255,255,255,0.14)' : theme.wellBorder,
                  },
                ]}
              >
                {showSubToggle ? (
                  <SpringPressable
                    scaleTo={0.97}
                    onPress={() => setTrack('sub')}
                    style={[styles.trackBtn, effectiveTrack === 'sub' && { overflow: 'hidden', backgroundColor: accentColor }]}
                  >
                    {effectiveTrack === 'sub' ? (
                      <LinearGradient
                        colors={[shiftHexColor(accentColor, 0.16), accentColor, shiftHexColor(accentColor, -0.18)]}
                        start={{ x: 0.5, y: 0 }}
                        end={{ x: 0.5, y: 1 }}
                        style={StyleSheet.absoluteFill}
                        pointerEvents="none"
                      />
                    ) : null}
                    <Text style={[TYPE.badge, { color: effectiveTrack === 'sub' ? theme.onAccent : theme.textSecondary, fontSize: 10.5 }]}>SUB</Text>
                  </SpringPressable>
                ) : null}
                {showDubToggle ? (
                  <SpringPressable
                    scaleTo={0.97}
                    disabled={dubList.length === 0}
                    onPress={() => dubList.length > 0 && setTrack('dub')}
                    style={[styles.trackBtn, effectiveTrack === 'dub' && { overflow: 'hidden', backgroundColor: accentColor }, dubList.length === 0 && { opacity: 0.35 }]}
                  >
                    {effectiveTrack === 'dub' ? (
                      <LinearGradient
                        colors={[shiftHexColor(accentColor, 0.16), accentColor, shiftHexColor(accentColor, -0.18)]}
                        start={{ x: 0.5, y: 0 }}
                        end={{ x: 0.5, y: 1 }}
                        style={StyleSheet.absoluteFill}
                        pointerEvents="none"
                      />
                    ) : null}
                    <Text style={[TYPE.badge, { color: effectiveTrack === 'dub' ? theme.onAccent : theme.textSecondary, fontSize: 10.5 }]}>DUB</Text>
                  </SpringPressable>
                ) : null}
              </View>
              <FloatingCircleButton
                isDarkMode={isDarkMode}
                size={34}
                accentColor={accentColor}
                accessibilityLabel="Close server sheet"
                onPress={onClose}
              >
                <X size={16} color={theme.textSecondary} />
              </FloatingCircleButton>
            </View>
          </View>

          {viewData?.loading && shown.length === 0 ? (
            <View style={styles.centerWait}>
              <ActivityIndicator color={accentColor} />
              <Text style={[TYPE.bodyCompact, { color: theme.textSecondary }]}>Scanning servers...</Text>
            </View>
          ) : (
            <ScrollView style={{ maxHeight: 340 }} contentContainerStyle={{ gap: 8, paddingTop: 6 }}>
              {shown.map((srv, idx) => (
                <SpringPressable
                  key={`${srv.name}_${idx}`}
                  scaleTo={0.98}
                  onPress={() => {
                    if (!data || !viewData?.episode) return;
                    onSelectServer?.(srv, all, viewData.episode);
                  }}
                  style={[
                    styles.srvRow,
                    {
                      backgroundColor: isDarkMode ? 'rgba(255,255,255,0.07)' : 'rgba(255,255,255,0.60)',
                      borderColor: isDarkMode ? 'rgba(255,255,255,0.14)' : theme.border,
                    },
                  ]}
                >
                  <View style={styles.srvLeft}>
                    <Wifi size={16} color={accentColor} />
                    <Text style={[TYPE.rowTitle, { color: theme.textPrimary }]}>{srv.name}</Text>
                  </View>
                  <Download size={16} color={theme.textSecondary} />
                </SpringPressable>
              ))}
            </ScrollView>
          )}
        </FrostedModalSurface>
    </FastSheetModal>
  );
}

export function DownloadQualityModal({ data }) {
  const insets = useSafeAreaInsets();
  const { isDarkMode, accentColor } = useThemeApp();
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);
  const lastDataRef = useRef(data);
  if (data) lastDataRef.current = data;
  const viewData = data || lastDataRef.current;

  return (
    <FastSheetModal visible={Boolean(data)} onRequestClose={() => viewData?.onCancel?.(viewData?.episode)}>
        <FrostedModalSurface
          variant="sheet"
          isDarkMode={isDarkMode}
          accentColor={accentColor}
          borderRadius={26}
          blurRadius={24}
          innerStyle={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 32) + 12 }]}
        >
          <View style={styles.sheetHeader}>
            <View>
              <Text style={[styles.title, { color: theme.textPrimary }]}>
                {viewData?.loading ? 'Resolving Stream...' : 'Select Quality'}
              </Text>
              <Text style={[TYPE.meta, { color: theme.textSecondary, fontSize: 12 }]}>Episode {viewData?.episode || ''} · Offline Download</Text>
            </View>
            <FloatingCircleButton
              isDarkMode={isDarkMode}
              size={34}
              accentColor={accentColor}
              accessibilityLabel="Cancel quality selection"
              onPress={() => viewData?.onCancel?.(viewData?.episode)}
            >
              <X size={16} color={theme.textSecondary} />
            </FloatingCircleButton>
          </View>

          {viewData?.loading ? (
            <View style={styles.centerWait}>
              <ActivityIndicator size="large" color={accentColor} />
              <Text style={[TYPE.bodyCompact, { color: theme.textSecondary }]}>Resolving secure video sources...</Text>
            </View>
          ) : (
            <ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ gap: 10, paddingTop: 6 }}>
              {(viewData?.variants || []).map((v, idx) => (
                <SpringPressable
                  key={`${v.label || 'q'}_${idx}`}
                  scrollFriendly
                  scaleTo={0.98}
                  onPress={() => viewData?.onSelect?.(v)}
                  style={[
                    styles.qualRow,
                    { backgroundColor: hexToRgba(accentColor, 0.14), borderColor: hexToRgba(accentColor, 0.35) },
                  ]}
                >
                  <View>
                    <Text style={[TYPE.rowTitle, TYPE.numeric, { color: theme.textPrimary, fontSize: 15 }]}>{v.label}</Text>
                    <Text style={[TYPE.meta, { color: theme.textSecondary }]}>Tap to start download</Text>
                  </View>
                  <Download size={18} color={accentColor} />
                </SpringPressable>
              ))}
            </ScrollView>
          )}
        </FrostedModalSurface>
    </FastSheetModal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.72)', justifyContent: 'flex-end' },
  sheet: {
    paddingHorizontal: 18,
    paddingTop: 18,
    gap: 10,
  },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { ...TYPE.modalTitle },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  trackToggle: { flexDirection: 'row', padding: 3, borderRadius: 11, gap: 3 },
  trackBtn: { paddingHorizontal: 11, paddingVertical: 5, borderRadius: 8 },
  epRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderRadius: 13,
    borderWidth: 1,
  },
  epLabel: { ...TYPE.rowTitle, ...TYPE.numeric },
  doneChip: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  centerWait: { alignItems: 'center', paddingVertical: 32, gap: 10 },
  srvRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
  },
  srvLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  qualRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
  },
});
