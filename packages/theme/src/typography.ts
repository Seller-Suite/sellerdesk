// Inter font family names as registered by expo-font; native needs one family name per weight.
// Mirrors the --font-inter* variables in packages/theme/theme.css.
export const fontFamilies = {
  regular: 'Inter_400Regular',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
} as const;

// Text size tokens (px); mirrors the --text-* variables in packages/theme/theme.css.
export const typography = {
  display: {
    fontFamily: fontFamilies.bold,
    fontSize: 30,
    lineHeight: 38,
  },
  heading: {
    fontFamily: fontFamilies.bold,
    fontSize: 24,
    lineHeight: 31,
  },
  title: {
    fontFamily: fontFamilies.semibold,
    fontSize: 18,
    lineHeight: 24,
  },
  body: {
    fontFamily: fontFamilies.regular,
    fontSize: 16,
    lineHeight: 23,
  },
  bodyCompact: {
    fontFamily: fontFamilies.regular,
    fontSize: 14,
    lineHeight: 20,
  },
  label: {
    fontFamily: fontFamilies.semibold,
    fontSize: 14,
    lineHeight: 19,
  },
  labelLarge: {
    fontFamily: fontFamilies.semibold,
    fontSize: 16,
    lineHeight: 19,
  },
  caption: {
    fontFamily: fontFamilies.regular,
    fontSize: 12,
    lineHeight: 16,
  },
} as const;

export type TypographyVariant = keyof typeof typography;
