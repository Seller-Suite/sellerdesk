import {
  Check,
  CircleCheck,
  CircleExclamationPoint,
  Eye,
  EyeOff,
  Info,
  TriangleExclamationPoint,
  X,
  type LucideIcon,
} from 'lucide-react-native';

import type { IconName, IconSize } from './types';

// Registry mapping SellerDesk icon names to lucide components.
export const ICON_BY_NAME: Record<IconName, LucideIcon> = {
  alertCircle: CircleExclamationPoint,
  alertTriangle: TriangleExclamationPoint,
  check: Check,
  checkCircle: CircleCheck,
  close: X,
  eye: Eye,
  eyeOff: EyeOff,
  info: Info,
};

// Box classes that match each icon size so the layout box and the glyph agree.
export const ICON_SIZE_CLASSES: Record<IconSize, string> = {
  16: 'size-4',
  20: 'size-5',
  24: 'size-6',
};
