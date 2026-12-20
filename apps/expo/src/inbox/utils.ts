import { inboxStrings } from './strings';
import {
  NARROW_CONNECT_METRICS,
  NARROW_CORNER_MOTIF,
  NARROW_FOOTER_WAVE,
  WIDE_CONNECT_METRICS,
  WIDE_CORNER_MOTIF,
  WIDE_FOOTER_WAVE,
} from './constants';
import type { ConnectLayoutMetrics, CornerMotifLayout, FooterWaveLayout } from './types';

// Accessible name of a Connect button, so each of the three identical "Connect" labels says which channel it is for.
export function buildConnectAccessibilityLabel(channelName: string): string {
  return `${inboxStrings.connectLabel} ${channelName}`;
}

// Message shown when someone taps Connect before the connect flow exists.
export function buildConnectComingSoonMessage(channelName: string): string {
  return inboxStrings.connectComingSoon(channelName);
}

// Text and mark sizes for the card layout on wide screens or the row layout on narrow ones.
export function resolveConnectMetrics(isWide: boolean): ConnectLayoutMetrics {
  return isWide ? WIDE_CONNECT_METRICS : NARROW_CONNECT_METRICS;
}

// Corner motif geometry for the card layout on wide screens or the row layout on narrow ones.
export function resolveCornerMotif(isWide: boolean): CornerMotifLayout {
  return isWide ? WIDE_CORNER_MOTIF : NARROW_CORNER_MOTIF;
}

// Footer wave geometry for wide or narrow screens.
export function resolveFooterWave(isWide: boolean): FooterWaveLayout {
  return isWide ? WIDE_FOOTER_WAVE : NARROW_FOOTER_WAVE;
}
