import {
  READINESS_CHECK_KEYS,
  WorkspaceRole,
  actorBoundReceiptHealthResponseSchema,
  type ReceiptHealth,
} from '@repo/contracts';
import { Hono } from 'hono';

import {
  createActorBoundReceiptHealthClient,
  readActorBoundReceiptHealth,
} from '../../../packages/api-client/src/actorBoundReceiptHealth';
import { ApiError } from '../../../packages/api-client/src/errors';
import { createApp } from '../src/app';
import { PRIVATE_CACHE_CONTROL, REQUEST_ID_HEADER } from '../src/middleware/constants';
import { createActorBoundReceiptHealthRoutes } from '../src/modules/inbox/readiness/actorBoundRoutes';
import { createReceiptHealthRoutes } from '../src/modules/inbox/readiness/routes';

// Proves the actor-bound readiness router works when mounted through the real createApp, in the same position as the
// additive integration patch (beside receiptHealthRoutes). Synthetic session, membership and reader only: no server start,
// database, Better Auth, Meta or network.
const BASE = 'https://api-readiness.example.test';
const ORIGIN = 'https://app-readiness.example.test';
const OTHER_ORIGIN = 'https://other.example.test';
const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const OTHER_WORKSPACE = '44444444-4444-4444-8444-444444444444';
const MEMBER = '22222222-2222-4222-8222-222222222222';
const USER = { id: '33333333-3333-4333-8333-333333333333', name: 'TEST-ONLY', role: 'user' };
const COOKIE = 'session=TEST-ONLY-current';
const NOW = '2026-12-30T10:00:00.000Z';
const ZERO_CODES = {
  invalid_receipt: 0,
  lease_expired: 0,
  status_held: 0,
  identity_held: 0,
  other: 0,
};
const PATH = `/api/workspaces/${WORKSPACE}/inbox/setup/actor-bound`;

// A valid synthetic snapshot for one workspace: counts and closed states only, Meta unverified.
function health(workspaceId = WORKSPACE): ReceiptHealth {
  return {
    workspaceId,
    generatedAt: NOW,
    overall: 'local_checks_passed',
    providerVerification: 'unverified',
    receipts: {
      byStatus: { pending: 0, processing: 0, done: 0, failed: 0, dead: 0 },
      byEventType: { inbound_message: 0, echo_message: 0, message_status: 0 },
      bySource: { whatsapp: 0, instagram: 0 },
      failedByError: ZERO_CODES,
      deadByError: ZERO_CODES,
      oldestUnfinishedAgeSeconds: null,
      lastProcessedAt: null,
    },
    recentDead: [],
    channels: {
      total: 0,
      byStatus: {
        connecting: 0,
        connected: 0,
        reauthorization_required: 0,
        disconnected: 0,
        error: 0,
      },
    },
    checks: READINESS_CHECK_KEYS.map((key) => ({
      key,
      state: key === 'providerPermissions' || key === 'appReview' ? 'not_checked' : 'ok',
    })),
  };
}

type Setup = { role?: WorkspaceRole; member?: boolean; signedIn?: boolean; mount?: boolean };

// The real app, with the actor-bound router mounted in the receipt-health slot exactly as the patch does.
function setup({
  role = WorkspaceRole.ADMIN,
  member = true,
  signedIn = true,
  mount = true,
}: Setup = {}) {
  const getSessionUser = jest.fn(async (headers: Headers) =>
    signedIn && headers.get('Cookie') === COOKIE ? USER : null
  );
  const findMembership = jest.fn(async (workspaceId: string, userId: string) =>
    member && workspaceId === WORKSPACE && userId === USER.id ? { memberId: MEMBER, role } : null
  );
  const readReceiptHealth = jest.fn(async (actor: { workspaceId: string }) =>
    health(actor.workspaceId)
  );
  const dependencies = { getSessionUser, findMembership, readReceiptHealth };
  const app = createApp({
    corsOrigins: [ORIGIN],
    authHandler: new Hono(),
    inboxRoutes: new Hono(),
    productRoutes: new Hono(),
    workspaceRoutes: new Hono(),
    receiptHealthRoutes: createReceiptHealthRoutes(dependencies),
    ...(mount
      ? { actorBoundReceiptHealthRoutes: createActorBoundReceiptHealthRoutes(dependencies) }
      : {}),
  });
  const post = (path = PATH, body: unknown = { expectedMemberId: MEMBER }, origin = ORIGIN) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: COOKIE, origin },
      body: JSON.stringify(body),
    });
  return { app, post, readReceiptHealth, getSessionUser, findMembership };
}

describe('actor-bound readiness through the real createApp', () => {
  it('serves the attested snapshot with private, correlated, origin-scoped headers', async () => {
    const { post, readReceiptHealth } = setup();
    const response = await post();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe(PRIVATE_CACHE_CONTROL);
    expect(response.headers.get(REQUEST_ID_HEADER)).toMatch(/^[0-9a-f-]{36}$/i);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(response.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(actorBoundReceiptHealthResponseSchema.parse(await response.json())).toEqual({
      memberId: MEMBER,
      health: health(),
    });
    expect(readReceiptHealth).toHaveBeenCalledWith({
      userId: USER.id,
      memberId: MEMBER,
      workspaceId: WORKSPACE,
    });
  });

  it('answers a browser preflight for the JSON POST only for the configured origin', async () => {
    const { app } = setup();
    const preflight = (origin: string) =>
      app.request(PATH, {
        method: 'OPTIONS',
        headers: {
          origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      });
    const allowed = await preflight(ORIGIN);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(allowed.headers.get('Access-Control-Allow-Methods')).toContain('POST');
    expect(allowed.headers.get('Access-Control-Allow-Headers')?.toLowerCase()).toContain(
      'content-type'
    );
    expect(allowed.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    const denied = await preflight(OTHER_ORIGIN);
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it.each([
    ['no session', { signedIn: false }, 401],
    ['a non-member', { member: false }, 404],
    ['a member without channel management', { role: WorkspaceRole.AGENT }, 403],
    ['a moderator', { role: WorkspaceRole.MODERATOR }, 403],
  ])('refuses %s before any read', async (_label, options, status) => {
    const { post, readReceiptHealth } = setup(options);
    const response = await post();
    expect(response.status).toBe(status);
    expect(response.headers.get('Cache-Control')).toBe(PRIVATE_CACHE_CONTROL);
    expect(readReceiptHealth).not.toHaveBeenCalled();
  });

  it('refuses another workspace, a forged member and a client-supplied identity without disclosure', async () => {
    const { post, readReceiptHealth } = setup();
    const other = await post(`/api/workspaces/${OTHER_WORKSPACE}/inbox/setup/actor-bound`);
    const forged = await post(PATH, { expectedMemberId: '55555555-5555-4555-8555-555555555555' });
    const extra = await post(PATH, { expectedMemberId: MEMBER, userId: USER.id });
    expect([other.status, forged.status, extra.status]).toEqual([404, 404, 400]);
    expect(JSON.stringify(await forged.json())).not.toContain(MEMBER);
    expect(readReceiptHealth).not.toHaveBeenCalled();
  });

  it('still serves the existing workspace GET beside it and never serves a write method', async () => {
    const { app } = setup();
    const get = await app.request(`/api/workspaces/${WORKSPACE}/inbox/setup`, {
      headers: { cookie: COOKIE },
    });
    expect(get.status).toBe(200);
    const put = await app.request(PATH, { method: 'PUT', headers: { cookie: COOKIE } });
    expect(put.status).toBe(404);
  });

  it('is absent from createApp until the integration mounts it (default off), as is the connect router', async () => {
    const { post, app, readReceiptHealth } = setup({ mount: false });
    expect((await post()).status).toBe(404);
    const connect = await app.request(
      `/api/workspaces/${WORKSPACE}/inbox/channels/whatsapp/connect`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: COOKIE },
        body: '{}',
      }
    );
    expect(connect.status).toBe(404);
    expect(readReceiptHealth).not.toHaveBeenCalled();
  });

  it('is read end to end by the typed client, which maps a denial to an ApiError', async () => {
    const { app, readReceiptHealth } = setup();
    // Routes the typed client's requests into the real app, with or without the synthetic session cookie.
    const clientWith = (cookie?: string) =>
      createActorBoundReceiptHealthClient(BASE, {
        fetch: ((input: RequestInfo | URL, init?: RequestInit) => {
          const headers = new Headers(init?.headers);
          if (cookie) headers.set('cookie', cookie);
          return app.request(new Request(input, { ...init, headers }));
        }) as typeof fetch,
      });
    const attemptFor = (client: ReturnType<typeof clientWith>) => ({
      client,
      workspaceId: WORKSPACE,
      memberId: MEMBER,
      userId: USER.id,
      sessionId: 'TEST-ONLY-session',
    });
    const signedIn = clientWith(COOKIE);
    const snapshot = await readActorBoundReceiptHealth(signedIn, attemptFor(signedIn), () => true);
    expect(snapshot).toEqual({ memberId: MEMBER, health: health() });
    const anonymous = clientWith();
    const refused = await readActorBoundReceiptHealth(
      anonymous,
      attemptFor(anonymous),
      () => true
    ).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ApiError);
    expect((refused as ApiError).status).toBe(401);
    expect(readReceiptHealth).toHaveBeenCalledTimes(1);
  });
});
