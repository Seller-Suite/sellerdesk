import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { type ReactNode, useLayoutEffect } from 'react';
import { AccessibilityInfo, Dimensions, Modal as NativeModal, Platform, Text } from 'react-native';

import { BottomSheet } from '../../src/bottomSheet';
import { Modal, ModalBody, ModalFooter } from '../../src/modal';
import { installFakeDocument, removeFakeDocument, type FakeDocument } from '../utils/fakeDocument';
import { nativeModalPropsAround } from '../utils/nativeModal';

// RN exposes Modal through a lazy getter. Load the real host (including its ScrollView,
// AppContainer and VirtualizedLists dependencies) during suite module evaluation, before
// Jest starts timing any behavioral assertion. Keep the real native host and all test deadlines.
void NativeModal;

// Sets the window width that useIsWideLayout reads through useWindowDimensions.
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

// Renders a Modal with a scrollable body and a footer action; onClose is a mock so tests can count calls.
function renderModal(
  isOpen: boolean,
  onClose = jest.fn(),
  insets: { topInset?: number; bottomInset?: number } = {}
) {
  return render(
    <Modal isOpen={isOpen} onClose={onClose} title="Customer details" {...insets}>
      <ModalBody>
        <Text>Body text</Text>
      </ModalBody>
      <ModalFooter>
        <Text>Footer action</Text>
      </ModalFooter>
    </Modal>
  );
}

// Renders a Modal with the given child, in either state, so a rerender can open or close it around that child.
function modalWithChild(isOpen: boolean, child: ReactNode) {
  return (
    <Modal isOpen={isOpen} onClose={jest.fn()} title="Customer details">
      {child}
    </Modal>
  );
}

// Renders the same Modal in its closed state, used to drive a rerender that dismisses it.
function closedModal() {
  return (
    <Modal isOpen={false} onClose={jest.fn()} title="Customer details">
      <Text>Body text</Text>
    </Modal>
  );
}

describe('Modal', () => {
  let platformReplacement: { restore: () => void } | undefined;

  beforeEach(() => {
    setWindowWidth(390);
  });

  afterEach(async () => {
    // Unmount inside act so passive effect cleanups run before the fake document is removed.
    await act(async () => {
      cleanup();
    });
    platformReplacement?.restore();
    platformReplacement = undefined;
    removeFakeDocument();
    setWindowWidth(390);
  });

  // Switches the test to web with an in-memory document so Escape, focus and scroll lock can be checked.
  function useWebPlatform(): FakeDocument {
    platformReplacement = jest.replaceProperty(Platform, 'OS', 'web');
    return installFakeDocument();
  }

  it('renders the content and a titled header only while open', async () => {
    const { rerender } = await renderModal(false);

    expect(screen.queryByText('Body text')).toBeNull();

    await rerender(
      <Modal isOpen onClose={jest.fn()} title="Customer details">
        <Text>Body text</Text>
      </Modal>
    );

    expect(screen.getByLabelText('Customer details')).toBeOnTheScreen();
    expect(screen.getByText('Body text')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Customer details' })).toBeOnTheScreen();
  }, 15_000);

  it('closes from the labelled close button, which is a 44 pt target', async () => {
    const onClose = jest.fn();
    await renderModal(true, onClose);

    const closeButton = screen.getByRole('button', { name: 'Close' });
    expect(closeButton.props.className).toContain('size-11');

    await fireEvent.press(closeButton);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('uses a custom close label when one is given', async () => {
    await render(
      <Modal isOpen onClose={jest.fn()} title="Order" closeLabel="Close order details">
        <Text>Body</Text>
      </Modal>
    );

    expect(screen.getByRole('button', { name: 'Close order details' })).toBeOnTheScreen();
  });

  it('closes when the backdrop is pressed but not when the content is pressed', async () => {
    const onClose = jest.fn();
    await renderModal(true, onClose);

    await fireEvent.press(screen.getByText('Body text'));
    expect(onClose).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('modal-backdrop', { includeHiddenElements: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('routes the native back request (Android hardware back) to onClose', async () => {
    const onClose = jest.fn();
    await renderModal(true, onClose);

    const nativeProps = nativeModalPropsAround(screen.getByLabelText('Customer details'));
    expect(nativeProps.onRequestClose).toBeDefined();

    await act(() => (nativeProps.onRequestClose as () => void)());

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('routes the request on web too, where RN Web raises it for Escape', async () => {
    useWebPlatform();
    const onClose = jest.fn();
    await renderModal(true, onClose);

    const nativeProps = nativeModalPropsAround(screen.getByLabelText('Customer details'));
    await act(() => (nativeProps.onRequestClose as () => void)());

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('registers no document keydown listener, so Escape is handled once by the RN Modal', async () => {
    const fakeDom = useWebPlatform();
    const onClose = jest.fn();
    await renderModal(true, onClose);

    expect(fakeDom.listenerCount()).toBe(0);

    await act(() => fakeDom.pressKey('Escape'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not close a modal and a sheet stacked together on one raw Escape keydown', async () => {
    const fakeDom = useWebPlatform();
    const onModalClose = jest.fn();
    const onSheetClose = jest.fn();
    await render(
      <>
        <Modal isOpen onClose={onModalClose} title="Customer details">
          <Text>Body text</Text>
        </Modal>
        <BottomSheet isOpen onClose={onSheetClose} title="Actions">
          <Text>Sheet body</Text>
        </BottomSheet>
      </>
    );

    await act(() => fakeDom.pressKey('Escape'));

    expect(onModalClose).not.toHaveBeenCalled();
    expect(onSheetClose).not.toHaveBeenCalled();
  });

  it('returns focus to the opener even when content takes focus while mounting', async () => {
    const fakeDom = useWebPlatform();
    const opener = { focus: jest.fn() };
    const autofocusedField = { focus: jest.fn() };
    fakeDom.activeElement = opener;

    // Stands in for an input with autoFocus: it takes DOM focus during the commit that opens the modal.
    function AutofocusField() {
      useLayoutEffect(() => {
        fakeDom.activeElement = autofocusedField;
      }, []);
      return <Text>Field</Text>;
    }

    const { rerender } = await render(modalWithChild(false, <AutofocusField />));
    await rerender(modalWithChild(true, <AutofocusField />));
    const onDismiss = nativeModalPropsAround(screen.getByLabelText('Customer details')).onDismiss;
    await rerender(modalWithChild(false, <AutofocusField />));
    await act(() => (onDismiss as () => void)());

    expect(opener.focus).toHaveBeenCalledTimes(1);
    expect(autofocusedField.focus).not.toHaveBeenCalled();
  });

  it('keeps the backdrop out of the tab order with a presentation role', async () => {
    await renderModal(true);

    const backdrop = screen.getByTestId('modal-backdrop', { includeHiddenElements: true });
    expect(backdrop.props.tabIndex).toBe(-1);
    expect(backdrop.props.accessibilityRole).toBe('none');
  });

  it('returns focus to the element that opened it once the modal has dismissed', async () => {
    const fakeDom = useWebPlatform();
    const opener = { focus: jest.fn() };
    fakeDom.activeElement = opener;
    const { rerender } = await renderModal(true);

    const onDismiss = nativeModalPropsAround(screen.getByLabelText('Customer details')).onDismiss;
    await rerender(closedModal());
    await act(() => (onDismiss as () => void)());

    expect(opener.focus).toHaveBeenCalledTimes(1);
  });

  it('locks page scrolling on web while open and restores it on close', async () => {
    const fakeDom = useWebPlatform();
    fakeDom.body.style.overflow = 'auto';
    const { rerender } = await renderModal(true);

    expect(fakeDom.body.style.overflow).toBe('hidden');

    await rerender(closedModal());

    expect(fakeDom.body.style.overflow).toBe('auto');
  });

  it('runs the show handler on native without error', async () => {
    await renderModal(true);

    const onShow = nativeModalPropsAround(screen.getByLabelText('Customer details')).onShow;

    expect(() => (onShow as () => void)()).not.toThrow();
  });

  it('leaves native focus alone when shown on web, where DOM focus is used instead', async () => {
    useWebPlatform();
    const setFocus = jest
      .spyOn(AccessibilityInfo, 'setAccessibilityFocus')
      .mockImplementation(() => undefined);
    await renderModal(true);

    const onShow = nativeModalPropsAround(screen.getByLabelText('Customer details')).onShow;
    await act(() => (onShow as () => void)());

    expect(setFocus).not.toHaveBeenCalled();
    setFocus.mockRestore();
  });

  it('exposes a dialog role with aria-modal on web', async () => {
    useWebPlatform();
    await renderModal(true);

    // The dialog container is not an accessible element by design, so its role is read from props rather than getByRole.
    const dialog = screen.getByLabelText('Customer details');
    expect(dialog.props.role).toBe('dialog');
    expect(dialog.props['aria-modal']).toBe(true);
  });

  it('uses the full-screen dialog on narrow windows', async () => {
    setWindowWidth(390);
    await renderModal(true);

    const className: string = screen.getByLabelText('Customer details').props.className;
    expect(className).toContain('flex-1 w-full');
    expect(className).not.toContain('max-w-2xl');
  });

  it('uses the centred card with a maximum width from the lg breakpoint', async () => {
    setWindowWidth(1280);
    await renderModal(true);

    expect(screen.getByLabelText('Customer details').props.className).toContain('max-w-2xl');
  });

  it('applies safe-area insets to the full-screen dialog', async () => {
    setWindowWidth(390);
    await renderModal(true, jest.fn(), { topInset: 47, bottomInset: 34 });

    expect(screen.getByLabelText('Customer details').props.style).toEqual({
      paddingTop: 47,
      paddingBottom: 34,
    });
  });

  it('renders the footer actions after the scrollable body', async () => {
    await renderModal(true);

    expect(screen.getByText('Footer action')).toBeOnTheScreen();
  });
});
