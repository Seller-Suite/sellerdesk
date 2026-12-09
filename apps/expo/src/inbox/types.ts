import type { ThemeColorToken } from '@repo/ui';
import type { ImageSourcePropType } from 'react-native';

// Channels offered on the first-channel screen; Messenger is shown as designed but cannot be connected yet.
export type ConnectChannelKey = 'whatsapp' | 'instagram' | 'messenger';

// One channel card: its brand mark, the name shown on the card and the button, and the colour of its corner motif.
// The motif takes the theme token when the brand has one; motifColor is for a brand that has no token yet.
export type ConnectChannel = {
  key: ConnectChannelKey;
  name: string;
  brandMark: ImageSourcePropType;
  motifToken?: ThemeColorToken;
  motifColor?: string;
};

// Font size and line height of one text element, applied inline because the Figma hero sizes are outside the typography tokens.
export type ConnectTextSize = {
  fontSize: number;
  lineHeight: number;
};

// Sizes of the first-channel screen for one layout: the card layout on wide screens or the row layout on narrow ones.
export type ConnectLayoutMetrics = {
  heading: ConnectTextSize;
  subheading: ConnectTextSize;
  brandMarkSize: number;
};

// Circle of a corner motif, in the motif's own coordinate space.
export type MotifCircle = {
  cx: number;
  cy: number;
};

// Geometry of a corner motif: its box, the shared circle radius and the three overlapping circles.
export type CornerMotifLayout = {
  width: number;
  height: number;
  radius: number;
  circles: readonly MotifCircle[];
};

// Geometry of the footer wave: the box it is drawn in and its path.
export type FooterWaveLayout = {
  width: number;
  height: number;
  path: string;
};
