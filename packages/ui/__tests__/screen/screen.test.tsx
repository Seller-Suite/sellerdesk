import { render, screen } from '@testing-library/react-native';

import { Text } from '../../src/text';
import { Screen } from '../../src/screen/screen';

describe('Screen', () => {
  it('leaves the background to the caller and adds no content gap or padding when plain', async () => {
    await render(
      <Screen plain testID="screen">
        <Text>Plain content</Text>
      </Screen>
    );

    expect(screen.getByTestId('screen').props.className).toBe('flex-1');
    expect(screen.getByTestId('screen').props.contentContainerClassName).not.toContain('gap-6');
  });

  it('uses automatic content insets for responsive routes', async () => {
    await render(
      <Screen testID="screen">
        <Text>Responsive content</Text>
      </Screen>
    );

    expect(screen.getByTestId('screen').props.contentInsetAdjustmentBehavior).toBe('automatic');
    expect(screen.getByText('Responsive content')).toBeOnTheScreen();
  });

  it('keeps taps working while the keyboard is open and pads the content', async () => {
    await render(<Screen testID="screen">{null}</Screen>);

    const scroll = screen.getByTestId('screen');

    expect(scroll.props.keyboardShouldPersistTaps).toBe('handled');
    expect(scroll.props.contentContainerClassName).toBe('grow gap-6 p-6');
    expect(scroll.props.className).toBe('flex-1');
  });

  it('merges caller content classes and passes through the content container style', async () => {
    await render(
      <Screen
        contentContainerClassName="items-center"
        contentContainerStyle={{ maxWidth: 480 }}
        testID="screen"
      >
        {null}
      </Screen>
    );

    const scroll = screen.getByTestId('screen');

    expect(scroll.props.contentContainerClassName).toBe('grow gap-6 p-6 items-center');
    expect(scroll.props.contentContainerStyle).toEqual({ maxWidth: 480 });
  });
});
