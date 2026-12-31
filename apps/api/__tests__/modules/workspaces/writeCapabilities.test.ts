import { permissionsForRole, WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';

import { createWorkspaceRoutes } from '../../../src/modules/workspaces/routes';
import {
  getWorkspaceWriteCapabilities,
  isManualOrderCreateOpen,
  type WorkspaceWriteGates,
} from '../../../src/modules/workspaces/writeCapabilities';
import type { WorkspacesDependencies } from '../../../src/modules/workspaces/types';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const OTHER_WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const both = {
  orderCreateEnabled: true,
  manualOrderCreateEnabled: true,
  catalogWritesEnabled: true,
  stockAdjustEnabled: true,
};
const off = {
  orderCreateEnabled: false,
  manualOrderCreateEnabled: false,
  catalogWritesEnabled: false,
  stockAdjustEnabled: false,
};
const disabled = { canCreateOrder: false, canCreateProduct: false, canAdjustStock: false };

/** Mounts the real workspace router and authorization middleware; all records are disposable stubs. */
function setup({
  gates,
  role = WorkspaceRole.OWNER,
  currency = 'INR',
  signedIn = true,
  member = true,
  memberId = MEMBER_ID,
}: {
  gates?: WorkspaceWriteGates;
  role?: WorkspaceRole;
  currency?: string | null;
  signedIn?: boolean;
  member?: boolean;
  memberId?: string;
} = {}) {
  const dependencies: WorkspacesDependencies = {
    getSessionUser: jest.fn(async () => (signedIn ? TEST_USER : null)),
    findMembership: jest.fn(async (workspaceId, userId) =>
      member && workspaceId === WORKSPACE_ID && userId === TEST_USER.id
        ? { memberId, role, ...(currency !== null ? { currency } : {}) }
        : null
    ),
    listWorkspaces: jest.fn(),
    createWorkspace: jest.fn(),
    listMembers: jest.fn(),
  };
  const app = new Hono().route(
    '/api/workspaces',
    createWorkspaceRoutes({ ...dependencies, ...(gates ? { writeGates: gates } : {}) })
  );
  return { app, dependencies };
}

/** Requests only the read-only availability signal. */
function read(app: ReturnType<typeof setup>['app'], workspaceId = WORKSPACE_ID) {
  return app.request(`/api/workspaces/${workspaceId}/write-capabilities`, {
    headers: { authorization: 'Bearer TEST-ONLY-session' },
  });
}

describe('authenticated workspace write capabilities', () => {
  it.each([
    [undefined, WorkspaceRole.OWNER, disabled],
    [off, WorkspaceRole.ADMIN, disabled],
    // The shared order-write gate alone, which also opens lifecycle and payment writes, never advertises manual create.
    [{ ...off, orderCreateEnabled: true }, WorkspaceRole.OWNER, disabled],
    [{ ...off, manualOrderCreateEnabled: true }, WorkspaceRole.OWNER, disabled],
    [
      { ...off, orderCreateEnabled: true, manualOrderCreateEnabled: true },
      WorkspaceRole.OWNER,
      { ...disabled, canCreateOrder: true },
    ],
    [
      { ...off, catalogWritesEnabled: true },
      WorkspaceRole.ADMIN,
      { ...disabled, canCreateProduct: true },
    ],
    [
      { ...off, stockAdjustEnabled: true },
      WorkspaceRole.ADMIN,
      { ...disabled, canAdjustStock: true },
    ],
    [
      both,
      WorkspaceRole.OWNER,
      { canCreateOrder: true, canCreateProduct: true, canAdjustStock: true },
    ],
    [
      both,
      WorkspaceRole.ADMIN,
      { canCreateOrder: true, canCreateProduct: true, canAdjustStock: true },
    ],
    [both, WorkspaceRole.AGENT, { ...disabled, canCreateOrder: true }],
    [both, WorkspaceRole.MODERATOR, { ...disabled, canCreateOrder: true }],
  ] as const)(
    'reflects only injected gates and the current mutation permissions %#',
    async (gates, role, expected) => {
      const { app, dependencies } = setup({ gates, role });
      const response = await read(app);
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await response.json()).toEqual({
        workspaceId: WORKSPACE_ID,
        memberId: MEMBER_ID,
        currency: 'INR',
        permissions: permissionsForRole(role),
        ...expected,
      });
      expect(dependencies.findMembership).toHaveBeenCalledWith(WORKSPACE_ID, TEST_USER.id);
      expect((dependencies.getSessionUser as jest.Mock).mock.calls[0][0].get('authorization')).toBe(
        'Bearer TEST-ONLY-session'
      );
      expect(dependencies.createWorkspace).not.toHaveBeenCalled();
      expect(dependencies.listWorkspaces).not.toHaveBeenCalled();
      expect(dependencies.listMembers).not.toHaveBeenCalled();
    }
  );

  it('does not equate unsupported monetary currency with inability to adjust stock', async () => {
    const { app } = setup({ gates: both, currency: 'USD' });
    const response = await read(app);
    expect(await response.json()).toMatchObject({
      currency: 'USD',
      canCreateOrder: false,
      canCreateProduct: false,
      canAdjustStock: true,
    });
  });

  it.each([null, '', 'inr', 'INR ', 'not-a-currency', 'ZZZ'])(
    'fails closed with absent or malformed currency %j',
    async (currency) => {
      const { app } = setup({ gates: both, currency });
      const response = await read(app);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ...disabled, currency: null });
    }
  );

  it('does not use a truthy but non-boolean runtime gate', async () => {
    const { app } = setup({
      gates: {
        orderCreateEnabled: 'true',
        manualOrderCreateEnabled: 'true',
        catalogWritesEnabled: 'true',
        stockAdjustEnabled: 'true',
      } as unknown as WorkspaceWriteGates,
    });
    expect(await (await read(app)).json()).toMatchObject(disabled);
  });

  it('does not reveal a capability without a live authenticated session', async () => {
    const { app, dependencies } = setup({ gates: both, signedIn: false });
    const response = await read(app);
    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).not.toHaveProperty('canCreateOrder');
    expect(dependencies.findMembership).not.toHaveBeenCalled();
  });

  it.each([
    [OTHER_WORKSPACE_ID, true],
    [WORKSPACE_ID, false],
    ['malformed', true],
  ] as const)(
    'denies foreign, removed/inactive or malformed workspace without disclosing facts %#',
    async (workspaceId, member) => {
      const { app, dependencies } = setup({ gates: both, member });
      const response = await read(app, workspaceId);
      expect(response.status).toBe(404);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      const body = await response.json();
      expect(body).not.toHaveProperty('permissions');
      expect(body).not.toHaveProperty('currency');
      if (workspaceId === 'malformed') expect(dependencies.findMembership).not.toHaveBeenCalled();
    }
  );

  it('does not advertise capabilities for malformed membership identity', async () => {
    const { app } = setup({ gates: both, memberId: 'malformed' });
    const response = await read(app);
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).not.toHaveProperty('memberId');
  });

  it('uses the exact mutation permissions, without inventing read/picker prerequisites', () => {
    const scope = {
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      role: WorkspaceRole.OWNER,
      currency: 'INR',
    };
    expect(
      getWorkspaceWriteCapabilities({ ...scope, permissions: ['orders.create'] }, both)
    ).toMatchObject({ ...disabled, canCreateOrder: true });
    expect(
      getWorkspaceWriteCapabilities({ ...scope, permissions: ['products.write'] }, both)
    ).toMatchObject({ ...disabled, canCreateProduct: true, canAdjustStock: true });
    expect(
      getWorkspaceWriteCapabilities(
        { ...scope, permissions: ['orders.read', 'products.read', 'inbox.read'] },
        both
      )
    ).toMatchObject(disabled);
  });
});

describe('manual order creation gate', () => {
  it.each([
    [false, false, false],
    [true, false, false],
    [false, true, false],
    [true, true, true],
  ])(
    'opens only when the shared gate %s and the manual gate %s agree: %s',
    (orderCreateEnabled, manualOrderCreateEnabled, expected) => {
      expect(
        isManualOrderCreateOpen({ ...off, orderCreateEnabled, manualOrderCreateEnabled })
      ).toBe(expected);
    }
  );
});
