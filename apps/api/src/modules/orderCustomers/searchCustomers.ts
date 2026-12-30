import {
  CUSTOMER_PICKER_LIMIT,
  customerPickerBodySchema,
  customerPickerResponseSchema,
  isWorkspaceRole,
  roleHasPermission,
  WorkspaceStatus,
  type CustomerPickerResponse,
} from '@repo/contracts';
import { customers, workspaceMembers, workspaces, type Database } from '@repo/database';
import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { ORDER_READ_TRANSACTION } from '../orders/constants';
import { OrderRequestError } from '../orders/errors';
import { CUSTOMER_PICKER_PERMISSIONS } from './constants';
import type { CustomerPickerRequest } from './types';

const uuid = z.uuid();

/** Makes every metacharacter literal, including the chosen SQL escape character. */
function contains(text: string): string {
  return '%' + text.replace(/[!%_]/g, '!$&') + '%';
}

/** Accepts a phone-like fragment of at least three digits with common display separators. */
function phoneFragment(text: string): string | null {
  if (!/^[+0-9(). -]+$/.test(text)) return null;
  const digits = text.replace(/[^0-9]/g, '');
  return digits.length >= 3 && digits.length <= 15 ? digits : null;
}

/** Reads a small, tenant-bound set of current customers only for an active member with all required permissions. */
export async function searchOrderCustomers(
  db: Database,
  { workspaceId, memberId, userId, permissions, body }: CustomerPickerRequest
): Promise<CustomerPickerResponse> {
  if (
    ![workspaceId, memberId, userId].every((id) => uuid.safeParse(id).success) ||
    !CUSTOMER_PICKER_PERMISSIONS.every((permission) => permissions.includes(permission))
  ) {
    throw new OrderRequestError('forbidden');
  }
  const input = customerPickerBodySchema.safeParse(body);
  if (!input.success) throw new OrderRequestError('validation_failed');

  return db.transaction(async (tx) => {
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
      !CUSTOMER_PICKER_PERMISSIONS.every((permission) => roleHasPermission(role, permission))
    ) {
      throw new OrderRequestError('forbidden');
    }
    const text = input.data.search;
    const digits = phoneFragment(text);
    const byName = sql`${customers.displayName} ilike ${contains(text)} escape '!'`;
    const byPhone = digits
      ? sql`${customers.phoneE164} ilike ${contains(digits)} escape '!'`
      : undefined;
    const rows = await tx
      .select({
        customerId: customers.id,
        displayName: customers.displayName,
        phoneLast4: sql<string | null>`right(${customers.phoneE164}, 4)`,
      })
      .from(customers)
      .where(
        and(eq(customers.workspaceId, workspaceId), isNull(customers.erasedAt), or(byName, byPhone))
      )
      .orderBy(asc(customers.displayName), asc(customers.id))
      .limit(CUSTOMER_PICKER_LIMIT + 1);

    return customerPickerResponseSchema.parse({
      items: rows.slice(0, CUSTOMER_PICKER_LIMIT),
      hasMore: rows.length > CUSTOMER_PICKER_LIMIT,
    });
  }, ORDER_READ_TRANSACTION);
}
