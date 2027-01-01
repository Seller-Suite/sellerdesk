import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';

import type { SessionUser } from '../../../src/middleware/types';
import type { WriteCapabilitySnapshot } from '../../../src/modules/workspaces/readWriteCapabilitySnapshot';
import { createWorkspaceRoutes } from '../../../src/modules/workspaces/routes';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const snapshot: WriteCapabilitySnapshot = {
  userId: TEST_USER.id,
  workspaceId: WORKSPACE_ID,
  memberId: MEMBER_ID,
  role: WorkspaceRole.OWNER,
  currency: 'INR',
};

it.each([
  ['revoked original session', null],
  ['different actor', { ...TEST_USER, id: 'another-user' }],
  ['malformed actor', { ...TEST_USER, id: '' }],
] as const)(
  'refuses a capability after a held RR snapshot if the original request sees %s',
  async (_label, actor) => {
    const held = deferred<WriteCapabilitySnapshot>();
    const entered = deferred<void>();
    const getSessionUser = jest
      .fn<Promise<SessionUser | null>, [Headers]>()
      .mockResolvedValueOnce(TEST_USER)
      .mockResolvedValueOnce(actor);
    const app = new Hono().route(
      '/api/workspaces',
      createWorkspaceRoutes({
        getSessionUser,
        findMembership: async () => ({
          memberId: MEMBER_ID,
          role: WorkspaceRole.OWNER,
          currency: 'INR',
        }),
        readWriteCapabilitySnapshot: () => {
          entered.resolve();
          return held.promise;
        },
        listWorkspaces: jest.fn(),
        createWorkspace: jest.fn(),
        listMembers: jest.fn(),
      })
    );
    const responsePromise = app.request(`/api/workspaces/${WORKSPACE_ID}/write-capabilities`, {
      headers: { authorization: 'Bearer synthetic-original-session' },
    });
    await entered.promise;
    expect(getSessionUser).toHaveBeenCalledTimes(1);
    held.resolve(snapshot);
    const response = await responsePromise;
    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(getSessionUser).toHaveBeenCalledTimes(2);
    expect(getSessionUser.mock.calls.map(([headers]) => headers.get('authorization'))).toEqual([
      'Bearer synthetic-original-session',
      'Bearer synthetic-original-session',
    ]);
    const body = await response.json();
    expect(body).not.toHaveProperty('memberId');
    expect(body).not.toHaveProperty('permissions');
    expect(body).not.toHaveProperty('currency');
  }
);
