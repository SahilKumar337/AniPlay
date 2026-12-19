import React, { useState, useMemo, useEffect, memo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  ScrollView,
} from 'react-native';
import { LayoutGrid, List, Play, Check, Download, Search, X } from 'lucide-react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { SpringPressable, FadeImage } from '../MotionPrimitives.jsx';
import { PremiumPill } from '../PremiumUI.jsx';
import { useThemeApp } from '../../context/AppContext.jsx';
import { useResponsiveLayout } from '../../utils/responsive.js';
import { getThemePalette, hexToRgba, shiftHexColor, FONTS, TYPE } from '../../constants/theme.js';

export const EPISODES_PER_PAGE = 50;
const GRID_GAP = 8;

export function getEpisodeMetaEntry(episodeMeta, ep) {
  if (!episodeMeta) return null;
  if (typeof episodeMeta.get === 'function') {
    return episodeMeta.get(Number(ep)) || episodeMeta.get(String(ep)) || null;
  }
  return episodeMeta[ep] || episodeMeta[String(ep)] || null;
}

export function getEpisodeProgressPct(progressMap, ep) {
  const p = progressMap?.[String(ep)] || progressMap?.[Number(ep)];
  if (!p?.duration || !p?.time) return p?.completed ? 100 : 0;
  return Math.min(100, Math.round((p.time / p.duration) * 100));
}

export const EpisodeListRow = memo(function EpisodeListRow({
  ep,
  currentEp,
  isWatched,
  isDl,
  dlPct,
  pct,
  meta,
  animeCover,
  thumbW,
  thumbH,
  accentColor,
  theme,
  onSelectEpisode,
  onDownloadEpisode,
}) {
  const isPlaying = Number(currentEp) === Number(ep);
  const thumb = meta?.thumbnail || animeCover;
  const customTitle = meta?.title && meta.title !== `Episode ${ep}` ? meta.title : null;
  const epTitle = customTitle || `Episode ${ep}`;
  const isDarkMode = theme.bgDeep === '#04040a';

  return (
    <View
      style={[
        styles.listRow,
        {
          backgroundColor: isPlaying ? hexToRgba(accentColor, isDarkMode ? 0.14 : 0.10) : theme.bgCard,
          borderColor: isPlaying ? hexToRgba(accentColor, 0.42) : theme.border,
        },
      ]}
    >
      <SpringPressable
        scrollFriendly
        scaleTo={0.98}
        accessibilityRole="button"
        accessibilityLabel={`Play Episode ${ep}${customTitle ? `: ${customTitle}` : ''}`}
        onPress={() => onSelectEpisode?.(ep)}
        style={styles.listTapArea}
      >
        <View style={[styles.thumbWrap, { width: thumbW, height: thumbH, backgroundColor: theme.imagePlaceholder }]}>
          <FadeImage
            source={thumb ? { uri: thumb } : undefined}
            style={StyleSheet.absoluteFill}
            resizeMode="cover"
            isDarkMode={isDarkMode}
            placeholderColor={theme.imagePlaceholder}
            recyclingKey={`ep_${ep}_${meta?.thumbnail ? 'm' : 'p'}`}
            transition={0}
          />
          <View style={styles.thumbScrim} />
          {isPlaying ? (
            <View style={[styles.thumbPlayCenter, { backgroundColor: accentColor }]}>
              <Play size={12} color="#fff" fill="#fff" />
            </View>
          ) : null}
          {isWatched && !isPlaying ? (
            <View style={styles.thumbWatchedBadge}>
              <Check size={10} color="#22c55e" strokeWidth={3} />
            </View>
          ) : null}
          {isDl ? (
            <View style={styles.thumbDlBadge}>
              <Download size={8} color="#fff" />
            </View>
          ) : null}
          {(pct > 0 || isWatched) ? (
            <View style={styles.thumbProgTrack}>
              <View
                style={[
                  styles.thumbProgFill,
                  {
                    width: isWatched && pct === 0 ? '100%' : `${pct}%`,
                    backgroundColor: isWatched && pct === 0 ? '#22c55e' : accentColor,
                  },
                ]}
              />
            </View>
          ) : null}
        </View>

        <View style={styles.listMeta}>
          <View style={styles.listTopBadgeRow}>
            {customTitle ? (
              <Text style={[styles.listEpKicker, { color: isPlaying ? accentColor : theme.textMuted }]}>
                EP {ep}
              </Text>
            ) : null}
            {isPlaying ? (
              <View style={[styles.playingBadge, { backgroundColor: accentColor }]}>
                <Text style={styles.playingBadgeText}>CURRENT</Text>
              </View>
            ) : null}
            {meta?.runtime ? (
              <Text style={[styles.runtimeText, { color: theme.textMuted }]}>
                {customTitle ? `· ${meta.runtime}m` : `${meta.runtime}m`}
              </Text>
            ) : null}
          </View>

          <Text
            numberOfLines={meta?.synopsis ? 1 : 2}
            style={[
              styles.listTitle,
              {
                color: theme.textPrimary,
                fontFamily: isPlaying ? FONTS.sansBold : FONTS.sansSemi,
              },
            ]}
          >
            {epTitle}
          </Text>

          {meta?.synopsis ? (
            <Text numberOfLines={2} style={[styles.listSynopsis, { color: theme.textMuted }]}>
              {meta.synopsis}
            </Text>
          ) : null}
        </View>
      </SpringPressable>

      {onDownloadEpisode ? (
        <SpringPressable
          scaleTo={0.93}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          accessibilityRole="button"
          accessibilityLabel={`Download Episode ${ep}`}
          onPress={() => onDownloadEpisode(ep)}
          style={[
            styles.dlBtn,
            {
              backgroundColor: isDl ? theme.successDim : theme.bgElevated,
              borderColor: isDl ? hexToRgba(theme.success, 0.35) : theme.border,
            },
          ]}
        >
          {typeof dlPct === 'number' ? (
            <Text style={[TYPE.numeric, { color: accentColor, fontSize: 10 }]}>{dlPct}%</Text>
          ) : isDl ? (
            <Check size={14} color={theme.success} strokeWidth={2.6} />
          ) : (
            <Download size={14} color={theme.textSecondary} />
          )}
        </SpringPressable>
      ) : null}
    </View>
  );
});

export const EpisodeToolbarHeader = memo(function EpisodeToolbarHeader({
  allEpsLength,
  totalPages,
  page,
  onPageChange,
  epJump,
  onEpJumpChange,
  viewMode,
  onViewModeChange,
  accentColor,
  theme,
}) {
  const isDark = theme?.isDark !== false && theme?.bgDeep !== '#F3F4F8';
  return (
    <View style={styles.wrap}>
      {totalPages > 1 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 7, paddingBottom: 10 }}
        >
          {Array.from({ length: totalPages }, (_, i) => {
            const active = page === i && !epJump.trim();
            return (
              <PremiumPill
                key={i}
                label={`${i * EPISODES_PER_PAGE + 1}–${Math.min((i + 1) * EPISODES_PER_PAGE, allEpsLength)}`}
                active={active}
                size="sm"
                isDarkMode={isDark}
                accentColor={accentColor}
                textStyle={TYPE.numeric}
                onPress={() => {
                  onEpJumpChange('');
                  onPageChange(i);
                }}
              />
            );
          })}
        </ScrollView>
      ) : null}

      <View style={styles.toolbar}>
        <Text style={[styles.countLabel, { color: theme.textSecondary }]}>
          {allEpsLength} {allEpsLength === 1 ? 'Episode' : 'Episodes'}
        </Text>

        <View style={styles.toolbarRight}>
          {allEpsLength > 20 ? (
            <View style={[styles.jumpBox, { backgroundColor: theme.wellBg || theme.bgCard, borderColor: theme.wellBorder || theme.border }]}>
              <Search size={12} color={theme.textMuted} />
              <TextInput
                value={epJump}
                onChangeText={onEpJumpChange}
                placeholder="Ep #"
                placeholderTextColor={theme.textMuted}
                keyboardType="number-pad"
                returnKeyType="done"
                style={[styles.jumpInput, { color: theme.textPrimary }]}
              />
              {epJump ? (
                <SpringPressable
                  scaleTo={0.85}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  onPress={() => onEpJumpChange('')}
                >
                  <X size={11} color={theme.textMuted} />
                </SpringPressable>
              ) : null}
            </View>
          ) : null}

          <View style={[styles.modeSwitch, { backgroundColor: theme.wellBg || theme.bgCard, borderColor: theme.wellBorder || theme.border }]}>
            <SpringPressable
              scaleTo={0.95}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              accessibilityLabel="Grid view"
              onPress={() => onViewModeChange('grid')}
              style={[
                styles.modeBtn,
                viewMode === 'grid' && {
                  backgroundColor: hexToRgba(accentColor, 0.24),
                  borderWidth: 1,
                  borderColor: hexToRgba(accentColor, 0.45),
                },
              ]}
            >
              <LayoutGrid size={15} color={viewMode === 'grid' ? accentColor : theme.textMuted} />
            </SpringPressable>
            <SpringPressable
              scaleTo={0.95}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              accessibilityLabel="List view"
              onPress={() => onViewModeChange('list')}
              style={[
                styles.modeBtn,
                viewMode === 'list' && {
                  backgroundColor: hexToRgba(accentColor, 0.24),
                  borderWidth: 1,
                  borderColor: hexToRgba(accentColor, 0.45),
                },
              ]}
            >
              <List size={15} color={viewMode === 'list' ? accentColor : theme.textMuted} />
            </SpringPressable>
          </View>
        </View>
      </View>
    </View>
  );
});

export const EpisodeCompactGrid = memo(function EpisodeCompactGrid({
  filteredEps,
  currentEp,
  watchedEps,
  downloadedSet,
  downloadProgress,
  downloadAudioTrack,
  progressMap,
  gridItemW,
  accentColor,
  theme,
  onSelectEpisode,
}) {
  if (filteredEps.length === 0) {
    return (
      <View style={styles.emptyBox}>
        <Text style={[TYPE.bodyCompact, { color: theme.textMuted }]}>No matching episode found</Text>
      </View>
    );
  }

  return (
    <View style={styles.grid}>
      {filteredEps.map(ep => {
        const isPlaying = Number(currentEp) === Number(ep);
        const isWatched = watchedEps?.has?.(Number(ep)) || watchedEps?.has?.(String(ep));
        const key = `${ep}_${downloadAudioTrack}`;
        const isDl = downloadedSet?.has?.(key) || downloadedSet?.has?.(`${ep}_sub`);
        const dlPct = downloadProgress?.[key];
        const pct = getEpisodeProgressPct(progressMap, ep);

        return (
          <SpringPressable
            key={ep}
            scrollFriendly
            scaleTo={0.955}
            onPress={() => onSelectEpisode?.(ep)}
            style={[
              styles.gridCell,
              {
                width: gridItemW,
                overflow: 'hidden',
                backgroundColor: isPlaying
                  ? accentColor
                  : isWatched
                  ? theme.surfaceElevated
                  : theme.bgCard,
                borderColor: isPlaying
                  ? shiftHexColor(accentColor, 0.35)
                  : (theme.rimMid || theme.border),
              },
            ]}
          >
            {isPlaying ? (
              <LinearGradient
                colors={[shiftHexColor(accentColor, 0.16), accentColor, shiftHexColor(accentColor, -0.18)]}
                start={{ x: 0.5, y: 0 }}
                end={{ x: 0.5, y: 1 }}
                style={StyleSheet.absoluteFill}
                pointerEvents="none"
              />
            ) : null}
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                top: 0,
                left: 10,
                right: 10,
                height: 1,
                backgroundColor: isPlaying
                  ? 'rgba(255,255,255,0.28)'
                  : (theme.specularLine || 'rgba(255,255,255,0.08)'),
              }}
            />
            <View style={styles.gridNumRow}>
              {isPlaying ? <Play size={10} color={theme.onAccent || '#fff'} fill={theme.onAccent || '#fff'} /> : null}
              <Text
                style={[
                  styles.gridNum,
                  { color: isPlaying ? (theme.onAccent || '#fff') : (isWatched ? theme.textSecondary : theme.textPrimary) },
                ]}
              >
                {ep}
              </Text>
            </View>

            {isDl ? (
              <View style={styles.gridDlDot}>
                <Check size={8} color="#22c55e" strokeWidth={3} />
              </View>
            ) : typeof dlPct === 'number' ? (
              <Text style={[styles.gridDlPct, { color: isPlaying ? '#fff' : accentColor }]}>{dlPct}%</Text>
            ) : isWatched && !isPlaying ? (
              <View style={[styles.watchedDot, { backgroundColor: accentColor }]} />
            ) : null}

            {pct > 0 && pct < 100 && !isPlaying ? (
              <View style={[styles.gridProgTrack, { backgroundColor: theme.progressTrack }]}>
                <View style={[styles.gridProgFill, { width: `${pct}%`, backgroundColor: accentColor }]} />
              </View>
            ) : null}
          </SpringPressable>
        );
      })}
    </View>
  );
});

function EpisodeGrid({
  allEps = [],
  currentEp = 1,
  watchedEps = new Set(),
  downloadedSet = new Set(),
  downloadProgress = {},
  downloadAudioTrack = 'sub',
  episodeMeta = new Map(),
  animeCover = '',
  progressMap = {},
  onSelectEpisode,
  onDownloadEpisode,
}) {
  const { isDarkMode, accentColor } = useThemeApp();
  const theme = getThemePalette(isDarkMode, accentColor);
  const { width, padH, epGridCols, isNarrow } = useResponsiveLayout();

  const [viewMode, setViewMode] = useState(() => (allEps.length <= 24 ? 'list' : 'grid'));
  const [epJump, setEpJump] = useState('');
  const totalPages = Math.max(1, Math.ceil(allEps.length / EPISODES_PER_PAGE));

  const gridItemW = Math.floor((width - padH * 2 - GRID_GAP * (epGridCols - 1)) / epGridCols);
  const thumbW = isNarrow ? 94 : Math.min(112, Math.round(width * 0.28));
  const thumbH = Math.round((thumbW * 9) / 16);

  const [page, setPage] = useState(() => {
    const idx = allEps.indexOf(Number(currentEp));
    return idx >= 0 ? Math.floor(idx / EPISODES_PER_PAGE) : 0;
  });

  useEffect(() => {
    const idx = allEps.indexOf(Number(currentEp));
    if (idx >= 0) {
      setPage(Math.floor(idx / EPISODES_PER_PAGE));
    }
  }, [currentEp, allEps]);

  const filteredEps = useMemo(() => {
    const q = epJump.trim();
    if (q) {
      return allEps.filter(ep => String(ep).includes(q));
    }
    if (allEps.length <= EPISODES_PER_PAGE) return allEps;
    return allEps.slice(page * EPISODES_PER_PAGE, (page + 1) * EPISODES_PER_PAGE);
  }, [allEps, epJump, page]);

  return (
    <View style={styles.wrap}>
      <EpisodeToolbarHeader
        allEpsLength={allEps.length}
        totalPages={totalPages}
        page={page}
        onPageChange={setPage}
        epJump={epJump}
        onEpJumpChange={setEpJump}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        accentColor={accentColor}
        theme={theme}
      />

      {filteredEps.length === 0 ? (
        <View style={styles.emptyBox}>
          <Text style={[TYPE.bodyCompact, { color: theme.textMuted }]}>No matching episode found</Text>
        </View>
      ) : viewMode === 'grid' ? (
        <EpisodeCompactGrid
          filteredEps={filteredEps}
          currentEp={currentEp}
          watchedEps={watchedEps}
          downloadedSet={downloadedSet}
          downloadProgress={downloadProgress}
          downloadAudioTrack={downloadAudioTrack}
          progressMap={progressMap}
          gridItemW={gridItemW}
          accentColor={accentColor}
          theme={theme}
          onSelectEpisode={onSelectEpisode}
        />
      ) : (
        <View style={styles.list}>
          {filteredEps.map(ep => {
            const key = `${ep}_${downloadAudioTrack}`;
            return (
              <EpisodeListRow
                key={ep}
                ep={ep}
                currentEp={currentEp}
                isWatched={watchedEps?.has?.(Number(ep)) || watchedEps?.has?.(String(ep))}
                isDl={downloadedSet?.has?.(key) || downloadedSet?.has?.(`${ep}_sub`)}
                dlPct={downloadProgress?.[key]}
                pct={getEpisodeProgressPct(progressMap, ep)}
                meta={getEpisodeMetaEntry(episodeMeta, ep)}
                animeCover={animeCover}
                thumbW={thumbW}
                thumbH={thumbH}
                accentColor={accentColor}
                theme={theme}
                onSelectEpisode={onSelectEpisode}
                onDownloadEpisode={onDownloadEpisode}
              />
            );
          })}
        </View>
      )}
    </View>
  );
}

export default memo(EpisodeGrid);

const styles = StyleSheet.create({
  wrap: { width: '100%' },
  rangePill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    gap: 10,
  },
  countLabel: { ...TYPE.label, fontSize: 12.5 },
  toolbarRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  jumpBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    height: 32,
    borderRadius: 9,
    borderWidth: 1,
    width: 86,
  },
  jumpInput: { ...TYPE.numeric, flex: 1, fontSize: 12, padding: 0, height: 28 },
  modeSwitch: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 3,
    borderRadius: 10,
    borderWidth: 1,
    gap: 3,
  },
  modeBtn: {
    width: 28,
    height: 26,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyBox: { paddingVertical: 28, alignItems: 'center' },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: GRID_GAP,
  },
  gridCell: {
    height: 44,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    overflow: 'hidden',
  },
  gridNumRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  gridNum: { ...TYPE.numericBold, fontSize: 13.5 },
  gridDlDot: {
    position: 'absolute',
    bottom: 3,
    right: 3,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: 'rgba(34,197,94,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  watchedDot: {
    position: 'absolute',
    top: 3,
    right: 3,
    width: 5,
    height: 5,
    borderRadius: 2.5,
  },
  gridDlPct: { ...TYPE.numeric, position: 'absolute', top: 2, right: 4, fontSize: 8.5 },
  gridProgTrack: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 2.5,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  gridProgFill: { height: '100%' },
  list: { gap: 8 },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 1,
    padding: 8,
    gap: 8,
  },
  listTapArea: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  thumbWrap: {
    borderRadius: 8,
    overflow: 'hidden',
    position: 'relative',
    justifyContent: 'center',
    alignItems: 'center',
    flexShrink: 0,
  },
  thumbScrim: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,0,0,0.22)' },
  thumbPlayCenter: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbWatchedBadge: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 17,
    height: 17,
    borderRadius: 8.5,
    backgroundColor: 'rgba(0,0,0,0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbDlBadge: {
    position: 'absolute',
    bottom: 5,
    left: 4,
    paddingHorizontal: 4,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: 'rgba(34,197,94,0.9)',
  },
  thumbProgTrack: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 3,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  thumbProgFill: { height: '100%' },
  listMeta: { flex: 1, minWidth: 0, gap: 3 },
  listTopBadgeRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  listEpKicker: { ...TYPE.overline, ...TYPE.numeric, fontSize: 10, letterSpacing: 0.45 },
  playingBadge: { paddingHorizontal: 5, paddingVertical: 1.5, borderRadius: 4 },
  playingBadgeText: { ...TYPE.badge, color: '#fff', fontSize: 8.5, letterSpacing: 0.4 },
  runtimeText: { ...TYPE.meta, ...TYPE.numeric, fontSize: 10.5 },
  listTitle: { fontSize: 13, lineHeight: 17.5 },
  listSynopsis: { ...TYPE.bodyCompact, fontSize: 11.5, lineHeight: 15.5 },
  dlBtn: {
    width: 32,
    height: 32,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
});
