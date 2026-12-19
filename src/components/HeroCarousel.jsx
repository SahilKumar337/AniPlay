import React, { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react';
import {
  AppState,
  Platform,
  UIManager,
  View,
  Text,
  StyleSheet,
  requireNativeComponent,
  useWindowDimensions,
} from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import { LinearGradient } from 'expo-linear-gradient';
import { Image as ExpoImage } from 'expo-image';
import { Play, Plus, Check, Star, Bell, BellRing } from 'lucide-react-native';
import { useNavigation } from '@react-navigation/native';
import { getTitle, getHeroCover, getDisplayGenresOrTags } from '../api/anilist.js';
import { getReminders, subscribeReminders, toggleReminder } from '../api/notifications.js';
import { isAnimeUnreleased } from '../utils/animeStreamUtils.js';
import { useThemeApp, useWatchlistApp } from '../context/AppContext.jsx';
import { FluidSkeletonBox } from './MotionPrimitives.jsx';
import { PremiumButton } from './PremiumUI.jsx';
import { getThemePalette, COLORS, LIGHT_COLORS, TYPE } from '../constants/theme.js';
import { hapticWorklet } from '../utils/haptics.js';

const HERO_AUTO_EASE = Easing.bezier(0.38, 0.0, 0.16, 1.0);

function hasNativeViewManager(name) {
  if (Platform.OS !== 'android') return false;
  try {
    if (typeof UIManager.hasViewManagerConfig === 'function') {
      if (UIManager.hasViewManagerConfig(name)) return true;
    }
    return Boolean(UIManager.getViewManagerConfig?.(name));
  } catch {
    return false;
  }
}

const HAS_NATIVE_HERO_PAGER = hasNativeViewManager('AniPlayHeroPagerView');
const AniPlayHeroPagerView = HAS_NATIVE_HERO_PAGER
  ? requireNativeComponent('AniPlayHeroPagerView')
  : null;

function stripHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

const HeroActivePill = memo(function HeroActivePill({
  slideCount,
  hasLoop,
  slideWidth,
  panX,
  accentColor,
}) {
  const pillStyle = useAnimatedStyle(() => {
    const w = slideWidth > 0 ? slideWidth : 1;
    const rawPos = panX.value / w;
    let normPos = hasLoop ? rawPos - 1 : rawPos;
    if (hasLoop && slideCount > 1) {
      if (normPos > slideCount - 1) {
        const over = Math.min(1, normPos - (slideCount - 1));
        normPos = (slideCount - 1) * (1 - over);
      } else if (normPos < 0) {
        const under = Math.min(1, -normPos);
        normPos = (slideCount - 1) * under;
      }
    } else {
      normPos = Math.max(0, Math.min(slideCount - 1, normPos));
    }
    return {
      transform: [{ translateX: normPos * 13 }],
    };
  });

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.dotActivePill,
        { backgroundColor: accentColor },
        pillStyle,
      ]}
    />
  );
});

const HeroSlide = memo(function HeroSlide({
  item,
  slideIndex,
  isPrimarySlide,
  shouldRenderMedia = true,
  slideWidth,
  heroH,
  slideStyle,
  isDarkMode,
  theme,
  accentColor,
  inList,
  reminded,
  onPressItem,
  onPlayItem,
  onToggleList,
  onToggleReminder,
}) {
  const useLandscapeBanner = slideWidth >= 560 && Boolean(item?.bannerImage);
  const heroArt = useLandscapeBanner
    ? item.bannerImage
    : (getHeroCover(item, slideWidth) || item?.bannerImage);
  const imgSource = useMemo(() => (heroArt ? { uri: heroArt } : undefined), [heroArt]);

  const title = getTitle(item);
  const score = item?.averageScore ? (item.averageScore / 10).toFixed(1) : null;
  const isUnreleased = isAnimeUnreleased(item);
  const onAccentColor = getThemePalette(isDarkMode, accentColor).onAccent;
  const tags = getDisplayGenresOrTags(item, [], 2);
  const desc = stripHtml(item?.description);
  const padH = slideWidth < 360 ? 12 : 16;

  const handleOpenItem = useCallback(() => {
    onPressItem?.(item);
  }, [onPressItem, item]);

  const handlePlay = useCallback(() => {
    if (onPlayItem) onPlayItem(item);
    else onPressItem?.(item);
  }, [onPlayItem, onPressItem, item]);

  const handleToggleReminder = useCallback(() => {
    onToggleReminder?.(item, title);
  }, [onToggleReminder, item, title]);

  const handleToggle = useCallback(() => {
    onToggleList(item, inList, title);
  }, [onToggleList, item, inList, title]);

  const slideTapGesture = useMemo(
    () =>
      Gesture.Tap()
        .maxDistance(12)
        .shouldCancelWhenOutside(true)
        .onEnd((_, success) => {
          'worklet';
          if (success) {
            scheduleOnRN(handleOpenItem);
          }
        }),
    [handleOpenItem]
  );

  if (!shouldRenderMedia) {
    return (
      <View collapsable={false} style={[{ width: slideWidth, height: heroH, backgroundColor: theme.bgCard }, slideStyle]} />
    );
  }

  return (
    <View collapsable={false} style={[{ width: slideWidth, height: heroH, overflow: 'hidden' }, slideStyle]}>
      <GestureDetector gesture={slideTapGesture}>
        <View collapsable={false} style={StyleSheet.absoluteFill}>
          <View style={StyleSheet.absoluteFill}>
            {imgSource && shouldRenderMedia ? (
              <ExpoImage
                source={imgSource}
                style={StyleSheet.absoluteFill}
                contentFit="cover"
                transition={0}
                cachePolicy="memory-disk"
                recyclingKey={`hero_${item?.id}`}
                priority={(typeof isPrimarySlide === 'boolean' ? isPrimarySlide : slideIndex === 1) ? 'high' : 'normal'}
              />
            ) : (
              <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.bgCard }]} />
            )}
          </View>

          {shouldRenderMedia ? (
            <LinearGradient
              pointerEvents="none"
              colors={['transparent', 'rgba(4,4,10,0.22)', 'rgba(4,4,10,0.62)', 'rgba(4,4,10,0.84)']}
              locations={[0.58, 0.74, 0.90, 1]}
              style={StyleSheet.absoluteFill}
            />
          ) : null}
        </View>
      </GestureDetector>

      <View
        pointerEvents="box-none"
        style={[
          styles.overlayContent,
          { left: padH, right: padH },
        ]}
      >
        <View pointerEvents="none" style={{ gap: 6 }}>
          <View style={styles.metaRow}>
            {isUnreleased ? (
              <View style={styles.upcomingTag}>
                <Text style={styles.upcomingTagText}>UPCOMING</Text>
              </View>
            ) : null}
            {score ? (
              <View
                style={[
                  styles.scoreTag,
                  {
                    backgroundColor: 'rgba(12, 14, 24, 0.56)',
                    borderColor: 'rgba(245, 181, 10, 0.42)',
                  },
                ]}
              >
                <Star size={11} color="#F59E0B" fill="#F59E0B" />
                <Text style={[styles.scoreTagText, { color: '#FBBF24' }]}>{score}</Text>
              </View>
            ) : null}
            {tags.length > 0 ? (
              <Text
                style={[
                  styles.metaGenres,
                  { color: 'rgba(255,255,255,0.94)' },
                ]}
                numberOfLines={1}
              >
                {tags.map(g => String(g).toUpperCase()).join(' · ')}
              </Text>
            ) : null}
          </View>

          <Text
            style={[
              styles.title,
              {
                color: '#FFFFFF',
                fontSize: slideWidth < 360 ? 20 : 23,
                lineHeight: slideWidth < 360 ? 24 : 28,
              },
            ]}
            numberOfLines={2}
          >
            {title}
          </Text>

          {desc ? (
            <Text
              style={[
                styles.desc,
                { color: 'rgba(244,244,252,0.90)' },
              ]}
              numberOfLines={2}
            >
              {desc}
            </Text>
          ) : null}
        </View>

        <View pointerEvents="box-none" style={styles.btnRow}>
          {isUnreleased ? (
            <PremiumButton
              title={
                reminded
                  ? 'Alert Set'
                  : (slideWidth >= 380 ? 'Coming Soon · Notify' : 'Notify Me')
              }
              variant="primary"
              pill
              size="md"
              hapticType="medium"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              accessibilityLabel={reminded ? `Remove reminder for ${title}` : `Notify when ${title} releases`}
              leftIcon={
                reminded
                  ? <BellRing size={15} color={onAccentColor} />
                  : <Bell size={15} color={onAccentColor} />
              }
              onPress={handleToggleReminder}
            />
          ) : (
            <PremiumButton
              title="Play Now"
              variant="primary"
              pill
              size="md"
              hapticType="medium"
              isDarkMode={isDarkMode}
              accentColor={accentColor}
              accessibilityLabel={`Play ${title}`}
              leftIcon={<Play size={15} color={onAccentColor} fill={onAccentColor} />}
              onPress={handlePlay}
            />
          )}

          <PremiumButton
            title={inList ? 'In List' : 'My List'}
            variant={inList ? 'subtle' : (isDarkMode ? 'glass' : 'secondary')}
            pill
            size="md"
            isDarkMode={isDarkMode}
            accentColor={accentColor}
            hapticType="medium"
            accessibilityLabel={inList ? `Remove ${title} from My List` : `Add ${title} to My List`}
            leftIcon={
              inList ? (
                <Check size={15} color={accentColor} strokeWidth={2.5} />
              ) : (
                <Plus size={15} color={isDarkMode ? '#FFFFFF' : theme.textPrimary} strokeWidth={2.4} />
              )
            }
            onPress={handleToggle}
          />
        </View>
      </View>
    </View>
  );
});

function useHeroSlideActions() {
  const { showToast } = useThemeApp();
  const { isInWatchlist, addToWatchlist, removeFromWatchlist } = useWatchlistApp();
  const [remindersMap, setRemindersMap] = useState(() => getReminders());

  useEffect(() => subscribeReminders((map) => setRemindersMap({ ...map })), []);

  const handleToggleList = useCallback(
    (item, inList, title) => {
      if (inList) {
        removeFromWatchlist(item.id);
        showToast(`Removed ${title} from My List`, {
          label: 'Undo',
          onPress: () => addToWatchlist(item, 'Plan to Watch'),
        });
      } else {
        addToWatchlist(item, 'Plan to Watch');
        showToast(`Added ${title} to My List`);
      }
    },
    [addToWatchlist, removeFromWatchlist, showToast]
  );

  const handleToggleReminder = useCallback(
    (item, title) => {
      const next = toggleReminder(
        item,
        item?.nextAiringEpisode?.episode || 1,
        item?.nextAiringEpisode?.airingAt || null
      );
      showToast(next ? `Reminder set for ${title}` : `Reminder removed for ${title}`);
    },
    [showToast]
  );

  return { isInWatchlist, remindersMap, handleToggleList, handleToggleReminder };
}

function HeroCarouselFallback({ items = [], onPressItem, onPlayItem }) {
  const navigation = useNavigation();
  const reducedMotion = useReducedMotion();
  const focusedRef = useRef(navigation?.isFocused ? navigation.isFocused() : true);
  const appActiveRef = useRef(AppState.currentState === 'active');
  const { width, height } = useWindowDimensions();
  const { accentColor, isDarkMode } = useThemeApp();
  const { isInWatchlist, remindersMap, handleToggleList, handleToggleReminder } = useHeroSlideActions();
  const theme = isDarkMode ? COLORS : LIGHT_COLORS;

  const heroH = Math.min(Math.max(Math.round(height * 0.48), 320), 460);

  const baseSlides = useMemo(() => items.slice(0, 6), [items]);
  const slideCount = baseSlides.length;
  const hasLoop = slideCount > 1;
  const loopSlides = useMemo(
    () => (hasLoop ? [baseSlides[slideCount - 1], ...baseSlides, baseSlides[0]] : baseSlides),
    [baseSlides, hasLoop, slideCount]
  );

  const rawIndexRef = useRef(hasLoop ? 1 : 0);
  const lastUserSwipeAtRef = useRef(0);
  const wasSkeletonRef = useRef(slideCount === 0);
  const heroLoadedRevealSV = useSharedValue(1);

  const panX = useSharedValue(hasLoop ? width : 0);
  const dragStartX = useSharedValue(hasLoop ? width : 0);
  const isDraggingSV = useSharedValue(false);

  useEffect(() => {
    if (slideCount === 0) {
      wasSkeletonRef.current = true;
      return;
    }
    if (wasSkeletonRef.current) {
      wasSkeletonRef.current = false;
      if (reducedMotion) {
        heroLoadedRevealSV.value = 1;
        return;
      }
      cancelAnimation(heroLoadedRevealSV);
      heroLoadedRevealSV.value = 0.01;
      heroLoadedRevealSV.value = withTiming(1, {
        duration: 210,
        easing: HERO_AUTO_EASE,
      });
      return undefined;
    }
  }, [slideCount, reducedMotion, heroLoadedRevealSV]);

  useEffect(() => {
    return () => {
      cancelAnimation(heroLoadedRevealSV);
    };
  }, [heroLoadedRevealSV]);

  const heroRevealStyle = useAnimatedStyle(() => ({
    opacity: heroLoadedRevealSV.value,
  }));

  const markUserSwipeStart = useCallback(() => {
    lastUserSwipeAtRef.current = Date.now();
  }, []);

  const markUserSwipe = useCallback((resolvedRaw) => {
    rawIndexRef.current = resolvedRaw;
    lastUserSwipeAtRef.current = Date.now();
  }, []);

  useEffect(() => {
    cancelAnimation(panX);
    isDraggingSV.value = false;
    const initialIdx = hasLoop ? 1 : 0;
    rawIndexRef.current = initialIdx;
    panX.value = hasLoop ? width : 0;
  }, [hasLoop, slideCount, width, panX, isDraggingSV]);

  // Passively track focus & AppState AND pause auto-advance timer completely when blurred/backgrounded
  useEffect(() => {
    focusedRef.current = navigation?.isFocused ? navigation.isFocused() : true;
    let startDelay = null;
    let iv = null;

    const stopAutoPlay = () => {
      if (startDelay) {
        clearTimeout(startDelay);
        startDelay = null;
      }
      if (iv) {
        clearInterval(iv);
        iv = null;
      }
    };

    const startAutoPlay = () => {
      stopAutoPlay();
      if (!hasLoop || !width || reducedMotion || !focusedRef.current || !appActiveRef.current) {
        return;
      }
      startDelay = setTimeout(() => {
        if (!focusedRef.current || !appActiveRef.current) return;
        iv = setInterval(() => {
          if (!focusedRef.current || !appActiveRef.current || isDraggingSV.value) return;
          if (Date.now() - lastUserSwipeAtRef.current < 5500) return;
          let fromRaw = rawIndexRef.current;
          if (fromRaw >= slideCount + 1 || fromRaw <= 0) {
            fromRaw = 1;
            panX.value = width;
          }
          const nextRaw = fromRaw + 1;
          const wrapped = nextRaw >= slideCount + 1;
          const resolvedRaw = wrapped ? 1 : nextRaw;
          rawIndexRef.current = resolvedRaw;

          panX.value = withTiming(
            nextRaw * width,
            { duration: 560, easing: HERO_AUTO_EASE },
            (finished) => {
              'worklet';
              if (finished && wrapped) {
                panX.value = width;
              }
            }
          );
        }, 6500);
      }, 1100);
    };

    startAutoPlay();
    const unsubFocus = navigation?.addListener?.('focus', () => {
      focusedRef.current = true;
      startAutoPlay();
    });
    const unsubBlur = navigation?.addListener?.('blur', () => {
      focusedRef.current = false;
      stopAutoPlay();
      cancelAnimation(panX);
      if (width > 0) panX.value = rawIndexRef.current * width;
    });
    const appSub = AppState.addEventListener('change', (nextState) => {
      const active = nextState === 'active';
      appActiveRef.current = active;
      if (!active) {
        stopAutoPlay();
        cancelAnimation(panX);
        if (width > 0) panX.value = rawIndexRef.current * width;
      } else if (focusedRef.current) {
        startAutoPlay();
      }
    });
    return () => {
      stopAutoPlay();
      cancelAnimation(panX);
      if (typeof unsubFocus === 'function') unsubFocus();
      if (typeof unsubBlur === 'function') unsubBlur();
      appSub?.remove?.();
    };
  }, [navigation, hasLoop, slideCount, width, reducedMotion, panX, isDraggingSV]);

  const panGesture = useMemo(() => {
    const maxPan = Math.max(0, (loopSlides.length - 1) * width);
    return Gesture.Pan()
      .enabled(hasLoop && width > 0)
      .activeOffsetX([-8, 8])
      .failOffsetY([-8, 8])
      .minDistance(6)
      .onStart(() => {
        'worklet';
        isDraggingSV.value = true;
        cancelAnimation(panX);
        dragStartX.value = panX.value;
        scheduleOnRN(markUserSwipeStart);
      })
      .onUpdate((e) => {
        'worklet';
        const next = dragStartX.value - e.translationX;
        panX.value = next < 0 ? 0 : next > maxPan ? maxPan : next;
      })
      .onEnd((e) => {
        'worklet';
        const w = width || 1;
        const startIdx = Math.round(dragStartX.value / w);
        const moved = panX.value - dragStartX.value;
        let targetRaw = startIdx;
        if (Math.abs(moved) > w * 0.18 || Math.abs(e.velocityX) > 360) {
          targetRaw = moved > 0 || e.velocityX < -360 ? startIdx + 1 : startIdx - 1;
        }
        const maxIdx = slideCount + 1;
        if (targetRaw < 0) targetRaw = 0;
        if (targetRaw > maxIdx) targetRaw = maxIdx;

        const resolvedRaw = targetRaw <= 0 ? slideCount : targetRaw >= maxIdx ? 1 : targetRaw;
        if (targetRaw !== startIdx) {
          hapticWorklet.soft();
        }
        panX.value = withSpring(
          targetRaw * w,
          {
            damping: 28,
            stiffness: 240,
            mass: 0.88,
            overshootClamping: true,
            velocity: -e.velocityX,
          },
          (finished) => {
            'worklet';
            if (finished) {
              if (targetRaw <= 0) {
                panX.value = slideCount * w;
              } else if (targetRaw >= maxIdx) {
                panX.value = w;
              }
              scheduleOnRN(markUserSwipe, resolvedRaw);
            }
          }
        );
      })
      .onFinalize(() => {
        'worklet';
        isDraggingSV.value = false;
      });
  }, [hasLoop, loopSlides.length, width, slideCount, panX, dragStartX, isDraggingSV, markUserSwipeStart, markUserSwipe]);

  const trackStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -panX.value }],
  }));


  if (!slideCount) {
    return (
      <View style={[styles.skeleton, { width, height: heroH, backgroundColor: theme.bgCard, overflow: 'hidden', justifyContent: 'flex-end', padding: 16, gap: 10 }]}>
        <FluidSkeletonBox width={110} height={18} borderRadius={6} isDarkMode={isDarkMode} />
        <FluidSkeletonBox width="72%" height={26} borderRadius={8} isDarkMode={isDarkMode} />
        <FluidSkeletonBox width="84%" height={14} borderRadius={6} isDarkMode={isDarkMode} />
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
          <FluidSkeletonBox width={128} height={40} borderRadius={20} isDarkMode={isDarkMode} />
          <FluidSkeletonBox width={96} height={40} borderRadius={20} isDarkMode={isDarkMode} />
        </View>
      </View>
    );
  }

  return (
    <Animated.View style={[styles.container, { width, height: heroH, backgroundColor: theme.bgDeep, overflow: 'hidden' }, heroRevealStyle]}>
      <GestureDetector gesture={panGesture}>
        <Animated.View collapsable={false} style={[styles.track, { width: loopSlides.length * width, height: heroH }, trackStyle]}>
          {loopSlides.map((item, idx) => (
            <HeroSlide
              key={`hero_${item.id}_${idx}`}
              item={item}
              slideIndex={idx}
              shouldRenderMedia
              slideWidth={width}
              heroH={heroH}
              isDarkMode={isDarkMode}
              theme={theme}
              accentColor={accentColor}
              inList={isInWatchlist(item.id)}
              reminded={Boolean(remindersMap[String(item?.id || '')])}
              onPressItem={onPressItem}
              onPlayItem={onPlayItem}
              onToggleList={handleToggleList}
              onToggleReminder={handleToggleReminder}
            />
          ))}
        </Animated.View>
      </GestureDetector>

      {slideCount > 1 ? (
        <View style={styles.dotsOuterCenter} pointerEvents="none">
          <View
            style={[
              styles.dotsWrap,
              {
                backgroundColor: isDarkMode ? 'rgba(10, 11, 20, 0.52)' : 'rgba(255, 255, 255, 0.78)',
                borderColor: isDarkMode ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 23, 42, 0.10)',
              },
            ]}
          >
            {baseSlides.map((s, idx) => (
              <View key={`dot_${s.id}_${idx}`} style={styles.dotSlot}>
                <View
                  style={[
                    styles.dot,
                    { backgroundColor: isDarkMode ? 'rgba(255,255,255,0.42)' : 'rgba(17,18,24,0.26)' },
                  ]}
                />
              </View>
            ))}
            <HeroActivePill
              slideCount={slideCount}
              hasLoop={hasLoop}
              slideWidth={width}
              panX={panX}
              accentColor={accentColor}
            />
          </View>
        </View>
      ) : null}
    </Animated.View>
  );
}

function HeroCarouselNative({ items = [], onPressItem, onPlayItem }) {
  const navigation = useNavigation();
  const reducedMotion = useReducedMotion();
  const { width, height } = useWindowDimensions();
  const { accentColor, isDarkMode } = useThemeApp();
  const { isInWatchlist, remindersMap, handleToggleList, handleToggleReminder } = useHeroSlideActions();
  const theme = isDarkMode ? COLORS : LIGHT_COLORS;

  const heroH = Math.min(Math.max(Math.round(height * 0.48), 320), 460);

  const baseSlides = useMemo(() => items.slice(0, 6), [items]);
  const slideCount = baseSlides.length;
  const hasLoop = slideCount > 1;
  const feedSignature = useMemo(
    () => baseSlides.map((s) => s?.id ?? '').join('|'),
    [baseSlides]
  );

  const resetToken = useMemo(() => {
    let h = 1;
    for (let i = 0; i < feedSignature.length; i += 1) {
      h = ((h * 31 + feedSignature.charCodeAt(i)) | 0) & 0x7fffffff;
    }
    return h || 1;
  }, [feedSignature]);

  const [isFocused, setIsFocused] = useState(() => (navigation?.isFocused ? navigation.isFocused() : true));
  const [isAppActive, setIsAppActive] = useState(() => AppState.currentState === 'active');
  useEffect(() => {
    let focusTimer = null;
    let unsubTransitionEnd = null;
    const parentNav = navigation?.getParent?.();
    const clearFocusWait = () => {
      if (focusTimer) {
        clearTimeout(focusTimer);
        focusTimer = null;
      }
      if (typeof unsubTransitionEnd === 'function') {
        unsubTransitionEnd();
        unsubTransitionEnd = null;
      }
    };
    const unsubFocus = navigation?.addListener?.('focus', () => {
      clearFocusWait();
      // Defer React re-render + autoplay wake until any stack close transition settles
      if (typeof parentNav?.addListener === 'function') {
        unsubTransitionEnd = parentNav.addListener('transitionEnd', () => {
          clearFocusWait();
          setIsFocused(true);
        });
      }
      focusTimer = setTimeout(() => {
        clearFocusWait();
        setIsFocused(true);
      }, 480);
    });
    const unsubBlur = navigation?.addListener?.('blur', () => {
      clearFocusWait();
      setIsFocused(false);
    });
    const appSub = AppState.addEventListener('change', (nextState) => {
      setIsAppActive(nextState === 'active');
    });
    return () => {
      clearFocusWait();
      if (typeof unsubFocus === 'function') unsubFocus();
      if (typeof unsubBlur === 'function') unsubBlur();
      appSub?.remove?.();
    };
  }, [navigation]);

  const wasSkeletonRef = useRef(slideCount === 0);
  const heroLoadedRevealSV = useSharedValue(1);

  useEffect(() => {
    if (slideCount === 0) {
      wasSkeletonRef.current = true;
      return;
    }
    if (wasSkeletonRef.current) {
      wasSkeletonRef.current = false;
      if (reducedMotion) {
        heroLoadedRevealSV.value = 1;
        return;
      }
      cancelAnimation(heroLoadedRevealSV);
      heroLoadedRevealSV.value = 0.01;
      heroLoadedRevealSV.value = withTiming(1, {
        duration: 210,
        easing: HERO_AUTO_EASE,
      });
      return undefined;
    }
  }, [slideCount, reducedMotion, heroLoadedRevealSV]);

  useEffect(() => {
    return () => {
      cancelAnimation(heroLoadedRevealSV);
    };
  }, [heroLoadedRevealSV]);

  const heroRevealStyle = useAnimatedStyle(() => ({
    opacity: heroLoadedRevealSV.value,
  }));


  if (!slideCount) {
    return (
      <View style={[styles.skeleton, { width, height: heroH, backgroundColor: theme.bgCard, overflow: 'hidden', justifyContent: 'flex-end', padding: 16, gap: 10 }]}>
        <FluidSkeletonBox width={110} height={18} borderRadius={6} isDarkMode={isDarkMode} />
        <FluidSkeletonBox width="72%" height={26} borderRadius={8} isDarkMode={isDarkMode} />
        <FluidSkeletonBox width="84%" height={14} borderRadius={6} isDarkMode={isDarkMode} />
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
          <FluidSkeletonBox width={128} height={40} borderRadius={20} isDarkMode={isDarkMode} />
          <FluidSkeletonBox width={96} height={40} borderRadius={20} isDarkMode={isDarkMode} />
        </View>
      </View>
    );
  }

  return (
    <Animated.View style={[styles.container, { width, height: heroH, backgroundColor: theme.bgDeep, overflow: 'hidden' }, heroRevealStyle]}>
      <AniPlayHeroPagerView
        collapsable={false}
        autoPlay={Boolean(hasLoop && !reducedMotion && isFocused && isAppActive)}
        intervalMs={6500}
        transitionDurationMs={440}
        reducedMotion={Boolean(reducedMotion)}
        resetToken={resetToken}
        isDark={isDarkMode}
        accentColorHex={accentColor}
        showDots={slideCount > 1}
        style={{ width, height: heroH }}
      >
        {baseSlides.map((item, idx) => (
          <HeroSlide
            key={`hero_${item.id}_${idx}`}
            item={item}
            slideIndex={idx}
            isPrimarySlide={idx === 0}
            shouldRenderMedia
            slideWidth={width}
            heroH={heroH}
            slideStyle={StyleSheet.absoluteFill}
            isDarkMode={isDarkMode}
            theme={theme}
            accentColor={accentColor}
            inList={isInWatchlist(item.id)}
            reminded={Boolean(remindersMap[String(item?.id || '')])}
            onPressItem={onPressItem}
            onPlayItem={onPlayItem}
            onToggleList={handleToggleList}
            onToggleReminder={handleToggleReminder}
          />
        ))}
      </AniPlayHeroPagerView>
    </Animated.View>
  );
}

function HeroCarousel(props) {
  if (AniPlayHeroPagerView) {
    return <HeroCarouselNative {...props} />;
  }
  return <HeroCarouselFallback {...props} />;
}

export default memo(HeroCarousel);

const styles = StyleSheet.create({
  container: { position: 'relative', marginBottom: 10 },
  track: { flexDirection: 'row' },
  skeleton: { marginBottom: 10 },
  overlayContent: {
    position: 'absolute',
    bottom: 34,
    gap: 8,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  upcomingTag: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
    backgroundColor: 'rgba(139, 92, 246, 0.24)',
    borderColor: 'rgba(167, 139, 250, 0.55)',
  },
  upcomingTagText: {
    ...TYPE.overline,
    fontSize: 10,
    lineHeight: 14,
    letterSpacing: 0.7,
    color: '#EDE9FE',
  },
  scoreTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  scoreTagText: {
    ...TYPE.numericBold,
    fontSize: 11,
    lineHeight: 14,
  },
  metaGenres: {
    ...TYPE.overline,
    fontSize: 10.5,
    letterSpacing: 0.7,
    flexShrink: 1,
  },
  title: {
    ...TYPE.heroDisplay,
    maxWidth: '90%',
  },
  desc: {
    ...TYPE.bodyCompact,
    lineHeight: 18,
    maxWidth: '88%',
    marginBottom: 2,
  },
  btnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10,
    marginTop: 4,
  },
  dotsOuterCenter: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 8,
    alignItems: 'center',
  },
  dotsWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 9,
    paddingVertical: 4.5,
    borderRadius: 999,
    borderWidth: 1,
  },
  dotSlot: {
    width: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: {
    width: 5,
    height: 4.5,
    borderRadius: 2.25,
  },
  dotActivePill: {
    position: 'absolute',
    left: 9,
    width: 11,
    height: 4.5,
    borderRadius: 2.25,
  },
});
