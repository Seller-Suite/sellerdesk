import { fireEvent, render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';

import { TextLink } from '../../src/textLink';

describe('TextLink', () => {
  it('is announced as a semibold link in the primary colour, without underline by default', async () => {
    await render(<TextLink onPress={jest.fn()}>Forgot password?</TextLink>);

    const link = screen.getByRole('link', { name: 'Forgot password?' });

    expect(link.props.className).toBe('font-inter-semibold text-label text-primary');
  });

  it('calls onPress when enabled', async () => {
    const onPress = jest.fn();

    await render(<TextLink onPress={onPress}>Sign in</TextLink>);
    await fireEvent.press(screen.getByRole('link', { name: 'Sign in' }));

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('activates a focused web link only when Enter is pressed', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'web');
    try {
      const onPress = jest.fn();
      await render(
        <>
          <TextLink onPress={onPress}>Enabled</TextLink>
          <TextLink disabled onPress={onPress}>
            Disabled
          </TextLink>
        </>
      );

      const enabled = screen.getByRole('link', { name: 'Enabled' });
      const disabled = screen.getByRole('link', { name: 'Disabled' });
      const currentTarget = { click: enabled.props.onPress };
      const event = { currentTarget, target: currentTarget, preventDefault: jest.fn() };

      await fireEvent(enabled, 'keyDown', { ...event, key: ' ' });
      await fireEvent(disabled, 'keyDown', { ...event, key: 'Enter' });
      expect(onPress).not.toHaveBeenCalled();

      await fireEvent(enabled, 'keyDown', { ...event, key: 'Enter' });
      expect(onPress).toHaveBeenCalledTimes(1);
    } finally {
      platform.restore();
    }
  });

  it('underlines only when the underline prop is set', async () => {
    await render(
      <>
        <TextLink onPress={jest.fn()}>Plain link</TextLink>
        <TextLink onPress={jest.fn()} underline>
          Underlined link
        </TextLink>
      </>
    );

    expect(screen.getByRole('link', { name: 'Plain link' }).props.className).not.toContain(
      'underline'
    );
    expect(screen.getByRole('link', { name: 'Underlined link' }).props.className).toContain(
      'underline'
    );
  });

  it('keeps the text but ignores presses and dims when disabled', async () => {
    const onPress = jest.fn();

    await render(
      <TextLink disabled onPress={onPress}>
        Unavailable
      </TextLink>
    );

    const link = screen.getByRole('link', { name: 'Unavailable' });

    // The host text has no press handler, so native presses cannot reach onPress.
    expect(link.props.onPress).toBeUndefined();
    expect(link.props.accessibilityState).toEqual({ disabled: true });
    expect(link.props.className).toContain('opacity-50');
    expect(onPress).not.toHaveBeenCalled();
  });

  it('applies the requested typography variant and merges caller classes', async () => {
    await render(
      <TextLink onPress={jest.fn()} variant="caption" className="font-inter-bold">
        Captioned
      </TextLink>
    );

    expect(screen.getByRole('link', { name: 'Captioned' }).props.className).toContain(
      'text-caption'
    );
  });
});
