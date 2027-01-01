import {
  CUSTOMER_SEGMENT_PAGE_SIZE,
  CUSTOMER_SEGMENT_TAG_PAGE_SIZE,
  customerSegmentSearchBodySchema,
  customerSegmentSearchResponseSchema,
  customerSegmentTagsBodySchema,
  customerSegmentTagsResponseSchema,
  isWorkspaceRole,
  roleHasPermission,
  WorkspaceStatus,
  type CustomerSegmentSearchResponse,
  type CustomerSegmentTagsResponse,
  type Permission,
} from '@repo/contracts';
import {
  customers,
  customerTags,
  tags,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, asc, count, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { containsPattern, phoneDigitsFragment } from '../customers/utils';
import { CUSTOMER_SEGMENT_READ_PERMISSION, CUSTOMER_SEGMENT_READ_TRANSACTION } from './constants';
import { CustomerSegmentError } from './errors';
import type { CustomerSegmentSearchRequest, CustomerSegmentTagsRequest } from './types';
import {
  decodeSegmentCursor,
  decodeTagCursor,
  encodeSegmentCursor,
  encodeTagCursor,
} from './utils';

const uuid = z.uuid();
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Returns whether the verified ids are well-formed and the middleware claim includes the read permission. */
function isWellFormedClaim({
  workspaceId,
  memberId,
  userId,
  permissions,
}: CustomerSegmentTagsRequest | CustomerSegmentSearchRequest): boolean {
  return (
    [workspaceId, memberId, userId].every((id) => uuid.safeParse(id).success) &&
    permissions.includes(CUSTOMER_SEGMENT_READ_PERMISSION)
  );
}

/**
 * Re-reads the caller's live membership inside the read transaction and refuses unless the member, the user
 * and the workspace match, the member is active, the workspace is active and the current stored role still
 * grants the permission the request claimed.
 */
async function authorizeLiveMember(
  tx: Transaction,
  {
    workspaceId,
    memberId,
    userId,
  }: { workspaceId: string; memberId: string; userId: string; permissions: readonly Permission[] }
): Promise<void> {
  const [member] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.id, memberId),
        eq(workspaceMembers.userId, userId),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    );
  const role = member?.role;
  if (
    !role ||
    !isWorkspaceRole(role) ||
    !roleHasPermission(role, CUSTOMER_SEGMENT_READ_PERMISSION)
  ) {
    throw new CustomerSegmentError('forbidden');
  }
}

/** Lists one tenant-bound page of the workspace's existing tags with exact counts of current customers. */
export async function listCustomerSegmentTags(
  db: Database,
  request: CustomerSegmentTagsRequest
): Promise<CustomerSegmentTagsResponse> {
  if (!isWellFormedClaim(request)) throw new CustomerSegmentError('forbidden');
  const input = customerSegmentTagsBodySchema.safeParse(request.body);
  if (!input.success) throw new CustomerSegmentError('validation_failed');
  // The previously proved membership must still be the authenticated middleware member. The RR transaction
  // below independently rechecks this actual user, member, workspace and role before reading private rows.
  if (input.data.expectedMemberId.toLowerCase() !== request.memberId.toLowerCase())
    throw new CustomerSegmentError('forbidden');
  const after =
    input.data.cursor === undefined ? null : decodeTagCursor(input.data.cursor, request);
  if (input.data.cursor !== undefined && !after)
    throw new CustomerSegmentError('validation_failed');

  return db.transaction(async (tx) => {
    await authorizeLiveMember(tx, request);
    const rows = await tx
      .select({ tagId: tags.id, name: tags.name })
      .from(tags)
      .where(
        and(
          eq(tags.workspaceId, request.workspaceId),
          after ? sql`(${tags.name}, ${tags.id}) > (${after.name}, ${after.id}::uuid)` : undefined
        )
      )
      .orderBy(asc(tags.name), asc(tags.id))
      .limit(CUSTOMER_SEGMENT_TAG_PAGE_SIZE + 1);
    const page = rows.slice(0, CUSTOMER_SEGMENT_TAG_PAGE_SIZE);
    const counts = page.length
      ? await tx
          .select({ tagId: customerTags.tagId, customerCount: count() })
          .from(customerTags)
          .innerJoin(
            customers,
            and(
              eq(customers.workspaceId, customerTags.workspaceId),
              eq(customers.id, customerTags.customerId)
            )
          )
          .where(
            and(
              eq(customerTags.workspaceId, request.workspaceId),
              inArray(
                customerTags.tagId,
                page.map((row) => row.tagId)
              ),
              isNull(customers.erasedAt)
            )
          )
          .groupBy(customerTags.tagId)
      : [];
    const countByTag = new Map(counts.map((row) => [row.tagId, Number(row.customerCount)]));
    const last = page.at(-1);
    return customerSegmentTagsResponseSchema.parse({
      items: page.map((row) => ({ ...row, customerCount: countByTag.get(row.tagId) ?? 0 })),
      nextCursor:
        rows.length > CUSTOMER_SEGMENT_TAG_PAGE_SIZE && last
          ? encodeTagCursor(request, last.name, last.tagId)
          : null,
    });
  }, CUSTOMER_SEGMENT_READ_TRANSACTION);
}

/**
 * Lists one stable, tenant-bound page of current customers who carry exactly the selected existing tag, with
 * the exact count for the same tag and search read in the same snapshot. A tag outside the workspace is
 * indistinguishable from a missing one.
 */
export async function searchCustomerSegment(
  db: Database,
  request: CustomerSegmentSearchRequest
): Promise<CustomerSegmentSearchResponse> {
  if (!isWellFormedClaim(request)) throw new CustomerSegmentError('forbidden');
  const input = customerSegmentSearchBodySchema.safeParse(request.body);
  if (!input.success) throw new CustomerSegmentError('validation_failed');
  // The previously proved membership must still be the authenticated middleware member. The RR transaction
  // below independently rechecks this actual user, member, workspace and role before reading private rows.
  if (input.data.expectedMemberId.toLowerCase() !== request.memberId.toLowerCase())
    throw new CustomerSegmentError('forbidden');
  const { search, cursor } = input.data;
  const tagId = input.data.tagId.toLowerCase();
  const cursorScope = { ...request, tagId, search };
  const after = cursor === undefined ? null : decodeSegmentCursor(cursor, cursorScope);
  if (cursor !== undefined && !after) throw new CustomerSegmentError('validation_failed');

  return db.transaction(async (tx) => {
    await authorizeLiveMember(tx, request);
    const { workspaceId } = request;
    const [tag] = await tx
      .select({ tagId: tags.id, name: tags.name })
      .from(tags)
      .where(and(eq(tags.workspaceId, workspaceId), eq(tags.id, tagId)));
    if (!tag) throw new CustomerSegmentError('not_found');

    const digits = search ? phoneDigitsFragment(search) : null;
    const matches = search
      ? or(
          sql`${customers.displayName} ilike ${containsPattern(search)} escape '!'`,
          digits
            ? sql`${customers.phoneE164} ilike ${containsPattern(digits)} escape '!'`
            : undefined
        )
      : undefined;
    const segment = and(
      eq(customerTags.workspaceId, workspaceId),
      eq(customerTags.tagId, tagId),
      isNull(customers.erasedAt),
      matches
    );
    const joinCustomer = and(
      eq(customers.workspaceId, customerTags.workspaceId),
      eq(customers.id, customerTags.customerId)
    );

    const [totals] = await tx
      .select({ matchingCount: count() })
      .from(customerTags)
      .innerJoin(customers, joinCustomer)
      .where(segment);
    const rows = await tx
      .select({
        customerId: customers.id,
        displayName: customers.displayName,
        phoneLast4: sql<string | null>`right(${customers.phoneE164}, 4)`,
      })
      .from(customerTags)
      .innerJoin(customers, joinCustomer)
      .where(
        and(
          segment,
          after
            ? sql`(${customers.displayName}, ${customers.id}) > (${after.displayName}, ${after.id}::uuid)`
            : undefined
        )
      )
      .orderBy(asc(customers.displayName), asc(customers.id))
      .limit(CUSTOMER_SEGMENT_PAGE_SIZE + 1);
    const items = rows.slice(0, CUSTOMER_SEGMENT_PAGE_SIZE);
    const last = items.at(-1);
    return customerSegmentSearchResponseSchema.parse({
      tag,
      matchingCount: Number(totals?.matchingCount ?? 0),
      items,
      nextCursor:
        rows.length > CUSTOMER_SEGMENT_PAGE_SIZE && last
          ? encodeSegmentCursor(cursorScope, last.displayName, last.customerId)
          : null,
    });
  }, CUSTOMER_SEGMENT_READ_TRANSACTION);
}
