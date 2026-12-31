// Guards the synthetic fixtures behind the local web runtime check: each answer must still satisfy the contract schema the app
// parses it with, so a contract change fails here instead of silently turning the runtime check into error screens.
import {
  catalogProductsPageSchema,
  catalogVariantsPageSchema,
  compatibleOrderDetailResponseSchema,
  customerDirectoryDetailSchema,
  customerDirectoryListResponseSchema,
  listOrdersResponseSchema,
  listWorkspacesResponseSchema,
  memberManagementResponseSchema,
  paymentHistoryResponseSchema,
  stockHistoryResponseSchema,
  workspaceWriteCapabilitiesSchema,
} from '@repo/contracts';

import { answerApiRequest, CUSTOMER_ID, ORDER_ID, SESSION, WORKSPACE_ID } from './runtimeFixtures';

const base = `/api/workspaces/${WORKSPACE_ID}`;

describe('runtime fixtures', () => {
  it.each([
    ['workspaces', 'GET', '/api/workspaces', listWorkspacesResponseSchema],
    ['orders', 'GET', `${base}/orders`, listOrdersResponseSchema],
    ['order detail', 'GET', `${base}/orders/${ORDER_ID}`, compatibleOrderDetailResponseSchema],
    [
      'payment history',
      'GET',
      `${base}/orders/${ORDER_ID}/payment-history`,
      paymentHistoryResponseSchema,
    ],
    ['products', 'GET', `${base}/products`, catalogProductsPageSchema],
    ['variants', 'GET', `${base}/products/variants`, catalogVariantsPageSchema],
    ['stock history', 'GET', `${base}/inventory/stock-movements`, stockHistoryResponseSchema],
    ['customer list', 'POST', `${base}/customers/search`, customerDirectoryListResponseSchema],
    ['customer detail', 'GET', `${base}/customers/${CUSTOMER_ID}`, customerDirectoryDetailSchema],
    ['member roster', 'GET', `${base}/members/management`, memberManagementResponseSchema],
  ])('serves %s as a contract-valid body', (_name, method, path, schema) => {
    expect(schema.safeParse(answerApiRequest(method, path)).success).toBe(true);
  });

  it('serves a coherent signed-in session', () => {
    expect(answerApiRequest('GET', '/api/auth/get-session')).toBe(SESSION);
    expect(SESSION.session.userId).toBe(SESSION.user.id);
    expect(SESSION.user.emailVerified).toBe(true);
  });

  it('answers nothing for another workspace, an unknown route or a write', () => {
    expect(answerApiRequest('GET', `/api/workspaces/${CUSTOMER_ID}/orders`)).toBeUndefined();
    expect(answerApiRequest('GET', `${base}/unknown`)).toBeUndefined();
    expect(answerApiRequest('POST', `${base}/orders`)).toBeUndefined();
  });

  it('serves a write-permitted member and a contract-valid capability for each gate setting', () => {
    const workspaces = listWorkspacesResponseSchema.parse(
      answerApiRequest('GET', '/api/workspaces', { member: 'write' })
    );
    const [workspace] = workspaces.workspaces;
    expect(workspace?.permissions).toContain('products.write');
    for (const gate of ['on', 'off'] as const) {
      const capability = workspaceWriteCapabilitiesSchema.parse(
        answerApiRequest('GET', `${base}/write-capabilities`, { member: 'write', gate })
      );
      expect(capability.canCreateProduct).toBe(gate === 'on');
      expect([...capability.permissions].sort()).toEqual(
        [...(workspace?.permissions ?? [])].sort()
      );
    }
  });

  it('never answers a write capability to a read-only member', () => {
    expect(
      answerApiRequest('GET', `${base}/write-capabilities`, { member: 'read' })
    ).toBeUndefined();
  });

  it('serves a masked ledger whose optional fields are withheld and flagged off', () => {
    const page = stockHistoryResponseSchema.parse(
      answerApiRequest('GET', `${base}/inventory/stock-movements`, { ledger: 'masked' })
    );
    expect(page.access).toEqual({ order: false, actor: false, note: false });
    expect(page.items.every(({ order, actor, note }) => !order && !actor && !note)).toBe(true);
  });
});
