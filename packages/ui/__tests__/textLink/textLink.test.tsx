import { fireEvent, render, screen } from '@testing-library/react-native';

import { TextLink } from '../../src/textLink';

describe('TextLink', () => {
  it('is announced as an underlined link in the primary colour', async () => {
    await render(<TextLink onPress={jest.fn()}>Forgot password?</TextLink>);

    const link = screen.getByRole('link', { name: 'Forgot password?' });

    expect(link.props.className).toBe('font-inter text-body-compact text-primary underline');
  });

  it('calls onPress when enabled', async () => {
    const onPress = jest.fn();

    await render(<TextLink onPress={onPress}>Sign in</TextLink>);
    await fireEvent.press(screen.getByRole('link', { name: 'Sign in' }));

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('drops the underline when underline is false', async () => {
    await render(
      <TextLink onPress={jest.fn()} underline={false}>
        Plain link
      </TextLink>
    );

    expect(screen.getByRole('link', { name: 'Plain link' }).props.className).not.toContain(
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
