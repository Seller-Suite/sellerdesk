import {
  customerProfileEditPathSchema,
  customerProfileEditRequestSchema,
  customerProfileEditSnapshotSchema,
  customerProfileReadRequestSchema,
  isWorkspaceRole,
  roleHasPermission,
  WorkspaceStatus,
  type CustomerProfileEditSnapshot,
  type Permission,
} from '@repo/contracts';
import {
  customers,
  inboxContacts,
  inboxConversations,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { normalize } from '../inbox/utils';

type Actor = {
  workspaceId: string;
  memberId: string;
  userId: string;
  permissions: readonly Permission[];
};
export type CustomerProfileEditCommand = Actor & { customerId: string; input: unknown };
export type CustomerProfileEditResult =
  | { status: 'ok'; profile: CustomerProfileEditSnapshot }
  | { status: 'forbidden' | 'not_found' | 'invalid' | 'conflict' };
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** The verified session user and membership must still match an active workspace and the stored role. */
async function authorize(tx: Tx, actor: Actor) {
  if (
    ![actor.workspaceId, actor.memberId, actor.userId].every((id) => z.uuid().safeParse(id).success)
  )
    return 'not_found' as const;
  if (!actor.permissions.includes('inbox.read') || !actor.permissions.includes('customers.write'))
    return 'forbidden' as const;
  const [workspace] = await tx
    .select({ status: workspaces.status })
    .from(workspaces)
    .where(eq(workspaces.id, actor.workspaceId))
    .for('share');
  if (!workspace || workspace.status !== WorkspaceStatus.ACTIVE) return 'not_found' as const;
  const [member] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, actor.workspaceId),
        eq(workspaceMembers.id, actor.memberId),
        eq(workspaceMembers.userId, actor.userId),
        isNull(workspaceMembers.removedAt)
      )
    )
    .for('share');
  if (!member) return 'not_found' as const;
  return isWorkspaceRole(member.role) &&
    roleHasPermission(member.role, 'inbox.read') &&
    roleHasPermission(member.role, 'customers.write')
    ? ('ok' as const)
    : ('forbidden' as const);
}

/** Refresh only the documented public search projection; never change previews, contact identities or unread state. */
async function refreshRenamedCustomer(
  tx: Tx,
  workspaceId: string,
  customerId: string,
  displayName: string
) {
  const linked = await tx
    .select({ id: inboxContacts.id })
    .from(inboxContacts)
    .where(
      and(eq(inboxContacts.workspaceId, workspaceId), eq(inboxContacts.customerId, customerId))
    )
    .orderBy(asc(inboxContacts.id))
    .for('update', { of: inboxContacts });
  // Lock existing linked conversations deterministically before reading fresh projection inputs.
  // Current message projection owns the same conversation row lock and re-reads the customer name.
  if (!linked.length) return;
  const rows = await tx
    .select({
      id: inboxConversations.id,
      searchText: inboxConversations.searchText,
      preview: inboxConversations.lastMessagePreview,
      name: inboxContacts.displayName,
      handle: inboxContacts.handle,
      phone: inboxContacts.phoneE164,
    })
    .from(inboxConversations)
    .innerJoin(
      inboxContacts,
      and(
        eq(inboxContacts.workspaceId, inboxConversations.workspaceId),
        eq(inboxContacts.channelId, inboxConversations.channelId),
        eq(inboxContacts.id, inboxConversations.contactId)
      )
    )
    .where(
      and(eq(inboxConversations.workspaceId, workspaceId), eq(inboxContacts.customerId, customerId))
    )
    .orderBy(asc(inboxConversations.id))
    .for('update', { of: inboxConversations });

  for (const row of rows) {
    const searchText = normalize(
      [row.name, row.handle, row.phone?.replace(/\D/g, ''), displayName, row.preview].join(' ')
    );
    if (searchText === row.searchText) continue;
    await tx
      .update(inboxConversations)
      .set({
        searchText,
        version: sql`${inboxConversations.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(eq(inboxConversations.workspaceId, workspaceId), eq(inboxConversations.id, row.id))
      );
  }
}

/** Edit only an existing live customer, with a version CAS, in one actor-bound transaction. */
export async function updateCustomerProfile(
  db: Database,
  command: CustomerProfileEditCommand
): Promise<CustomerProfileEditResult> {
  const input = customerProfileEditRequestSchema.safeParse(command.input);
  // Parse only actual path keys; reject every unapproved request field via the separate strict body schema.
  const normalizedPath = customerProfileEditPathSchema.safeParse({
    workspaceId: command.workspaceId,
    customerId: command.customerId,
  });
  if (!normalizedPath.success) return { status: 'not_found' };
  if (!input.success) return { status: 'invalid' };
  if (
    input.data.expectedMemberId !== command.memberId ||
    input.data.expectedUserId !== command.userId
  )
    return { status: 'not_found' };
  const { workspaceId, customerId, memberId } = command;
  return db.transaction(async (tx) => {
    const auth = await authorize(tx, command);
    if (auth !== 'ok') return { status: auth };
    const currentFilter = and(
      eq(customers.workspaceId, workspaceId),
      eq(customers.id, customerId),
      isNull(customers.erasedAt)
    );
    const [current] = await tx
      .select({
        displayName: customers.displayName,
        locationLabel: customers.locationLabel,
        version: customers.version,
      })
      .from(customers)
      .where(currentFilter)
      .for('no key update');
    if (!current) return { status: 'not_found' };
    if (current.version !== input.data.expectedVersion) return { status: 'conflict' };
    const displayName = input.data.displayName ?? current.displayName;
    const locationLabel =
      input.data.locationLabel !== undefined ? input.data.locationLabel : current.locationLabel;
    const changed = displayName !== current.displayName || locationLabel !== current.locationLabel;
    if (changed) {
      if (current.version === 2_147_483_647) return { status: 'conflict' };
      const [updated] = await tx
        .update(customers)
        .set({
          displayName,
          locationLabel,
          version: current.version + 1,
          updatedAt: new Date(),
        })
        .where(and(currentFilter, eq(customers.version, current.version)))
        .returning({ id: customers.id });
      if (!updated) throw new Error('Customer profile CAS failed after row lock.');
      if (displayName !== current.displayName) {
        await refreshRenamedCustomer(tx, workspaceId, customerId, displayName);
      }
    }
    return {
      status: 'ok',
      profile: customerProfileEditSnapshotSchema.parse({
        workspaceId,
        customerId,
        memberId,
        userId: command.userId,
        displayName,
        locationLabel,
        version: current.version + Number(changed),
      }),
    };
  });
}

/** A fresh, narrow private edit snapshot. This is intentionally not the public directory detail. */
export async function readCustomerProfile(
  db: Database,
  command: CustomerProfileEditCommand
): Promise<CustomerProfileEditResult> {
  const path = customerProfileEditPathSchema.safeParse({
    workspaceId: command.workspaceId,
    customerId: command.customerId,
  });
  const body = customerProfileReadRequestSchema.safeParse(command.input);
  if (!path.success) return { status: 'not_found' };
  if (!body.success) return { status: 'invalid' };
  if (
    body.data.expectedMemberId !== command.memberId ||
    body.data.expectedUserId !== command.userId
  )
    return { status: 'not_found' };
  return db.transaction(
    async (tx) => {
      const auth = await authorize(tx, command);
      if (auth !== 'ok') return { status: auth };
      const [row] = await tx
        .select({
          displayName: customers.displayName,
          locationLabel: customers.locationLabel,
          version: customers.version,
        })
        .from(customers)
        .where(
          and(
            eq(customers.workspaceId, command.workspaceId),
            eq(customers.id, command.customerId),
            isNull(customers.erasedAt)
          )
        );
      if (!row) return { status: 'not_found' };
      return {
        status: 'ok',
        profile: customerProfileEditSnapshotSchema.parse({
          ...row,
          workspaceId: command.workspaceId,
          customerId: command.customerId,
          memberId: command.memberId,
          userId: command.userId,
        }),
      };
    },
    { isolationLevel: 'repeatable read' }
  );
}
