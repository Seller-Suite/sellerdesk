// Light palette; mirrors the :root block in packages/theme/theme.css (light values come from Figma).
export const lightColors = {
  background: '#F6F3FC',
  surface: '#FCFCFF',
  surfaceMuted: '#F0EFF6',
  surfaceSelected: '#EDE6FF',
  text: '#15132B',
  mutedText: '#55536A',
  border: '#E4E0F0',
  primary: '#5429EC',
  onPrimary: '#FFFFFF',
  success: '#16803A',
  warning: '#A15C00',
  danger: '#C52A32',
  dangerSubtle: '#F8EBEF',
  successSubtle: '#EAF2EF',
  focus: '#818CF8',
} as const;

export type ThemeColors = { [Key in keyof typeof lightColors]: string };

// Dark palette; mirrors the prefers-color-scheme block in packages/theme/theme.css.
// PROVISIONAL: surfaceSelected, dangerSubtle and successSubtle are not yet confirmed against a design.
export const darkColors = {
  background: '#0D1017',
  surface: '#171B24',
  surfaceMuted: '#222836',
  surfaceSelected: '#2B2650',
  text: '#F5F7FB',
  mutedText: '#AAB2C2',
  border: '#303849',
  primary: '#A5B4FC',
  onPrimary: '#171A21',
  success: '#57C878',
  warning: '#F5B84B',
  danger: '#FF7A81',
  dangerSubtle: '#3A1D22',
  successSubtle: '#16301F',
  focus: '#C7D2FE',
} as const satisfies ThemeColors;
