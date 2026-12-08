import type { ComponentRef } from 'react';
import { AccessibilityInfo, findNodeHandle, View } from 'react-native';

import { OVERLAY_SCROLL_LOCK_OVERFLOW } from './constants';
import type { FocusableNode } from './types';

// Number of open overlays holding the page lock, and the body overflow to restore when the last one closes.
const scrollLockState = { openCount: 0, savedOverflow: '' };

// Reports whether a browser document exists; false on native and in node-based tests.
export function hasWebDocument(): boolean {
  return typeof document !== 'undefined';
}

// Narrows an unknown value to something with a focus method, such as a DOM element rendered by react-native-web.
export function isFocusableNode(node: unknown): node is FocusableNode {
  return (
    typeof node === 'object' && node !== null && 'focus' in node && typeof node.focus === 'function'
  );
}

// Reads the element that currently has DOM focus on web, or null on native and where no document exists.
export function readFocusedElement(): Element | null {
  return hasWebDocument() ? document.activeElement : null;
}

// Locks page scrolling on web while any overlay is open; the returned release must be called once to drop this overlay's share.
export function acquireScrollLock(): () => void {
  if (!hasWebDocument()) return () => undefined;

  // Keeps the body it locked, so the release restores the same element even if the global changes later.
  const lockedBody = document.body;
  if (scrollLockState.openCount === 0) {
    scrollLockState.savedOverflow = lockedBody.style.overflow;
  }
  scrollLockState.openCount += 1;
  lockedBody.style.overflow = OVERLAY_SCROLL_LOCK_OVERFLOW;

  let isReleased = false;

  // Releases this overlay's share of the lock once; repeat calls do nothing.
  return () => {
    if (isReleased) return;
    isReleased = true;
    scrollLockState.openCount -= 1;
    if (scrollLockState.openCount === 0) {
      lockedBody.style.overflow = scrollLockState.savedOverflow;
    }
  };
}

// Moves focus into an open overlay: DOM focus on the dialog on web, and VoiceOver or TalkBack focus on the accessible heading on native.
export function moveFocusIntoOverlay(
  dialog: unknown,
  heading: ComponentRef<typeof View> | null
): void {
  if (hasWebDocument()) {
    if (isFocusableNode(dialog)) dialog.focus();
    return;
  }

  // The dialog container is not an accessible element, so native focus goes to the heading inside it.
  const reactTag = findNodeHandle(heading);
  if (reactTag !== null) {
    AccessibilityInfo.setAccessibilityFocus(reactTag);
  }
}
