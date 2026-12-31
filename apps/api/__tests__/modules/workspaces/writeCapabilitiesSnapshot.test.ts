import { permissionsForRole, WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';

import { createWorkspaceRoutes } from '../../../src/modules/workspaces/routes';
import type { WriteCapabilitySnapshot } from '../../../src/modules/workspaces/readWriteCapabilitySnapshot';
import type { WorkspacesDependencies } from '../../../src/modules/workspaces/types';
import { resolveWorkspaceWriteCapabilities } from '../../../src/modules/workspaces/writeCapabilities';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const OTHER_MEMBER_ID = '9a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const gates = {
  orderCreateEnabled: true,
  manualOrderCreateEnabled: true,
  catalogWritesEnabled: true,
  stockAdjustEnabled: true,
};

/** A live snapshot for the test user; fields are overridden per case. */
function snapshot(overrides: Partial<WriteCapabilitySnapshot> = {}): WriteCapabilitySnapshot {
  return {
    userId: TEST_USER.id,
    workspaceId: WORKSPACE_ID,
    memberId: MEMBER_ID,
    role: WorkspaceRole.OWNER,
    currency: 'INR',
    ...overrides,
  };
}

/** Mounts the real router; the middleware reads `first`, then the handler reads the injected snapshot. */
function setup({
  first = { role: WorkspaceRole.OWNER, currency: 'INR' },
  live,
}: {
  first?: { role: WorkspaceRole; currency?: string };
  live: WriteCapabilitySnapshot | null | Error;
}) {
  const readWriteCapabilitySnapshot = jest.fn(async () => {
    if (live instanceof Error) throw live;
    return live;
  });
  const dependencies: WorkspacesDependencies = {
    getSessionUser: jest.fn(async () => TEST_USER),
    findMembership: jest.fn(async () => ({ memberId: MEMBER_ID, ...first })),
    readWriteCapabilitySnapshot,
    listWorkspaces: jest.fn(),
    createWorkspace: jest.fn(),
    listMembers: jest.fn(),
  };
  const app = new Hono().route(
    '/api/workspaces',
    createWorkspaceRoutes({ ...dependencies, writeGates: gates })
  );
  const read = (workspaceId = WORKSPACE_ID) =>
    app.request(`/api/workspaces/${workspaceId}/write-capabilities`, {
      headers: { authorization: 'Bearer TEST-ONLY-session' },
    });
  return { read, dependencies, readWriteCapabilitySnapshot };
}

describe('workspace write capabilities bound to one live snapshot', () => {
  it('reads the snapshot for the session user and the requested workspace, no-store', async () => {
    const { read, readWriteCapabilitySnapshot, dependencies } = setup({ live: snapshot() });
    const response = await read();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(readWriteCapabilitySnapshot).toHaveBeenCalledWith(WORKSPACE_ID, TEST_USER.id);
    expect(dependencies.findMembership).toHaveBeenCalledTimes(1);
    expect(await response.json()).toMatchObject({
      memberId: MEMBER_ID,
      currency: 'INR',
      canCreateOrder: true,
      canCreateProduct: true,
      canAdjustStock: true,
    });
  });

  it.each([
    ['membership removed or workspace no longer active', null],
    ['member rebound to a different member id', snapshot({ memberId: OTHER_MEMBER_ID })],
    ['snapshot for a different user', snapshot({ userId: 'someone-else' })],
    [
      'snapshot for a different workspace',
      snapshot({ workspaceId: '11111111-1111-4111-8111-111111111111' }),
    ],
    ['demoted so a claimed permission is lost', snapshot({ role: WorkspaceRole.AGENT })],
  ] as const)('refuses freshly when the %s', async (_label, live) => {
    const { read } = setup({ live });
    const response = await read();
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    const body = await response.json();
    expect(body).not.toHaveProperty('permissions');
    expect(body).not.toHaveProperty('memberId');
    expect(body).not.toHaveProperty('currency');
    expect(body).not.toHaveProperty('canCreateOrder');
  });

  it('accepts an upper-case path id for the same workspace and answers with the canonical id', async () => {
    const { read, readWriteCapabilitySnapshot } = setup({ live: snapshot() });
    const response = await read(WORKSPACE_ID.toUpperCase());
    expect(response.status).toBe(200);
    expect(readWriteCapabilitySnapshot).toHaveBeenCalledWith(
      WORKSPACE_ID.toUpperCase(),
      TEST_USER.id
    );
    expect(await response.json()).toMatchObject({ workspaceId: WORKSPACE_ID, memberId: MEMBER_ID });
  });

  it('never grants more than the request claimed when the live role was promoted', async () => {
    const { read } = setup({
      first: { role: WorkspaceRole.AGENT, currency: 'INR' },
      live: snapshot({ role: WorkspaceRole.OWNER }),
    });
    const body = await (await read()).json();
    expect(body.permissions).toEqual(permissionsForRole(WorkspaceRole.AGENT));
    expect(body).toMatchObject({
      canCreateOrder: true,
      canCreateProduct: false,
      canAdjustStock: false,
    });
  });

  it('reports the currency of the same snapshot that proved the member, not the earlier claim', async () => {
    const { read } = setup({ live: snapshot({ currency: 'USD' }) });
    expect(await (await read()).json()).toMatchObject({
      currency: 'USD',
      canCreateOrder: false,
      canCreateProduct: false,
      canAdjustStock: true,
    });
  });

  it('does not turn a failed snapshot read into a capability or leak the failure', async () => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { read } = setup({ live: new Error('connection to db at secret-host lost') });
    const response = await read();
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.text()).not.toContain('secret-host');
    logged.mockRestore();
  });

  it('falls back to a fresh findMembership read when no snapshot reader is injected', async () => {
    const findMembership = jest
      .fn()
      .mockResolvedValueOnce({ memberId: MEMBER_ID, role: WorkspaceRole.OWNER, currency: 'INR' })
      .mockResolvedValueOnce({
        memberId: OTHER_MEMBER_ID,
        role: WorkspaceRole.OWNER,
        currency: 'INR',
      });
    const app = new Hono().route(
      '/api/workspaces',
      createWorkspaceRoutes({
        getSessionUser: async () => TEST_USER,
        findMembership,
        listWorkspaces: jest.fn(),
        createWorkspace: jest.fn(),
        listMembers: jest.fn(),
        writeGates: gates,
      })
    );
    const response = await app.request(`/api/workspaces/${WORKSPACE_ID}/write-capabilities`, {
      headers: { authorization: 'Bearer TEST-ONLY-session' },
    });
    expect(findMembership).toHaveBeenCalledTimes(2);
    expect(response.status).toBe(404);
  });
});

describe('resolveWorkspaceWriteCapabilities', () => {
  const claimed = {
    workspaceId: WORKSPACE_ID,
    memberId: MEMBER_ID,
    role: WorkspaceRole.OWNER,
    permissions: permissionsForRole(WorkspaceRole.OWNER),
    currency: 'INR',
  };

  it('fails closed without a snapshot and with a mismatched identity', () => {
    expect(resolveWorkspaceWriteCapabilities(claimed, TEST_USER, null, gates)).toBeNull();
    expect(
      resolveWorkspaceWriteCapabilities(claimed, { id: 'other' }, snapshot(), gates)
    ).toBeNull();
  });

  it('keeps every gate closed when the runtime gates are off, even for a live owner', () => {
    const off = {
      orderCreateEnabled: false,
      manualOrderCreateEnabled: false,
      catalogWritesEnabled: false,
      stockAdjustEnabled: false,
    };
    expect(resolveWorkspaceWriteCapabilities(claimed, TEST_USER, snapshot(), off)).toMatchObject({
      canCreateOrder: false,
      canCreateProduct: false,
      canAdjustStock: false,
    });
  });

  it('does not treat an unknown or malformed snapshot currency as valid', () => {
    expect(
      resolveWorkspaceWriteCapabilities(claimed, TEST_USER, snapshot({ currency: 'inr' }), gates)
    ).toMatchObject({
      currency: null,
      canCreateOrder: false,
      canCreateProduct: false,
      canAdjustStock: false,
    });
  });
});
