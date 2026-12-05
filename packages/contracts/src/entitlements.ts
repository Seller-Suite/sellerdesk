/** Limit entitlements: an integer of 0 or more, or null meaning "not counted" (docs/unified-inbox/07 §3). */
export const LIMIT_ENTITLEMENT_KEYS = [
  'workspaces.max',
  'members.max',
  'channels.max',
  'quickReplies.max',
  'products.max',
  'orders.max',
] as const;

/** Feature entitlements: a boolean switch per plan. */
export const FEATURE_ENTITLEMENT_KEYS = [
  'inbox.enabled',
  'channel.whatsapp',
  'channel.instagram',
] as const;

/** The whole registry; a key outside it is a configuration error. */
export const ENTITLEMENT_KEYS = [...LIMIT_ENTITLEMENT_KEYS, ...FEATURE_ENTITLEMENT_KEYS] as const;

export type LimitEntitlementKey = (typeof LIMIT_ENTITLEMENT_KEYS)[number];
export type FeatureEntitlementKey = (typeof FEATURE_ENTITLEMENT_KEYS)[number];
export type EntitlementKey = (typeof ENTITLEMENT_KEYS)[number];

/** Periods and anchors that apply only to `orders.max`. */
export const ENTITLEMENT_PERIODS = ['day', 'week', 'month', 'year', 'lifetime'] as const;
export const ENTITLEMENT_ANCHORS = ['calendar', 'subscription'] as const;
