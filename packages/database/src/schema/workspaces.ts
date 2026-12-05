import { WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { users } from './auth';
import { inList } from './utils';

const rowTimestamps = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    status: text('status').notNull().default(WorkspaceStatus.ACTIVE),
    timezone: text('timezone').notNull().default('Asia/Kolkata'),
    ...rowTimestamps(),
  },
  (table) => [
    check('workspaces_name_length', sql`char_length(${table.name}) between 1 and 120`),
    check('workspaces_status_valid', inList('status', Object.values(WorkspaceStatus))),
  ]
).enableRLS();

// Remembers which workspace a caller's idempotency key created, so a retried create returns it.
export const workspaceCreationRequests = pgTable(
  'workspace_creation_requests',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    idempotencyKey: text('idempotency_key').notNull(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.idempotencyKey] }),
    check(
      'workspace_creation_requests_key_length',
      sql`char_length(${table.idempotencyKey}) between 1 and 128`
    ),
  ]
).enableRLS();

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'restrict' }),
    role: text('role').notNull(),
    displayName: text('display_name').notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    ...rowTimestamps(),
  },
  (table) => [
    unique('workspace_members_workspace_id_id_unique').on(table.workspaceId, table.id),
    uniqueIndex('workspace_members_active_user_unique')
      .on(table.workspaceId, table.userId)
      .where(sql`${table.removedAt} is null`),
    index('workspace_members_user_id_idx').on(table.userId),
    check('workspace_members_role_valid', inList('role', Object.values(WorkspaceRole))),
    check(
      'workspace_members_display_name_length',
      sql`char_length(${table.displayName}) between 1 and 120`
    ),
    check(
      'workspace_members_user_or_removed',
      sql`${table.removedAt} is not null or ${table.userId} is not null`
    ),
  ]
).enableRLS();
