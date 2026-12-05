import { render, screen } from '@testing-library/react-native';
import { Platform, StyleSheet } from 'react-native';

import { typography, type TypographyVariant } from '@repo/theme';

import { Text } from '../../src/text/text';

describe('Text', () => {
  it('renders selectable, scalable content with a typography variant', async () => {
    await render(
      <Text selectable variant="heading">
        Shared UI
      </Text>
    );

    const text = screen.getByText('Shared UI');

    expect(text.props.allowFontScaling).toBe(true);
    expect(text.props.selectable).toBe(true);
    expect(text.props.className).toBe('font-inter-bold text-heading text-foreground');
  });

  it('applies the body variant and default colour when no variant is given', async () => {
    await render(<Text>Default body</Text>);

    expect(screen.getByText('Default body').props.className).toBe(
      'font-inter text-body text-foreground'
    );
  });

  it.each<[TypographyVariant, string]>([
    ['display', 'font-inter-bold text-display'],
    ['heading', 'font-inter-bold text-heading'],
    ['title', 'font-inter-semibold text-title'],
    ['body', 'font-inter text-body'],
    ['bodyCompact', 'font-inter text-body-compact'],
    ['label', 'font-inter-semibold text-label'],
    ['labelLarge', 'font-inter-semibold text-label-large'],
    ['caption', 'font-inter text-caption'],
  ])(
    'maps the %s variant to its family, size and line-height classes',
    async (variant, classes) => {
      await render(<Text variant={variant}>Variant sample</Text>);

      expect(screen.getByText('Variant sample').props.className).toContain(classes);
      expect(StyleSheet.flatten(screen.getByText('Variant sample').props.style)?.lineHeight).toBe(
        typography[variant].lineHeight
      );
    }
  );

  it('lets native callers override the token line height', async () => {
    await render(<Text style={{ lineHeight: 28 }}>Custom height</Text>);

    expect(StyleSheet.flatten(screen.getByText('Custom height').props.style)?.lineHeight).toBe(28);
  });

  it('leaves the web line height to CSS when the caller omits a style', async () => {
    const previousPlatform = Platform.OS;
    Platform.OS = 'web';

    try {
      await render(<Text variant="heading">Web heading</Text>);

      expect(screen.getByText('Web heading').props.style).toBeUndefined();
    } finally {
      Platform.OS = previousPlatform;
    }
  });

  it('drops the default colour when the caller supplies a text colour class', async () => {
    await render(<Text className="text-primary-foreground">Coloured</Text>);

    const className = screen.getByText('Coloured').props.className as string;

    expect(className).toContain('text-primary-foreground');
    expect(className).not.toContain('text-foreground');
  });

  it.each(['text-info', 'text-success', 'text-warning'])(
    'treats %s as a caller colour and drops the default colour',
    async (colourClass) => {
      await render(<Text className={colourClass}>Toned</Text>);

      const className = screen.getByText('Toned').props.className as string;

      expect(className).toContain(colourClass);
      expect(className).not.toContain('text-foreground');
    }
  );

  it('merges non-colour caller classes after the variant classes', async () => {
    await render(
      <Text className="underline" variant="caption">
        Merged
      </Text>
    );

    expect(screen.getByText('Merged').props.className).toBe(
      'font-inter text-caption text-foreground underline'
    );
  });

  it('allows the caller to disable font scaling', async () => {
    await render(<Text allowFontScaling={false}>Fixed size</Text>);

    expect(screen.getByText('Fixed size').props.allowFontScaling).toBe(false);
  });
});
