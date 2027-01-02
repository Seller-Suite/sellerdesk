import { WorkspaceRole, permissionsForRole, type OperationRecoveryResponse } from '@repo/contracts';
import type { Database } from '@repo/database';
import { HTTPException } from 'hono/http-exception';

import type { SessionUserReader, WorkspaceMembershipFinder } from '../../../src/middleware/types';
import { createOperationRecoveryRoutes } from '../../../src/modules/operationRecovery/routes';
import {
  fenceOperation,
  OperationRecoveryError,
  prepareOperation,
  readOperationStatus,
} from '../../../src/modules/operationRecovery/service';

jest.mock('../../../src/modules/operationRecovery/service', () => ({
  ...jest.requireActual('../../../src/modules/operationRecovery/service'),
  prepareOperation: jest.fn(),
  readOperationStatus: jest.fn(),
  fenceOperation: jest.fn(),
}));
const prepare = jest.mocked(prepareOperation);
const read = jest.mocked(readOperationStatus);
const fence = jest.mocked(fenceOperation);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const workspaceId = uuid(1);
const memberId = uuid(2);
const user = { id: uuid(3), name: 'TEST-ONLY', role: 'user' };
const member = { memberId, role: WorkspaceRole.ADMIN };
const actor = {
  workspaceId,
  memberId,
  userId: user.id,
  permissions: permissionsForRole(member.role),
};
const token = { operationId: uuid(4), fingerprint: 'a'.repeat(64) };
const input = { ...token, expectedMemberId: memberId };
const known = {
  ...token,
  kind: 'product_create',
  status: 'pending',
  workspaceId,
  memberId,
} as const satisfies OperationRecoveryResponse;
const unknown = { ...token, status: 'unknown' } as const satisfies OperationRecoveryResponse;
const prefix = `/api/workspaces/${workspaceId}/operation-recovery`;
const db = {} as Database;

/** Real route/middleware; service and authenticated actor lookups are deterministic synthetic stubs. */
function setup(enabled?: boolean) {
  const getSessionUser = jest
    .fn<ReturnType<SessionUserReader>, Parameters<SessionUserReader>>()
    .mockResolvedValue(user);
  const findMembership = jest
    .fn<ReturnType<WorkspaceMembershipFinder>, Parameters<WorkspaceMembershipFinder>>()
    .mockResolvedValue(member);
  const app = createOperationRecoveryRoutes({
    db,
    getSessionUser,
    findMembership,
    prepareOperation,
    readOperationStatus,
    fenceOperation,
    enabled,
    isPrepareKindEnabled: () => true,
  });
  return { app, getSessionUser, findMembership };
}
function send(app: ReturnType<typeof setup>['app'], route: string, body: unknown) {
  return app.request(`${prefix}/${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
async function denied(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  const body = await response.json();
  expect(body).toMatchObject({ error: { code } });
  expect(JSON.stringify(body)).not.toContain(token.fingerprint);
  expect(JSON.stringify(body)).not.toContain('TEST-ONLY PRIVATE');
}
beforeEach(() => {
  jest.resetAllMocks();
  prepare.mockResolvedValue(known);
  read.mockResolvedValue(known);
  fence.mockResolvedValue({ ...known, status: 'definitive_not_committed' });
});

describe('staged operation recovery route', () => {
  it('remains default-off for every endpoint without reading or writing any receipt', async () => {
    const h = setup();
    await denied(
      await send(h.app, 'prepare', { ...input, kind: 'product_create' }),
      503,
      'service_unavailable'
    );
    await denied(await send(h.app, 'status', input), 503, 'service_unavailable');
    await denied(await send(h.app, 'fence', input), 503, 'service_unavailable');
    expect(prepare).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(fence).not.toHaveBeenCalled();
  });
  it('uses the real actor and exact private token, not body authority, and returns only the receipt', async () => {
    const h = setup(true);
    const prepared = await send(h.app, 'prepare', { ...input, kind: 'product_create' });
    expect(prepared.status).toBe(200);
    expect(prepared.headers.get('cache-control')).toBe('private, no-store');
    expect(await prepared.json()).toEqual(known);
    expect(prepare).toHaveBeenCalledWith(db, actor, 'product_create', token);
    read.mockResolvedValueOnce(unknown);
    const status = await send(h.app, 'status', input);
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual(unknown);
    expect(read).toHaveBeenCalledWith(db, actor, token);
    const fenced = await send(h.app, 'fence', input);
    expect(fenced.status).toBe(200);
    expect(await fenced.json()).toEqual({ ...known, status: 'definitive_not_committed' });
    expect(fence).toHaveBeenCalledWith(db, actor, token);
    expect(h.findMembership).toHaveBeenCalledTimes(6);
    expect(h.getSessionUser).toHaveBeenCalledTimes(8);
    expect(h.findMembership).toHaveBeenCalledWith(workspaceId, user.id);
  });
  it.each([
    ['prepare', { ...input, kind: 'product_create' }],
    ['status', input],
    ['fence', input],
  ] as const)('rejects mismatching expected member for %s before service', async (route, body) => {
    const h = setup(true);
    await denied(
      await send(h.app, route, { ...body, expectedMemberId: uuid(9) }),
      404,
      'workspace_not_found'
    );
    expect(prepare).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(fence).not.toHaveBeenCalled();
  });
  it.each([
    ['prepare', { ...input, kind: 'unapproved' }],
    ['status', { ...input, fingerprint: 'invalid' }],
    ['fence', { ...input, customerId: uuid(9) }],
  ] as const)('rejects untrusted %s payload before service', async (route, body) => {
    const h = setup(true);
    await denied(await send(h.app, route, body), 422, 'validation_failed');
    expect(prepare).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(fence).not.toHaveBeenCalled();
  });
  it.each(['prepare', 'status', 'fence'])('bounds %s request body', async (route) => {
    const h = setup(true);
    const body = JSON.stringify({ ...input, privatePayload: 'x'.repeat(5000) });
    await denied(
      await h.app.request(`${prefix}/${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
        body,
      }),
      413,
      'payload_too_large'
    );
    expect(prepare).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(fence).not.toHaveBeenCalled();
  });
  it('rejects a query token before auth and non-JSON media types before service', async () => {
    const h = setup(true);
    await denied(
      await send(h.app, 'status?fingerprint=' + token.fingerprint, input),
      422,
      'validation_failed'
    );
    expect(h.getSessionUser).not.toHaveBeenCalled();
    for (const type of [undefined, 'text/plain']) {
      const response = await h.app.request(`${prefix}/status`, {
        method: 'POST',
        headers: type ? { 'content-type': type } : {},
        body: JSON.stringify(input),
      });
      await denied(response, 415, 'malformed_request');
    }
    expect(read).not.toHaveBeenCalled();
    const accepted = await h.app.request(`${prefix}/status`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(input),
    });
    expect(accepted.status).toBe(200);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it('refuses ended or replaced session before registration and fence', async () => {
    const h = setup(true);
    h.getSessionUser.mockResolvedValueOnce(user).mockResolvedValueOnce(null);
    await denied(
      await send(h.app, 'prepare', { ...input, kind: 'product_create' }),
      401,
      'unauthorized'
    );
    h.getSessionUser.mockResolvedValueOnce(user).mockResolvedValueOnce({ ...user, id: uuid(9) });
    await denied(await send(h.app, 'fence', input), 401, 'unauthorized');
    expect(prepare).not.toHaveBeenCalled();
    expect(fence).not.toHaveBeenCalled();
  });
  it('does not release known status after original session or membership retires during snapshot', async () => {
    const lost = setup(true);
    lost.getSessionUser.mockResolvedValueOnce(user).mockResolvedValueOnce(null);
    await denied(await send(lost.app, 'status', input), 401, 'unauthorized');
    const replaced = setup(true);
    replaced.findMembership
      .mockResolvedValueOnce(member)
      .mockResolvedValueOnce({ ...member, memberId: uuid(9) });
    await denied(await send(replaced.app, 'status', input), 404, 'workspace_not_found');
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('does not release known receipt after demotion or invalid role', async () => {
    const h = setup(true);
    h.findMembership
      .mockResolvedValueOnce(member)
      .mockResolvedValueOnce({ ...member, role: WorkspaceRole.AGENT });
    await denied(await send(h.app, 'fence', input), 403, 'forbidden');
    h.findMembership
      .mockResolvedValueOnce(member)
      .mockResolvedValueOnce({ ...member, role: 'invalid' as WorkspaceRole });
    await denied(
      await send(h.app, 'prepare', { ...input, kind: 'product_create' }),
      403,
      'forbidden'
    );
    expect(fence).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['forbidden', 403, 'forbidden'],
    ['invalid', 422, 'validation_failed'],
    ['unavailable', 409, 'idempotency_conflict'],
  ] as const)('maps %s service error without token or details', async (kind, status, code) => {
    const h = setup(true);
    read.mockRejectedValueOnce(new OperationRecoveryError(kind));
    await denied(await send(h.app, 'status', input), status, code);
  });
  it('sanitizes unexpected failure and HTTP exception', async () => {
    const h = setup(true);
    read.mockRejectedValueOnce(new Error('TEST-ONLY PRIVATE'));
    await denied(await send(h.app, 'status', input), 500, 'internal_error');
    read.mockRejectedValueOnce(new HTTPException(418, { message: 'TEST-ONLY PRIVATE' }));
    await denied(await send(h.app, 'status', input), 418, 'http_error');
  });
});
