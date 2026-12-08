import { AccessibilityInfo } from 'react-native';

import {
  acquireScrollLock,
  hasWebDocument,
  isFocusableNode,
  moveFocusIntoOverlay,
} from '../../src/overlay/utils';
import { installFakeDocument, removeFakeDocument, type FakeDocument } from '../utils/fakeDocument';

// Replaces findNodeHandle with a fixed tag, because the test renderer has no native tags to return.
// The mock inherits from the real module instead of copying it, since copying would evaluate native-only getters such as DevMenu.
jest.mock('react-native', () => {
  const actualNative = jest.requireActual('react-native');
  const mockedNative = Object.create(actualNative);
  Object.defineProperty(mockedNative, 'findNodeHandle', { value: jest.fn(() => 42) });
  return mockedNative;
});

describe('overlay utils', () => {
  let fakeDom: FakeDocument | undefined;

  afterEach(() => {
    removeFakeDocument();
    fakeDom = undefined;
  });

  it('reports a document only when one exists', () => {
    expect(hasWebDocument()).toBe(false);

    fakeDom = installFakeDocument();

    expect(hasWebDocument()).toBe(true);
  });

  it('recognises values that have a focus method and rejects everything else', () => {
    expect(isFocusableNode({ focus: jest.fn() })).toBe(true);
    expect(isFocusableNode({ focus: 'not a function' })).toBe(false);
    expect(isFocusableNode(null)).toBe(false);
    expect(isFocusableNode(undefined)).toBe(false);
    expect(isFocusableNode('text')).toBe(false);
  });

  it('locks page scrolling while any overlay is open and restores the original value after the last one closes', () => {
    fakeDom = installFakeDocument();
    fakeDom.body.style.overflow = 'scroll';

    const releaseFirst = acquireScrollLock();
    const releaseSecond = acquireScrollLock();
    expect(fakeDom.body.style.overflow).toBe('hidden');

    releaseFirst();
    expect(fakeDom.body.style.overflow).toBe('hidden');

    releaseSecond();
    expect(fakeDom.body.style.overflow).toBe('scroll');
  });

  it('ignores a second release from the same overlay', () => {
    fakeDom = installFakeDocument();
    fakeDom.body.style.overflow = 'auto';

    const releaseOnly = acquireScrollLock();
    const releaseOther = acquireScrollLock();
    releaseOnly();
    releaseOnly();

    expect(fakeDom.body.style.overflow).toBe('hidden');

    releaseOther();
    expect(fakeDom.body.style.overflow).toBe('auto');
  });

  it('does nothing to the page when there is no document, as on native', () => {
    const release = acquireScrollLock();

    expect(() => release()).not.toThrow();
  });

  it('moves native focus to the heading tag when one is available', () => {
    const setFocus = jest
      .spyOn(AccessibilityInfo, 'setAccessibilityFocus')
      .mockImplementation(() => undefined);

    moveFocusIntoOverlay(null, null);

    expect(setFocus).toHaveBeenCalledWith(42);
    setFocus.mockRestore();
  });

  it('focuses the dialog on web and does not touch native focus there', () => {
    fakeDom = installFakeDocument();
    const setFocus = jest
      .spyOn(AccessibilityInfo, 'setAccessibilityFocus')
      .mockImplementation(() => undefined);
    const dialog = { focus: jest.fn() };

    moveFocusIntoOverlay(dialog, null);

    expect(dialog.focus).toHaveBeenCalledTimes(1);
    expect(setFocus).not.toHaveBeenCalled();
    setFocus.mockRestore();
  });
});
