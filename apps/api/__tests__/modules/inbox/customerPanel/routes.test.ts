import { Hono } from 'hono';
import { createApp } from '../../../../src/app';
import {
  ChannelType,
  permissionsForRole,
  WorkspaceRole,
  type InboxLinkedCustomerResponse,
} from '@repo/contracts';
import { createInboxLinkedCustomerRoutes } from '../../../../src/modules/inbox/customerPanel/routes';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const workspaceId = uuid(1);
const userId = uuid(2);
const memberId = uuid(3);
const sessionId = uuid(4);
const conversationId = uuid(5);
const customerId = uuid(6);
const body = {
  expectedUserId: userId,
  expectedMemberId: memberId,
  expectedSessionId: sessionId,
  expectedCustomerId: customerId,
};
const page: InboxLinkedCustomerResponse = {
  workspaceId,
  userId,
  memberId,
  sessionId,
  conversationId,
  customer: {
    customerId,
    displayName: 'Fixture',
    phoneLast4: '1234',
    channels: [ChannelType.WHATSAPP],
    customerSince: '2026-01-01T00:00:00.000Z',
    tags: [],
    orders: null,
  },
};
const user = { id: userId, name: 'Fixture', role: 'user', emailVerified: true };
const session = { user, session: { id: sessionId, userId, token: 'fixture-only' } };
const member = { memberId, role: WorkspaceRole.AGENT };
function setup() {
  const getSessionUser = jest.fn(async () => user);
  const getSession = jest.fn(async () => session);
  const findMembership = jest.fn<Promise<typeof member | null>, [string, string]>(
    async () => member
  );
  const readSummary = jest.fn<Promise<InboxLinkedCustomerResponse>, [unknown]>(async () => page);
  const app = createInboxLinkedCustomerRoutes({
    getSessionUser,
    getSession,
    findMembership,
    readSummary,
  });
  function send(
    input: unknown = body,
    path = conversationId,
    query = '',
    type = 'application/json'
  ) {
    return app.request(
      `/api/workspaces/${workspaceId}/inbox/conversations/${path}/linked-customer${query}`,
      { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(input) }
    );
  }
  return { getSessionUser, getSession, findMembership, readSummary, send, routes: app };
}
describe('linked customer read-only route exact actor and response', () => {
  it('binds authenticated user, session token, membership and requested link; never echoes token', async () => {
    const { send, getSession, findMembership, readSummary } = setup();
    const result = await send();
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(await result.json()).toEqual(page);
    expect(getSession).toHaveBeenCalledTimes(2);
    expect(findMembership).toHaveBeenCalledTimes(2);
    expect(readSummary).toHaveBeenCalledWith({
      workspaceId,
      userId,
      memberId,
      sessionId,
      sessionToken: 'fixture-only',
      conversationId,
      customerId,
      permissions: permissionsForRole(WorkspaceRole.AGENT),
    });
  });
  it('rejects URL query, non-json, invalid body and conversation/actor before read', async () => {
    const { send, readSummary } = setup();
    for (const response of [
      await send(body, conversationId, '?private=yes'),
      await send(body, conversationId, '', 'text/plain'),
      await send({ ...body, unexpected: true }),
      await send(body, 'invalid'),
      await send({ ...body, expectedUserId: uuid(9) }),
      await send({ ...body, expectedMemberId: uuid(9) }),
    ]) {
      expect([400, 404, 422]).toContain(response.status);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    }
    expect(readSummary).not.toHaveBeenCalled();
  });
  it.each(['user', 'sessionUser', 'sessionId'] as const)(
    'rejects changed exact header-bound %s before projection',
    async (field) => {
      const { send, getSession, readSummary } = setup();
      const changed =
        field === 'user'
          ? { ...session, user: { ...user, id: uuid(9) } }
          : {
              ...session,
              session: {
                ...session.session,
                ...(field === 'sessionUser' ? { userId: uuid(9) } : { id: uuid(9) }),
              },
            };
      getSession.mockResolvedValueOnce(changed);
      expect((await send()).status).toBe(401);
      expect(readSummary).not.toHaveBeenCalled();
    }
  );
  it.each(['workspaceId', 'userId', 'memberId', 'sessionId', 'conversationId'] as const)(
    'rejects projected %s mismatch without returning profile',
    async (field) => {
      const { send, readSummary } = setup();
      readSummary.mockResolvedValueOnce({ ...page, [field]: uuid(9) });
      const response = await send();
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain('Fixture');
    }
  );
  it('rejects wrong customer and changed member/grants after projection', async () => {
    const a = setup();
    a.readSummary.mockResolvedValueOnce({
      ...page,
      customer: { ...page.customer, customerId: uuid(9) },
    });
    expect((await a.send()).status).toBe(404);
    const b = setup();
    b.findMembership.mockResolvedValueOnce(member).mockResolvedValueOnce(null);
    expect((await b.send()).status).toBe(404);
    const c = setup();
    c.findMembership
      .mockResolvedValueOnce(member)
      .mockResolvedValueOnce({ ...member, role: WorkspaceRole.ADMIN });
    expect((await c.send()).status).toBe(403);
  });
  it('rejects same-user rotated credential after projection', async () => {
    const { send, getSession } = setup();
    getSession
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce({ ...session, session: { ...session.session, token: 'replacement' } });
    expect((await send()).status).toBe(401);
  });
  it.each([
    ['unauthorized', 401],
    ['forbidden', 403],
    ['workspace_not_found', 404],
    ['not_found', 404],
  ] as const)('maps %s without private response', async (reason, status) => {
    const { send, readSummary } = setup();
    readSummary.mockRejectedValueOnce(new Error(reason));
    const response = await send();
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.text()).not.toContain('Fixture');
  });
  it('is composed ahead of broad inbox route and supports credentialed browser CORS', async () => {
    const { routes, readSummary } = setup();
    const origin = 'https://seller.example.test';
    const inbox = new Hono().all('/api/workspaces/:workspaceId/inbox/*', (c) =>
      c.json({ wrongRouter: true }, 404)
    );
    const app = createApp({
      corsOrigins: [origin],
      inboxRoutes: inbox as never,
      authHandler: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
      inboxLinkedCustomerRoutes: routes,
    });
    const target = `/api/workspaces/${workspaceId}/inbox/conversations/${conversationId}/linked-customer`;
    const options = await app.request(target, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    expect(options.status).toBe(204);
    expect(options.headers.get('access-control-allow-origin')).toBe(origin);
    expect(options.headers.get('access-control-allow-credentials')).toBe('true');
    expect(readSummary).not.toHaveBeenCalled();
    const actual = await app.request(target, {
      method: 'POST',
      headers: { Origin: origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(actual.status).toBe(200);
    expect(actual.headers.get('cache-control')).toBe('private, no-store');
    expect(actual.headers.get('access-control-allow-origin')).toBe(origin);
    expect(await actual.json()).toEqual(page);
  });
});
