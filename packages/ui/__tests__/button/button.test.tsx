import { fireEvent, render, screen } from '@testing-library/react-native';

import { desktopDensity, lightColors, spacing } from '@repo/theme';

import { Button } from '../../src/button/button';
import { BUTTON_SIZE_CLASSES } from '../../src/button/constants';
import type { ButtonSize, ButtonVariant } from '../../src/button/types';

// Minimum touch target edge in points for interactive controls.
const MIN_TOUCH_TARGET_PX = 44;

// Walks the rendered JSON tree and returns the colour prop of the first ActivityIndicator, or undefined.
function findSpinnerColor(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(findSpinnerColor).find((color) => color !== undefined);
  if (typeof node !== 'object' || node === null) return undefined;
  if ('type' in node && node.type === 'ActivityIndicator' && 'props' in node) {
    const props = node.props;
    if (typeof props === 'object' && props !== null && 'color' in props) return props.color;
  }
  return 'children' in node ? findSpinnerColor(node.children) : undefined;
}

describe('Button', () => {
  it('announces and blocks interaction while loading', async () => {
    const onPress = jest.fn();

    await render(<Button label="Save changes" loading onPress={onPress} />);

    const button = screen.getByRole('button', { name: 'Save changes' });
    await fireEvent.press(button);

    expect(button.props.accessibilityState).toEqual({ busy: true, disabled: true });
    expect(onPress).not.toHaveBeenCalled();
  });

  it('shows a spinner while loading and none when idle', async () => {
    await render(<Button label="Saving" loading />);
    expect(JSON.stringify(screen.toJSON())).toContain('ActivityIndicator');
    await screen.unmount();

    await render(<Button label="Idle" />);
    expect(JSON.stringify(screen.toJSON())).not.toContain('ActivityIndicator');
  });

  it('calls onPress when enabled and idle', async () => {
    const onPress = jest.fn();

    await render(<Button label="Continue" onPress={onPress} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('blocks presses and reports disabled when disabled', async () => {
    const onPress = jest.fn();

    await render(<Button disabled label="Continue" onPress={onPress} />);

    const button = screen.getByRole('button', { name: 'Continue' });
    await fireEvent.press(button);

    expect(button.props.accessibilityState).toEqual({ busy: false, disabled: true });
    expect(onPress).not.toHaveBeenCalled();
  });

  it('uses the primary fill and on-primary label by default at the md height', async () => {
    await render(<Button label="Primary" />);

    const button = screen.getByRole('button', { name: 'Primary' });

    expect(button.props.className).toContain('bg-primary border-primary-edge h-12');
    expect(button.props.className).toContain('rounded-sm');
    expect(screen.getByText('Primary').props.className).toContain('text-primary-foreground');
    expect(screen.getByText('Primary').props.className).toContain(
      'font-inter-semibold text-label-large lg:text-label'
    );
  });

  it.each<[ButtonVariant, string, string]>([
    ['secondary', 'bg-card border-input', 'text-foreground'],
    ['ghost', 'bg-transparent border-transparent', 'text-primary'],
  ])('applies the %s variant fill and label colour', async (variant, fillClasses, labelClass) => {
    await render(<Button label={`Button ${variant}`} variant={variant} />);

    expect(screen.getByRole('button').props.className).toContain(fillClasses);
    expect(screen.getByText(`Button ${variant}`).props.className).toContain(labelClass);
  });

  it('uses the muted surface, control border and muted label when disabled, without opacity', async () => {
    await render(<Button disabled label="Locked" />);

    const button = screen.getByRole('button', { name: 'Locked' });
    const label = screen.getByText('Locked');

    expect(button.props.className).toContain('bg-muted border-input');
    expect(button.props.className).not.toMatch(/bg-primary/);
    expect(button.props.className).not.toMatch(/opacity-50/);
    expect(label.props.className).toContain('text-muted-foreground');
    expect(label.props.className).not.toContain('text-primary-foreground');
  });

  it.each<[ButtonVariant, string]>([
    ['secondary', 'bg-card border-input'],
    ['ghost', 'bg-transparent border-transparent'],
  ])(
    'keeps the %s fill when disabled, mutes its label and drops opacity',
    async (variant, fillClasses) => {
      await render(<Button disabled label={`Off ${variant}`} variant={variant} />);

      const button = screen.getByRole('button', { name: `Off ${variant}` });

      expect(button.props.className).toContain(fillClasses);
      expect(button.props.className).not.toMatch(/opacity-50/);
      expect(screen.getByText(`Off ${variant}`).props.className).toContain('text-muted-foreground');
    }
  );

  it('keeps the brand fill and on-primary spinner while loading, without opacity', async () => {
    await render(<Button label="Saving" loading />);

    const button = screen.getByRole('button', { name: 'Saving' });

    expect(button.props.className).toContain('bg-primary border-primary-edge');
    expect(button.props.className).not.toMatch(/opacity-50/);
    expect(screen.getByText('Saving').props.className).toContain('text-primary-foreground');
    expect(findSpinnerColor(screen.toJSON())).toBe(lightColors.primaryForeground);
  });

  it('uses the muted surface and spinner when disabled and loading together', async () => {
    await render(<Button disabled loading label="Busy" />);

    expect(screen.getByRole('button', { name: 'Busy' }).props.className).toContain('bg-muted');
    expect(findSpinnerColor(screen.toJSON())).toBe(lightColors.mutedForeground);
  });

  it.each<[Parameters<typeof Button>[0]['size'], string]>([
    ['sm', 'h-11'],
    ['lg', 'h-14'],
  ])('maps the %s size to its height class', async (size, heightClass) => {
    await render(<Button label={`Size ${size}`} size={size} />);

    expect(screen.getByRole('button').props.className).toContain(heightClass);
  });

  it.each<ButtonSize>(['sm', 'md', 'lg'])(
    'keeps the %s height at or above the 44px touch target',
    (size) => {
      // Height classes use the 4px spacing step, so the step count times spacing(1) gives pixels.
      const heightStep = Number(BUTTON_SIZE_CLASSES[size].match(/^h-(\d+)\b/)?.[1]);

      expect(spacing(heightStep)).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      const desktopHeight =
        size === 'lg' ? desktopDensity.control.large : desktopDensity.control.default;
      expect(BUTTON_SIZE_CLASSES[size]).toContain(`web:lg:h-${desktopHeight / spacing(1)}`);
    }
  );

  it('uses the label as the accessible name unless accessibilityLabel is given', async () => {
    await render(<Button accessibilityLabel="Submit the form" label="Submit" />);

    expect(screen.getByRole('button', { name: 'Submit the form' })).toBeOnTheScreen();
  });

  it('appends caller className after the variant classes', async () => {
    await render(<Button className="mt-4" label="Spaced" />);

    expect(screen.getByRole('button').props.className).toMatch(/bg-primary .* mt-4$/);
  });

  it('outlines the primary button with the control border only when borderToken is input', async () => {
    await render(
      <>
        <Button label="Default edge" />
        <Button borderToken="input" label="Control edge" />
      </>
    );

    expect(screen.getByRole('button', { name: 'Default edge' }).props.className).toContain(
      'bg-primary border-primary-edge'
    );
    const controlEdge = screen.getByRole('button', { name: 'Control edge' }).props.className;
    expect(controlEdge).toContain('bg-primary border-input');
    expect(controlEdge).not.toContain('border-primary-edge');
  });
});
