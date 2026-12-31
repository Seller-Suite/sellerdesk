import { ROLE_PERMISSIONS, WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';

import { errorHandler } from '../../../src/middleware/errorHandler';
import type { RequestContext } from '../../../src/middleware/types';
import { OrderRequestError } from '../../../src/modules/orders/errors';
import { createOrderReturnRoutes } from '../../../src/modules/orderReturns/routes';
import type {
  ReturnPositionReader,
  ReturnPositionRequest,
} from '../../../src/modules/orderReturns/types';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const ORDER_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const PATH = `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}/return-position`;
const POSITION = {
  orderId: ORDER_ID,
  orderVersion: 4,
  status: 'delivered',
  fulfilmentStatus: 'delivered',
  returnStatus: 'received',
  ledger: 'deducted',
  restockOpen: true,
  lines: [
    {
      orderItemId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
      orderedQuantity: 2,
      deductedQuantity: 2,
      restockedQuantity: null,
    },
  ],
} as const;

type Reader = jest.Mock<ReturnType<ReturnPositionReader>, [ReturnPositionRequest]>;

/** Builds the route with a fake reader and a signed-in member of the test workspace. */
function buildApp(
  readReturnPosition: ReturnPositionReader,
  options: { signedIn?: boolean; member?: boolean; role?: WorkspaceRole } = {}
) {
  const { signedIn = true, member = true, role = WorkspaceRole.AGENT } = options;
  return new Hono<RequestContext>().onError(errorHandler).route(
    '/',
    createOrderReturnRoutes({
      getSessionUser: async () => (signedIn ? TEST_USER : null),
      findMembership: async (workspaceId) =>
        member && workspaceId === WORKSPACE_ID ? { memberId: MEMBER_ID, role } : null,
      readReturnPosition,
    })
  );
}

/** A reader that resolves with the fixed position. */
function okReader(): Reader {
  return jest.fn(async (_request: ReturnPositionRequest) => POSITION as never);
}

describe('GET .../orders/:orderId/return-position', () => {
  it('reads with the session-derived scope and a lowercased order id, answering private and uncached', async () => {
    const reader = okReader();
    const response = await buildApp(reader).request(PATH.replace(ORDER_ID, ORDER_ID.toUpperCase()));

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual(POSITION);
    expect(reader).toHaveBeenCalledWith({
      userId: TEST_USER.id,
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      permissions: [...ROLE_PERMISSIONS[WorkspaceRole.AGENT]],
      orderId: ORDER_ID,
    });
  });

  it('answers 404 for a malformed id without reading anything', async () => {
    const reader = okReader();
    const response = await buildApp(reader).request(PATH.replace(ORDER_ID, 'not-a-uuid'));

    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(reader).not.toHaveBeenCalled();
  });

  it('answers 401 without a session and 404 for a non-member, reading nothing', async () => {
    const reader = okReader();

    const unauthenticated = await buildApp(reader, { signedIn: false }).request(PATH);
    const nonMember = await buildApp(reader, { member: false }).request(PATH);
    expect(unauthenticated.status).toBe(401);
    expect(nonMember.status).toBe(404);
    // The header is set before authentication, so a refusal is never cached either.
    expect(unauthenticated.headers.get('cache-control')).toBe('private, no-store');
    expect(nonMember.headers.get('cache-control')).toBe('private, no-store');
    expect(reader).not.toHaveBeenCalled();
  });

  it.each([
    ['forbidden', 403],
    ['not_found', 404],
  ] as const)('maps a %s refusal to %s with no order detail in the body', async (kind, status) => {
    const reader: Reader = jest.fn(async (_request: ReturnPositionRequest) => {
      throw new OrderRequestError(kind);
    });
    const response = await buildApp(reader).request(PATH);

    expect(response.status).toBe(status);
    expect(JSON.stringify(await response.json())).not.toContain('deducted');
  });

  it('lets an unexpected fault reach the error handler instead of leaking its message', async () => {
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const reader: Reader = jest.fn(async (_request: ReturnPositionRequest) => {
      throw new Error('order_ledger_inconsistent: secret detail');
    });
    const response = await buildApp(reader).request(PATH);

    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('secret detail');
    errorLog.mockRestore();
  });

  it('lets an order request refusal other than forbidden or not found reach the error handler', async () => {
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const reader: Reader = jest.fn(async (_request: ReturnPositionRequest) => {
      throw new OrderRequestError('version_conflict');
    });

    expect((await buildApp(reader).request(PATH)).status).toBe(500);
    errorLog.mockRestore();
  });
});
