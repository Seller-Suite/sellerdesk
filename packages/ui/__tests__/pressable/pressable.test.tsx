import { fireEvent, render, screen } from '@testing-library/react-native';

import { Text } from '../../src/text';
import { Pressable } from '../../src/pressable/pressable';

describe('Pressable', () => {
  it('does not call onPress while disabled', async () => {
    const onPress = jest.fn();

    await render(
      <Pressable accessibilityLabel="Disabled action" disabled onPress={onPress}>
        <Text>Disabled action</Text>
      </Pressable>
    );

    await fireEvent.press(screen.getByLabelText('Disabled action'));

    expect(onPress).not.toHaveBeenCalled();
  });

  it('calls onPress when enabled', async () => {
    const onPress = jest.fn();

    await render(
      <Pressable accessibilityLabel="Available action" onPress={onPress}>
        <Text>Available action</Text>
      </Pressable>
    );

    await fireEvent.press(screen.getByLabelText('Available action'));

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('defaults to the button role and adds pressed and disabled state classes', async () => {
    await render(<Pressable accessibilityLabel="Default role">{null}</Pressable>);

    const action = screen.getByRole('button', { name: 'Default role' });

    expect(action.props.className).toBe('active:opacity-80 disabled:opacity-50');
  });

  it('keeps a custom accessibility role and merges caller classes', async () => {
    await render(
      <Pressable accessibilityLabel="Tab" accessibilityRole="tab" className="flex-1">
        {null}
      </Pressable>
    );

    const tab = screen.getByRole('tab', { name: 'Tab' });

    expect(tab.props.className).toBe('active:opacity-80 disabled:opacity-50 flex-1');
  });

  it('drops the generic disabled dim when dimWhenDisabled is false, without leaking the prop', async () => {
    await render(
      <Pressable accessibilityLabel="Custom disabled" dimWhenDisabled={false} disabled>
        {null}
      </Pressable>
    );

    const action = screen.getByLabelText('Custom disabled');

    expect(action.props.className).toBe('active:opacity-80');
    expect(action.props.dimWhenDisabled).toBeUndefined();
  });

  it('passes disabled through to the native pressable', async () => {
    await render(
      <Pressable accessibilityLabel="Locked" disabled>
        {null}
      </Pressable>
    );

    expect(screen.getByLabelText('Locked').props.accessibilityState).toEqual(
      expect.objectContaining({ disabled: true })
    );
  });
});
