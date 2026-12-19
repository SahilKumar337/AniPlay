import React, { useState, useMemo, useCallback } from 'react';
import { View, Text, StyleSheet, TextInput } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { LinearGradient } from 'expo-linear-gradient';
import { Heart, Trash2, Search, X, ArrowUpDown, Compass } from 'lucide-react-native';
import { useNavigation } from '@react-navigation/native';
import { useThemeApp, useAuthApp, useFavoritesApp } from '../context/AppContext.jsx';
import { useResponsiveLayout } from '../utils/responsive.js';
import { getTitle, getCover } from '../api/anilist.js';
import AppTopBar from '../components/AppTopBar.jsx';
import {
  SpringPressable,
  FadeImage,
  FluidSkeletonBox,
} from '../components/MotionPrimitives.jsx';
import { PremiumButton, PremiumPill } from '../components/PremiumUI.jsx';
import { getThemePalette, RADIUS, hexToRgba, TYPE } from '../constants/theme.js';
import { haptic } from '../utils/haptics.js';

export default function FavoritesScreen() {
  const navigation = useNavigation();
  const {
    padH,
    gridCols,
    posterCardW,
    posterCardH,
    posterGridGap,
    stackBottomPad,
  } = useResponsiveLayout();
  const { isDarkMode, accentColor, showToast } = useThemeApp();
  const { storageHydrated } = useAuthApp();
  const { favorites, toggleFavorite } = useFavoritesApp();
  const theme = useMemo(() => getThemePalette(isDarkMode, accentColor), [isDarkMode, accentColor]);

  const [query, setQuery] = useState('');
  const [sortAlpha, setSortAlpha] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (favorites || []).filter((item) =>
      !q || getTitle(item).toLowerCase().includes(q)
    );
    if (sortAlpha) {
      return [...list].sort((a, b) => getTitle(a).localeCompare(getTitle(b)));
    }
    return [...list].sort((a, b) => Number(b.addedAt || 0) - Number(a.addedAt || 0));
  }, [favorites, query, sortAlpha]);

  const handleOpenDetail = useCallback(
    (item) => {
      haptic.light();
      navigation.navigate('Detail', { id: item.id, anime: item });
    },
    [navigation]
  );

  const handleRemoveFavorite = useCallback(
    (item) => {
      haptic.medium();
      toggleFavorite(item);
      showToast('Removed from Favorites', {
        label: 'Undo',
        onPress: () => toggleFavorite(item),
      });
    },
    [toggleFavorite, showToast]
  );

  const renderItem = useCallback(
    ({ item }) => {
      const title = getTitle(item);
      return (
        <View style={{ flex: 1, alignItems: 'center', marginBottom: 16 }}>
          <View style={{ width: posterCardW, gap: 6, position: 'relative' }}>
            <SpringPressable
              scrollFriendly
              scaleTo={0.96}
              accessibilityRole="button"
              accessibilityLabel={`Open ${title}`}
              onPress={() => handleOpenDetail(item)}
              style={[
                styles.card,
                {
                  width: posterCardW,
                  height: posterCardH,
                  backgroundColor: theme.imagePlaceholder,
                  borderColor: theme.border,
                },
              ]}
            >
              <FadeImage
                source={{ uri: getCover(item, 'card', posterCardW) }}
                style={StyleSheet.absoluteFill}
                resizeMode="cover"
                isDarkMode={isDarkMode}
                placeholderColor={theme.imagePlaceholder}
                recyclingKey={`fav_${item.id}`}
                transition={0}
              />
              <LinearGradient
                pointerEvents="none"
                colors={['rgba(0,0,0,0.2)', 'transparent', 'rgba(0,0,0,0.68)']}
                locations={[0, 0.5, 1]}
                style={StyleSheet.absoluteFill}
              />

              <View pointerEvents="none" style={styles.heartBadge}>
                <Heart size={10} color="#fff" fill="#f43f5e" />
              </View>
            </SpringPressable>

            <SpringPressable
              scaleTo={0.88}
              glowColor="rgba(255,255,255,0.20)"
              hitSlop={{ top: 12, right: 12, bottom: 12, left: 12 }}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${title} from Favorites`}
              onPress={() => handleRemoveFavorite(item)}
              style={[styles.trashBtn, { zIndex: 4, borderWidth: 1, borderColor: 'rgba(255,255,255,0.22)' }]}
            >
              <Trash2 size={11.5} color="#fff" strokeWidth={2.2} />
            </SpringPressable>

            <Text numberOfLines={2} style={[styles.titleBelow, { color: theme.textPrimary }]}>
              {title}
            </Text>
          </View>
        </View>
      );
    },
    [posterCardW, posterCardH, theme, handleOpenDetail, handleRemoveFavorite]
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.bgDeep }]}>
      <AppTopBar
        title="Favorites"
        subtitle={
          filtered.length !== favorites.length
            ? `${filtered.length} of ${favorites.length} anime`
            : `${favorites.length} anime`
        }
        onBack={() => navigation.goBack()}
        isDarkMode={isDarkMode}
        accentColor={accentColor}
        padH={padH}
        leftIcon={
          <View style={styles.redBadge}>
            <Heart size={16} color="#f43f5e" fill="#f43f5e" />
          </View>
        }
        rightContent={
          favorites.length > 1 ? (
            <PremiumPill
              label={sortAlpha ? 'A-Z' : 'Recent'}
              active
              variant="soft"
              size="sm"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              accessibilityLabel={`Sort favorites ${sortAlpha ? 'by A-Z' : 'by Recent'}`}
              leftIcon={<ArrowUpDown size={13} color={isDarkMode ? theme.accentLight : theme.accentDeep} />}
              onPress={() => setSortAlpha((s) => !s)}
            />
          ) : null
        }
        bottomContent={
          favorites.length > 0 ? (
            <View style={[styles.searchRow, { backgroundColor: theme.bgCard, borderColor: theme.border }]}>
              <Search size={15} color={theme.textMuted} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="Filter favorites..."
                placeholderTextColor={theme.textMuted}
                returnKeyType="search"
                style={[styles.searchInput, { color: theme.textPrimary }]}
              />
              {query ? (
                <SpringPressable
                  scaleTo={0.85}
                  accessibilityRole="button"
                  accessibilityLabel="Clear favorites filter"
                  onPress={() => setQuery('')}
                >
                  <X size={15} color={theme.textSecondary} />
                </SpringPressable>
              ) : null}
            </View>
          ) : null
        }
      />

      <View style={styles.container}>
        {!storageHydrated ? (
          <View style={{ paddingHorizontal: padH, paddingTop: 14, flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {[1, 2, 3, 4, 5, 6].map((k) => (
              <View key={k} style={{ width: '31%', flexGrow: 1 }}>
                <FluidSkeletonBox width="100%" height={164} borderRadius={14} isDarkMode={isDarkMode} />
              </View>
            ))}
          </View>
        ) : filtered.length === 0 ? (
          <View style={[styles.empty, { paddingTop: 36 }]}>
            <View style={styles.emptyHeart}>
              <Heart size={32} color="#f43f5e" />
            </View>
            <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>
              {favorites.length === 0 ? 'No favorites yet' : 'No matching favorites'}
            </Text>
            <Text style={[styles.emptySub, { color: theme.textSecondary }]}>
              {favorites.length === 0
                ? 'Tap the Heart icon on any anime to keep your top picks here.'
                : 'Try clearing your filter search.'}
            </Text>
            {favorites.length === 0 ? (
              <PremiumButton
                title="Discover Anime"
                variant="primary"
                pill
                size="md"
                isDarkMode={isDarkMode}
                accentColor={accentColor}
                leftIcon={<Compass size={15} color={theme.onAccent} />}
                onPress={() => navigation.navigate('Browse')}
                style={{ marginTop: 6 }}
              />
            ) : null}
          </View>
        ) : (
          <FlashList
            key={`fav_${gridCols}`}
            data={filtered}
            numColumns={gridCols}
            drawDistance={450}
            keyboardDismissMode="on-drag"
            keyExtractor={(item) => String(item.id)}
            contentContainerStyle={{
              paddingHorizontal: Math.max(4, padH - posterGridGap / 2),
              paddingTop: 14,
              paddingBottom: stackBottomPad,
            }}
            showsVerticalScrollIndicator={false}
            renderItem={renderItem}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  redBadge: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: 'rgba(244,63,94,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(244,63,94,0.36)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    height: 39,
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
  },
  searchInput: { ...TYPE.body, flex: 1, fontSize: 13.5, height: 39 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10 },
  emptyHeart: { width: 68, height: 68, borderRadius: 22, backgroundColor: 'rgba(244,63,94,0.14)', alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { ...TYPE.sectionTitle, fontSize: 18 },
  emptySub: { ...TYPE.body, textAlign: 'center', lineHeight: 20, maxWidth: 270 },
  card: {
    borderRadius: 14,
    overflow: 'hidden',
    position: 'relative',
    borderWidth: 1,
  },
  trashBtn: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heartBadge: {
    position: 'absolute',
    bottom: 6,
    left: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(0,0,0,0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleBelow: { ...TYPE.cardTitle, fontSize: 11.5, lineHeight: 15.5 },
});
