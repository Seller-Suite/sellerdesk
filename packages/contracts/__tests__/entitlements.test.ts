import {
  ENTITLEMENT_ANCHORS,
  ENTITLEMENT_KEYS,
  ENTITLEMENT_PERIODS,
  FEATURE_ENTITLEMENT_KEYS,
  LIMIT_ENTITLEMENT_KEYS,
} from '../src';

describe('entitlement registry', () => {
  it('matches docs/unified-inbox/07 §3', () => {
    expect(LIMIT_ENTITLEMENT_KEYS).toEqual([
      'workspaces.max',
      'members.max',
      'channels.max',
      'quickReplies.max',
      'products.max',
      'orders.max',
    ]);
    expect(FEATURE_ENTITLEMENT_KEYS).toEqual([
      'inbox.enabled',
      'channel.whatsapp',
      'channel.instagram',
    ]);
  });

  it('has no duplicate keys and covers both kinds', () => {
    expect(new Set(ENTITLEMENT_KEYS).size).toBe(ENTITLEMENT_KEYS.length);
    expect(ENTITLEMENT_KEYS).toHaveLength(
      LIMIT_ENTITLEMENT_KEYS.length + FEATURE_ENTITLEMENT_KEYS.length
    );
  });

  it('lists the order periods and anchors', () => {
    expect(ENTITLEMENT_PERIODS).toEqual(['day', 'week', 'month', 'year', 'lifetime']);
    expect(ENTITLEMENT_ANCHORS).toEqual(['calendar', 'subscription']);
  });
});
