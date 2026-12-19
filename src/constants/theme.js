export const ACCENT_PRESETS = [
  { id: 'indigo', label: 'Indigo', color: '#6C63FF', dim: 'rgba(108, 99, 255, 0.14)', glow: 'rgba(108, 99, 255, 0.35)' },
  { id: 'violet', label: 'Violet', color: '#8B5CF6', dim: 'rgba(139, 92, 246, 0.14)', glow: 'rgba(139, 92, 246, 0.35)' },
  { id: 'crimson', label: 'Crimson', color: '#E50914', dim: 'rgba(229, 9, 20, 0.14)', glow: 'rgba(229, 9, 20, 0.35)' },
  { id: 'cyan', label: 'Cyan', color: '#06B6D4', dim: 'rgba(6, 182, 212, 0.14)', glow: 'rgba(6, 182, 212, 0.35)' },
  { id: 'emerald', label: 'Emerald', color: '#10B981', dim: 'rgba(16, 185, 129, 0.14)', glow: 'rgba(16, 185, 129, 0.35)' },
  { id: 'amber', label: 'Amber', color: '#F59E0B', dim: 'rgba(245, 158, 11, 0.14)', glow: 'rgba(245, 158, 11, 0.35)' },
  { id: 'rose', label: 'Rose', color: '#F43F5E', dim: 'rgba(244, 63, 94, 0.14)', glow: 'rgba(244, 63, 94, 0.35)' },
  { id: 'sakura', label: 'Sakura', color: '#EC4899', dim: 'rgba(236, 72, 153, 0.14)', glow: 'rgba(236, 72, 153, 0.35)' },
];

export const COLORS = {
  bgDeep: '#04040a',
  bgSurface: '#0d0d14',
  bgCard: '#12121c',
  bgElevated: '#1a1a28',
  surfaceElevated: '#1e1e2e',
  surfaceSubtle: 'rgba(255, 255, 255, 0.055)',
  bgGlass: 'rgba(14, 14, 24, 0.88)',

  headerGradTop: 'rgba(4, 4, 10, 0.97)',
  headerGradMid: 'rgba(4, 4, 10, 0.88)',
  headerBorder: 'rgba(255, 255, 255, 0.08)',
  circleBtnBg: 'rgba(22, 22, 34, 0.92)',
  circleBtnBorder: 'rgba(255, 255, 255, 0.14)',

  tabCapsuleBg: 'rgba(14, 14, 22, 0.94)',
  tabCapsuleBorder: 'rgba(255, 255, 255, 0.14)',

  scrimDark: 'rgba(4, 4, 10, 0.88)',
  imagePlaceholder: '#141422',
  progressTrack: 'rgba(255, 255, 255, 0.14)',
  overlayPillBg: 'rgba(10, 10, 18, 0.82)',
  overlayPillBorder: 'rgba(255, 255, 255, 0.16)',

  switchTrackOff: '#2e2e3d',
  switchThumbOff: '#d4d4d8',
  divider: 'rgba(255, 255, 255, 0.08)',

  accent: '#6C63FF',
  accent2: '#FF25C5',
  accentDim: 'rgba(108, 99, 255, 0.14)',
  accentGlow: 'rgba(108, 99, 255, 0.35)',
  onAccent: '#FFFFFF',
  onImage: '#FFFFFF',

  star: '#F59E0B',
  gold: '#f5b50a',
  goldDim: 'rgba(245, 181, 10, 0.15)',
  success: '#22c55e',
  successDim: 'rgba(34, 197, 94, 0.15)',
  danger: '#ef4444',
  dangerDim: 'rgba(239, 68, 68, 0.15)',

  textPrimary: '#f2f2f8',
  textSecondary: 'rgba(242, 242, 248, 0.78)',
  textMuted: 'rgba(242, 242, 248, 0.62)',
  textTertiary: 'rgba(242, 242, 248, 0.48)',

  border: 'rgba(255, 255, 255, 0.08)',
  borderActive: 'rgba(255, 255, 255, 0.18)',
};

export const LIGHT_COLORS = {
  ...COLORS,
  bgDeep: '#F3F4F8',
  bgSurface: '#FFFFFF',
  bgCard: '#FFFFFF',
  bgElevated: '#EAEBF2',
  surfaceElevated: '#E2E5F0',
  surfaceSubtle: 'rgba(15, 23, 42, 0.05)',
  bgGlass: 'rgba(255, 255, 255, 0.90)',

  headerGradTop: 'rgba(243, 244, 248, 0.98)',
  headerGradMid: 'rgba(243, 244, 248, 0.90)',
  headerBorder: 'rgba(15, 23, 42, 0.08)',
  circleBtnBg: 'rgba(255, 255, 255, 0.96)',
  circleBtnBorder: 'rgba(15, 23, 42, 0.10)',

  tabCapsuleBg: 'rgba(255, 255, 255, 0.96)',
  tabCapsuleBorder: 'rgba(15, 23, 42, 0.09)',

  imagePlaceholder: '#E4E7F0',
  progressTrack: 'rgba(15, 23, 42, 0.12)',
  overlayPillBg: 'rgba(255, 255, 255, 0.92)',
  overlayPillBorder: 'rgba(15, 23, 42, 0.12)',

  switchTrackOff: '#CBD5E1',
  switchThumbOff: '#FFFFFF',
  divider: 'rgba(15, 23, 42, 0.08)',

  star: '#D97706',
  textPrimary: '#111218',
  textSecondary: 'rgba(17, 18, 24, 0.72)',
  textMuted: 'rgba(17, 18, 24, 0.56)',
  textTertiary: 'rgba(17, 18, 24, 0.44)',
  border: 'rgba(17, 18, 24, 0.08)',
  borderActive: 'rgba(17, 18, 24, 0.18)',
};

const THEME_PALETTE_CACHE = new Map();

export function getThemePalette(isDarkMode = true, accentColor = '#6C63FF') {
  const accent = accentColor || '#6C63FF';
  const cacheKey = `${isDarkMode ? 1 : 0}:${accent}`;
  const cached = THEME_PALETTE_CACHE.get(cacheKey);
  if (cached) return cached;

  const base = isDarkMode ? COLORS : LIGHT_COLORS;
  const accentLight = shiftHexColor(accent, 0.18);
  const accentDeep = shiftHexColor(accent, -0.18);
  const onAccent = getLuminance(accent) > 0.62 ? '#0B0D14' : '#FFFFFF';
  const palette = Object.freeze({
    ...base,
    isDark: isDarkMode,
    accent,
    accentLight,
    accentDeep,
    onAccent,
    accentDim: hexToRgba(accent, isDarkMode ? 0.14 : 0.11),
    accentGlow: hexToRgba(accent, isDarkMode ? 0.36 : 0.22),
    // Tactile glass & skeuomorphic surface tokens (1px reflective borders + molded depth)
    rimTop: isDarkMode ? 'rgba(255, 255, 255, 0.24)' : 'rgba(255, 255, 255, 0.96)',
    rimMid: isDarkMode ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.11)',
    rimBottom: isDarkMode ? 'rgba(255, 255, 255, 0.04)' : 'rgba(15, 23, 42, 0.06)',
    rimAccentTop: hexToRgba(accentLight, isDarkMode ? 0.62 : 0.45),
    rimAccentBottom: hexToRgba(accentDeep, isDarkMode ? 0.22 : 0.18),
    specularLine: isDarkMode ? 'rgba(255, 255, 255, 0.26)' : 'rgba(255, 255, 255, 0.92)',
    glassTop: isDarkMode ? 'rgba(26, 27, 42, 0.94)' : 'rgba(255, 255, 255, 0.98)',
    glassBottom: isDarkMode ? 'rgba(13, 14, 24, 0.97)' : 'rgba(239, 242, 249, 0.96)',
    wellBg: isDarkMode ? 'rgba(7, 8, 15, 0.86)' : 'rgba(226, 232, 240, 0.72)',
    wellBorder: isDarkMode ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.08)',
    pillTop: isDarkMode ? 'rgba(30, 31, 48, 0.92)' : 'rgba(255, 255, 255, 0.98)',
    pillBottom: isDarkMode ? 'rgba(19, 20, 33, 0.95)' : 'rgba(241, 245, 249, 0.96)',
    tabCapsuleTop: isDarkMode ? 'rgba(20, 21, 34, 0.96)' : 'rgba(255, 255, 255, 0.97)',
    tabCapsuleBottom: isDarkMode ? 'rgba(10, 11, 20, 0.98)' : 'rgba(242, 244, 250, 0.96)',
  });
  if (THEME_PALETTE_CACHE.size >= 16) {
    const oldest = THEME_PALETTE_CACHE.keys().next().value;
    if (oldest !== undefined) THEME_PALETTE_CACHE.delete(oldest);
  }
  THEME_PALETTE_CACHE.set(cacheKey, palette);
  return palette;
}

export const RADIUS = {
  xs: 8,
  sm: 12,
  md: 16,
  lg: 22,
  xl: 28,
  pill: 999,
};

export const SPACING = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 20,
  xl: 28,
  navHeight: 64,
};

export const FONTS = {
  displaySemi: 'Outfit_600SemiBold',
  displayBold: 'Outfit_700Bold',
  displayExtraBold: 'Outfit_800ExtraBold',
  sansRegular: 'PlusJakartaSans_400Regular',
  sansMedium: 'PlusJakartaSans_500Medium',
  sansSemi: 'PlusJakartaSans_600SemiBold',
  sansBold: 'PlusJakartaSans_700Bold',
};

/**
 * Semantic typography scale built around Outfit (display/headings) + Plus Jakarta Sans (UI/body).
 * Weights are encoded directly in each fontFamily face so Android Typeface lookup never triggers
 * synthetic bolding or system font fallback.
 */
export const TYPE = {
  brandWordmark: {
    fontFamily: FONTS.displayExtraBold,
    fontSize: 19.5,
    lineHeight: 24,
    letterSpacing: -0.35,
  },
  heroDisplay: {
    fontFamily: FONTS.displayExtraBold,
    fontSize: 23,
    lineHeight: 28,
    letterSpacing: -0.45,
  },
  screenTitle: {
    fontFamily: FONTS.displayBold,
    fontSize: 21,
    lineHeight: 26,
    letterSpacing: -0.35,
  },
  screenTitleCompact: {
    fontFamily: FONTS.displayBold,
    fontSize: 19,
    lineHeight: 24,
    letterSpacing: -0.3,
  },
  modalTitle: {
    fontFamily: FONTS.displayBold,
    fontSize: 17,
    lineHeight: 22,
    letterSpacing: -0.25,
  },
  sectionTitle: {
    fontFamily: FONTS.displayBold,
    fontSize: 16.5,
    lineHeight: 22,
    letterSpacing: -0.2,
  },
  cardTitle: {
    fontFamily: FONTS.sansSemi,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.05,
  },
  rowTitle: {
    fontFamily: FONTS.sansBold,
    fontSize: 14,
    lineHeight: 19,
    letterSpacing: -0.05,
  },
  body: {
    fontFamily: FONTS.sansRegular,
    fontSize: 13.5,
    lineHeight: 21,
    letterSpacing: 0.1,
  },
  bodyCompact: {
    fontFamily: FONTS.sansRegular,
    fontSize: 12.5,
    lineHeight: 18.5,
    letterSpacing: 0.1,
  },
  button: {
    fontFamily: FONTS.sansBold,
    fontSize: 14,
    lineHeight: 18,
    letterSpacing: 0.15,
  },
  buttonCompact: {
    fontFamily: FONTS.sansBold,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.15,
  },
  label: {
    fontFamily: FONTS.sansSemi,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.1,
  },
  meta: {
    fontFamily: FONTS.sansMedium,
    fontSize: 11.5,
    lineHeight: 16,
    letterSpacing: 0.15,
  },
  overline: {
    fontFamily: FONTS.sansBold,
    fontSize: 10.5,
    lineHeight: 14,
    letterSpacing: 1.0,
  },
  badge: {
    fontFamily: FONTS.sansBold,
    fontSize: 9.5,
    lineHeight: 12,
    letterSpacing: 0.5,
  },
  numeric: {
    fontFamily: FONTS.sansSemi,
    fontVariant: ['tabular-nums'],
  },
  numericBold: {
    fontFamily: FONTS.displayBold,
    fontVariant: ['tabular-nums'],
  },
  rankNumber: {
    fontFamily: FONTS.displayExtraBold,
    fontSize: 48,
    lineHeight: 52,
    letterSpacing: -1.5,
    fontVariant: ['tabular-nums'],
  },
};

export function parseHexRgb(hex) {
  try {
    const clean = (hex || '#6C63FF').replace('#', '');
    const full = clean.length === 3
      ? clean.split('').map(c => c + c).join('')
      : clean.slice(0, 6);
    const num = parseInt(full, 16);
    if (Number.isNaN(num)) return { r: 108, g: 99, b: 255 };
    return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
  } catch {
    return { r: 108, g: 99, b: 255 };
  }
}

export function hexToRgba(hex, alpha = 1) {
  const { r, g, b } = parseHexRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function shiftHexColor(hex, amount = 0) {
  const { r, g, b } = parseHexRgb(hex);
  const mix = (ch) => {
    const v = amount >= 0
      ? Math.round(ch + (255 - ch) * amount)
      : Math.round(ch * (1 + amount));
    return Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0');
  };
  return `#${mix(r)}${mix(g)}${mix(b)}`;
}

export function getLuminance(hex) {
  const { r, g, b } = parseHexRgb(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}
