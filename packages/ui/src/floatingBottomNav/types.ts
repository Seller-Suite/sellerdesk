import type { IconSource } from '../icon';

// One tab of the floating nav; the shell decides which modules exist and passes only those.
export type FloatingBottomNavItem = {
  key: string;
  label: string;
  icon: IconSource;
  badgeCount?: number;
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
