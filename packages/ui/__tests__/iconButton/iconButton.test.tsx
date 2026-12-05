import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { IconButton } from '../../src/iconButton';

describe('IconButton', () => {
  it('requires and exposes an accessible name for the button', async () => {
    await render(
      <IconButton accessibilityLabel="Continue with Google">
        <Text>G</Text>
      </IconButton>
    );

    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeOnTheScreen();
  });

  it('uses the 48px circular outlined classes by default', async () => {
    await render(
      <IconButton accessibilityLabel="Medium">
        <Text>M</Text>
      </IconButton>
    );

    const className: string = screen.getByRole('button', { name: 'Medium' }).props.className;

    expect(className).toContain(
      'items-center justify-center rounded-full border border-control-border'
    );
    expect(className).toContain('bg-surface size-12');
  });

  it('uses the 44px size class for the small size', async () => {
    await render(
      <IconButton accessibilityLabel="Small" size="sm">
        <Text>S</Text>
      </IconButton>
    );

    expect(screen.getByRole('button', { name: 'Small' }).props.className).toContain('size-11');
  });

  it('uses the 56px size class for the large size', async () => {
    await render(
      <IconButton accessibilityLabel="Large" size="lg">
        <Text>L</Text>
      </IconButton>
    );

    expect(screen.getByRole('button', { name: 'Large' }).props.className).toContain('size-14');
  });

  it('appends caller className and renders its children', async () => {
    await render(
      <IconButton accessibilityLabel="Styled" className="mx-2">
        <Text>S</Text>
      </IconButton>
    );

    const button = screen.getByRole('button', { name: 'Styled' });

    expect(button.props.className).toMatch(/ mx-2$/);
    expect(screen.getByText('S')).toBeOnTheScreen();
  });

  it('calls onPress when pressed', async () => {
    const onPress = jest.fn();

    await render(
      <IconButton accessibilityLabel="Tap me" onPress={onPress}>
        <Text>T</Text>
      </IconButton>
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Tap me' }));

    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
