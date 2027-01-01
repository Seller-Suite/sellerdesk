import {
  WorkspaceRole,
  customerDirectoryDetailSchema,
  customerDirectoryListResponseSchema,
  permissionsForRole,
} from '@repo/contracts';

import type { SessionUser, WorkspaceMembershipFinder } from '../../../src/middleware/types';
import { createCustomerDirectoryRoutes } from '../../../src/modules/customers/routes';
import { MEMBER_ID, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const originalUser: SessionUser = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'TEST-ONLY original',
  role: 'user',
};
const otherUser = { ...originalUser, id: '22222222-2222-4222-8222-222222222222' };
const CUSTOMER_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_MEMBER = '44444444-4444-4444-8444-444444444444';
const ORDER_ID = '55555555-5555-4555-8555-555555555555';
const BASE = `/api/workspaces/${WORKSPACE_ID}/customers`;
const privateName = 'TEST-ONLY withheld customer';
const item = { customerId: CUSTOMER_ID, displayName: privateName, phoneLast4: '1234' };
const page = customerDirectoryListResponseSchema.parse({ items: [item], nextCursor: null });
const profile = customerDirectoryDetailSchema.parse({
  ...item,
  channels: ['whatsapp'],
  customerSince: '2026-12-31T00:00:00.000Z',
  tags: ['TEST-ONLY private tag'],
  orders: {
    totalOrders: 1,
    totalSpentMinor: 12345,
    currency: 'INR',
    recent: [
      {
        orderId: ORDER_ID,
        orderNumber: 'ORD-TEST-SECRET',
        status: 'delivered',
        placedAt: '2026-12-31T00:00:00.000Z',
        totalMinor: 12345,
        currency: 'INR',
      },
    ],
  },
});

// The present role registry gives every role orders.read. Model a permission changing within a
// held request without inventing a new role or changing the actual registry.
const mockDeniedPermissions = new Set<string>();
jest.mock('@repo/contracts', () => {
  const actual = jest.requireActual('@repo/contracts');
  return {
    ...actual,
    roleHasPermission: (role: string, permission: string) =>
      !mockDeniedPermissions.has(permission) && actual.roleHasPermission(role, permission),
  };
});

type Membership = Awaited<ReturnType<WorkspaceMembershipFinder>>;
type Path = 'search' | 'detail';

/** A one-use barrier with a real promise so the route cannot finish until the test changes the actor. */
function barrier() {
  let enter!: () => void;
  let leave!: () => void;
  const started = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    leave = resolve;
  });
  return {
    started,
    leave,
    wait: async () => {
      enter();
      await pending;
    },
  };
}

/** Mounts the actual routes with injectable held service snapshots and current authorization readers. */
function setup({ holdRead = true, holdMembership = false, withoutOrders = false } = {}) {
  const actor: { user: SessionUser | null; member: Membership } = {
    user: originalUser,
    member: { memberId: MEMBER_ID, role: WorkspaceRole.ADMIN },
  };
  const read = barrier();
  const membership = barrier();
  let lookups = 0;
  const getSessionUser = jest.fn(async (_headers: Headers) => actor.user);
  const findMembership = jest.fn(async (_workspaceId: string, _userId: string) => {
    lookups += 1;
    if (holdMembership && lookups === 2) await membership.wait();
    return actor.member;
  });
  const listCustomers = jest.fn(async () => {
    if (holdRead) await read.wait();
    return page;
  });
  const readCustomer = jest.fn(async () => {
    if (holdRead) await read.wait();
    return withoutOrders ? { ...profile, orders: null } : profile;
  });
  const routes = createCustomerDirectoryRoutes({
    getSessionUser,
    findMembership,
    listCustomers,
    readCustomer,
  });
  return {
    actor,
    read,
    membership,
    getSessionUser,
    findMembership,
    listCustomers,
    readCustomer,
    routes,
  };
}

/** Sends either private directory read with a synthetic original header used by both authentications. */
function send(routes: ReturnType<typeof setup>['routes'], path: Path) {
  const headers = { 'x-test-session': 'TEST-ONLY original request' };
  return path === 'search'
    ? routes.request(`${BASE}/search`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ search: 'TEST' }),
      })
    : routes.request(`${BASE}/${CUSTOMER_ID}`, { headers });
}

/** A refusal must reveal no customer name, id, order, tag, or returned private page. */
async function expectPrivateRefusal(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  const body = await response.json();
  expect(body).toEqual({ error: expect.objectContaining({ code }) });
  for (const value of [privateName, CUSTOMER_ID, ORDER_ID, 'ORD-TEST-SECRET', '12345']) {
    expect(JSON.stringify(body)).not.toContain(value);
  }
}

beforeEach(() => mockDeniedPermissions.clear());

describe.each(['search', 'detail'] as const)('late directory %s authorization', (path) => {
  it('returns the unchanged private snapshot only for the same user, member and role', async () => {
    const h = setup();
    const pending = send(h.routes, path);
    await h.read.started;
    h.read.leave();
    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual(path === 'search' ? page : profile);
    expect(h.getSessionUser).toHaveBeenCalledTimes(3);
    for (const [headers] of h.getSessionUser.mock.calls) {
      expect(headers.get('x-test-session')).toBe('TEST-ONLY original request');
    }
    expect(h.findMembership.mock.calls).toEqual([
      [WORKSPACE_ID, originalUser.id],
      [WORKSPACE_ID, originalUser.id],
    ]);
    const caller = {
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      userId: originalUser.id,
      permissions: permissionsForRole(WorkspaceRole.ADMIN),
    };
    if (path === 'search') {
      expect(h.listCustomers).toHaveBeenCalledWith({ ...caller, body: { search: 'TEST' } });
      expect(h.readCustomer).not.toHaveBeenCalled();
    } else {
      expect(h.readCustomer).toHaveBeenCalledWith({ ...caller, customerId: CUSTOMER_ID });
      expect(h.listCustomers).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['sign-out', 401, 'unauthorized'],
    ['new user', 401, 'unauthorized'],
    ['removal or inactive workspace', 404, 'workspace_not_found'],
    ['member replacement', 404, 'workspace_not_found'],
    ['role demotion', 403, 'forbidden'],
    ['loss of inbox read', 403, 'forbidden'],
  ] as const)('withholds the held snapshot after %s', async (change, status, code) => {
    const h = setup();
    const pending = send(h.routes, path);
    await h.read.started;
    switch (change) {
      case 'sign-out':
        h.actor.user = null;
        break;
      case 'new user':
        h.actor.user = otherUser;
        break;
      case 'removal or inactive workspace':
        h.actor.member = null;
        break;
      case 'member replacement':
        h.actor.member = { memberId: OTHER_MEMBER, role: WorkspaceRole.ADMIN };
        break;
      case 'role demotion':
        h.actor.member = { memberId: MEMBER_ID, role: WorkspaceRole.AGENT };
        break;
      case 'loss of inbox read':
        mockDeniedPermissions.add('inbox.read');
        break;
    }
    h.read.leave();
    await expectPrivateRefusal(await pending, status, code);
  });

  it.each([null, otherUser])(
    'withholds the snapshot when the original session changes during the final membership lookup',
    async (replacement) => {
      const h = setup({ holdRead: false, holdMembership: true });
      const pending = send(h.routes, path);
      await h.membership.started;
      h.actor.user = replacement;
      h.membership.leave();
      await expectPrivateRefusal(await pending, 401, 'unauthorized');
      expect(h.getSessionUser).toHaveBeenCalledTimes(3);
      expect(h.findMembership).toHaveBeenCalledTimes(2);
    }
  );
});

it('withholds detail including order totals when orders.read retires but inbox.read remains current', async () => {
  const h = setup();
  const pending = send(h.routes, 'detail');
  await h.read.started;
  mockDeniedPermissions.add('orders.read');
  h.read.leave();
  await expectPrivateRefusal(await pending, 403, 'forbidden');
});

it('keeps the existing masked profile without order data available when only orders.read is absent', async () => {
  mockDeniedPermissions.add('orders.read');
  const h = setup({ holdRead: false, withoutOrders: true });
  const response = await send(h.routes, 'detail');
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await response.json()).toEqual({ ...profile, orders: null });
});
