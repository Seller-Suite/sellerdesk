import { readFileSync } from 'fs';
import { join } from 'path';

import { breakpoints } from '../src/breakpoints';
import { desktopDensity } from '../src/desktopDensity';
import { darkColors, lightColors, type ThemeColors } from '../src/colors';
import { radius } from '../src/radius';
import { shadows } from '../src/shadows';
import { space } from '../src/spacing';
import { fontFamilies, typography, type TypographyVariant } from '../src/typography';

const themeCss = readFileSync(join(__dirname, '..', 'theme.css'), 'utf8');
const themeWebCss = readFileSync(join(__dirname, '..', 'theme.web.css'), 'utf8');

// CSS variable that carries each TypeScript colour key (the kebab-case form of the key, as named in Figma).
const CSS_VARIABLE_BY_COLOR_KEY: Record<keyof ThemeColors, string> = {
  background: 'background',
  canvas: 'canvas',
  card: 'card',
  muted: 'muted',
  accent: 'accent',
  foreground: 'foreground',
  mutedForeground: 'muted-foreground',
  border: 'border',
  input: 'input',
  primary: 'primary',
  primaryEdge: 'primary-edge',
  primaryForeground: 'primary-foreground',
  success: 'success',
  successSubtle: 'success-subtle',
  warning: 'warning',
  warningSubtle: 'warning-subtle',
  destructive: 'destructive',
  destructiveSubtle: 'destructive-subtle',
  info: 'info',
  infoSubtle: 'info-subtle',
  ring: 'ring',
  overlay: 'overlay',
  channelInstagram: 'channel-instagram',
  channelMessenger: 'channel-messenger',
  channelWhatsapp: 'channel-whatsapp',
  secondary: 'secondary',
  secondaryForeground: 'secondary-foreground',
  white: 'white',
  textWhite: 'text-white',
};

// Text size token name in CSS for each typography variant.
const CSS_TEXT_NAME_BY_VARIANT: Record<TypographyVariant, string> = {
  display: 'display',
  heading: 'heading',
  title: 'title',
  body: 'body',
  bodyCompact: 'body-compact',
  label: 'label',
  labelLarge: 'label-large',
  caption: 'caption',
};

// Returns the body of the first block in the CSS source matching the pattern, or fails the test if it is missing.
function readBlock(pattern: RegExp, source: string = themeCss): string {
  const match = pattern.exec(source);
  if (!match?.[1]) throw new Error(`CSS source is missing block ${pattern.source}`);
  return match[1];
}

// Parses "--name: value;" declarations from a CSS block body into a map keyed by name.
function readDeclarations(block: string): Record<string, string> {
  const declarations: Record<string, string> = {};
  for (const match of block.matchAll(/--([\w-]+):\s*([^;]+);/g)) {
    const [, name, value] = match;
    if (name && value) declarations[name] = value.trim();
  }
  return declarations;
}

// Normalises hex and CSS values for comparison (case-insensitive, trimmed).
function normaliseValue(value: string): string {
  return value.trim().toLowerCase();
}

const lightRoot = readDeclarations(readBlock(/:root\s*\{([^}]*)\}/));
const darkRoot = readDeclarations(
  readBlock(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([^}]*)\}\s*\}/)
);
const webLightRoot = readDeclarations(
  readBlock(/:root\[data-theme='light'\]\s*\{([^}]*)\}/, themeWebCss)
);
const webDarkRoot = readDeclarations(
  readBlock(/:root\[data-theme='dark'\]\s*\{([^}]*)\}/, themeWebCss)
);
const themeTokens = readDeclarations(readBlock(/@theme\s*\{([^}]*)\}/));
const inlineTokens = readDeclarations(readBlock(/@theme inline\s*\{([^}]*)\}/));

describe('theme.css parity with TypeScript tokens', () => {
  it.each(Object.keys(CSS_VARIABLE_BY_COLOR_KEY) as (keyof ThemeColors)[])(
    'matches the light value for %s',
    (colorKey) => {
      const cssName = CSS_VARIABLE_BY_COLOR_KEY[colorKey];

      expect(normaliseValue(lightRoot[cssName] ?? '')).toBe(normaliseValue(lightColors[colorKey]));
    }
  );

  it.each(Object.keys(CSS_VARIABLE_BY_COLOR_KEY) as (keyof ThemeColors)[])(
    'matches the dark value for %s',
    (colorKey) => {
      const cssName = CSS_VARIABLE_BY_COLOR_KEY[colorKey];

      expect(normaliseValue(darkRoot[cssName] ?? '')).toBe(normaliseValue(darkColors[colorKey]));
    }
  );

  it.each(Object.keys(CSS_VARIABLE_BY_COLOR_KEY) as (keyof ThemeColors)[])(
    'keeps the web forced-light override in sync for %s',
    (colorKey) => {
      const cssName = CSS_VARIABLE_BY_COLOR_KEY[colorKey];

      expect(normaliseValue(webLightRoot[cssName] ?? '')).toBe(
        normaliseValue(lightColors[colorKey])
      );
    }
  );

  it.each(Object.keys(CSS_VARIABLE_BY_COLOR_KEY) as (keyof ThemeColors)[])(
    'keeps the web forced-dark override in sync for %s',
    (colorKey) => {
      const cssName = CSS_VARIABLE_BY_COLOR_KEY[colorKey];

      expect(normaliseValue(webDarkRoot[cssName] ?? '')).toBe(normaliseValue(darkColors[colorKey]));
    }
  );

  it('maps every semantic colour variable to a utility in @theme inline', () => {
    for (const cssName of Object.values(CSS_VARIABLE_BY_COLOR_KEY)) {
      const utilityName = `color-${cssName}`;

      expect(inlineTokens[utilityName]).toBe(`var(--${cssName})`);
    }
  });

  it('keeps every pre-migration colour value under its new name', () => {
    // Previous token on the left of each comment; only the names changed in the Figma token migration.
    const lightBefore = {
      card: '#FCFCFF', // was surface
      muted: '#F0EFF6', // was surfaceMuted
      accent: '#EDE6FF', // was surfaceSelected
      foreground: '#15132B', // was text
      mutedForeground: '#55536A', // was mutedText
      input: '#E4E0F0', // was controlBorder
      primaryForeground: '#FFFFFF', // was onPrimary
      destructive: '#C52A32', // was danger
      destructiveSubtle: '#F0EFF6', // was dangerSubtle
      ring: '#818CF8', // was focus
    };
    const darkBefore = {
      card: '#191424',
      muted: '#211A31',
      accent: '#2B2045',
      foreground: '#F6F3FB',
      mutedForeground: '#C0BACB',
      input: '#81788F',
      primaryForeground: '#100820',
      destructive: '#FFADB7',
      destructiveSubtle: '#391D27',
      ring: '#BEA8FF',
    };

    expect(lightColors).toMatchObject(lightBefore);
    expect(darkColors).toMatchObject(darkBefore);
  });

  it.each([
    ['light', lightColors],
    ['dark', darkColors],
  ] as const)('keeps the %s aliases equal to the roles they repeat', (_mode, colors) => {
    expect(colors.secondary).toBe(colors.muted);
    expect(colors.secondaryForeground).toBe(colors.foreground);
    expect(colors.textWhite).toBe(colors.white);
    expect(colors.white).toBe('#FFFFFF');
  });

  it('matches the radius tokens', () => {
    expect(themeTokens['radius-sm']).toBe(`${radius.sm}px`);
    expect(themeTokens['radius-md']).toBe(`${radius.md}px`);
    expect(themeTokens['radius-lg']).toBe(`${radius.lg}px`);
    expect(themeTokens['radius-full']).toBe(`${radius.full}px`);
  });

  it.each(Object.keys(CSS_TEXT_NAME_BY_VARIANT) as TypographyVariant[])(
    'matches the text size and line height for %s',
    (variant) => {
      const name = CSS_TEXT_NAME_BY_VARIANT[variant];
      const { fontSize, lineHeight } = typography[variant];

      expect(themeTokens[`text-${name}`]).toBe(`${fontSize}px`);
      expect(themeTokens[`text-${name}--line-height`]).toBe(`${lineHeight}px`);
    }
  );

  it('matches the Inter font family utilities', () => {
    expect(themeTokens['font-inter']).toBe(fontFamilies.regular);
    expect(themeTokens['font-inter-semibold']).toBe(fontFamilies.semibold);
    expect(themeTokens['font-inter-bold']).toBe(fontFamilies.bold);
  });

  // Responsive breakpoints; xs (0) is the implicit mobile base and has no CSS variable.
  it.each(['sm', 'md', 'lg', 'xl'] as const)('matches the %s breakpoint', (name) => {
    expect(themeTokens[`breakpoint-${name}`]).toBe(`${breakpoints[name]}px`);
  });

  it('matches the shadow tokens', () => {
    expect(themeTokens['shadow-sm']).toBe(shadows.sm);
    expect(themeTokens['shadow-md']).toBe(shadows.md);
  });

  it('uses the px spacing base that matches the TypeScript xs step', () => {
    expect(themeTokens['spacing']).toBe(`${space.xs}px`);
  });
});

it('limits compact typography to desktop web and matches the Figma type scale', () => {
  const desktop = themeWebCss.split(`@media (min-width: ${breakpoints.lg}px)`)[1];
  const { type, leading } = desktopDensity;
  expect(desktop).toContain(`--text-display: ${type.page}px;`);
  expect(desktop).toContain(`--text-display--line-height: ${leading.page}px;`);
  expect(desktop).toContain(`--text-heading: ${type.section}px;`);
  expect(desktop).toContain(`--text-body: ${type.body}px;`);
  expect(desktop).toContain(`--text-body--line-height: ${leading.body}px;`);
  expect(desktop).toContain(`--text-body-compact: ${type.secondary}px;`);
});
