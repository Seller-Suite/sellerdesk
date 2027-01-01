import { z } from 'zod';

import {
  CHANNEL_STATES,
  INBOX_CHANNEL_TYPES,
  RECEIPT_STATES,
  WEBHOOK_KINDS,
} from './inbox/constants';

/** The closed set of failure reasons a receipt can carry; anything else is reported as `other`, never echoed. */
export const RECEIPT_ERROR_CODES = [
  'invalid_receipt',
  'lease_expired',
  'status_held',
  'identity_held',
  'other',
] as const;

/** Readiness checks in display order. `providerPermissions` and `appReview` need live Meta calls, so they are never evaluated here. */
export const READINESS_CHECK_KEYS = [
  'webhookVerifyToken',
  'appSecret',
  'secretsEncryption',
  'receiveLoop',
  'channelConnected',
  'receiptBacklog',
  'deadReceipts',
  'providerPermissions',
  'appReview',
] as const;

export const READINESS_CHECK_STATES = ['ok', 'attention', 'not_checked'] as const;

/** Checks that need a live Meta call; only these decide how far the provider side is verified. */
export const PROVIDER_READINESS_CHECK_KEYS = ['providerPermissions', 'appReview'] as const;

/**
 * The verdict. `local_checks_passed` means every check SellerDesk can make itself passed; it never
 * means Meta is verified. `ready` is reserved for a snapshot whose provider checks were all evaluated ok.
 */
export const READINESS_OVERALL_STATES = ['attention', 'local_checks_passed', 'ready'] as const;

/** How far the Meta side was verified: none of it, some of it, or all of it. */
export const PROVIDER_VERIFICATION_STATES = ['unverified', 'partial', 'verified'] as const;

/** The most recent dead receipts a snapshot lists. */
export const RECEIPT_HEALTH_RECENT_DEAD_LIMIT = 20;

/** A count of rows; a snapshot never carries more detail than a number per closed category. */
const countSchema = z.int().min(0);

/** Builds a strict object with one count for every member of a closed list. */
function countsFor<const Keys extends readonly [string, ...string[]]>(keys: Keys) {
  return z.strictObject(
    Object.fromEntries(keys.map((key) => [key, countSchema])) as Record<
      Keys[number],
      typeof countSchema
    >
  );
}

const receiptHealthObjectSchema = z.strictObject({
  /** The caller's own workspace, so a client can reject a body that belongs to another workspace. */
  workspaceId: z.uuid(),
  generatedAt: z.iso.datetime(),
  overall: z.enum(READINESS_OVERALL_STATES),
  providerVerification: z.enum(PROVIDER_VERIFICATION_STATES),
  receipts: z.strictObject({
    byStatus: countsFor(RECEIPT_STATES),
    byEventType: countsFor(WEBHOOK_KINDS),
    bySource: countsFor(INBOX_CHANNEL_TYPES),
    failedByError: countsFor(RECEIPT_ERROR_CODES),
    deadByError: countsFor(RECEIPT_ERROR_CODES),
    oldestUnfinishedAgeSeconds: countSchema.nullable(),
    lastProcessedAt: z.iso.datetime().nullable(),
  }),
  recentDead: z
    .array(
      z.strictObject({
        source: z.enum(INBOX_CHANNEL_TYPES),
        eventType: z.enum(WEBHOOK_KINDS),
        errorCode: z.enum(RECEIPT_ERROR_CODES),
        attempts: countSchema,
        receivedAt: z.iso.datetime(),
        parkedAt: z.iso.datetime(),
      })
    )
    .max(RECEIPT_HEALTH_RECENT_DEAD_LIMIT),
  channels: z.strictObject({
    total: countSchema,
    byStatus: countsFor(CHANNEL_STATES),
  }),
  checks: z.array(
    z.strictObject({
      key: z.enum(READINESS_CHECK_KEYS),
      state: z.enum(READINESS_CHECK_STATES),
    })
  ),
});

/** How far the provider checks verify Meta, from the states of exactly the closed provider checks. */
function providerVerificationFromStates(
  states: readonly ReadinessCheckState[]
): ProviderVerification {
  const verified = states.filter((state) => state === 'ok').length;
  if (verified === 0) return 'unverified';
  return verified === states.length ? 'verified' : 'partial';
}

/**
 * A body can never claim more than its checks show. It must list each closed check exactly once, so a
 * duplicated or missing check cannot stand in for another. Local checks must have been evaluated, the
 * provider verification must match the two provider checks, and the verdict must follow from them:
 * `attention` for any failing check, `ready` only when the provider side is fully verified.
 */
export const receiptHealthSchema = receiptHealthObjectSchema.superRefine((health, context) => {
  const states = new Map<string, ReadinessCheckState>();
  let exact = health.checks.length === READINESS_CHECK_KEYS.length;
  for (const check of health.checks) {
    exact = exact && !states.has(check.key);
    states.set(check.key, check.state);
  }
  exact = exact && READINESS_CHECK_KEYS.every((key) => states.has(key));
  if (!exact) {
    context.addIssue({
      code: 'custom',
      path: ['checks'],
      message: 'checks must list every readiness check exactly once',
    });
    return;
  }
  const providerKeys: readonly string[] = PROVIDER_READINESS_CHECK_KEYS;
  const local = health.checks.filter((check) => !providerKeys.includes(check.key));
  const provider = health.checks.filter((check) => providerKeys.includes(check.key));
  if (local.some((check) => check.state === 'not_checked')) {
    context.addIssue({
      code: 'custom',
      path: ['checks'],
      message: 'local checks are always evaluated',
    });
  }
  const verification = providerVerificationFromStates(provider.map((check) => check.state));
  if (health.providerVerification !== verification) {
    context.addIssue({
      code: 'custom',
      path: ['providerVerification'],
      message: 'providerVerification does not match the provider checks',
    });
  }
  const expected: ReadinessOverall = health.checks.some((check) => check.state === 'attention')
    ? 'attention'
    : verification === 'verified'
      ? 'ready'
      : 'local_checks_passed';
  if (health.overall !== expected) {
    context.addIssue({
      code: 'custom',
      path: ['overall'],
      message: 'overall does not follow from the checks',
    });
  }
});

export type ReceiptErrorCode = (typeof RECEIPT_ERROR_CODES)[number];
export type ReadinessCheckKey = (typeof READINESS_CHECK_KEYS)[number];
export type ReadinessCheckState = (typeof READINESS_CHECK_STATES)[number];
export type ReadinessOverall = (typeof READINESS_OVERALL_STATES)[number];
export type ProviderVerification = (typeof PROVIDER_VERIFICATION_STATES)[number];
export type ReceiptHealth = z.infer<typeof receiptHealthSchema>;

/** Private read precondition, not an identity supplied by the client. */
export const actorBoundReceiptHealthRequestSchema = z.strictObject({ expectedMemberId: z.uuid() });
/** The actual server-validated member; the health projection already identifies the workspace. */
export const actorBoundReceiptHealthResponseSchema = z.strictObject({
  memberId: z.uuid(),
  health: receiptHealthSchema,
});
export type ActorBoundReceiptHealthRequest = z.infer<typeof actorBoundReceiptHealthRequestSchema>;
export type ActorBoundReceiptHealthResponse = z.infer<typeof actorBoundReceiptHealthResponseSchema>;
