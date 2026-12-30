import { permissionsForRole, WorkspaceRole, type CreateManualOrderInput } from '@repo/contracts';
import {
  customers,
  inboxContacts,
  inboxConversations,
  orderItems,
  orders,
  productVariants,
  workspaceMembers,
  workspaces,
} from '@repo/database';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

import { createManualOrder } from '../../../src/modules/orders/createOrder';
import type { CreateOrderRequest } from '../../../src/modules/orders/types';
import { hashOrderRequest } from '../../../src/modules/orders/utils';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const id = (n: number) => `${n.toString().padStart(8, '0')}-1111-4111-8111-111111111111`;
const workspaceId = id(1);
const memberId = id(2);
const userId = id(3);
const customerId = id(4);
const variantId = id(5);
const orderId = id(6);
const conversationId = id(7);
const address = {
  recipientName: 'Synthetic Recipient',
  phone: '+12025550101',
  line1: 'Synthetic Address',
  city: 'Synthetic City',
  state: 'Synthetic State',
  postalCode: '999999',
  country: 'IN',
};
const input: CreateManualOrderInput = {
  customerId,
  lines: [{ variantId, quantity: 1, discountMinor: 0 }],
  shippingMinor: 0,
  shippingAddress: address,
};
const request: CreateOrderRequest = {
  workspaceId,
  memberId,
  userId,
  permissions: permissionsForRole(WorkspaceRole.AGENT),
  idempotencyKey: 'test-key',
  input,
};
const actor = [{ role: WorkspaceRole.AGENT, currency: 'INR' }];
const admin = [{ role: WorkspaceRole.ADMIN, currency: 'INR' }];
const clientCustomer = [{ id: customerId }];
const variant = [
  {
    id: variantId,
    productName: 'Synthetic product',
    label: null,
    sku: null,
    salePriceMinor: 100,
    purchasePriceMinor: 25,
    taxBasisPoints: 0,
  },
];
const stamp = new Date('2026-12-01T00:00:00.000Z');

/** A synthetic stored row allowing the public snapshot/replay path to be exercised without Postgres. */
function storedOrder(body: CreateManualOrderInput = input) {
  return {
    id: orderId,
    workspaceId,
    customerId,
    conversationId: body.conversationId ?? null,
    orderNumber: 'ORD-000001',
    version: 1,
    currency: 'INR',
    status: 'new',
    paymentStatus: 'unpaid',
    fulfilmentStatus: 'unfulfilled',
    returnStatus: 'none',
    fulfilmentMethod: body.fulfilmentMethod ?? 'courier',
    subtotalMinor: 100,
    discountMinor: 0,
    taxMinor: 0,
    shippingMinor: 0,
    totalMinor: 100,
    shipRecipientName: body.shippingAddress?.recipientName ?? null,
    shipPhone: body.shippingAddress?.phone ?? null,
    shipLine1: body.shippingAddress?.line1 ?? null,
    shipLine2: null,
    shipCity: body.shippingAddress?.city ?? null,
    shipState: body.shippingAddress?.state ?? null,
    shipPostalCode: body.shippingAddress?.postalCode ?? null,
    shipCountry: body.shippingAddress?.country ?? null,
    notes: null,
    internalNote: null,
    createdAt: stamp,
    updatedAt: stamp,
    createdByMemberId: memberId,
    idempotencyKey: request.idempotencyKey,
    requestHash: hashOrderRequest(workspaceId, memberId, body),
  };
}
const item = {
  id: id(8),
  position: 1,
  variantId,
  productName: 'Synthetic product',
  variantLabel: null,
  sku: null,
  quantity: 1,
  unitPriceMinor: 100,
  purchasePriceMinor: 25,
  taxBasisPoints: 0,
  discountMinor: 0,
  grossMinor: 100,
  netMinor: 100,
  taxMinor: 0,
  totalMinor: 100,
};

describe('manual order create transactional authorization', () => {
  it.each([{ userId: 'bad' }, { memberId: 'bad' }, { workspaceId: 'bad' }, { permissions: [] }])(
    'rejects an invalid or unauthorized caller without querying: %j',
    async (invalid) => {
      const { db, calls } = createFakeDatabase([]);
      await expect(createManualOrder(db, { ...request, ...invalid })).rejects.toMatchObject({
        kind: 'forbidden',
      });
      expect(calls).toEqual([]);
    }
  );

  it.each([{ actors: [] }, { actors: [{ role: 'invalid-role', currency: 'INR' }] }])(
    'refuses missing or unknown stored actor before idempotency or order lookup',
    async ({ actors }) => {
      const { db, calls } = createFakeDatabase([actors]);
      await expect(createManualOrder(db, request)).rejects.toMatchObject({ kind: 'forbidden' });
      expect(argsOf(calls, 'from')).toEqual([[workspaceMembers]]);
      expect(argsOf(calls, 'for')).toEqual([['share', { of: [workspaceMembers, workspaces] }]]);
      const condition = argsOf(calls, 'where')[0]?.[0] as SQL;
      const rendered = new PgDialect().sqlToQuery(condition);
      expect(rendered.params).toEqual([workspaceId, memberId, userId, 'active']);
      expect(rendered.sql).toContain('"workspace_members"."removed_at" is null');
      expect(rendered.sql).toContain('"workspace_members"."user_id"');
      expect(argsOf(calls, 'execute')).toEqual([]);
      expect(argsOf(calls, 'insert')).toEqual([]);
    }
  );

  it('refuses a linked request without inbox permission before replay or order lookup', async () => {
    const { db, calls } = createFakeDatabase([actor]);
    await expect(
      createManualOrder(db, {
        ...request,
        input: { ...input, conversationId },
        permissions: ['orders.create'],
      })
    ).rejects.toMatchObject({ kind: 'forbidden' });
    expect(argsOf(calls, 'from')).toEqual([[workspaceMembers]]);
    expect(argsOf(calls, 'execute')).toEqual([]);
  });

  it('locks the exact current actor before replay, checks current customer, and does not mutate or reprice', async () => {
    const { db, calls } = createFakeDatabase([actor, [], [storedOrder()], clientCustomer, [item]]);
    const result = await createManualOrder(db, request);
    expect(result).toMatchObject({
      replayed: true,
      order: { customerId, items: [{ unitPriceMinor: 100 }] },
    });
    expect(argsOf(calls, 'from')).toEqual([
      [workspaceMembers],
      [orders],
      [customers],
      [orderItems],
    ]);
    expect(argsOf(calls, 'for')).toEqual([
      ['share', { of: [workspaceMembers, workspaces] }],
      ['share', { of: customers }],
    ]);
    expect(argsOf(calls, 'insert')).toEqual([]);
    expect(argsOf(calls, 'update')).toEqual([]);
  });

  it('checks a linked replay customer/conversation and refuses an erased or unlinked replay', async () => {
    const linked = { ...input, conversationId };
    const stored = storedOrder(linked);
    const thread = [{ contactId: id(10) }];
    const good = createFakeDatabase([
      actor,
      [],
      [stored],
      clientCustomer,
      thread,
      [{ customerId }],
      [{ id: conversationId }],
      [item],
    ]);
    await expect(createManualOrder(good.db, { ...request, input: linked })).resolves.toMatchObject({
      replayed: true,
    });
    expect(argsOf(good.calls, 'for').slice(-2)).toEqual([
      ['share', { of: inboxContacts }],
      ['share', { of: inboxConversations }],
    ]);

    const erased = createFakeDatabase([actor, [], [stored], []]);
    await expect(createManualOrder(erased.db, { ...request, input: linked })).rejects.toMatchObject(
      {
        kind: 'validation_failed',
        fields: { customerId: expect.any(String) },
      }
    );
    const unlinked = createFakeDatabase([
      actor,
      [],
      [stored],
      clientCustomer,
      thread,
      [{ customerId: id(9) }],
    ]);
    await expect(
      createManualOrder(unlinked.db, { ...request, input: linked })
    ).rejects.toMatchObject({
      kind: 'validation_failed',
      fields: { conversationId: expect.any(String) },
    });
    for (const rows of [
      [actor, [], [stored], clientCustomer, []],
      [actor, [], [stored], clientCustomer, thread, [{ customerId }], []],
    ]) {
      const changed = createFakeDatabase(rows);
      await expect(
        createManualOrder(changed.db, { ...request, input: linked })
      ).rejects.toMatchObject({
        kind: 'validation_failed',
        fields: { conversationId: expect.any(String) },
      });
      expect(argsOf(changed.calls, 'from')).not.toContainEqual([orderItems]);
    }
    for (const fake of [erased, unlinked]) {
      expect(argsOf(fake.calls, 'from')).not.toContainEqual([orderItems]);
      expect(argsOf(fake.calls, 'insert')).toEqual([]);
    }
  });

  it('keeps a changed idempotency key request a conflict without exposing a customer', async () => {
    const { db, calls } = createFakeDatabase([
      actor,
      [],
      [{ ...storedOrder(), requestHash: 'f'.repeat(64) }],
    ]);
    await expect(createManualOrder(db, request)).rejects.toMatchObject({
      kind: 'idempotency_conflict',
    });
    expect(argsOf(calls, 'from')).toEqual([[workspaceMembers], [orders]]);
  });

  it.each([{ stored: actor }, { stored: admin }])(
    'requires both stored and claimed override permission for a fresh write',
    async ({ stored }) => {
      const discounted = { ...input, lines: [{ variantId, quantity: 1, discountMinor: 1 }] };
      const { db, calls } = createFakeDatabase([stored, [], [], clientCustomer, variant]);
      const permissions =
        stored === actor ? permissionsForRole(WorkspaceRole.ADMIN) : request.permissions;
      await expect(
        createManualOrder(db, { ...request, permissions, input: discounted })
      ).rejects.toMatchObject({ kind: 'forbidden' });
      expect(argsOf(calls, 'insert')).toEqual([]);
    }
  );

  it('creates a canonical order with the locked role and currency, without an address for counter', async () => {
    const counter: CreateManualOrderInput = {
      ...input,
      fulfilmentMethod: 'counter',
      shippingAddress: undefined,
    };
    const { db, calls } = createFakeDatabase([
      actor,
      [],
      [],
      clientCustomer,
      variant,
      [{ allocate_order_sequence: 1 }],
      [storedOrder(counter)],
      [item],
    ]);
    await expect(createManualOrder(db, { ...request, input: counter })).resolves.toMatchObject({
      replayed: false,
      order: { shippingAddress: null, fulfilmentMethod: 'counter', totals: { totalMinor: 100 } },
    });
    expect(argsOf(calls, 'insert')).toEqual([[orders], [orderItems]]);
    expect(argsOf(calls, 'from')).toEqual([
      [workspaceMembers],
      [orders],
      [customers],
      [productVariants],
    ]);
    expect(argsOf(calls, 'values')[0]?.[0]).toMatchObject({
      workspaceId,
      customerId,
      createdByMemberId: memberId,
      shipRecipientName: null,
    });
  });
});
