import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react-native';

// Names of the icons SellerDesk uses; callers pass a name instead of importing lucide directly.
export type IconName =
  | 'alertCircle'
  | 'alertTriangle'
  | 'arrowLeft'
  | 'arrowRight'
  | 'bell'
  | 'chartColumn'
  | 'check'
  | 'checkCircle'
  | 'chevronDown'
  | 'chevronLeft'
  | 'chevronUp'
  | 'close'
  | 'ellipsis'
  | 'eye'
  | 'eyeOff'
  | 'fileText'
  | 'house'
  | 'info'
  | 'layers'
  | 'mail'
  | 'messageCircle'
  | 'moon'
  | 'package'
  | 'panelLeftClose'
  | 'panelLeftOpen'
  | 'plus'
  | 'search'
  | 'send'
  | 'settings'
  | 'shoppingBag'
  | 'shoppingCart'
  | 'slidersHorizontal'
  | 'sun'
  | 'userRound'
  | 'users'
  | 'zap';

// Supported icon sizes in points; they map to Tailwind size-4, size-5 and size-6.
export type IconSize = 16 | 20 | 24;

/** Props every glyph receives; strokeWidth is optional and defaults to each glyph's Figma stroke. */
export type IconGlyphProps = {
  color: string;
  size: number;
  strokeWidth?: number;
};

/** A drawn glyph component that follows the same props as the lucide icons. */
export type IconGlyph = ComponentType<IconGlyphProps>;

// An icon is either a registered name, a lucide icon component or a custom glyph.
export type IconSource = IconName | LucideIcon | IconGlyph;
