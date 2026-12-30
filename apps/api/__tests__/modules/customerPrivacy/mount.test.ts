import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';

import { createApp } from '../../../src/app';
import { createCustomerPrivacyRoutes } from '../../../src/modules/customerPrivacy/routes';
import { MEMBER_ID, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const user = { id: '11111111-1111-4111-8111-111111111111', name: 'TEST-ONLY User', role: 'user' };
const CUSTOMER_ID = '22222222-2222-4222-8222-222222222222';
const PREVIEW = {
  counts: {
    orders: 0,
    shippingSnapshots: 0,
    orderNotes: 0,
    internalNotes: 0,
    orderLineSnapshots: 0,
    paymentEntries: 0,
    paymentReferences: 0,
  },
  orderHistoryBlocksErasure: false,
  execution: 'not_supported',
  financialRetentionPolicy: 'unresolved',
} as const;

/** Composes the real app with and without the privacy router. */
function buildApp(withRoutes: boolean) {
  const customerPrivacyRoutes = createCustomerPrivacyRoutes({
    getSessionUser: async () => user,
    findMembership: async () => ({ memberId: MEMBER_ID, role: WorkspaceRole.OWNER }),
    readErasureImpact: async () => PREVIEW,
  });
  return createApp({
    corsOrigins: [],
    authHandler: new Hono() as never,
    inboxRoutes: new Hono() as never,
    productRoutes: new Hono() as never,
    workspaceRoutes: new Hono() as never,
    ...(withRoutes ? { customerPrivacyRoutes } : {}),
  });
}

const path = `/api/workspaces/${WORKSPACE_ID}/customer-privacy/${CUSTOMER_ID}/erasure-impact`;

describe('customer privacy route mount', () => {
  it('serves the preview once mounted and exposes nothing when it is not', async () => {
    const mounted = await buildApp(true).request(path);
    expect(mounted.status).toBe(200);
    expect(await mounted.json()).toEqual(PREVIEW);
    expect((await buildApp(false).request(path)).status).toBe(404);
  });
});
