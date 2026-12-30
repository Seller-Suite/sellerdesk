import {
  READINESS_CHECK_KEYS,
  WorkspaceRole,
  receiptHealthSchema,
  type ReceiptHealth,
} from '@repo/contracts';
import { Hono } from 'hono';

import { errorHandler } from '../../../../src/middleware/errorHandler';
import type { RequestContext, SessionUser } from '../../../../src/middleware/types';
import { ReceiptHealthRequestError } from '../../../../src/modules/inbox/readiness/errors';
import { createReceiptHealthRoutes } from '../../../../src/modules/inbox/readiness/routes';

const OWN = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const OTHER = '9a1d2c3e-5b64-4f70-8e8b-2d3c4e5f6a71';
const NOW = '2026-12-30T10:00:00.000Z';
const ZERO = { pending: 0, processing: 0, done: 0, failed: 0, dead: 0 };
const USER: SessionUser = { id: 'u', name: 'U', role: 'user' };

// A valid, empty snapshot bound to the given workspace; the route must return it unchanged.
function health(workspaceId = OWN): ReceiptHealth {
  const codes = {
    invalid_receipt: 0,
    lease_expired: 0,
    status_held: 0,
    identity_held: 0,
    other: 0,
  };
  return {
    workspaceId,
    generatedAt: NOW,
    overall: 'local_checks_passed',
    providerVerification: 'unverified',
    receipts: {
      byStatus: ZERO,
      byEventType: { inbound_message: 0, echo_message: 0, message_status: 0 },
      bySource: { whatsapp: 0, instagram: 0 },
      failedByError: codes,
      deadByError: codes,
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
      state:
        key === 'providerPermissions' || key === 'appReview'
          ? ('not_checked' as const)
          : ('ok' as const),
    })),
  };
}

type Member = { memberId: string; role: WorkspaceRole } | null;

type Setup = {
  /** The session answers, in order; the last one repeats. The first serves auth, the second the recheck. */
  users?: (SessionUser | null)[];
  /** The membership answers, in order; the last one repeats. */
  members?: Member[];
  read?: jest.Mock;
};

/** Takes the next scripted answer, repeating the last. */
function scripted<T>(answers: T[]) {
  let index = 0;
  return () => answers[Math.min(index++, answers.length - 1)] as T;
}

// Mounts the real router behind the real error handler, with scripted session and membership answers.
function build({
  users = [USER],
  members = [{ memberId: 'm', role: WorkspaceRole.ADMIN }],
  read,
}: Setup = {}) {
  const readReceiptHealth = read ?? jest.fn(async () => health());
  const nextUser = scripted(users);
  const nextMember = scripted(members);
  const findMembership = jest.fn(async (id: string) => (id === OWN ? nextMember() : null));
  const app = new Hono<RequestContext>().onError(errorHandler).route(
    '/',
    createReceiptHealthRoutes({
      getSessionUser: async () => nextUser(),
      findMembership,
      readReceiptHealth,
    })
  );
  const get = (workspaceId: string) => app.request(`/api/workspaces/${workspaceId}/inbox/setup`);
  return { app, get, readReceiptHealth, findMembership };
}

describe('GET /api/workspaces/:workspaceId/inbox/setup', () => {
  it.each([WorkspaceRole.ADMIN, WorkspaceRole.OWNER])(
    'serves %s a private, contract-valid body bound to the actor and workspace',
    async (role) => {
      const { get, readReceiptHealth } = build({ members: [{ memberId: 'm', role }] });
      const response = await get(OWN);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const body = receiptHealthSchema.parse(await response.json());
      expect(body).toEqual(health());
      expect(body.workspaceId).toBe(OWN);
      expect(readReceiptHealth).toHaveBeenCalledWith({
        userId: 'u',
        memberId: 'm',
        workspaceId: OWN,
      });
    }
  );

  it.each([WorkspaceRole.AGENT, WorkspaceRole.MODERATOR])(
    'denies %s with 403 before reading anything',
    async (role) => {
      const { get, readReceiptHealth } = build({ members: [{ memberId: 'm', role }] });
      const response = await get(OWN);
      expect(response.status).toBe(403);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(readReceiptHealth).not.toHaveBeenCalled();
    }
  );

  it('answers 401 without a session and reads nothing', async () => {
    const { get, readReceiptHealth } = build({ users: [null] });
    expect((await get(OWN)).status).toBe(401);
    expect(readReceiptHealth).not.toHaveBeenCalled();
  });

  it('answers 404 for another workspace, a non-member and a malformed id, without leaking existence', async () => {
    const { get, readReceiptHealth } = build();
    for (const id of [OTHER, 'not-a-uuid']) {
      const response = await get(id);
      expect(response.status).toBe(404);
      expect(JSON.stringify(await response.json())).not.toContain(id);
    }
    expect((await build({ members: [null] }).get(OWN)).status).toBe(404);
    expect(readReceiptHealth).not.toHaveBeenCalled();
  });

  it('scopes the read to the validated membership, ignoring client-supplied workspace hints', async () => {
    const { app, readReceiptHealth } = build({
      members: [{ memberId: 'm', role: WorkspaceRole.OWNER }],
    });
    const response = await app.request(`/api/workspaces/${OWN}/inbox/setup?workspaceId=${OTHER}`, {
      headers: { 'x-workspace-id': OTHER, 'x-member-id': 'forged' },
    });
    expect(response.status).toBe(200);
    expect(readReceiptHealth).toHaveBeenCalledWith({
      userId: 'u',
      memberId: 'm',
      workspaceId: OWN,
    });
  });

  it('is read-only: other methods are not served', async () => {
    const { app, readReceiptHealth } = build();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await app.request(`/api/workspaces/${OWN}/inbox/setup`, { method });
      expect(response.status).toBe(404);
    }
    expect(readReceiptHealth).not.toHaveBeenCalled();
  });
});

describe('revalidation after a slow read', () => {
  // The snapshot below carries a marker that must never reach a refused response.
  const marked = () =>
    jest.fn(async () => ({ ...health(), generatedAt: '2000-01-01T00:00:00.000Z' }));

  it.each([
    ['the session is gone', { users: [USER, null] }, 401],
    ['a different user holds the session', { users: [USER, { ...USER, id: 'other' }] }, 401],
    [
      'the member was removed',
      { members: [{ memberId: 'm', role: WorkspaceRole.ADMIN }, null] },
      404,
    ],
    [
      'the user now holds another member in the workspace',
      {
        members: [
          { memberId: 'm', role: WorkspaceRole.ADMIN },
          { memberId: 'another', role: WorkspaceRole.ADMIN },
        ],
      },
      404,
    ],
    [
      'the role lost the permission',
      {
        members: [
          { memberId: 'm', role: WorkspaceRole.ADMIN },
          { memberId: 'm', role: WorkspaceRole.AGENT },
        ],
      },
      403,
    ],
  ] as [string, Setup, number][])(
    'discards the snapshot when %s',
    async (_label, setup, status) => {
      const read = marked();
      const response = await build({ ...setup, read }).get(OWN);
      expect(read).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(status);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const body = JSON.stringify(await response.json());
      expect(body).not.toContain('2000-01-01');
      expect(body).not.toContain('receipts');
    }
  );

  it('still serves when the role changed but keeps the permission', async () => {
    const { get } = build({
      members: [
        { memberId: 'm', role: WorkspaceRole.OWNER },
        { memberId: 'm', role: WorkspaceRole.ADMIN },
      ],
    });
    expect((await get(OWN)).status).toBe(200);
  });

  it('rechecks after the read finishes, not before it starts', async () => {
    const order: string[] = [];
    let release: (value: ReceiptHealth) => void = () => undefined;
    const read = jest.fn(
      () =>
        new Promise<ReceiptHealth>((resolve) => {
          order.push('read started');
          release = resolve;
        })
    );
    const { app, findMembership } = build({
      members: [
        { memberId: 'm', role: WorkspaceRole.ADMIN },
        { memberId: 'm', role: WorkspaceRole.ADMIN },
      ],
      read,
    });
    findMembership.mockImplementation(async () => {
      order.push('membership checked');
      return { memberId: 'm', role: WorkspaceRole.ADMIN };
    });
    const pending = app.request(`/api/workspaces/${OWN}/inbox/setup`);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(order).toEqual(['membership checked', 'read started']);
    release(health());
    expect((await pending).status).toBe(200);
    expect(order).toEqual(['membership checked', 'read started', 'membership checked']);
  });
});

describe('refusals and leaks', () => {
  it('maps a reader refusal to a bare private 403', async () => {
    const read = jest.fn(async () => {
      throw new ReceiptHealthRequestError();
    });
    const response = await build({ read }).get(OWN);
    expect(response.status).toBe(403);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(JSON.stringify(await response.json())).not.toContain('receipt_health');
  });

  it('never serializes data outside the contract, and a failing read leaks no detail', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const leaky = jest.fn(async () => ({ ...health(), providerEventRef: 'wamid.canary' }));
    const outcomes = [
      await build({ read: leaky }).get(OWN),
      await build({
        read: jest.fn(async () => {
          throw new Error('connection to postgres://user:canary@host failed');
        }),
      }).get(OWN),
    ];
    for (const response of outcomes) {
      expect(response.status).toBe(500);
      expect(JSON.stringify(await response.json())).not.toContain('canary');
    }
    expect(JSON.stringify(error.mock.calls)).not.toContain('canary');
    error.mockRestore();
  });
});
