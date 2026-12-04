import { fireEvent, render, screen } from '@testing-library/react-native';

import { spacing } from '@repo/theme';

import { Button } from '../../src/button/button';
import { BUTTON_SIZE_CLASSES } from '../../src/button/constants';
import type { ButtonSize } from '../../src/button/types';

// Minimum touch target edge in points for interactive controls.
const MIN_TOUCH_TARGET_PX = 44;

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

    expect(button.props.className).toContain('bg-primary border-primary h-12');
    expect(button.props.className).toContain('rounded-sm');
    expect(screen.getByText('Primary').props.className).toContain('text-on-primary');
    expect(screen.getByText('Primary').props.className).toContain(
      'font-inter-semibold text-label native:text-label-large'
    );
  });

  it.each<[Parameters<typeof Button>[0]['variant'], string, string]>([
    ['secondary', 'bg-surface border-border', 'text-foreground'],
    ['ghost', 'bg-transparent border-transparent', 'text-primary'],
  ])('applies the %s variant fill and label colour', async (variant, fillClasses, labelClass) => {
    await render(<Button label={`Button ${variant}`} variant={variant} />);

    expect(screen.getByRole('button').props.className).toContain(fillClasses);
    expect(screen.getByText(`Button ${variant}`).props.className).toContain(labelClass);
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
      const heightStep = Number(BUTTON_SIZE_CLASSES[size].match(/^h-(\d+)$/)?.[1]);

      expect(spacing(heightStep)).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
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
});
