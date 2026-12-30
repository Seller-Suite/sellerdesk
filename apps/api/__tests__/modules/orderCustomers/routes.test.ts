import { WorkspaceRole, permissionsForRole } from '@repo/contracts';
import { Hono } from 'hono';

import { createApp } from '../../../src/app';
import { createOrderCustomerRoutes } from '../../../src/modules/orderCustomers/routes';
import type { CustomerPickerReader } from '../../../src/modules/orderCustomers/types';
import { OrderRequestError } from '../../../src/modules/orders/errors';
import { MEMBER_ID, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const user = { id: '11111111-1111-4111-8111-111111111111', name: 'TEST-ONLY User', role: 'user' };
const path = `/api/workspaces/${WORKSPACE_ID}/order-customers/search`;
const result = { items: [], hasMore: false };

/** Mounts the actual route in the composed app, with injectable authorization and service. */
function setup({ signedIn = true, member = true, createEnabled = true } = {}) {
  const searchCustomers = jest
    .fn<ReturnType<CustomerPickerReader>, Parameters<CustomerPickerReader>>()
    .mockResolvedValue(result);
  const orderCustomerRoutes = createOrderCustomerRoutes({
    getSessionUser: async () => (signedIn ? user : null),
    findMembership: async () =>
      member ? { memberId: MEMBER_ID, role: WorkspaceRole.AGENT } : null,
    searchCustomers,
    createEnabled,
  });
  const app = createApp({
    corsOrigins: [],
    authHandler: new Hono() as never,
    workspaceRoutes: new Hono() as never,
    inboxRoutes: new Hono() as never,
    productRoutes: new Hono() as never,
    orderCustomerRoutes,
  });
  return { app, searchCustomers };
}

/** Sends one explicit JSON search as the real typed client does. */
function send(app: ReturnType<typeof setup>['app'], body: unknown, url = path) {
  return app.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('customer picker route', () => {
  it('binds the body to the current workspace, member and session and marks the response no-store', async () => {
    const { app, searchCustomers } = setup();
    const response = await send(app, { search: '  Test  ' });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual(result);
    expect(searchCustomers).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      userId: user.id,
      permissions: permissionsForRole(WorkspaceRole.AGENT),
      body: { search: 'Test' },
    });
  });
  it.each([
    [{ signedIn: false }, 401],
    [{ member: false }, 404],
    [{ createEnabled: false }, 503],
  ] as const)('refuses %j with %s without calling the service', async (options, status) => {
    const { app, searchCustomers } = setup(options);
    const response = await send(app, { search: 'Test' });
    expect(response.status).toBe(status);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(searchCustomers).not.toHaveBeenCalled();
  });
  it('rejects URL parameters, malformed JSON, oversized or invalid body and GET', async () => {
    const { app, searchCustomers } = setup();
    expect((await send(app, { search: 'Test' }, path + '?search=Test')).status).toBe(422);
    expect((await send(app, { search: 'ab' })).status).toBe(422);
    expect((await send(app, { search: 'abc\u0000' })).status).toBe(422);
    expect((await send(app, { search: 'abc\n' })).status).toBe(422);
    expect((await send(app, { search: 'Test', extra: true })).status).toBe(422);
    expect(
      (
        await app.request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{',
        })
      ).status
    ).toBe(400);
    expect((await send(app, { search: 'x'.repeat(5000) })).status).toBe(413);
    expect((await app.request(path)).status).toBe(404);
    expect(searchCustomers).not.toHaveBeenCalled();
  });
  it.each([
    ['forbidden', 403],
    ['validation_failed', 422],
  ] as const)('maps a service refusal %s to a private error', async (kind, status) => {
    const { app, searchCustomers } = setup();
    searchCustomers.mockRejectedValueOnce(new OrderRequestError(kind));
    const response = await send(app, { search: 'Test' });
    expect(response.status).toBe(status);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });
  it('propagates unexpected service errors instead of returning private data', async () => {
    const { app, searchCustomers } = setup();
    searchCustomers.mockRejectedValueOnce(new Error('TEST-ONLY'));
    expect((await send(app, { search: 'Test' })).status).toBe(500);
  });
});
