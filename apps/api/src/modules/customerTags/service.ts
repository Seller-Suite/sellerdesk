import {
  addCustomerTagInputSchema,
  canonicalCustomerTagName,
  CUSTOMER_TAG_PAGE_SIZE,
  customerTagMutationSchema,
  customerTagPageSchema,
  isWorkspaceRole,
  removeCustomerTagInputSchema,
  roleHasPermission,
  workspaceTagPageSchema,
  WorkspaceStatus,
  type CustomerTag,
  type CustomerTagMutation,
  type CustomerTagPage,
  type CustomerTagSelection,
  type WorkspaceTagPage,
} from '@repo/contracts';
import {
  customers,
  customerTags,
  tags,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { TAG_READ_PERMISSION, TAG_WRITE_PERMISSION } from './constants';
import { CustomerTagError } from './errors';
import type {
  CustomerTagReadRequest,
  TagReadRequest,
  TagRequestActor,
  TagWriteRequest,
} from './types';
import { decodeTagCursor, encodeTagCursor, tagActor } from './utils';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
const uuid = z.uuid();
const readTransaction = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

/** A request may narrow live membership, never grant a role. Writes lock actor and workspace to commit. */
async function authorize(tx: Tx, actor: TagRequestActor, write: boolean): Promise<void> {
  if (
    ![actor.workspaceId, actor.memberId, actor.userId].every((id) => uuid.safeParse(id).success) ||
    !actor.permissions.includes(TAG_READ_PERMISSION) ||
    (write && !actor.permissions.includes(TAG_WRITE_PERMISSION))
  ) {
    throw new CustomerTagError('forbidden');
  }
  // Match the profile writer's lock order. Readers retain one consistent repeatable snapshot.
  if (write) {
    const [workspace] = await tx
      .select({ status: workspaces.status })
      .from(workspaces)
      .where(eq(workspaces.id, actor.workspaceId))
      .for('share');
    if (!workspace || workspace.status !== WorkspaceStatus.ACTIVE)
      throw new CustomerTagError('forbidden');
  }
  const query = tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, actor.workspaceId),
        eq(workspaceMembers.id, actor.memberId),
        eq(workspaceMembers.userId, actor.userId),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    );
  const [row] = write ? await query.for('share', { of: workspaceMembers }) : await query;
  if (
    !row ||
    !isWorkspaceRole(row.role) ||
    !roleHasPermission(row.role, TAG_READ_PERMISSION) ||
    (write && !roleHasPermission(row.role, TAG_WRITE_PERMISSION))
  ) {
    throw new CustomerTagError('forbidden');
  }
}

/** Scope the exact active named customer; writes lock this row before modifying its associations. */
async function readCustomerVersion(
  tx: Tx,
  actor: TagRequestActor,
  customerId: string,
  write: boolean
) {
  if (!uuid.safeParse(customerId).success) throw new CustomerTagError('not_found');
  const query = tx
    .select({ version: customers.version })
    .from(customers)
    .where(
      and(
        eq(customers.workspaceId, actor.workspaceId),
        eq(customers.id, customerId),
        isNull(customers.erasedAt)
      )
    );
  const [customer] = write ? await query.for('no key update') : await query;
  if (!customer) throw new CustomerTagError('not_found');
  return customer.version;
}

/** Read a bounded page of workspace suggestions without disclosing names in its cursor. */
export async function listWorkspaceTags(
  db: Database,
  { actor, cursor }: TagReadRequest
): Promise<WorkspaceTagPage> {
  return db.transaction(async (tx) => {
    await authorize(tx, actor, false);
    const after = decodeTagCursor(cursor, actor, null, null);
    const rows = await tx
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .where(
        and(eq(tags.workspaceId, actor.workspaceId), after ? gt(tags.id, after.tagId) : undefined)
      )
      .orderBy(asc(tags.id))
      .limit(CUSTOMER_TAG_PAGE_SIZE + 1);
    const items = rows.slice(0, CUSTOMER_TAG_PAGE_SIZE);
    const last = items.at(-1);
    return workspaceTagPageSchema.parse({
      actor: tagActor(actor),
      items,
      nextCursor:
        rows.length > CUSTOMER_TAG_PAGE_SIZE && last
          ? encodeTagCursor(actor, null, null, last.id)
          : null,
    });
  }, readTransaction);
}

/** Read assigned tags in one current-customer snapshot, scoped to actor and customer revision. */
export async function listCustomerTags(
  db: Database,
  { actor, customerId, cursor }: CustomerTagReadRequest
): Promise<CustomerTagPage> {
  return db.transaction(async (tx) => {
    await authorize(tx, actor, false);
    const customerVersion = await readCustomerVersion(tx, actor, customerId, false);
    const after = decodeTagCursor(cursor, actor, customerId, customerVersion);
    const rows = await tx
      .select({ id: tags.id, name: tags.name })
      .from(customerTags)
      .innerJoin(
        tags,
        and(eq(tags.workspaceId, customerTags.workspaceId), eq(tags.id, customerTags.tagId))
      )
      .where(
        and(
          eq(customerTags.workspaceId, actor.workspaceId),
          eq(customerTags.customerId, customerId),
          after ? gt(tags.id, after.tagId) : undefined
        )
      )
      .orderBy(asc(tags.id))
      .limit(CUSTOMER_TAG_PAGE_SIZE + 1);
    const items = rows.slice(0, CUSTOMER_TAG_PAGE_SIZE);
    const last = items.at(-1);
    return customerTagPageSchema.parse({
      actor: tagActor(actor),
      customerId,
      customerVersion,
      items,
      nextCursor:
        rows.length > CUSTOMER_TAG_PAGE_SIZE && last
          ? encodeTagCursor(actor, customerId, customerVersion, last.id)
          : null,
    });
  }, readTransaction);
}

/** Find an existing scoped tag, or atomically create/reuse its documented NFKC lower-case key. */
async function resolveTag(
  tx: Tx,
  actor: TagRequestActor,
  selection: CustomerTagSelection
): Promise<CustomerTag> {
  if (selection.kind === 'existing') {
    const [existing] = await tx
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .where(and(eq(tags.workspaceId, actor.workspaceId), eq(tags.id, selection.tagId)));
    if (!existing) throw new CustomerTagError('not_found');
    return existing;
  }
  const nameKey = canonicalCustomerTagName(selection.name);
  const [created] = await tx
    .insert(tags)
    .values({
      workspaceId: actor.workspaceId,
      name: selection.name,
      nameKey,
    })
    .onConflictDoNothing({ target: [tags.workspaceId, tags.nameKey] })
    .returning({ id: tags.id, name: tags.name });
  if (created) return created;
  const [existing] = await tx
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(and(eq(tags.workspaceId, actor.workspaceId), eq(tags.nameKey, nameKey)));
  if (!existing) throw new CustomerTagError('version_conflict');
  return existing;
}

/** Advance the existing customer revision only after an actual association change in the same transaction. */
async function advanceVersion(
  tx: Tx,
  actor: TagRequestActor,
  customerId: string,
  version: number
): Promise<number> {
  const [updated] = await tx
    .update(customers)
    .set({
      version: sql`${customers.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(customers.workspaceId, actor.workspaceId),
        eq(customers.id, customerId),
        isNull(customers.erasedAt),
        eq(customers.version, version)
      )
    )
    .returning({ version: customers.version });
  if (!updated) throw new CustomerTagError('version_conflict');
  return updated.version;
}

/** One explicit add under an exact customer version. Stale repeats conflict before any new tag is created. */
export async function addCustomerTag(
  db: Database,
  { actor, customerId, input }: TagWriteRequest
): Promise<CustomerTagMutation> {
  const parsed = addCustomerTagInputSchema.safeParse(input);
  if (!parsed.success) throw new CustomerTagError('validation_failed');
  return db.transaction(async (tx) => {
    await authorize(tx, actor, true);
    const current = await readCustomerVersion(tx, actor, customerId, true);
    if (current !== parsed.data.expectedCustomerVersion)
      throw new CustomerTagError('version_conflict');
    const tag = await resolveTag(tx, actor, parsed.data.tag);
    const [inserted] = await tx
      .insert(customerTags)
      .values({
        workspaceId: actor.workspaceId,
        customerId,
        tagId: tag.id,
        createdByMemberId: actor.memberId,
      })
      .onConflictDoNothing({ target: [customerTags.customerId, customerTags.tagId] })
      .returning({ tagId: customerTags.tagId });
    const version = inserted ? await advanceVersion(tx, actor, customerId, current) : current;
    return customerTagMutationSchema.parse({
      actor: tagActor(actor),
      customerId,
      customerVersion: version,
      tag,
      state: 'linked',
      changed: Boolean(inserted),
    });
  });
}

/** Remove only the customer association, never a workspace tag or another customer's link. */
export async function removeCustomerTag(
  db: Database,
  { actor, customerId, input }: TagWriteRequest,
  tagId: string
): Promise<CustomerTagMutation> {
  const parsed = removeCustomerTagInputSchema.safeParse(input);
  if (!parsed.success || !uuid.safeParse(tagId).success)
    throw new CustomerTagError('validation_failed');
  return db.transaction(async (tx) => {
    await authorize(tx, actor, true);
    const current = await readCustomerVersion(tx, actor, customerId, true);
    if (current !== parsed.data.expectedCustomerVersion)
      throw new CustomerTagError('version_conflict');
    const tag = await resolveTag(tx, actor, { kind: 'existing', tagId });
    const [deleted] = await tx
      .delete(customerTags)
      .where(
        and(
          eq(customerTags.workspaceId, actor.workspaceId),
          eq(customerTags.customerId, customerId),
          eq(customerTags.tagId, tag.id)
        )
      )
      .returning({ tagId: customerTags.tagId });
    const version = deleted ? await advanceVersion(tx, actor, customerId, current) : current;
    return customerTagMutationSchema.parse({
      actor: tagActor(actor),
      customerId,
      customerVersion: version,
      tag,
      state: 'unlinked',
      changed: Boolean(deleted),
    });
  });
}
