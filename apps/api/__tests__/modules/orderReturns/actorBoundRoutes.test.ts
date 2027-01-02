import { WorkspaceRole, type ReturnPositionResponse } from '@repo/contracts';
import { Hono } from 'hono';

import { errorHandler } from '../../../src/middleware/errorHandler';
import type { RequestContext } from '../../../src/middleware/types';
import { createOrderReturnRoutes } from '../../../src/modules/orderReturns/routes';

const W = '11111111-1111-4111-8111-111111111111';
const M = '22222222-2222-4222-8222-222222222222';
const U = '33333333-3333-4333-8333-333333333333';
const O = '44444444-4444-4444-8444-444444444444';
const OTHER = '55555555-5555-4555-8555-555555555555';
const path = `/api/workspaces/${W}/orders/${O}/return-position/actor-bound`;
const position: ReturnPositionResponse = {
  orderId: O,
  orderVersion: 4,
  status: 'delivered',
  fulfilmentStatus: 'delivered',
  returnStatus: 'received',
  ledger: 'deducted',
  restockOpen: true,
  lines: [{ orderItemId: OTHER, orderedQuantity: 2, deductedQuantity: 2, restockedQuantity: null }],
};
const body = { expectedMemberId: M, expectedUserId: U };
function fixture() {
  const session = jest.fn(async () => ({ id: U, name: 'Synthetic', role: 'user' as const }));
  const membership = jest.fn(async () => ({ memberId: M, role: WorkspaceRole.AGENT }));
  const reader = jest.fn(async () => position);
  const app = new Hono<RequestContext>().onError(errorHandler).route(
    '/',
    createOrderReturnRoutes({
      getSessionUser: session,
      findMembership: membership,
      readReturnPosition: reader,
    })
  );
  function send(input: unknown = body, url = path, contentType = 'application/json') {
    return app.request(url, {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: JSON.stringify(input),
    });
  }
  return { session, membership, reader, send };
}
it('pins actor credentials and role, then rechecks before returning private exact envelope', async () => {
  const f = fixture();
  const r = await f.send();
  expect(r.status).toBe(200);
  expect(r.headers.get('cache-control')).toBe('private, no-store');
  expect(await r.json()).toEqual({ workspaceId: W, memberId: M, userId: U, position });
  expect(f.reader).toHaveBeenCalledWith(
    expect.objectContaining({
      workspaceId: W,
      memberId: M,
      userId: U,
      role: WorkspaceRole.AGENT,
      orderId: O,
    })
  );
  expect(f.session).toHaveBeenCalledTimes(2);
  expect(f.membership).toHaveBeenCalledTimes(2);
});
it.each([
  ['member', { ...body, expectedMemberId: OTHER }],
  ['user', { ...body, expectedUserId: OTHER }],
] as const)('refuses wrong expected %s before reading', async (_label, value) => {
  const f = fixture();
  const r = await f.send(value);
  expect(r.status).toBe(404);
  expect(f.reader).not.toHaveBeenCalled();
  expect(r.headers.get('cache-control')).toBe('private, no-store');
});
it.each([
  [{ ...body, extra: 'PRIVATE' }, path, 'application/json', 422],
  [body, path + '?token=PRIVATE', 'application/json', 422],
  [body, path, 'text/plain', 400],
  [body, path.replace(O, 'bad'), 'application/json', 404],
] as const)(
  'rejects malformed/body/query input without a read',
  async (value, url, type, status) => {
    const f = fixture();
    const r = await f.send(value, url, type);
    expect(r.status).toBe(status);
    expect(f.reader).not.toHaveBeenCalled();
  }
);
it.each(['member', 'role', 'session'] as const)(
  'refuses a %s replacement after the actual snapshot',
  async (kind) => {
    const f = fixture();
    if (kind === 'member')
      f.membership
        .mockResolvedValueOnce({ memberId: M, role: WorkspaceRole.AGENT })
        .mockResolvedValueOnce({ memberId: OTHER, role: WorkspaceRole.AGENT });
    if (kind === 'role')
      f.membership
        .mockResolvedValueOnce({ memberId: M, role: WorkspaceRole.AGENT })
        .mockResolvedValueOnce({ memberId: M, role: WorkspaceRole.ADMIN });
    if (kind === 'session')
      f.session
        .mockResolvedValueOnce({ id: U, name: 'Synthetic', role: 'user' })
        .mockResolvedValueOnce({ id: OTHER, name: 'Synthetic', role: 'user' });
    const r = await f.send();
    expect(r.status).toBe(kind === 'member' ? 404 : kind === 'role' ? 403 : 401);
    expect(JSON.stringify(await r.json())).not.toContain('deducted');
    expect(f.reader).toHaveBeenCalledTimes(1);
  }
);
