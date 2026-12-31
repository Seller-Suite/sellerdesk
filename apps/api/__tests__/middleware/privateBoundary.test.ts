import { zValidator } from '@hono/zod-validator';
import { WorkspaceRole, permissionsForRole } from '@repo/contracts';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';

// Test-only transport over the actual composed app, matching the existing typed acceptance harness.
// No server startup, network, database, Better Auth provider, or new workspace dependency.
import { getBusinessSettings } from '../../../../packages/api-client/src/businessSettings';
import { createApiClient } from '../../../../packages/api-client/src/client';
import { listCustomerDirectory } from '../../../../packages/api-client/src/customerDirectory';
import { toApiError } from '../../../../packages/api-client/src/errors';

import { createApp } from '../../src/app';
import { PRIVATE_CACHE_CONTROL, REQUEST_ID_HEADER } from '../../src/middleware/constants';
import { errorHandler } from '../../src/middleware/errorHandler';
import { requestIdMiddleware } from '../../src/middleware/requestId';
import { requireAuth } from '../../src/middleware/requireAuth';
import { requireJsonBody } from '../../src/middleware/requireJsonBody';
import type { RequestContext } from '../../src/middleware/types';
import { createBusinessSettingsRoutes } from '../../src/modules/businessSettings/routes';
import { CUSTOMER_DIRECTORY_MAX_BODY_BYTES } from '../../src/modules/customers/constants';
import { createCustomerDirectoryRoutes } from '../../src/modules/customers/routes';

const BASE = 'https://api-boundary.example.test';
const ORIGIN = 'https://app-boundary.example.test';
const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const MEMBER = '22222222-2222-4222-8222-222222222222';
const USER = { id: '33333333-3333-4333-8333-333333333333', name: 'TEST-ONLY', role: 'user' };
const COOKIE = 'session=TEST-ONLY-current';
const CALLER_REQUEST_ID = 'TEST-ONLY-untrusted-correlation';
const CUSTOMER_PATH = `/api/workspaces/${WORKSPACE}/customers/search`;
const SETTINGS_PATH = `/api/workspaces/${WORKSPACE}/business-settings`;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Asserts the actual final response is private, correlated by a server-generated id and browser-readable only for its configured origin. */
function expectPrivate(response: Response) {
  expect(response.headers.get('Cache-Control')).toBe(PRIVATE_CACHE_CONTROL);
  const id = response.headers.get(REQUEST_ID_HEADER);
  expect(id).toMatch(UUID_PATTERN);
  expect(id).not.toBe(CALLER_REQUEST_ID);
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
  expect(response.headers.get('Access-Control-Allow-Credentials')).toBe('true');
  expect(response.headers.get('Access-Control-Expose-Headers')?.toLowerCase()).toContain(
    REQUEST_ID_HEADER.toLowerCase()
  );
  return id;
}

/** Real composed private customer and settings routes over synthetic session/membership and service stubs. */
function setup(signedIn = true) {
  const getSessionUser = jest.fn(async (headers: Headers) =>
    signedIn && headers.get('Cookie') === COOKIE ? USER : null
  );
  const findMembership = jest.fn(async (workspaceId: string, userId: string) =>
    workspaceId === WORKSPACE && userId === USER.id
      ? { memberId: MEMBER, role: WorkspaceRole.AGENT }
      : null
  );
  const listCustomers = jest.fn(async () => ({ items: [], nextCursor: null }));
  const readCustomer = jest.fn();
  const readBusinessSettings = jest.fn();
  const updateBusinessSettings = jest.fn();
  const app = createApp({
    corsOrigins: [ORIGIN],
    authHandler: new Hono(),
    inboxRoutes: new Hono(),
    productRoutes: new Hono(),
    workspaceRoutes: new Hono(),
    customerDirectoryRoutes: createCustomerDirectoryRoutes({
      getSessionUser,
      findMembership,
      listCustomers,
      readCustomer,
    }),
    businessSettingsRoutes: createBusinessSettingsRoutes({
      getSessionUser,
      findMembership,
      readBusinessSettings,
      updateBusinessSettings,
    }),
  });
  const observations: { request: Request; init?: RequestInit; response: Response }[] = [];
  const transport: typeof fetch = jest.fn(async (input, init) => {
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    headers.set('Origin', ORIGIN);
    headers.set(REQUEST_ID_HEADER, CALLER_REQUEST_ID);
    const request = new Request(input, { ...init, headers });
    const response = await app.request(request);
    observations.push({ request, init, response });
    return response;
  });
  const onUnauthorized = jest.fn();
  const client = createApiClient(BASE, {
    fetch: transport,
    auth: { usesBrowserCookies: false, getCookie: () => COOKIE, onUnauthorized },
  });
  return {
    app,
    observations,
    client,
    onUnauthorized,
    listCustomers,
    getSessionUser,
    findMembership,
    readBusinessSettings,
  };
}

/** Calls the existing read-only customer route with synthetic raw JSON, including malformed or oversized input. */
function rawSearch(
  app: ReturnType<typeof setup>['app'],
  body: string,
  contentType = 'application/json'
) {
  return app.request(CUSTOMER_PATH, {
    method: 'POST',
    headers: {
      Origin: ORIGIN,
      Cookie: COOKIE,
      'Content-Type': contentType,
      [REQUEST_ID_HEADER]: CALLER_REQUEST_ID,
    },
    body,
  });
}

describe('the real composed API with its typed private transport', () => {
  it('sends only the current session, preserves private POST search, and returns a generated correlation id', async () => {
    const { client, observations, listCustomers } = setup();
    await expect(
      listCustomerDirectory(client, WORKSPACE, { search: 'TEST-ONLY keyword' })
    ).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    const entry = observations[0]!;
    expect(entry.request.method).toBe('POST');
    expect(new URL(entry.request.url).pathname).toBe(CUSTOMER_PATH);
    expect(new URL(entry.request.url).search).toBe('');
    expect(entry.request.headers.get('Cookie')).toBe(COOKIE);
    expect(entry.init?.credentials).toBe('omit');
    expect(entry.init?.cache).toBe('no-store');
    expectPrivate(entry.response);
    expect(listCustomers).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      memberId: MEMBER,
      userId: USER.id,
      permissions: permissionsForRole(WorkspaceRole.AGENT),
      body: { search: 'TEST-ONLY keyword' },
    });
    expect(observations).toHaveLength(1);
  });

  it('retains the typed 401 and one session recheck, with no replay or service access', async () => {
    const { client, observations, onUnauthorized, findMembership, listCustomers } = setup(false);
    await expect(listCustomerDirectory(client, WORKSPACE, {})).rejects.toMatchObject({
      status: 401,
      code: 'unauthorized',
      message: 'Sign in to continue.',
    });
    expectPrivate(observations[0]!.response);
    expect(observations).toHaveLength(1);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(findMembership).not.toHaveBeenCalled();
    expect(listCustomers).not.toHaveBeenCalled();
  });

  it('retains an actual route-level 403 without a session recheck or service read', async () => {
    const { client, observations, onUnauthorized, readBusinessSettings } = setup();
    await expect(getBusinessSettings(client, WORKSPACE)).rejects.toMatchObject({
      status: 403,
      code: 'forbidden',
    });
    expect(new URL(observations[0]!.request.url).pathname).toBe(SETTINGS_PATH);
    expectPrivate(observations[0]!.response);
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(readBusinessSettings).not.toHaveBeenCalled();
  });

  it.each([
    ['malformed', '{', 'application/json', 400, 'malformed_request'],
    ['type-invalid', '{"search":42}', 'application/json', 422, 'validation_failed'],
    [
      'unexpected field',
      '{"private":"TEST-ONLY detail"}',
      'application/json',
      422,
      'validation_failed',
    ],
    ['wrong content type', '{}', 'text/plain', 400, 'malformed_request'],
  ] as const)(
    'rejects %s before the service and keeps the existing error contract',
    async (_label, body, contentType, status, code) => {
      const { app, listCustomers } = setup();
      const response = await rawSearch(app, body, contentType);
      expectPrivate(response);
      const error = await toApiError(response);
      expect(error).toMatchObject({ status, code });
      expect(error.message).not.toContain('TEST-ONLY detail');
      expect(listCustomers).not.toHaveBeenCalled();
    }
  );

  it('honours the existing route-specific byte limit and returns a bounded generic HTTP exception', async () => {
    const { app, listCustomers } = setup();
    const response = await rawSearch(
      app,
      JSON.stringify({ search: 'x'.repeat(CUSTOMER_DIRECTORY_MAX_BODY_BYTES) })
    );
    expectPrivate(response);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({
      error: { code: 'http_error', message: 'Request failed' },
    });
    expect(listCustomers).not.toHaveBeenCalled();
  });

  it('keeps a configured origin and generation-safe id on a redacted unexpected database failure', async () => {
    const { client, listCustomers, observations } = setup();
    listCustomers.mockRejectedValueOnce(
      new Error('TEST-ONLY-secret query parameter', {
        cause: Object.assign(new Error('TEST-ONLY-secret database detail'), { code: '42703' }),
      })
    );
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(
        listCustomerDirectory(client, WORKSPACE, { search: 'TEST-ONLY-sensitive' })
      ).rejects.toMatchObject({
        status: 500,
        code: 'internal_error',
        message: 'Something went wrong',
      });
      const id = expectPrivate(observations[0]!.response);
      expect(log).toHaveBeenCalledWith('Unhandled API error', {
        requestId: id,
        method: 'POST',
        route: '/api/workspaces/:workspaceId/customers/search',
        category: 'database_schema',
        code: '42703',
      });
      expect(JSON.stringify(log.mock.calls)).not.toContain('TEST-ONLY');
    } finally {
      log.mockRestore();
    }
  });

  it('does not expose an HTTP exception message or Response body through the actual route', async () => {
    const { client, listCustomers, observations } = setup();
    listCustomers.mockRejectedValueOnce(
      new HTTPException(502, {
        message: 'TEST-ONLY-secret upstream URL',
        res: new Response('TEST-ONLY-secret body', { status: 502 }),
      })
    );
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(listCustomerDirectory(client, WORKSPACE, {})).rejects.toMatchObject({
        status: 502,
        code: 'http_error',
        message: 'Request failed',
      });
      const id = expectPrivate(observations[0]!.response);
      expect(log).toHaveBeenCalledWith(
        'Unhandled API error',
        expect.objectContaining({ requestId: id, category: 'unexpected' })
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain('TEST-ONLY');
    } finally {
      log.mockRestore();
    }
  });

  it('does not broaden the existing origin policy on an authenticated refusal', async () => {
    const { app } = setup(false);
    const response = await app.request(CUSTOMER_PATH, {
      method: 'POST',
      headers: { Origin: 'https://unconfigured.example.test', 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(response.headers.get('Cache-Control')).toBe(PRIVATE_CACHE_CONTROL);
    expect(response.headers.get(REQUEST_ID_HEADER)).toMatch(UUID_PATTERN);
  });
});

describe('the middleware boundary itself', () => {
  it('reasserts private cache and generated correlation headers even if a handler replaces them', async () => {
    const app = new Hono<RequestContext>()
      .onError(errorHandler)
      .use(
        '*',
        requestIdMiddleware,
        requireAuth(async () => USER)
      )
      .get(
        '/raw',
        () =>
          new Response('synthetic', {
            headers: {
              'Cache-Control': 'public, max-age=600',
              [REQUEST_ID_HEADER]: CALLER_REQUEST_ID,
            },
          })
      )
      .get('/hono', (c) => {
        c.header('Cache-Control', 'public');
        c.header(REQUEST_ID_HEADER, CALLER_REQUEST_ID);
        return c.json({ synthetic: true });
      });
    for (const path of ['/raw', '/hono']) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe(PRIVATE_CACHE_CONTROL);
      expect(response.headers.get(REQUEST_ID_HEADER)).toMatch(UUID_PATTERN);
      expect(response.headers.get(REQUEST_ID_HEADER)).not.toBe(CALLER_REQUEST_ID);
    }
  });

  it('keeps a session-reader failure private, correlated and generic before a handler can run', async () => {
    const attempted = jest.fn();
    const app = new Hono<RequestContext>()
      .onError(errorHandler)
      .use(
        '*',
        requestIdMiddleware,
        requireAuth(async () => {
          throw new Error('TEST-ONLY session detail');
        })
      )
      .get('/private', (c) => {
        attempted();
        return c.text('never');
      });
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await app.request('/private');
      expect(response.status).toBe(500);
      expect(response.headers.get('Cache-Control')).toBe(PRIVATE_CACHE_CONTROL);
      expect(response.headers.get(REQUEST_ID_HEADER)).toMatch(UUID_PATTERN);
      expect(await response.json()).toEqual({
        error: { code: 'internal_error', message: 'Something went wrong' },
      });
      expect(attempted).not.toHaveBeenCalled();
      expect(JSON.stringify(log.mock.calls)).not.toContain('TEST-ONLY');
    } finally {
      log.mockRestore();
    }
  });

  it('reads a single stream through the Hono cache and keeps the downstream schema validator authoritative', async () => {
    const clone = jest.spyOn(Request.prototype, 'clone');
    const app = new Hono().post(
      '/validate',
      requireJsonBody,
      zValidator('json', z.object({ value: z.string() })),
      async (c) => c.json({ validated: c.req.valid('json'), reread: await c.req.json() })
    );
    try {
      const response = await app.request('/validate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"value":"synthetic"}',
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        validated: { value: 'synthetic' },
        reread: { value: 'synthetic' },
      });
      expect(clone).not.toHaveBeenCalled();
      const wrong = await app.request('/validate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"value":42}',
      });
      expect(wrong.status).toBe(400);
    } finally {
      clone.mockRestore();
    }
  });
});
