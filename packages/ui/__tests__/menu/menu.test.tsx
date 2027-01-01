import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { Modal as NativeModal, Platform } from 'react-native';

import { Icon } from '../../src/icon';
import { Menu, type MenuItem } from '../../src/menu';
import { installFakeDocument, removeFakeDocument, type FakeDocument } from '../utils/fakeDocument';
import { nativeModalPropsAround } from '../utils/nativeModal';

// The unanchored menu opens the real BottomSheet/NativeModal. Resolve RN’s lazy host
// import during suite evaluation, not inside the first timed behavioral assertion.
void NativeModal;

// Replaces Icon with a mock so the test can read the colour each action icon was given.
jest.mock('../../src/icon', () => {
  const actualIcon = jest.requireActual('../../src/icon');
  return { ...actualIcon, Icon: jest.fn(() => null) };
});

// Renders a Menu with the given actions; onClose is a mock so tests can check the order of calls.
function renderMenu(items: MenuItem[], isOpen = true, onClose = jest.fn()) {
  return render(
    <Menu isOpen={isOpen} items={items} onClose={onClose} title="Conversation actions" />
  );
}

describe('Menu', () => {
  let platformReplacement: { restore: () => void } | undefined;

  afterEach(async () => {
    // Unmount inside act so passive effect cleanups run before the fake document is removed.
    await act(async () => {
      cleanup();
    });
    platformReplacement?.restore();
    platformReplacement = undefined;
    removeFakeDocument();
  });

  // Switches the test to web with an in-memory document so Escape can be checked.
  function useWebPlatform(): FakeDocument {
    platformReplacement = jest.replaceProperty(Platform, 'OS', 'web');
    return installFakeDocument();
  }

  it('shows anchored web actions inline without a sheet and closes on selection', async () => {
    platformReplacement = jest.replaceProperty(Platform, 'OS', 'web');
    const onClose = jest.fn();
    const onPress = jest.fn();
    await render(
      <Menu
        anchorRef={{ current: null }}
        isOpen
        items={[{ key: 'acme', label: 'Acme', onPress }]}
        onClose={onClose}
        title="Switch business"
      />
    );
    expect(screen.getByTestId('menu-items')).toHaveProp('accessibilityLabel', 'Switch business');
    expect(screen.queryByText('Switch business')).toBeNull();
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Acme' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('lists each action as a menuitem inside a named menu', async () => {
    await renderMenu([
      { key: 'flag', label: 'Flag as needs action', onPress: jest.fn() },
      { key: 'unread', label: 'Mark as unread', onPress: jest.fn() },
    ]);

    expect(screen.getByTestId('menu-items').props.accessibilityRole).toBe('menu');
    expect(screen.getAllByRole('menuitem')).toHaveLength(2);
    expect(screen.getByRole('menuitem', { name: 'Mark as unread' })).toBeOnTheScreen();
  });

  it('renders nothing while closed', async () => {
    await renderMenu([{ key: 'flag', label: 'Flag as needs action', onPress: jest.fn() }], false);

    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it('closes the menu before running the chosen action', async () => {
    const onClose = jest.fn();
    const onPress = jest.fn();
    await renderMenu([{ key: 'resolve', label: 'Resolve', onPress }], true, onClose);

    await fireEvent.press(screen.getByRole('menuitem', { name: 'Resolve' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(
      onPress.mock.invocationCallOrder[0] ?? 0
    );
  });

  it('uses the destructive tone for a destructive action and the default tone otherwise', async () => {
    jest.mocked(Icon).mockClear();
    await renderMenu([
      { key: 'remove', label: 'Remove tag', onPress: jest.fn(), destructive: true, icon: 'close' },
      { key: 'edit', label: 'Edit', onPress: jest.fn(), icon: 'fileText' },
    ]);

    expect(screen.getByText('Remove tag').props.className).toContain('text-destructive');
    expect(screen.getByText('Edit').props.className).not.toContain('text-destructive');

    // The sheet's own close icon has no colour prop, so it is left out; the rows' icons are drawn in row order.
    const rowIconColors = jest
      .mocked(Icon)
      .mock.calls.map((call) => call[0].color)
      .filter((color) => color !== undefined);
    expect(rowIconColors).toEqual(['destructive', 'foreground']);
  });

  it('keeps a disabled action visible but does not run it when pressed', async () => {
    const onPress = jest.fn();
    await renderMenu([{ key: 'print', label: 'Print invoice', onPress, disabled: true }]);

    const row = screen.getByRole('menuitem', { name: 'Print invoice' });
    expect(row.props.accessibilityState).toMatchObject({ disabled: true });

    await fireEvent.press(row);

    expect(onPress).not.toHaveBeenCalled();
  });

  it('closes through the RN Modal request on web, so Escape closes the menu once', async () => {
    const fakeDom = useWebPlatform();
    const onClose = jest.fn();
    await renderMenu([{ key: 'resolve', label: 'Resolve', onPress: jest.fn() }], true, onClose);

    await act(() => fakeDom.pressKey('Escape'));
    expect(onClose).not.toHaveBeenCalled();

    const nativeProps = nativeModalPropsAround(screen.getByTestId('menu-items'));
    await act(() => (nativeProps.onRequestClose as () => void)());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('runs the focused action on Space on web, closing the menu first', async () => {
    const onClose = jest.fn();
    const onPress = jest.fn();
    const preventDefault = jest.fn();
    await renderMenu([{ key: 'resolve', label: 'Resolve', onPress }], true, onClose);

    await fireEvent(screen.getByRole('menuitem', { name: 'Resolve' }), 'keyDown', {
      nativeEvent: { key: ' ' },
      preventDefault,
    });

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('does not run a disabled action on Space, even though the key handler is called directly', async () => {
    const onClose = jest.fn();
    const onPress = jest.fn();
    await renderMenu([{ key: 'print', label: 'Print', onPress, disabled: true }], true, onClose);

    // Pressable only blocks presses when disabled, so the row's key handler is called directly to check the guard.
    const onKeyDown = screen.getByRole('menuitem', { name: 'Print' }).props.onKeyDown as (event: {
      nativeEvent: { key: string };
      preventDefault: () => void;
    }) => void;
    await act(() => onKeyDown({ nativeEvent: { key: ' ' }, preventDefault: jest.fn() }));

    expect(onPress).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('suppresses page scrolling for arrow keys that move between actions', async () => {
    const preventDefault = jest.fn();
    await renderMenu([
      { key: 'flag', label: 'Flag', onPress: jest.fn() },
      { key: 'unread', label: 'Unread', onPress: jest.fn() },
    ]);

    await fireEvent(screen.getByRole('menuitem', { name: 'Flag' }), 'keyDown', {
      nativeEvent: { key: 'ArrowDown' },
      preventDefault,
    });

    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it('ignores other keys without suppressing their default behaviour', async () => {
    const preventDefault = jest.fn();
    const onPress = jest.fn();
    await renderMenu([{ key: 'flag', label: 'Flag', onPress }]);

    await fireEvent(screen.getByRole('menuitem', { name: 'Flag' }), 'keyDown', {
      nativeEvent: { key: 'a' },
      preventDefault,
    });

    expect(preventDefault).not.toHaveBeenCalled();
    expect(onPress).not.toHaveBeenCalled();
  });
});
