import { OPERATION_RECOVERY_KINDS, OPERATION_RECOVERY_STATES } from '@repo/contracts';
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { inList } from './utils';
import { workspaceMembers, workspaces } from './workspaces';

/**
 * A minimal operation registration/fence. No business input, result id, account email,
 * raw user id, expiry or provider data is retained. The initiating live user/member tuple
 * is bound by the domain-separated actor digest and checked by the service. The digest
 * is pseudonymous, not anonymous; member IDs are retained. Retention and abandonment
 * policy must be resolved before the production writer/recovery gate is activated.
 */
export const operationRecoveryReceipts = pgTable(
  'operation_recovery_receipts',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    operationId: uuid('operation_id').notNull(),
    memberId: uuid('member_id').notNull(),
    actorHash: text('actor_hash').notNull(),
    fingerprint: text('fingerprint').notNull(),
    kind: text('kind', {
      enum: OPERATION_RECOVERY_KINDS,
    }).notNull(),
    status: text('status', { enum: OPERATION_RECOVERY_STATES }).notNull(),
  },
  (t) => [
    primaryKey({
      name: 'operation_recovery_receipts_pk',
      columns: [t.workspaceId, t.operationId],
    }),
    foreignKey({
      name: 'operation_recovery_receipts_member_fk',
      columns: [t.workspaceId, t.memberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    uniqueIndex('operation_recovery_receipts_pending_scope_idx')
      .on(t.workspaceId, t.memberId, t.actorHash, t.kind)
      .where(sql`status = 'pending'`),
    check(
      'operation_recovery_receipts_uuid_v4',
      sql`operation_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'`
    ),
    check('operation_recovery_receipts_actor_hash', sql`actor_hash ~ '^[0-9a-f]{64}$'`),
    check('operation_recovery_receipts_fingerprint', sql`fingerprint ~ '^[0-9a-f]{64}$'`),
    check('operation_recovery_receipts_kind', inList('kind', OPERATION_RECOVERY_KINDS)),
    check('operation_recovery_receipts_status', inList('status', OPERATION_RECOVERY_STATES)),
  ]
).enableRLS();
