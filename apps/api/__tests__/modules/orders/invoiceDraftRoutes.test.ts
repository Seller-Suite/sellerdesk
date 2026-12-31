import { WorkspaceRole, orderDetailSchema } from '@repo/contracts';
import { HTTPException } from 'hono/http-exception';
import { createActorBoundInvoiceDraftRoutes } from '../../../src/modules/orders/invoiceDraftRoutes';
import { OrderReadAccessError } from '../../../src/modules/orders/errors';
import type { OrderReader } from '../../../src/modules/orders/types';
import { MEMBER_ID, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const ORDER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const user = { id: USER_ID, name: 'TEST', role: 'user' };
const member = { memberId: MEMBER_ID, role: WorkspaceRole.OWNER };
const order = orderDetailSchema.parse({
  id: ORDER_ID,
  version: 1,
  orderNumber: 'ORD-000001',
  customerId: OTHER_ID,
  conversationId: OTHER_ID,
  currency: 'INR',
  status: 'new',
  paymentStatus: 'unpaid',
  fulfilmentStatus: 'unfulfilled',
  returnStatus: 'none',
  fulfilmentMethod: 'pickup',
  items: [
    {
      lineId: OTHER_ID,
      variantId: OTHER_ID,
      productName: 'TEST Item',
      variantLabel: null,
      sku: 'TEST-SKU',
      quantity: 1,
      unitPriceMinor: 100,
      taxBasisPoints: 0,
      discountMinor: 0,
      grossMinor: 100,
      netMinor: 100,
      taxMinor: 0,
      totalMinor: 100,
    },
  ],
  totals: { subtotalMinor: 100, discountMinor: 0, taxMinor: 0, shippingMinor: 0, totalMinor: 100 },
  shippingAddress: null,
  notes: 'TEST private note',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 100 },
});

/** Controlled middleware and RR reader for the dedicated staged route. */
function setup() {
  const readOrder = jest
    .fn<ReturnType<OrderReader>, Parameters<OrderReader>>()
    .mockResolvedValue(order);
  const getSessionUser = jest.fn(async (_headers: Headers) => user as typeof user | null);
  const findMembership = jest.fn(
    async (_workspace: string, _user: string) =>
      member as { memberId: string; role: WorkspaceRole } | null
  );
  const app = createActorBoundInvoiceDraftRoutes({ readOrder, getSessionUser, findMembership });
  /** Posts only synthetic identifiers to the in-process Hono app. */
  function request(
    body: unknown = { expectedMemberId: MEMBER_ID },
    contentType = 'application/json',
    orderId = ORDER_ID
  ) {
    return app.request(`/api/workspaces/${WORKSPACE_ID}/orders/${orderId}/invoice-draft`, {
      method: 'POST',
      headers: { 'content-type': contentType, cookie: 'test=session' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }
  return { readOrder, getSessionUser, findMembership, request };
}

describe('actor-bound invoice draft route (not app-mounted)', () => {
  it('attests the real middleware member and projects only allowlisted original amounts', async () => {
    const { request, readOrder, getSessionUser, findMembership } = setup();
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(readOrder).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      orderId: ORDER_ID,
      actor: { userId: USER_ID, memberId: MEMBER_ID },
      permissions: ['orders.read'],
    });
    expect(getSessionUser).toHaveBeenCalledTimes(2);
    expect(getSessionUser.mock.calls.map(([headers]) => headers.get('cookie'))).toEqual([
      'test=session',
      'test=session',
    ]);
    expect(findMembership).toHaveBeenCalledTimes(2);
    const { order: draft, memberId, workspaceId } = await response.json();
    expect({ memberId, workspaceId }).toEqual({ memberId: MEMBER_ID, workspaceId: WORKSPACE_ID });
    expect(draft).toEqual({
      id: ORDER_ID,
      version: 1,
      orderNumber: 'ORD-000001',
      currency: 'INR',
      status: 'new',
      paymentStatus: 'unpaid',
      items: [
        {
          lineId: OTHER_ID,
          productName: 'TEST Item',
          variantLabel: null,
          quantity: 1,
          unitPriceMinor: 100,
          taxBasisPoints: 0,
          discountMinor: 0,
          grossMinor: 100,
          netMinor: 100,
          taxMinor: 0,
          totalMinor: 100,
        },
      ],
      totals: order.totals,
      payment: order.payment,
    });
  });

  it.each([
    [{ expectedMemberId: OTHER_ID }, 'application/json', ORDER_ID, 404],
    [{ expectedMemberId: MEMBER_ID, userId: USER_ID }, 'application/json', ORDER_ID, 400],
    ['{', 'application/json', ORDER_ID, 400],
    [{ expectedMemberId: MEMBER_ID }, 'text/plain', ORDER_ID, 400],
    [{ expectedMemberId: MEMBER_ID }, 'application/json', 'wrong', 404],
  ] as const)(
    'refuses malformed or wrong expected actor before RR read',
    async (body, contentType, orderId, status) => {
      const { request, readOrder } = setup();
      const response = await request(body, contentType, orderId);
      expect(response.status).toBe(status);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(readOrder).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['session ended', 401],
    ['member rebound', 404],
    ['order absent', 404],
    ['wrong returned order', 404],
  ] as const)('refuses %s with no draft body after the read', async (change, status) => {
    const { request, readOrder, getSessionUser, findMembership } = setup();
    if (change === 'session ended')
      getSessionUser.mockResolvedValueOnce(user).mockResolvedValueOnce(null);
    if (change === 'member rebound')
      findMembership
        .mockResolvedValueOnce(member)
        .mockResolvedValueOnce({ ...member, memberId: OTHER_ID });
    if (change === 'order absent') readOrder.mockResolvedValueOnce(null);
    if (change === 'wrong returned order')
      readOrder.mockResolvedValueOnce({ ...order, id: OTHER_ID });
    const response = await request();
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.text()).not.toContain('ORD-000001');
  });

  it('allows a demoted member whose current role still grants orders.read', async () => {
    const { request, findMembership } = setup();
    findMembership
      .mockResolvedValueOnce(member)
      .mockResolvedValueOnce({ ...member, role: WorkspaceRole.AGENT });
    expect((await request()).status).toBe(200);
  });

  it('checks the original session after fresh membership lookup resolves', async () => {
    const { request, getSessionUser, findMembership } = setup();
    findMembership.mockResolvedValueOnce(member).mockImplementationOnce(async () => {
      getSessionUser.mockResolvedValueOnce({ ...user, id: OTHER_ID });
      return member;
    });
    const response = await request();
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain('ORD-000001');
  });

  it.each([
    ['workspace_not_found', 404],
    ['forbidden', 403],
    ['unauthorized', 401],
  ] as const)('maps actual reader refusal %s without private data', async (kind, status) => {
    const { request, readOrder } = setup();
    readOrder.mockRejectedValueOnce(new OrderReadAccessError(kind));
    const response = await request();
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.text()).not.toContain('ORD-000001');
  });
  it('rejects an oversized body before reading the order', async () => {
    const { request, readOrder } = setup();
    const response = await request({ expectedMemberId: MEMBER_ID, extra: 'x'.repeat(1024) });
    expect(response.status).toBe(413);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(readOrder).not.toHaveBeenCalled();
  });

  it.each([
    [new Error('TEST private error'), 500, 'internal_error'],
    [new HTTPException(429, { message: 'TEST private error' }), 429, 'http_error'],
  ] as const)(
    'sanitizes unexpected reader exceptions without losing status',
    async (error, status, code) => {
      const { request, readOrder } = setup();
      readOrder.mockRejectedValueOnce(error);
      const response = await request();
      expect(response.status).toBe(status);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const text = await response.text();
      expect(text).toContain(code);
      expect(text).not.toContain('TEST private error');
    }
  );
});
