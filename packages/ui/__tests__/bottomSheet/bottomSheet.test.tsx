import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { Platform, Text } from 'react-native';

import { BottomSheet } from '../../src/bottomSheet';
import { installFakeDocument, removeFakeDocument, type FakeDocument } from '../utils/fakeDocument';
import { nativeModalPropsAround } from '../utils/nativeModal';

// Renders a BottomSheet with a single body line; onClose is a mock so tests can count calls.
function renderSheet(isOpen: boolean, onClose = jest.fn()) {
  return render(
    <BottomSheet isOpen={isOpen} onClose={onClose} title="Actions">
      <Text>Sheet body</Text>
    </BottomSheet>
  );
}

describe('BottomSheet', () => {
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

  // Switches the test to web with an in-memory document so Escape and scroll lock can be checked.
  function useWebPlatform(): FakeDocument {
    platformReplacement = jest.replaceProperty(Platform, 'OS', 'web');
    return installFakeDocument();
  }

  it('shows the title and content only while open', async () => {
    const { rerender } = await renderSheet(false);

    expect(screen.queryByText('Sheet body')).toBeNull();

    await rerender(
      <BottomSheet isOpen onClose={jest.fn()} title="Actions">
        <Text>Sheet body</Text>
      </BottomSheet>
    );

    expect(screen.getByLabelText('Actions')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Actions' })).toBeOnTheScreen();
    expect(screen.getByText('Sheet body')).toBeOnTheScreen();
  });

  it('closes from the labelled close button, which is a 44 pt target', async () => {
    const onClose = jest.fn();
    await renderSheet(true, onClose);

    const closeButton = screen.getByRole('button', { name: 'Close' });
    expect(closeButton.props.className).toContain('size-11');

    await fireEvent.press(closeButton);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes when the scrim is pressed but not when the content is pressed', async () => {
    const onClose = jest.fn();
    await renderSheet(true, onClose);

    await fireEvent.press(screen.getByText('Sheet body'));
    expect(onClose).not.toHaveBeenCalled();

    await fireEvent.press(
      screen.getByTestId('bottom-sheet-backdrop', { includeHiddenElements: true })
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('routes the native back request (Android hardware back) to onClose', async () => {
    const onClose = jest.fn();
    await renderSheet(true, onClose);

    const nativeProps = nativeModalPropsAround(screen.getByLabelText('Actions'));
    await act(() => (nativeProps.onRequestClose as () => void)());

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape on web and ignores other keys', async () => {
    const fakeDom = useWebPlatform();
    const onClose = jest.fn();
    await renderSheet(true, onClose);

    await act(() => fakeDom.pressKey('Enter'));
    expect(onClose).not.toHaveBeenCalled();

    await act(() => fakeDom.pressKey('Escape'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('runs the show handler on native without error', async () => {
    await renderSheet(true);

    const onShow = nativeModalPropsAround(screen.getByLabelText('Actions')).onShow;

    expect(() => (onShow as () => void)()).not.toThrow();
  });

  it('measures the sheet on layout so the slide starts from its own height', async () => {
    await renderSheet(true);

    // Reports a 320 pt layout; the sheet keeps rendering with its title and content afterwards.
    fireEvent(screen.getByLabelText('Actions'), 'layout', {
      nativeEvent: { layout: { height: 320 } },
    });

    expect(screen.getByText('Sheet body')).toBeOnTheScreen();
  });

  it('exposes a dialog role with aria-modal on web and no native back request there', async () => {
    useWebPlatform();
    await renderSheet(true);

    // The sheet container is not an accessible element by design, so its role is read from props rather than getByRole.
    const sheet = screen.getByLabelText('Actions');
    expect(sheet.props.role).toBe('dialog');
    expect(sheet.props['aria-modal']).toBe(true);
    expect(nativeModalPropsAround(sheet).onRequestClose).toBeUndefined();
  });
});
