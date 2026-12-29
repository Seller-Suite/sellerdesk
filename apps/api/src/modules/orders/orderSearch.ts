import { createHash } from 'node:crypto';
import type { ListOrdersQuery, Permission } from '@repo/contracts';
import { orders } from '@repo/database';
import { sql } from 'drizzle-orm';
import { z } from 'zod';

const searchCursorSchema = z.strictObject({
  v: z.literal(2),
  s: z.int().positive().max(2_147_483_647),
  f: z.string().regex(/^[a-f0-9]{64}$/),
});

/** The token contains only a sequence and a digest binding its search context, not plaintext PII. */
export function orderSearchFingerprint(
  workspaceId: string,
  permissions: readonly Permission[],
  query: ListOrdersQuery,
  search: { text: string; memberId: string; userId: string }
) {
  const { cursor: _cursor, ...filters } = query;
  return createHash('sha256')
    .update(
      JSON.stringify([
        workspaceId.toLowerCase(),
        search.userId.toLowerCase(),
        search.memberId.toLowerCase(),
        [...permissions].sort(),
        Object.entries(filters).sort(([a], [b]) => a.localeCompare(b)),
        search.text,
      ])
    )
    .digest('hex');
}

/** Encodes a search cursor distinct from the compatible legacy list token. */
export function encodeOrderSearchCursor(sequence: number, fingerprint: string) {
  return Buffer.from(JSON.stringify({ v: 2, s: sequence, f: fingerprint })).toString('base64url');
}

/** Refuses legacy, malformed or differently scoped cursors on search. */
export function decodeOrderSearchCursor(token: string, fingerprint: string): number | null {
  try {
    const bytes = Buffer.from(token, 'base64url');
    if (bytes.toString('base64url') !== token) return null;
    const parsed = searchCursorSchema.safeParse(JSON.parse(bytes.toString('utf8')));
    return parsed.success && parsed.data.f === fingerprint ? parsed.data.s : null;
  } catch {
    return null;
  }
}

/** Uses a dedicated escape character: %, _ and the escape itself are literal; backslash is ordinary text. */
function containsPattern(text: string) {
  return '%' + text.replace(/[!%_]/g, '!$&') + '%';
}

/** Recognizes phone-like inputs, preserving at least three digits and ignoring common display separators. */
function phoneDigits(text: string) {
  if (!/^[+0-9(). -]+$/.test(text)) return null;
  const digits = text.replace(/[^0-9]/g, '');
  return digits.length >= 3 && digits.length <= 15 ? digits : null;
}

/**
 * Separate tenant-scoped candidate branches expose trigram indexes; IN is a semijoin, so multiple
 * matching lines or fields never duplicate an order. Customer data is read only from current,
 * non-erased customer rows and only under the existing inbox visibility permission.
 */
export function orderSearchPredicate(workspaceId: string, text: string, canReadCustomers: boolean) {
  const pattern = containsPattern(text);
  const digits = phoneDigits(text);
  const exactOrder = /^ORD-[0-9]{6,10}$/i.test(text)
    ? sql`union all select o.id from orders o where o.workspace_id = ${workspaceId}::uuid and o.order_number = ${text.toUpperCase()}`
    : sql``;
  const customerName = canReadCustomers
    ? sql`union all
      select co.id from customers c
      join orders co on co.workspace_id = c.workspace_id and co.customer_id = c.id
      where c.workspace_id = ${workspaceId}::uuid and c.erased_at is null
        and c.display_name ilike ${pattern} escape '!'`
    : sql``;
  const customerPhone =
    canReadCustomers && digits
      ? sql`union all
      select co.id from customers c
      join orders co on co.workspace_id = c.workspace_id and co.customer_id = c.id
      where c.workspace_id = ${workspaceId}::uuid and c.erased_at is null
        and c.phone_e164 is not null and c.phone_e164 ilike ${containsPattern(digits)} escape '!'`
      : sql``;
  return sql`${orders.id} in (
      select o.id from orders o where o.workspace_id = ${workspaceId}::uuid
        and o.order_number ilike ${pattern} escape '!'
      union all
      select i.order_id from order_items i where i.workspace_id = ${workspaceId}::uuid
        and i.product_name ilike ${pattern} escape '!'
      union all
      select i.order_id from order_items i where i.workspace_id = ${workspaceId}::uuid
        and i.sku ilike ${pattern} escape '!'
      ${exactOrder}
      ${customerName}
      ${customerPhone}
    )`;
}
