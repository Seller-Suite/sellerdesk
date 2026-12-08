import { useCallback, useEffect, useState } from 'react';

import type { OverlayBehavior, OverlayBehaviorOptions } from './types';
import { acquireScrollLock, hasWebDocument, isFocusableNode, readFocusedElement } from './utils';

// Dismissal behaviour shared by Modal and BottomSheet: the close request for Escape (web) and the back button (Android), scroll lock on web, and focus return.
export function useOverlayBehavior({ isOpen, onClose }: OverlayBehaviorOptions): OverlayBehavior {
  const [wasOpen, setWasOpen] = useState(false);
  const [opener, setOpener] = useState<Element | null>(null);

  // Records the focused element during render, when the closed-to-open change is seen, so autofocus inside the overlay cannot overwrite it.
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) setOpener(readFocusedElement());
  }

  // Returns focus to the recorded opener once the RN Modal has fully dismissed, so the focus trap is already released.
  const restoreOpenerFocus = useCallback(() => {
    if (hasWebDocument() && isFocusableNode(opener) && document.contains(opener)) {
      opener.focus();
    }
  }, [opener]);

  // Holds the page scroll lock on web for as long as this overlay is open.
  useEffect(() => {
    if (!isOpen) return undefined;
    return acquireScrollLock();
  }, [isOpen]);

  return {
    // The RN Modal raises this request for Escape on web (its keyup handler) and for the back button on Android; it reaches only the top overlay.
    requestClose: onClose,
    restoreOpenerFocus,
  };
}
