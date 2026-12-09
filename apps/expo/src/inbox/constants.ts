import instagramBrandMark from '../../assets/images/channels/instagram.png';
import messengerBrandMark from '../../assets/images/channels/messenger.png';
import whatsappBrandMark from '../../assets/images/channels/whatsapp.png';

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
    brandMark: whatsappBrandMark,
    motifToken: 'channelWhatsapp',
  },
  {
    key: 'instagram',
    name: inboxStrings.channelInstagram,
    brandMark: instagramBrandMark,
    motifToken: 'channelInstagram',
  },
  {
    key: 'messenger',
    name: inboxStrings.channelMessenger,
    brandMark: messengerBrandMark,
    motifColor: '#0066FF',
  },
];

// Sizes per layout from the Figma frames. The hero type of the wide layout is larger than the typography tokens, so it is set inline.
export const WIDE_CONNECT_METRICS: ConnectLayoutMetrics = {
  heading: { fontSize: 44, lineHeight: 55 },
  subheading: { fontSize: 26, lineHeight: 33 },
  brandMarkSize: 72,
};
export const NARROW_CONNECT_METRICS: ConnectLayoutMetrics = {
  heading: { fontSize: 28, lineHeight: 35 },
  subheading: { fontSize: 18, lineHeight: 23 },
  brandMarkSize: 44,
};

// Channel name and Connect label sizes of the wide card, then the channel name size of the narrow row, which keeps the label variant on its button.
export const WIDE_CHANNEL_NAME_SIZE: ConnectTextSize = { fontSize: 32, lineHeight: 40 };
export const WIDE_CONNECT_LABEL_SIZE: ConnectTextSize = { fontSize: 24, lineHeight: 30 };
export const NARROW_CHANNEL_NAME_SIZE: ConnectTextSize = { fontSize: 22, lineHeight: 28 };

// Card height on wide screens and row height on narrow ones, from the Figma frames.
export const WIDE_CARD_HEIGHT = 314;
export const NARROW_ROW_HEIGHT = 100;

// Height of the Connect button on the wide card and width of the outlined Connect pill on the narrow row.
export const WIDE_CONNECT_BUTTON_HEIGHT = 60;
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
