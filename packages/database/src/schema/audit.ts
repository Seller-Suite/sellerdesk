import { AuditAction } from '@repo/contracts';
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { inList } from './utils';

// No foreign keys on purpose: audit rows must outlive a workspace, a user or a member.
export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id'),
    actorUserId: uuid('actor_user_id'),
    actorMemberId: uuid('actor_member_id'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    metadata: jsonb('metadata')
      .notNull()
      .default(sql`'{}'::jsonb`),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('audit_events_workspace_occurred_idx').on(table.workspaceId, table.occurredAt.desc()),
    check('audit_events_action_valid', inList('action', Object.values(AuditAction))),
    // Only account-wide billing actions may omit the workspace; the append-only trigger blocks later fixes.
    check(
      'audit_events_workspace_scoped',
      sql`${table.workspaceId} is not null or ${table.action} like 'billing.%'`
    ),
  ]
).enableRLS();
