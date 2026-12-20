import {
  NARROW_CONNECT_METRICS,
  NARROW_CORNER_MOTIF,
  NARROW_FOOTER_WAVE,
  WIDE_CONNECT_METRICS,
  WIDE_CORNER_MOTIF,
  WIDE_FOOTER_WAVE,
} from '@/inbox/constants';
import {
  buildConnectAccessibilityLabel,
  buildConnectComingSoonMessage,
  resolveConnectMetrics,
  resolveCornerMotif,
  resolveFooterWave,
} from '@/inbox/utils';

describe('buildConnectAccessibilityLabel', () => {
  it('names the Connect button after its channel so the three buttons are told apart', () => {
    expect(buildConnectAccessibilityLabel('WhatsApp')).toBe('Connect WhatsApp');
    expect(buildConnectAccessibilityLabel('Messenger')).toBe('Connect Messenger');
  });
});

describe('buildConnectComingSoonMessage', () => {
  it('says that connecting the named channel is coming soon', () => {
    expect(buildConnectComingSoonMessage('Instagram')).toBe('Connecting Instagram is coming soon.');
  });
});

describe('resolveConnectMetrics', () => {
  it('returns the wide metrics on wide screens and the narrow metrics otherwise', () => {
    expect(resolveConnectMetrics(true)).toBe(WIDE_CONNECT_METRICS);
    expect(resolveConnectMetrics(false)).toBe(NARROW_CONNECT_METRICS);
  });
});

describe('resolveCornerMotif', () => {
  it('returns the wide corner motif on wide screens and the narrow one otherwise', () => {
    expect(resolveCornerMotif(true)).toBe(WIDE_CORNER_MOTIF);
    expect(resolveCornerMotif(false)).toBe(NARROW_CORNER_MOTIF);
  });
});

describe('resolveFooterWave', () => {
  it('returns the wide footer wave on wide screens and the narrow one otherwise', () => {
    expect(resolveFooterWave(true)).toBe(WIDE_FOOTER_WAVE);
    expect(resolveFooterWave(false)).toBe(NARROW_FOOTER_WAVE);
  });
});
