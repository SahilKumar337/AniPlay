import { useMemo } from 'react';
import { useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export function useResponsiveLayout() {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const insetTop = insets.top || 0;
  const insetBottom = insets.bottom || 0;
  const insetLeft = insets.left || 0;
  const insetRight = insets.right || 0;

  return useMemo(() => {
    const isNarrow = width < 360;
    const isCompact = width < 380;
    const isTablet = width >= 600;
    const isDesktop = width >= 960;
    const isLandscape = width > height;

    const padH = isDesktop ? 24 : isNarrow ? 12 : 16;
    const gridCols = width >= 1200 ? 6 : width >= 900 ? 5 : width >= 640 ? 5 : width >= 480 ? 4 : 3;
    const epGridCols = width >= 1100 ? 12 : width >= 640 ? 8 : width >= 480 ? 6 : isNarrow ? 4 : 5;

    const posterGridGap = isNarrow ? 8 : 10;
    const posterCardW = Math.floor((width - padH * 2 - posterGridGap * (gridCols - 1)) / gridCols);
    const posterCardH = Math.round(posterCardW * 1.46);

    // Guaranteed bottom clearance for both gesture-nav and 3-button Android nav bars
    const safeBottom = Math.max(insetBottom, 14);
    const stackBottomPad = Math.max(insetBottom, 46) + 24;
    const tabBottomPad = safeBottom + 106;

    const fontScale = Math.min(Math.max(width / 390, 0.9), 1.12);
    const fs = (px) => Math.round(px * fontScale);

    return {
      width,
      height,
      insets: {
        top: insetTop,
        bottom: insetBottom,
        left: insetLeft,
        right: insetRight,
      },
      isNarrow,
      isCompact,
      isTablet,
      isLandscape,
      padH,
      gridCols,
      epGridCols,
      posterGridGap,
      posterCardW,
      posterCardH,
      safeBottom,
      stackBottomPad,
      tabBottomPad,
      fs,
    };
  }, [width, height, insetTop, insetBottom, insetLeft, insetRight]);
}
