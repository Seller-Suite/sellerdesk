import { WorkspaceRole, permissionsForRole } from '@repo/contracts';
import type { Database } from '@repo/database';

import { createQuickReplyReadRoutes } from '../../../src/modules/quickReplies/routes';

const workspaceId = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const memberId = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5e';
const userId = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5f';
const sessionId = '58a1d2c3-5e6f-4a7b-8c9d-0e1f2a3b4c5f';
const role = WorkspaceRole.AGENT;
const item = {
  id: memberId,
  shortcut: 'hours',
  body: 'Saved reply',
  createdAt: new Date('2027-01-01T00:00:00.000Z'),
  updatedAt: new Date('2027-01-01T00:00:00.000Z'),
};

/** Mock SQL result boundaries only. Actual Hono, auth, route and service logic execute; not real PostgreSQL. */
function fixture(
  options: {
    workspaceMissing?: boolean;
    memberMissing?: boolean;
    rotation?: boolean;
    sessionMissing?: boolean;
    sessionExpires?: boolean;
    changedRole?: string;
  } = {}
) {
  const locks: string[] = [];
  const first = jest.fn(() => ({
    from: () => ({
      where: () => ({
        for: async (mode: string) => {
          locks.push(mode + ':workspace');
          return options.workspaceMissing ? [] : [{ id: workspaceId }];
        },
      }),
    }),
  }));
  const second = () => ({
    from: () => ({
      where: () => ({
        for: async (mode: string) => {
          locks.push(mode + ':member');
          return options.memberMissing ? [] : [{ role: options.changedRole ?? role }];
        },
      }),
    }),
  });
  const third = () => ({
    from: () => ({
      where: () => ({
        for: async (mode: string) => {
          locks.push(mode + ':session');
          return options.sessionMissing ? [] : [{ id: sessionId }];
        },
      }),
    }),
  });
  const fourth = () => ({
    from: () => ({ where: () => ({ orderBy: () => ({ limit: async () => [item] }) }) }),
  });
  const fifth = () => ({
    from: () => ({ where: async () => (options.sessionExpires ? [] : [{ id: sessionId }]) }),
  });
  const select = jest
    .fn()
    .mockImplementationOnce(first)
    .mockImplementationOnce(second)
    .mockImplementationOnce(third)
    .mockImplementationOnce(fourth)
    .mockImplementationOnce(fifth);
  const db = {
    transaction: jest.fn(async (callback: (tx: { select: typeof select }) => Promise<unknown>) =>
      callback({ select })
    ),
  } as unknown as Database;
  let transactionActive = false;
  const withTransaction = db.transaction as jest.Mock;
  withTransaction.mockImplementation(
    async (callback: (tx: { select: typeof select }) => Promise<unknown>) => {
      transactionActive = true;
      try {
        return await callback({ select });
      } finally {
        transactionActive = false;
      }
    }
  );
  const getSessionUser = jest.fn(async () => ({ id: userId, name: 'TEST', role: 'user' }));
  const getSession = jest.fn(async () => {
    expect(transactionActive).toBe(false);
    return {
      user: { id: userId, name: 'TEST', role: 'user', emailVerified: true },
      session: {
        id: options.rotation ? memberId : sessionId,
        userId,
        token: 'synthetic-only-token',
      },
    };
  });
  const app = createQuickReplyReadRoutes({
    db,
    getSessionUser,
    getSession,
    findMembership: async () => ({ memberId, role }),
  });
  const request = (
    body: unknown = {
      expectedUserId: userId,
      expectedMemberId: memberId,
      expectedSessionId: sessionId,
    },
    path = '/search',
    method = 'POST'
  ) =>
    app.request(`/api/workspaces/${workspaceId}/quick-replies${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
    });
  return { request, locks, select, db, getSessionUser, getSession };
}

describe('actual quick reply request entry (mocked SQL result boundaries)', () => {
  it('returns an attested no-store body after checking locked actor and rereading session', async () => {
    const { request, locks, getSessionUser, getSession } = fixture();
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(locks).toEqual(['share:workspace', 'share:member', 'share:session']);
    expect(getSessionUser).toHaveBeenCalledTimes(1);
    expect(getSession).toHaveBeenCalledTimes(1);
    expect(await response.json()).toMatchObject({
      workspaceId,
      memberId,
      userId,
      sessionId,
      permissions: permissionsForRole(role),
      items: [{ id: item.id, body: item.body }],
    });
  });
  it.each([{ expectedUserId: memberId }, { expectedMemberId: userId }, { writesEnabled: true }])(
    'refuses old claims before SQL: %p',
    async (change) => {
      const { request, select } = fixture();
      const response = await request({
        expectedUserId: userId,
        expectedMemberId: memberId,
        expectedSessionId: sessionId,
        ...change,
      });
      expect([401, 404, 422]).toContain(response.status);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(select).not.toHaveBeenCalled();
    }
  );
  it.each([
    { memberMissing: true },
    { workspaceMissing: true },
    { changedRole: WorkspaceRole.ADMIN },
    { rotation: true },
    { sessionMissing: true },
    { sessionExpires: true },
  ])('does not release private rows from a stale actor snapshot %p', async (options) => {
    const { request } = fixture(options);
    const response = await request();
    expect([401, 403, 404]).toContain(response.status);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.text()).not.toContain(item.body);
  });
  it('refuses search in URL and never exposes a write route', async () => {
    const { request, select } = fixture();
    expect((await request(undefined, '/search?search=private')).status).toBe(422);
    expect((await request(undefined, '', 'POST')).status).toBe(404);
    expect((await request(undefined, '', 'PATCH')).status).toBe(404);
    expect((await request(undefined, '', 'DELETE')).status).toBe(404);
    expect(select).not.toHaveBeenCalled();
  });
});
