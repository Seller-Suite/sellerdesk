import type { View } from 'react-native';

import type { IconSource } from '../icon';

// One usable action in a Menu; callers omit actions the user cannot take, and disabled rows stay visible but cannot be pressed.
export type MenuItem = {
  key: string;
  label: string;
  onPress: () => void;
  icon?: IconSource;
  destructive?: boolean;
  disabled?: boolean;
};

// Props of Menu: open state, close callback, the actions, and the sheet title that names the menu.
export type MenuProps = {
  isOpen: boolean;
  onClose: () => void;
  items: MenuItem[];
  title: string;
  closeLabel?: string;
  /** On web, render below a sibling trigger in a positioned container. */
  anchorRef?: React.RefObject<View | null>;
};

// Keydown event as react-native-web forwards it; preventDefault is optional because native events and tests may omit it.
export type MenuKeyDownEvent = {
  nativeEvent: { key: string };
  preventDefault?: () => void;
};

// Props of one action row inside the menu: the action, the select callback, the keydown handler and the node registration for focus moves.
export type MenuRowProps = {
  item: MenuItem;
  onKeyDown: (event: MenuKeyDownEvent) => void;
  onSelect: () => void;
  registerNode: (node: View | null) => void;
};
