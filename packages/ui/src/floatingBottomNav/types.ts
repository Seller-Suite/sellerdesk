import type { IconSource } from '../icon';

// One item of the floating nav; the shell decides which modules exist and passes only those.
// An item with opensMenu (such as More) is a menu button, not a tab; isMenuOpen sets whether its menu is shown.
export type FloatingBottomNavItem = {
  key: string;
  label: string;
  icon: IconSource;
  badgeCount?: number;
  opensMenu?: boolean;
  isMenuOpen?: boolean;
};

// Popup attribute for a menu button; react-native-web forwards it to the DOM, and native ignores it.
export type FloatingBottomNavPopupProps = {
  'aria-haspopup'?: 'menu';
};

// Props of FloatingBottomNav: the tabs, the active key, the selection callback, and the bottom safe-area inset.
export type FloatingBottomNavProps = {
  items: FloatingBottomNavItem[];
  activeKey: string;
  onSelect: (key: string) => void;
  bottomInset?: number;
  accessibilityLabel?: string;
};

// Props of one tab inside the nav.
export type FloatingBottomNavTabProps = {
  item: FloatingBottomNavItem;
  isActive: boolean;
  onSelect: (key: string) => void;
};
