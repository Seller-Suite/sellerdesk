import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  CircleCheck,
  CircleExclamationPoint,
  EyeOff,
  FileText,
  Info,
  Layers,
  Mail,
  MessageCircle,
  Package,
  Search,
  Send,
  ShoppingBag,
  ShoppingCart,
  SlidersHorizontal,
  TriangleExclamationPoint,
  UserRound,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react-native';

import { EyeGlyph, MoonGlyph, SunGlyph } from './glyphs';
import type { IconGlyph, IconName, IconSize } from './types';

// Registry mapping SellerDesk icon names to lucide components or to the Figma glyphs for eye, sun and moon.
export const ICON_BY_NAME: Record<IconName, LucideIcon | IconGlyph> = {
  alertCircle: CircleExclamationPoint,
  alertTriangle: TriangleExclamationPoint,
  arrowLeft: ArrowLeft,
  arrowRight: ArrowRight,
  check: Check,
  checkCircle: CircleCheck,
  chevronDown: ChevronDown,
  chevronLeft: ChevronLeft,
  chevronUp: ChevronUp,
  close: X,
  eye: EyeGlyph,
  eyeOff: EyeOff,
  fileText: FileText,
  info: Info,
  layers: Layers,
  mail: Mail,
  messageCircle: MessageCircle,
  moon: MoonGlyph,
  package: Package,
  search: Search,
  send: Send,
  shoppingBag: ShoppingBag,
  shoppingCart: ShoppingCart,
  slidersHorizontal: SlidersHorizontal,
  sun: SunGlyph,
  userRound: UserRound,
  users: Users,
};

// Box classes that match each icon size so the layout box and the glyph agree; the glyph is centred in the box.
export const ICON_SIZE_CLASSES: Record<IconSize, string> = {
  16: 'size-4 items-center justify-center',
  20: 'size-5 items-center justify-center',
  24: 'size-6 items-center justify-center',
};
