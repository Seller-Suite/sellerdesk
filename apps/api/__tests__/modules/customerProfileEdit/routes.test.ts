import { randomUUID } from 'node:crypto';
import { WorkspaceRole, permissionsForRole, type Permission } from '@repo/contracts';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { createCustomerProfileEditRoutes } from '../../../src/modules/customers/customerProfileEditRoutes';
import type { CustomerProfileEditResult } from '../../../src/modules/customers/customerProfileEdit';

const workspaceId = randomUUID();
const customerId = randomUUID();
const memberId = randomUUID();
const userId = randomUUID();
const other = randomUUID();
const identity = { expectedMemberId: memberId, expectedUserId: userId };
const body = { ...identity, expectedVersion: 3, displayName: 'New Name' };
const profile = {
  workspaceId,
  customerId,
  memberId,
  userId,
  displayName: 'New Name',
  locationLabel: null,
  version: 4,
};
const ok: CustomerProfileEditResult = { status: 'ok', profile };
const user = { id: userId, name: 'Seller', role: 'user' };
const member = { memberId, role: WorkspaceRole.AGENT };
const base = `/api/workspaces/${workspaceId}/inbox/customers/${customerId}`;
let grants: Permission[] = [];
jest.mock('@repo/contracts', () => ({
  ...jest.requireActual('@repo/contracts'),
  permissionsForRole: jest.fn(() => grants),
}));
const paths = [
  { method: 'PATCH', suffix: '', body },
  { method: 'POST', suffix: '/profile/actor-bound', body: identity },
] as const;

function fixture(enabled?: boolean) {
  const getSessionUser = jest.fn<Promise<typeof user | null>, [Headers]>(async () => user);
  const findMembership = jest.fn<Promise<typeof member | null>, [string, string]>(
    async () => member
  );
  const updateProfile = jest.fn<Promise<CustomerProfileEditResult>, [unknown]>(async () => ok);
  const readProfile = jest.fn<Promise<CustomerProfileEditResult>, [unknown]>(async () => ok);
  const app = new Hono().route(
    '/',
    createCustomerProfileEditRoutes({
      getSessionUser,
      findMembership,
      updateProfile,
      readProfile,
      ...(enabled === undefined ? {} : { writesEnabled: enabled }),
    })
  );
  function request(
    path: (typeof paths)[number],
    input: unknown = path.body,
    options: { url?: string; headers?: Record<string, string> } = {}
  ) {
    return app.request((options.url ?? base) + path.suffix, {
      method: path.method,
      headers: options.headers ?? { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
  }
  return { app, request, getSessionUser, findMembership, readProfile, updateProfile };
}

beforeEach(() => {
  jest.resetAllMocks();
  const actual = jest.requireActual<typeof import('@repo/contracts')>('@repo/contracts');
  grants = actual.permissionsForRole(WorkspaceRole.AGENT);
  jest.mocked(permissionsForRole).mockImplementation(() => grants);
});

async function check(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
}
const refusals = [
  { status: 'forbidden', http: 403, code: 'forbidden' },
  { status: 'not_found', http: 404, code: 'not_found' },
  { status: 'invalid', http: 422, code: 'validation_failed' },
  { status: 'conflict', http: 409, code: 'customer_version_conflict' },
] as const;

describe('Staged actor-bound customer profile route boundaries', () => {
  it('holds writes off by default but permits the guarded read-only snapshot path', async () => {
    const { request, readProfile, updateProfile } = fixture();
    await check(await request(paths[0]), 503);
    expect(updateProfile).not.toHaveBeenCalled();
    const response = await request(paths[1]);
    await check(response, 200);
    expect(await response.json()).toEqual(profile);
    expect(readProfile).toHaveBeenCalledTimes(2);
  });

  it.each(paths)('rejects unauthorized session and missing membership on $method', async (path) => {
    const { request, getSessionUser, findMembership, readProfile, updateProfile } = fixture(true);
    getSessionUser.mockResolvedValueOnce(null);
    expect((await request(path)).status).toBe(401);
    findMembership.mockResolvedValueOnce(null);
    expect((await request(path)).status).toBe(404);
    expect(readProfile).not.toHaveBeenCalled();
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it.each(paths)('requires both inbox.read and customers.write on $method', async (path) => {
    const { request, readProfile, updateProfile } = fixture(true);
    grants = ['inbox.read'];
    expect((await request(path)).status).toBe(403);
    grants = ['customers.write'];
    expect((await request(path)).status).toBe(403);
    expect(readProfile).not.toHaveBeenCalled();
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it.each(paths)(
    'rejects query parameters, missing/wrong media type and non-JSON body on $method',
    async (path) => {
      const { request, app, readProfile, updateProfile } = fixture(true);
      // Append query after the suffix, not before it.
      const query = await app.request(base + path.suffix + '?private=1', {
        method: path.method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(path.body),
      });
      await check(query, 400);
      await check(
        await request(path, path.body, { headers: { 'content-type': 'text/plain' } }),
        400
      );
      await check(await app.request(base + path.suffix, { method: path.method }), 400);
      await check(
        await app.request(base + path.suffix, {
          method: path.method,
          headers: { 'content-type': 'application/json' },
          body: '{',
        }),
        400
      );
      expect(readProfile).not.toHaveBeenCalled();
      expect(updateProfile).not.toHaveBeenCalled();
    }
  );

  it.each(paths)(
    'strictly rejects identity override and oversized payload on $method',
    async (path) => {
      const { request, readProfile, updateProfile } = fixture(true);
      await check(await request(path, { ...path.body, email: 'private@example.test' }), 422);
      const oversized = { ...path.body, extra: 'x'.repeat(5000) };
      await check(
        await request(path, oversized, {
          headers: {
            'content-type': 'application/json',
            'content-length': String(JSON.stringify(oversized).length),
          },
        }),
        413
      );
      expect(readProfile).not.toHaveBeenCalled();
      expect(updateProfile).not.toHaveBeenCalled();
    }
  );

  it.each(paths)(
    'refuses malformed customer and mismatched expected actor on $method',
    async (path) => {
      const { request, readProfile, updateProfile } = fixture(true);
      await check(await request(path, path.body, { url: base.replace(customerId, 'bad') }), 404);
      await check(await request(path, { ...path.body, expectedMemberId: other }), 404);
      await check(await request(path, { ...path.body, expectedUserId: other }), 404);
      expect(readProfile).not.toHaveBeenCalled();
      expect(updateProfile).not.toHaveBeenCalled();
    }
  );

  it('dispatches exact normalized patch and validates fresh readback before disclosing response', async () => {
    const { request, readProfile, updateProfile } = fixture(true);
    const response = await request(
      paths[0],
      { ...body, displayName: ' New Name ' },
      { headers: { 'content-type': 'Application/JSON; charset=utf-8' } }
    );
    await check(response, 200);
    expect(await response.json()).toEqual(profile);
    const scope = { workspaceId, customerId, memberId, userId, permissions: grants };
    expect(updateProfile).toHaveBeenCalledWith({ ...scope, input: body });
    expect(readProfile).toHaveBeenCalledWith({ ...scope, input: identity });
    expect(updateProfile).toHaveBeenCalledTimes(1);
    expect(readProfile).toHaveBeenCalledTimes(1);
  });

  it('returns the latest of two actor-bound reads, without forwarding any write', async () => {
    const { request, readProfile, updateProfile } = fixture(true);
    readProfile.mockResolvedValueOnce({
      status: 'ok',
      profile: { ...profile, version: 3, displayName: 'Old Name' },
    });
    const response = await request(paths[1]);
    await check(response, 200);
    expect(await response.json()).toEqual(profile);
    expect(readProfile).toHaveBeenCalledTimes(2);
    expect(readProfile).toHaveBeenCalledWith({
      workspaceId,
      customerId,
      memberId,
      userId,
      permissions: grants,
      input: identity,
    });
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it.each(refusals)(
    'maps update $status and avoids reading back on refusal',
    async ({ status, http, code }) => {
      const { request, readProfile, updateProfile } = fixture(true);
      updateProfile.mockResolvedValueOnce({ status });
      const response = await request(paths[0]);
      await check(response, http);
      expect((await response.json()).error.code).toBe(code);
      expect(readProfile).not.toHaveBeenCalled();
    }
  );

  it.each(refusals)(
    'maps a failed readback $status without disclosing committed result',
    async ({ status, http, code }) => {
      const { request, readProfile, updateProfile } = fixture(true);
      readProfile.mockResolvedValueOnce({ status });
      const response = await request(paths[0]);
      await check(response, http);
      expect((await response.json()).error.code).toBe(code);
      expect(updateProfile).toHaveBeenCalledTimes(1);
    }
  );

  it.each(refusals)(
    'maps first or second read $status without exposing stale profile',
    async ({ status, http, code }) => {
      for (const failureAt of [1, 2]) {
        const { request, readProfile, updateProfile } = fixture(true);
        if (failureAt === 2) readProfile.mockResolvedValueOnce(ok);
        readProfile.mockResolvedValueOnce({ status });
        const response = await request(paths[1]);
        await check(response, http);
        expect((await response.json()).error.code).toBe(code);
        expect(readProfile).toHaveBeenCalledTimes(failureAt);
        expect(updateProfile).not.toHaveBeenCalled();
      }
    }
  );
});

describe('Current actor proof after asynchronous service work', () => {
  it.each([
    { status: 401, label: 'retired session', change: 'session' },
    { status: 404, label: 'rebound membership', change: 'member' },
    { status: 403, label: 'unknown current role', change: 'role' },
  ] as const)('refuses $label before PATCH dispatch', async ({ status, change }) => {
    const { request, getSessionUser, findMembership, updateProfile } = fixture(true);
    if (change === 'session')
      getSessionUser.mockResolvedValueOnce(user).mockResolvedValueOnce(null);
    if (change === 'member')
      findMembership
        .mockResolvedValueOnce(member)
        .mockResolvedValueOnce({ ...member, memberId: other });
    if (change === 'role')
      findMembership
        .mockResolvedValueOnce(member)
        .mockResolvedValueOnce({ ...member, role: 'unknown' as WorkspaceRole });
    await check(await request(paths[0]), status);
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it.each(paths)('withholds successful results from a retired session on $method', async (path) => {
    const { request, getSessionUser } = fixture(true);
    getSessionUser.mockResolvedValueOnce(user);
    if (path.method === 'PATCH') getSessionUser.mockResolvedValueOnce(user);
    getSessionUser.mockResolvedValueOnce(null);
    const response = await request(path);
    await check(response, 401);
    expect(await response.text()).not.toContain(profile.displayName);
  });

  it.each(paths)(
    'withholds successful results from rebound membership on $method',
    async (path) => {
      const { request, findMembership } = fixture(true);
      findMembership.mockResolvedValueOnce(member);
      if (path.method === 'PATCH') findMembership.mockResolvedValueOnce(member);
      findMembership.mockResolvedValueOnce(null);
      const response = await request(path);
      await check(response, 404);
      expect(await response.text()).not.toContain(profile.displayName);
    }
  );

  it.each(paths)('does not expose a service failure on $method', async (path) => {
    const { request, updateProfile, readProfile } = fixture(true);
    const service = path.method === 'PATCH' ? updateProfile : readProfile;
    service.mockRejectedValueOnce(new Error('private storage details'));
    const failure = await request(path);
    await check(failure, 500);
    expect(await failure.text()).not.toContain('private storage details');
    service.mockRejectedValueOnce(new HTTPException(418, { message: 'private exception' }));
    const handled = await request(path);
    await check(handled, 418);
    expect(await handled.json()).toEqual({
      error: { code: 'http_error', message: 'Request failed.' },
    });
  });
});
