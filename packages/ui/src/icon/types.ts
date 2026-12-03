import type { LucideIcon } from 'lucide-react-native';

// Names of the icons SellerDesk uses; callers pass a name instead of importing lucide directly.
export type IconName =
  'alertCircle' | 'alertTriangle' | 'check' | 'checkCircle' | 'close' | 'eye' | 'eyeOff' | 'info';

// Supported icon sizes in points; they map to Tailwind size-4, size-5 and size-6.
export type IconSize = 16 | 20 | 24;

// An icon is either a registered name or a lucide icon component.
export type IconSource = IconName | LucideIcon;
