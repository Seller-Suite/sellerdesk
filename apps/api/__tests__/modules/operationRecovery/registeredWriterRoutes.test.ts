import { permissionsForRole, STOCK_REASON_MAX_LENGTH, WorkspaceRole } from '@repo/contracts';
import type { Database } from '@repo/database';
import { HTTPException } from 'hono/http-exception';

import type { SessionUserReader, WorkspaceMembershipFinder } from '../../../src/middleware/types';
import { OperationRecoveryError } from '../../../src/modules/operationRecovery/boundary';
import {
  createRegisteredWriterRoutes,
  type RegisteredWriterService,
} from '../../../src/modules/operationRecovery/registeredWriterRoutes';

const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const db = {} as Database;
const workspaceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const memberId = uuid(2);
const user = { id: uuid(3), name: 'TEST ONLY', role: 'user' };
const member = { memberId, role: WorkspaceRole.ADMIN };
const token = { operationId: uuid(4), fingerprint: 'a'.repeat(64) };
const body = {
  ...token,
  expectedMemberId: memberId,
  kind: 'stock_adjustment',
  variantId: uuid(5),
  input: { quantity: 1, reason: 'TEST ONLY' },
};
const prefix = '/api/workspaces/' + workspaceId + '/operation-recovery/dispatch';

function setup(enabled?: boolean, allowKind?: boolean) {
  const getSessionUser = jest
    .fn<ReturnType<SessionUserReader>, Parameters<SessionUserReader>>()
    .mockResolvedValue(user);
  const findMembership = jest
    .fn<ReturnType<WorkspaceMembershipFinder>, Parameters<WorkspaceMembershipFinder>>()
    .mockResolvedValue(member);
  const dispatch = jest
    .fn<ReturnType<RegisteredWriterService>, Parameters<RegisteredWriterService>>()
    .mockResolvedValue(undefined);
  const app = createRegisteredWriterRoutes({
    db,
    getSessionUser,
    findMembership,
    dispatch,
    enabled,
    ...(allowKind !== undefined ? { isKindEnabled: () => allowKind } : {}),
  });
  return { app, getSessionUser, findMembership, dispatch };
}
function send(
  app: ReturnType<typeof setup>['app'],
  payload: unknown = body,
  suffix = '',
  type = 'application/json'
) {
  return app.request(prefix + suffix, {
    method: 'POST',
    headers: { 'content-type': type },
    body: JSON.stringify(payload),
  });
}
async function denied(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  const text = await response.text();
  expect(text).not.toContain('PVT');
  expect(text).not.toContain(token.fingerprint);
}
describe('staged registered writer route boundary', () => {
  it('defaults off separately for global admission and business gate', async () => {
    for (const h of [setup(), setup(true), setup(true, false), setup(false, true)]) {
      await denied(await send(h.app), 503);
      expect(h.dispatch).not.toHaveBeenCalled();
    }
  });
  it('calls real typed service only with exact trusted actor and returns ack only', async () => {
    const h = setup(true, true);
    const response = await send(h.app);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      ...token,
      kind: body.kind,
      workspaceId,
      memberId,
      ack: 'dispatched',
    });
    expect(h.dispatch).toHaveBeenCalledWith(
      db,
      { workspaceId, memberId, userId: user.id, permissions: permissionsForRole(member.role) },
      body
    );
    expect(h.dispatch).toHaveBeenCalledTimes(1);
  });
  it('refuses queries, media type, malformed or oversized input, wrong member and role before service', async () => {
    const h = setup(true, true);
    await denied(await send(h.app, body, '?secret=PVT'), 422);
    await denied(await send(h.app, body, '', 'text/plain'), 415);
    await denied(await send(h.app, { ...body, extra: 'PVT' }), 422);
    await denied(await send(h.app, { ...body, expectedMemberId: uuid(8) }), 404);
    const large = JSON.stringify({ ...body, extra: 'PVT'.repeat(100000) });
    await denied(
      await h.app.request(prefix, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': String(large.length) },
        body: large,
      }),
      413
    );
    h.findMembership.mockResolvedValue({ memberId, role: WorkspaceRole.AGENT });
    await denied(await send(h.app), 403);
    expect(h.dispatch).not.toHaveBeenCalled();
  });
  it('refuses a noncanonical uppercase workspace path before any writer invocation', async () => {
    const h = setup(true, true);
    const upper = await h.app.request(prefix.replace(workspaceId, workspaceId.toUpperCase()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    await denied(upper, 404);
    expect(h.dispatch).not.toHaveBeenCalled();
    expect((await send(h.app)).status).toBe(200);
    expect(h.dispatch).toHaveBeenCalledTimes(1);
  });
  it('rejects a bounded oversized stock reason with 422 before the registered writer', async () => {
    const h = setup(true, true);
    await denied(
      await send(h.app, {
        ...body,
        input: { quantity: 1, reason: 'x'.repeat(STOCK_REASON_MAX_LENGTH) + '@x' },
      }),
      422
    );
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('refuses session/member retirement before service or in final ack release', async () => {
    for (const at of ['before', 'after']) {
      const h = setup(true, true);
      h.getSessionUser.mockResolvedValueOnce(user);
      if (at === 'after') h.getSessionUser.mockResolvedValueOnce(user);
      h.getSessionUser.mockResolvedValueOnce(null);
      await denied(await send(h.app), 401);
      expect(h.dispatch).toHaveBeenCalledTimes(at === 'after' ? 1 : 0);
      const m = setup(true, true);
      m.findMembership.mockResolvedValueOnce(member);
      if (at === 'after') m.findMembership.mockResolvedValueOnce(member);
      m.findMembership.mockResolvedValueOnce(null);
      await denied(await send(m.app), 404);
      expect(m.dispatch).toHaveBeenCalledTimes(at === 'after' ? 1 : 0);
      const r = setup(true, true);
      r.findMembership.mockResolvedValueOnce(member);
      if (at === 'after') r.findMembership.mockResolvedValueOnce(member);
      r.findMembership.mockResolvedValueOnce({ memberId, role: WorkspaceRole.AGENT });
      await denied(await send(r.app), 403);
      expect(r.dispatch).toHaveBeenCalledTimes(at === 'after' ? 1 : 0);
    }
  });
  it.each([
    [new OperationRecoveryError('invalid'), 422],
    [new OperationRecoveryError('forbidden'), 403],
    [new OperationRecoveryError('unavailable'), 409],
    [new HTTPException(429, { message: 'PVT' }), 429],
    [new Error('PVT'), 500],
  ])('sanitizes every failure without acknowledging or retrying', async (error, status) => {
    const h = setup(true, true);
    h.dispatch.mockRejectedValueOnce(error);
    await denied(await send(h.app), status);
    expect(h.dispatch).toHaveBeenCalledTimes(1);
  });
});
