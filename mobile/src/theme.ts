import { DynamicColorIOS, Platform, PlatformColor, useColorScheme, type ColorValue } from 'react-native';
import palettes from '../theme-palette.json';

type PaletteToken = keyof typeof palettes.light;

const adaptiveColor = (token: PaletteToken): ColorValue => {
  const light = palettes.light[token];
  const dark = palettes.dark[token];
  if (Platform.OS === 'ios') return DynamicColorIOS({ light, dark });
  if (Platform.OS === 'android') return PlatformColor(`@color/stallo_${token}`);
  return light;
};

export const colors = {
  primary: adaptiveColor('primary'),
  primaryForeground: adaptiveColor('primary_foreground'),
  primaryBorder: adaptiveColor('primary_border'),
  primaryDark: adaptiveColor('primary_hover'),
  primarySoft: adaptiveColor('surface_subtle'),
  primaryTint: adaptiveColor('primary_tint'),
  background: adaptiveColor('background'),
  backgroundSecondary: adaptiveColor('background_secondary'),
  backgroundTertiary: adaptiveColor('background_tertiary'),
  card: adaptiveColor('surface'),
  surfaceElevated: adaptiveColor('surface_elevated'),
  text: adaptiveColor('text'),
  secondaryText: adaptiveColor('secondary_text'),
  muted: adaptiveColor('muted'),
  border: adaptiveColor('border'),
  success: adaptiveColor('success'),
  successSoft: adaptiveColor('success_soft'),
  danger: adaptiveColor('danger'),
  dangerSoft: adaptiveColor('danger_soft'),
  warning: adaptiveColor('warning'),
  warningSoft: adaptiveColor('warning_soft'),
  info: adaptiveColor('info'),
  infoSoft: adaptiveColor('info_soft'),
  accent: adaptiveColor('accent'),
  accentSoft: adaptiveColor('accent_soft'),
  shimmerHighlight: adaptiveColor('shimmer_highlight'),
  brandSurface: adaptiveColor('brand_surface'),
  heroDivider: adaptiveColor('hero_divider'),
  brandSurfaceSecondary: adaptiveColor('brand_surface_secondary'),
  brandText: adaptiveColor('brand_text'),
  brandCardSurface: adaptiveColor('brand_card_surface'),
  brandCardBorder: adaptiveColor('brand_card_border'),
  brandCardText: adaptiveColor('brand_card_text'),
  brandCardSecondary: adaptiveColor('brand_card_secondary'),
  brandCardDivider: adaptiveColor('brand_card_divider'),
  brandCardIconSurface: adaptiveColor('brand_card_icon_surface'),
  brandCardIconForeground: adaptiveColor('brand_card_icon_foreground'),
  homeListDivider: adaptiveColor('home_list_divider'),
  onPrimary: adaptiveColor('on_primary'),
  statusForeground: adaptiveColor('status_foreground'),
  veil: adaptiveColor('veil'),
} satisfies Record<string, ColorValue>;

export function useIconTileColors() {
  const isDark = useColorScheme() === 'dark';
  return {
    background: (darkBackground: ColorValue) => isDark ? darkBackground : colors.brandSurfaceSecondary,
    foreground: (darkForeground: ColorValue) => isDark ? darkForeground : colors.primary,
  };
}

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
};

export const radii = {
  sm: 10,
  md: 14,
  lg: 18,
  xl: 24,
  pill: 999,
};

export const fontWeights = {
  regular: '400' as const,
  medium: '500' as const,
  semibold: '600' as const,
  bold: '700' as const,
};
