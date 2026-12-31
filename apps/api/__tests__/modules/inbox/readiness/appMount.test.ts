import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';

import { createApp } from '../../../../src/app';
import { createReceiptHealthRoutes } from '../../../../src/modules/inbox/readiness';
import { MEMBER_ID, WORKSPACE_ID } from '../../../utils/workspaceTestApp';

const path = `/api/workspaces/${WORKSPACE_ID}/inbox/setup`;

/** Composes the real app with the readiness router, a stub inbox router and no other module. */
function setup(role: WorkspaceRole) {
  const readReceiptHealth = jest.fn();
  const inbox = new Hono().get('/api/workspaces/:workspaceId/inbox/counts', (c) =>
    c.json({ ok: true })
  );
  const app = createApp({
    corsOrigins: [],
    authHandler: new Hono() as never,
    workspaceRoutes: new Hono() as never,
    inboxRoutes: inbox as never,
    productRoutes: new Hono() as never,
    receiptHealthRoutes: createReceiptHealthRoutes({
      getSessionUser: async () => ({ id: 'user-1', name: 'TEST-ONLY', role: 'user' }),
      findMembership: async () => ({ memberId: MEMBER_ID, role }),
      readReceiptHealth,
    }),
  });
  return { app, readReceiptHealth };
}

describe('readiness route in the composed app', () => {
  it('is mounted beside the inbox routes and enforces the permission', async () => {
    const { app, readReceiptHealth } = setup(WorkspaceRole.AGENT);
    expect((await app.request(path)).status).toBe(403);
    expect(readReceiptHealth).not.toHaveBeenCalled();
    expect((await app.request(`/api/workspaces/${WORKSPACE_ID}/inbox/counts`)).status).toBe(200);
  });

  it('is absent, not open, when nothing is injected', async () => {
    const app = createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      inboxRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
    });
    expect((await app.request(path)).status).toBe(404);
  });
});
