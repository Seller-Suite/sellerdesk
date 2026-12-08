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
};

// Props of one action row inside the menu.
export type MenuRowProps = {
  item: MenuItem;
  onSelect: () => void;
};
