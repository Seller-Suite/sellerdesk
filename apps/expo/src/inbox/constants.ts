import { desktopDensity, space, typography } from '@repo/theme';
import { InstagramIcon, MessengerIcon, WhatsAppIcon } from '@repo/ui';

import { inboxStrings } from './strings';
import type {
  ConnectChannel,
  ConnectLayoutMetrics,
  ConnectTextSize,
  CornerMotifLayout,
  FooterWaveLayout,
} from './types';

// Channel cards in display order. WhatsApp and Instagram take their corner motif colour from the channel tokens;
// Messenger has no token yet, so it keeps the brand colour from the Figma motif.
export const CONNECT_CHANNELS: readonly ConnectChannel[] = [
  {
    key: 'whatsapp',
    name: inboxStrings.channelWhatsapp,
    BrandIcon: WhatsAppIcon,
    motifToken: 'channelWhatsapp',
  },
  {
    key: 'instagram',
    name: inboxStrings.channelInstagram,
    BrandIcon: InstagramIcon,
    motifToken: 'channelInstagram',
  },
  {
    key: 'messenger',
    name: inboxStrings.channelMessenger,
    BrandIcon: MessengerIcon,
    motifColor: '#0066FF',
  },
];

// Tablet and laptop cards share compact sizing on web and native.
export const WIDE_CONNECT_METRICS: ConnectLayoutMetrics = {
  heading: { fontSize: desktopDensity.type.hero, lineHeight: desktopDensity.leading.hero },
  subheading: typography.bodyCompact,
  brandMarkSize: 56,
};
export const NARROW_CONNECT_METRICS: ConnectLayoutMetrics = {
  heading: typography.heading,
  subheading: typography.bodyCompact,
  brandMarkSize: 44,
};

export const WIDE_CHANNEL_NAME_SIZE: ConnectTextSize = typography.title;
export const WIDE_CONNECT_LABEL_SIZE: ConnectTextSize = typography.label;
export const NARROW_CHANNEL_NAME_SIZE: ConnectTextSize = typography.title;
export const WIDE_CARD_STYLE = { minHeight: 224, padding: desktopDensity.card.padding };
export const NARROW_ROW_STYLE = { minHeight: 84, padding: space.md };
export const WIDE_CONNECT_BUTTON_HEIGHT = desktopDensity.control.large;
export const NARROW_CONNECT_BUTTON_WIDTH = 92;

// Corner motifs: three overlapping translucent circles in the top-right corner of a card.
export const CORNER_MOTIF_OPACITY = 0.12;
export const WIDE_CORNER_MOTIF: CornerMotifLayout = {
  width: 142,
  height: 90,
  radius: 48,
  circles: [
    { cx: 36, cy: 36 },
    { cx: 76, cy: 13 },
    { cx: 116, cy: 36 },
  ],
};
export const NARROW_CORNER_MOTIF: CornerMotifLayout = {
  width: 100,
  height: 62,
  radius: 33,
  circles: [
    { cx: 21, cy: 21 },
    { cx: 49, cy: -2 },
    { cx: 77, cy: 21 },
  ],
};

// Footer wave: the lavender accent surface at half opacity along the bottom edge, stretched to the screen width.
export const FOOTER_WAVE_OPACITY = 0.5;
export const WIDE_FOOTER_WAVE: FooterWaveLayout = {
  width: 1380,
  height: 180,
  path: 'M0 42.938C220 24.6631 330 161.725 600 111.469C860 74.9192 1000 -34.7304 1380 10.9569V180H0V42.938Z',
};
export const NARROW_FOOTER_WAVE: FooterWaveLayout = {
  width: 470,
  height: 180,
  path: 'M0 22.7858C100 -16.5177 125 111.219 250 76.8282C350 62.0894 390 -16.5177 470 3.13408V180H0V22.7858Z',
};
