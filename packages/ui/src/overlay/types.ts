import type { ComponentRef, RefObject } from 'react';
import type { View } from 'react-native';

// Open state and close callback that the shared overlay behaviour needs from a Modal or BottomSheet.
export type OverlayBehaviorOptions = {
  isOpen: boolean;
  onClose: () => void;
};

// What the shared behaviour returns: the close request the RN Modal raises (Escape on web, back on Android) and the focus restore for it to call.
export type OverlayBehavior = {
  requestClose: () => void;
  restoreOpenerFocus: () => void;
};

// Anything the browser can focus; checked at runtime before focus is moved, because native refs have no focus method.
export type FocusableNode = {
  focus: () => void;
};

// Props of an overlay header: the title, its ref for native focus, the accessible close label and the close callback.
export type OverlayHeaderProps = {
  title: string;
  headingRef: RefObject<ComponentRef<typeof View> | null>;
  closeLabel: string;
  onClose: () => void;
};
