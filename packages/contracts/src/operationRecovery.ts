import { z } from 'zod';

export const OPERATION_RECOVERY_KINDS = [
  'manual_order_create',
  'product_create',
  'stock_adjustment',
  'payment_record',
  'refund_record',
] as const;

export const operationRecoveryKindSchema = z.enum(OPERATION_RECOVERY_KINDS);
/** Canonical lower-case UUID v4; generation must use secure random bytes. */
export const operationRecoveryIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
export const operationRecoveryFingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** The entire allowed encrypted device value; no business request or actor data. */
export const operationRecoveryTokenSchema = z.strictObject({
  operationId: operationRecoveryIdSchema,
  fingerprint: operationRecoveryFingerprintSchema,
});

/** Member ID is a precondition, not authority. Workspace comes from route scope. */
export const operationRecoveryReconcileRequestSchema = operationRecoveryTokenSchema.extend({
  expectedMemberId: z.uuid(),
});
export const operationRecoveryPrepareRequestSchema = operationRecoveryReconcileRequestSchema.extend(
  {
    kind: operationRecoveryKindSchema,
  }
);

export const OPERATION_RECOVERY_STATES = [
  'pending',
  'committed',
  'definitive_not_committed',
] as const;
export const operationRecoveryKnownStatusSchema = z.enum(OPERATION_RECOVERY_STATES);
const knownResponseSchema = operationRecoveryTokenSchema.extend({
  kind: operationRecoveryKindSchema,
  status: operationRecoveryKnownStatusSchema,
  workspaceId: z.uuid(),
  memberId: z.uuid(),
});

/** Unknown conveys no server-owned scope or business information. */
const unknownResponseSchema = operationRecoveryTokenSchema.extend({
  status: z.literal('unknown'),
});

export const operationRecoveryResponseSchema = z.union([
  knownResponseSchema,
  unknownResponseSchema,
]);

export type OperationRecoveryKind = z.infer<typeof operationRecoveryKindSchema>;
export type OperationRecoveryToken = z.infer<typeof operationRecoveryTokenSchema>;
export type OperationRecoveryReconcileRequest = z.infer<
  typeof operationRecoveryReconcileRequestSchema
>;
export type OperationRecoveryPrepareRequest = z.infer<typeof operationRecoveryPrepareRequestSchema>;
export type OperationRecoveryKnownStatus = z.infer<typeof operationRecoveryKnownStatusSchema>;
export type OperationRecoveryResponse = z.infer<typeof operationRecoveryResponseSchema>;

/**
 * Exact versioned, salted UTF-8 preimage for a secure SHA-256 adapter.
 * legacyRequestHash must independently come from the feature's canonical request hashing.
 * This helper neither hashes the business body nor establishes actor authority.
 */
export function operationRecoveryFingerprintPreimage(
  kind: OperationRecoveryKind,
  operationId: string,
  legacyRequestHash: string
): string {
  return JSON.stringify([
    'sellerset-operation-recovery-v1',
    operationRecoveryKindSchema.parse(kind),
    operationRecoveryIdSchema.parse(operationId),
    operationRecoveryFingerprintSchema.parse(legacyRequestHash),
  ]);
}

/** Terminal shape alone is not proof: callers must check exact token, scope and current root. */
export function isTerminalOperationRecoveryStatus(
  status: OperationRecoveryResponse['status']
): boolean {
  return status === 'committed' || status === 'definitive_not_committed';
}
