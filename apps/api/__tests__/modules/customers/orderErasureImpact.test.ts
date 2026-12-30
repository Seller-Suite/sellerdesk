import { permissionsForRole, WorkspaceRole } from '@repo/contracts';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { previewCustomerOrderErasure } from '../../../src/modules/customers/orderErasureImpact';
import type { Database } from '@repo/database';

const workspaceId = 'a0000000-0000-4000-8000-000000000001';
const customerId = 'a0000000-0000-4000-8000-000000000002';
const memberId = 'a0000000-0000-4000-8000-000000000003';
const userId = 'a0000000-0000-4000-8000-000000000004';
const otherCustomerId = 'a0000000-0000-4000-8000-000000000005';
const context = {
  userId,
  workspace: {
    workspaceId,
    memberId,
    role: WorkspaceRole.ADMIN,
    permissions: permissionsForRole(WorkspaceRole.ADMIN),
  },
};
const counts = {
  orders: '2',
  shippingSnapshots: '2',
  orderNotes: '1',
  internalNotes: '1',
  orderLineSnapshots: '5',
  paymentEntries: '3',
  paymentReferences: '2',
};

describe('read-only customer order erasure impact', () => {
  it('is compatible with the real postgres-js database execute method', () => {
    const preview: (db: Database) => ReturnType<typeof previewCustomerOrderErasure> = (db) =>
      previewCustomerOrderErasure(db, context, customerId);
    expect(typeof preview).toBe('function');
  });

  it('returns only counts, blocks execution, and issues one tenant/member-scoped select', async () => {
    const execute = jest.fn(async (_query: SQL) => [counts]);
    const result = await previewCustomerOrderErasure({ execute }, context, customerId);
    expect(result).toEqual({
      status: 'preview',
      counts: {
        orders: 2,
        shippingSnapshots: 2,
        orderNotes: 1,
        internalNotes: 1,
        orderLineSnapshots: 5,
        paymentEntries: 3,
        paymentReferences: 2,
      },
      orderHistoryBlocksErasure: true,
      execution: 'not_supported',
      financialRetentionPolicy: 'unresolved',
    });
    expect(execute).toHaveBeenCalledTimes(1);
    const query = execute.mock.calls[0]?.[0];
    expect(query).toBeDefined();
    if (!query) throw new Error('Missing query');
    const rendered = new PgDialect().sqlToQuery(query);
    expect(rendered.params).toEqual([workspaceId, customerId, memberId, userId, 'admin', 'active']);
    expect(rendered.sql).toContain('"orders"."workspace_id" = eligible_customer.workspace_id');
    expect(rendered.sql).toContain('"orders"."customer_id" = eligible_customer.id');
    expect(rendered.sql).toContain('"order_items"."workspace_id" = impacted_orders.workspace_id');
    expect(rendered.sql).toContain('"order_items"."order_id" = impacted_orders.id');
    expect(rendered.sql).toContain(
      '"order_payment_entries"."workspace_id" = impacted_orders.workspace_id'
    );
    expect(rendered.sql).toContain('"order_payment_entries"."order_id" = impacted_orders.id');
    expect(rendered.sql).toContain('"workspace_members"."removed_at" is null');
    expect(rendered.sql).not.toMatch(/\b(update|delete|insert|alter|truncate)\b/i);
    expect(rendered.sql).toContain(
      '"orders"."ship_recipient_name" is not null as has_shipping_snapshot'
    );
    expect(rendered.sql).toContain('from impacted_orders where has_shipping_snapshot');
    // Only presence, never the address values themselves, is used in the counts.
    expect(
      rendered.sql.replace(
        '"orders"."ship_recipient_name" is not null as has_shipping_snapshot',
        ''
      )
    ).not.toMatch(/ship_phone|ship_recipient_name|ship_line1|amount_minor|display_name/i);
  });

  it('does not approve erasure even when no orders are present', async () => {
    const execute = jest.fn(async () => [
      Object.fromEntries(Object.keys(counts).map((key) => [key, 0])),
    ]);
    expect(await previewCustomerOrderErasure({ execute }, context, customerId)).toMatchObject({
      status: 'preview',
      orderHistoryBlocksErasure: false,
      execution: 'not_supported',
    });
  });

  it('returns the same not-found result for absent and cross-tenant customers', async () => {
    const execute = jest.fn(async () => []);
    expect(await previewCustomerOrderErasure({ execute }, context, customerId)).toEqual({
      status: 'not_found',
    });
    expect(await previewCustomerOrderErasure({ execute }, context, otherCustomerId)).toEqual({
      status: 'not_found',
    });
  });

  it('rejects malformed context and customer ID without any query', async () => {
    const execute = jest.fn(async () => []);
    expect(
      await previewCustomerOrderErasure({ execute }, { ...context, userId: 'bad' }, customerId)
    ).toEqual({ status: 'not_found' });
    expect(await previewCustomerOrderErasure({ execute }, context, 'bad')).toEqual({
      status: 'not_found',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('requires both permission and a role that actually grants it', async () => {
    const execute = jest.fn(async () => []);
    for (const workspace of [
      { ...context.workspace, role: WorkspaceRole.AGENT },
      { ...context.workspace, permissions: [] },
    ]) {
      expect(
        await previewCustomerOrderErasure({ execute }, { ...context, workspace }, customerId)
      ).toEqual({ status: 'forbidden' });
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it('fails closed on unexpected database output or non-safe counts', async () => {
    const execute = jest.fn(async () => [{ ...counts, orders: '9007199254740992' }]);
    await expect(previewCustomerOrderErasure({ execute }, context, customerId)).rejects.toThrow();
    const unexpected = jest.fn(async () => [{ ...counts, phone: 'synthetic' }]);
    await expect(
      previewCustomerOrderErasure({ execute: unexpected }, context, customerId)
    ).rejects.toThrow();
  });
});
