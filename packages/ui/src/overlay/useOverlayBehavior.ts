import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { Platform } from 'react-native';

import { OVERLAY_ESCAPE_KEY } from './constants';
import type { OverlayBehavior, OverlayBehaviorOptions } from './types';
import { acquireScrollLock, hasWebDocument, isFocusableNode } from './utils';

// Dismissal behaviour shared by Modal and BottomSheet: Escape and scroll lock on web, focus return, and the native back request.
export function useOverlayBehavior({ isOpen, onClose }: OverlayBehaviorOptions): OverlayBehavior {
  const openerRef = useRef<Element | null>(null);

  // Records the element that had focus before the overlay opened; a layout effect runs before the RN Modal moves focus inside.
  useLayoutEffect(() => {
    if (!isOpen || !hasWebDocument()) return;
    openerRef.current = document.activeElement;
  }, [isOpen]);

  // Returns focus to the recorded opener once the RN Modal has fully dismissed, so the focus trap is already released.
  const restoreOpenerFocus = useCallback(() => {
    const opener = openerRef.current;
    openerRef.current = null;
    if (hasWebDocument() && isFocusableNode(opener) && document.contains(opener)) {
      opener.focus();
    }
  }, []);

  // Closes the overlay on Escape while it is open on web; the RN Modal does not handle Escape itself in this setup.
  useEffect(() => {
    if (!isOpen || Platform.OS !== 'web' || !hasWebDocument()) return undefined;

    // Handles one keydown on the document and closes the overlay for Escape only.
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === OVERLAY_ESCAPE_KEY) onClose();
    };

    // Keeps the document it registered on, so the cleanup still works if the global is removed first.
    const registeredDocument = document;
    registeredDocument.addEventListener('keydown', handleKeyDown);
    return () => registeredDocument.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Holds the page scroll lock on web for as long as this overlay is open.
  useEffect(() => {
    if (!isOpen) return undefined;
    return acquireScrollLock();
  }, [isOpen]);

  return {
    // On Android the RN Modal calls this for the hardware back button; on web Escape is handled above instead.
    nativeRequestClose: Platform.OS === 'web' ? undefined : onClose,
    restoreOpenerFocus,
  };
}
