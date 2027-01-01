import {
  API_ERROR_CODES,
  customerErasureImpactResponseSchema,
  permissionsForRole,
  WorkspaceRole,
  type CustomerErasureImpactResponse,
} from '@repo/contracts';
import { Hono } from 'hono';

import { errorHandler } from '../../../src/middleware/errorHandler';
import { requestIdMiddleware } from '../../../src/middleware/requestId';
import type { RequestContext } from '../../../src/middleware/types';
import { createCustomerPrivacyRoutes } from '../../../src/modules/customerPrivacy/routes';
import { CustomerPrivacyRequestError } from '../../../src/modules/customerPrivacy/errors';
import type { ErasureImpactReader } from '../../../src/modules/customerPrivacy/types';
import { MEMBER_ID, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const user = { id: '11111111-1111-4111-8111-111111111111', name: 'TEST-ONLY User', role: 'user' };
const CUSTOMER_ID = '22222222-2222-4222-8222-222222222222';
const PREVIEW: CustomerErasureImpactResponse = {
  counts: {
    orders: 1,
    shippingSnapshots: 1,
    orderNotes: 0,
    internalNotes: 0,
    orderLineSnapshots: 2,
    paymentEntries: 1,
    paymentReferences: 1,
  },
  orderHistoryBlocksErasure: true,
  execution: 'not_supported',
  financialRetentionPolicy: 'unresolved',
};

/** Mounts the real route behind the shared request-id and error middleware, with an injectable reader. */
function setup({
  signedIn = true,
  member = true,
  role = WorkspaceRole.ADMIN,
  reader,
}: {
  signedIn?: boolean;
  member?: boolean;
  role?: WorkspaceRole;
  reader?: ErasureImpactReader;
} = {}) {
  const readErasureImpact = jest
    .fn<ReturnType<ErasureImpactReader>, Parameters<ErasureImpactReader>>()
    .mockImplementation(reader ?? (async () => PREVIEW));
  const routes = createCustomerPrivacyRoutes({
    getSessionUser: async () => (signedIn ? user : null),
    findMembership: async () => (member ? { memberId: MEMBER_ID, role } : null),
    readErasureImpact,
  });
  const app = new Hono<RequestContext>()
    .use('*', requestIdMiddleware)
    .onError(errorHandler)
    .route('/', routes);
  return { app, readErasureImpact };
}

const url = (customerId = CUSTOMER_ID, workspaceId = WORKSPACE_ID) =>
  `/api/workspaces/${workspaceId}/customer-privacy/${customerId}/erasure-impact`;

describe('customer erasure impact route', () => {
  it.each([WorkspaceRole.OWNER, WorkspaceRole.ADMIN])(
    'lets a %s read counts bound to the session, member and path customer, never to client input',
    async (role) => {
      const { app, readErasureImpact } = setup({ role });
      const response = await app.request(url(CUSTOMER_ID.toUpperCase()), {
        headers: { 'x-workspace-id': 'attacker', 'x-member-id': 'attacker' },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      const body = await response.json();
      expect(customerErasureImpactResponseSchema.parse(body)).toEqual(PREVIEW);
      expect(readErasureImpact).toHaveBeenCalledTimes(1);
      expect(readErasureImpact).toHaveBeenCalledWith({
        userId: user.id,
        workspaceId: WORKSPACE_ID,
        memberId: MEMBER_ID,
        role,
        permissions: permissionsForRole(role),
        customerId: CUSTOMER_ID,
      });
    }
  );

  it.each([WorkspaceRole.MODERATOR, WorkspaceRole.AGENT])(
    'refuses a %s with 403 before any read',
    async (role) => {
      const { app, readErasureImpact } = setup({ role });
      const response = await app.request(url());
      expect(response.status).toBe(403);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect((await response.json()).error.code).toBe(API_ERROR_CODES.FORBIDDEN);
      expect(readErasureImpact).not.toHaveBeenCalled();
    }
  );

  it('answers 401 without a session and 404 for a non-member workspace, reading nothing', async () => {
    const signedOut = setup({ signedIn: false });
    const unauthenticated = await signedOut.app.request(url());
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get('Cache-Control')).toBe('private, no-store');
    const stranger = setup({ member: false });
    const missing = await stranger.app.request(url());
    expect(missing.status).toBe(404);
    expect((await missing.json()).error.code).toBe(API_ERROR_CODES.WORKSPACE_NOT_FOUND);
    expect(signedOut.readErasureImpact).not.toHaveBeenCalled();
    expect(stranger.readErasureImpact).not.toHaveBeenCalled();
    expect((await setup().app.request(url(CUSTOMER_ID, 'not-a-uuid'))).status).toBe(404);
  });

  it('answers a malformed customer id with the same 404 as a missing one, without reading', async () => {
    const { app, readErasureImpact } = setup();
    const malformed = await app.request(url('not-a-uuid'));
    expect(malformed.status).toBe(404);
    expect((await malformed.json()).error.code).toBe(API_ERROR_CODES.NOT_FOUND);
    expect(readErasureImpact).not.toHaveBeenCalled();
    const missing = setup({
      reader: async () => {
        throw new CustomerPrivacyRequestError('not_found');
      },
    });
    const response = await missing.app.request(url());
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect((await response.json()).error.code).toBe(API_ERROR_CODES.NOT_FOUND);
  });

  it('maps a service refusal to 403 and never leaks an unexpected failure', async () => {
    const refused = setup({
      reader: async () => {
        throw new CustomerPrivacyRequestError('forbidden');
      },
    });
    expect((await refused.app.request(url())).status).toBe(403);
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = setup({
      reader: async () => {
        throw new Error('SECRET-DB-DETAIL select * from customers');
      },
    });
    const response = await broken.app.request(url());
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('SECRET-DB-DETAIL');
    logged.mockRestore();
  });

  it('rejects any query string with 422 and never reads', async () => {
    const { app, readErasureImpact } = setup();
    const response = await app.request(`${url()}?workspaceId=other&limit=1`);
    expect(response.status).toBe(422);
    expect(readErasureImpact).not.toHaveBeenCalled();
  });

  it('is read-only: every mutating method is unrouted and reads nothing', async () => {
    const { app, readErasureImpact } = setup();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await app.request(url(), {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      expect(response.status).toBe(404);
    }
    expect(readErasureImpact).not.toHaveBeenCalled();
  });
});

describe('actor-bound read-only erasure counts and final original session', () => {
  const bound = `${url()}/actor-bound`;
  const post = (app: ReturnType<typeof setup>['app'], body: unknown) =>
    app.request(bound, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: 'synthetic=1' },
      body: JSON.stringify(body),
    });
  it('reads only after comparing the expected actual member, without new personal fields', async () => {
    const { app, readErasureImpact } = setup();
    expect(
      (await post(app, { expectedMemberId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })).status
    ).toBe(404);
    expect((await post(app, { expectedMemberId: MEMBER_ID, userId: user.id })).status).toBe(422);
    expect(readErasureImpact).not.toHaveBeenCalled();
    const response = await post(app, { expectedMemberId: MEMBER_ID });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual(PREVIEW);
    expect(readErasureImpact).toHaveBeenCalledTimes(1);
  });
  it.each(['GET', 'POST'])(
    'checks final original session after final member lookup for %s',
    async (method) => {
      const events: string[] = [];
      let current = true;
      let reads = 0;
      const app = new Hono<RequestContext>().onError(errorHandler).route(
        '/',
        createCustomerPrivacyRoutes({
          getSessionUser: async (headers) => {
            events.push('session');
            expect(headers.get('cookie')).toBe('synthetic=1');
            return current ? user : null;
          },
          findMembership: async () => {
            events.push('membership');
            if (reads) current = false;
            return { memberId: MEMBER_ID, role: WorkspaceRole.ADMIN };
          },
          readErasureImpact: async () => {
            reads++;
            events.push('read');
            return PREVIEW;
          },
        })
      );
      const response =
        method === 'POST'
          ? await app.request(bound, {
              method,
              headers: { 'content-type': 'application/json', cookie: 'synthetic=1' },
              body: JSON.stringify({ expectedMemberId: MEMBER_ID }),
            })
          : await app.request(url(), { headers: { cookie: 'synthetic=1' } });
      expect(response.status).toBe(401);
      expect(events).toEqual(['session', 'membership', 'read', 'membership', 'session']);
      expect(JSON.stringify(await response.json())).not.toContain('counts');
    }
  );
  it.each([
    { memberId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: WorkspaceRole.ADMIN },
    { memberId: MEMBER_ID, role: WorkspaceRole.AGENT },
    null,
  ])('rejects a replaced, removed or demoted actor after counts: %j', async (fresh) => {
    let count = 0;
    const app = new Hono<RequestContext>().onError(errorHandler).route(
      '/',
      createCustomerPrivacyRoutes({
        getSessionUser: async () => user,
        findMembership: async () =>
          count++ ? fresh : { memberId: MEMBER_ID, role: WorkspaceRole.ADMIN },
        readErasureImpact: async () => PREVIEW,
      })
    );
    const response = await app.request(bound, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedMemberId: MEMBER_ID }),
    });
    expect(response.status).toBe(fresh?.memberId === MEMBER_ID ? 403 : 404);
    expect(JSON.stringify(await response.json())).not.toContain('counts');
  });
});
