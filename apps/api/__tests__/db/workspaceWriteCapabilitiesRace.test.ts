import { permissionsForRole, WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import { users, workspaceMembers, workspaces } from '@repo/database';
import { and, eq, isNull } from 'drizzle-orm';
import { Hono } from 'hono';

import type { SessionUser, WorkspaceMembershipFinder } from '../../src/middleware/types';
import { createWriteCapabilitySnapshotReader } from '../../src/modules/workspaces/readWriteCapabilitySnapshot';
import { createWorkspaceRoutes } from '../../src/modules/workspaces/routes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { setCurrentPlanLimits } from '../utils/billingFixtures';
import { BUSINESS_DETAILS } from '../utils/businessDetails';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const OPEN_GATES = {
  orderCreateEnabled: true,
  manualOrderCreateEnabled: true,
  catalogWritesEnabled: true,
  stockAdjustEnabled: true,
};
const ALL_OFF = { canCreateOrder: false, canCreateProduct: false, canAdjustStock: false };

describe('workspace write capabilities against real Postgres (synthetic data only)', () => {
  let testDatabase: TestDatabase;
  let counter = 0;

  beforeAll(async () => {
    testDatabase = await createTestDatabase();
  });
  afterAll(async () => {
    await testDatabase?.dispose();
  });
  beforeEach(async () => {
    await testDatabase.truncateAll();
  });

  /** Inserts a synthetic user with a plan that allows a few workspaces. */
  async function createUser(): Promise<SessionUser> {
    counter += 1;
    const [user] = await testDatabase.db
      .insert(users)
      .values({ name: 'Asha Rao', email: `u${counter}@example.test`, username: `u_${counter}` })
      .returning({ id: users.id });
    await setCurrentPlanLimits(testDatabase.db, user!.id, { 'workspaces.max': 5 });
    return { id: user!.id, name: 'Asha Rao', role: 'user' };
  }

  /** Creates a workspace through the real create path and returns its owner's membership. */
  async function createWorkspaceWithOwner() {
    const owner = await createUser();
    const dependencies = createWorkspacesDependencies(testDatabase.db, async () => owner);
    const result = await dependencies.createWorkspace({
      user: owner,
      name: 'Asha Crafts',
      ...BUSINESS_DETAILS,
    });
    if (result.status !== 'created') throw new Error('Workspace was not created.');
    const workspaceId = result.workspace.id;
    const [member] = await testDatabase.db
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.workspaceId, workspaceId));
    return { owner, workspaceId, ownerMemberId: member!.id };
  }

  /** Adds an active member with the given role to a workspace. */
  async function addMember(workspaceId: string, userId: string, role: WorkspaceRole) {
    const [member] = await testDatabase.db
      .insert(workspaceMembers)
      .values({ workspaceId, userId, role, displayName: 'Synthetic Member' })
      .returning({ id: workspaceMembers.id });
    return member!.id;
  }

  /**
   * Mounts the real router and real database dependencies. `betweenReads` runs after the middleware's
   * membership read and before the handler's snapshot read, which is the exact race window.
   */
  function mount(user: SessionUser, betweenReads?: () => Promise<void>) {
    const dependencies = createWorkspacesDependencies(testDatabase.db, async () => user);
    const findMembership: WorkspaceMembershipFinder = async (workspaceId, userId) => {
      const membership = await dependencies.findMembership(workspaceId, userId);
      if (betweenReads) await betweenReads();
      return membership;
    };
    const app = new Hono().route(
      '/api/workspaces',
      createWorkspaceRoutes({ ...dependencies, findMembership, writeGates: OPEN_GATES })
    );
    return (workspaceId: string) =>
      app.request(`/api/workspaces/${workspaceId}/write-capabilities`, {
        headers: { authorization: 'Bearer TEST-ONLY-session' },
      });
  }

  it('advertises the live owner capabilities with the persisted currency and ids', async () => {
    const { owner, workspaceId, ownerMemberId } = await createWorkspaceWithOwner();
    const response = await mount(owner)(workspaceId);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      workspaceId,
      memberId: ownerMemberId,
      currency: 'INR',
      permissions: permissionsForRole(WorkspaceRole.OWNER),
      canCreateOrder: true,
      canCreateProduct: true,
      canAdjustStock: true,
    });
  });

  it('still answers 200 with the canonical id for an upper-case path id', async () => {
    const { owner, workspaceId, ownerMemberId } = await createWorkspaceWithOwner();
    const response = await mount(owner)(workspaceId.toUpperCase());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ workspaceId, memberId: ownerMemberId });
  });

  it.each([
    [
      'demotion',
      async (ctx: Ctx) =>
        ctx.db
          .update(workspaceMembers)
          .set({ role: WorkspaceRole.AGENT })
          .where(eq(workspaceMembers.id, ctx.memberId)),
    ],
    [
      'removal',
      async (ctx: Ctx) =>
        ctx.db
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, ctx.memberId)),
    ],
    [
      'workspace suspension',
      async (ctx: Ctx) =>
        ctx.db
          .update(workspaces)
          .set({ status: WorkspaceStatus.DELETING })
          .where(eq(workspaces.id, ctx.workspaceId)),
    ],
    [
      'membership row deletion',
      async (ctx: Ctx) =>
        ctx.db.delete(workspaceMembers).where(eq(workspaceMembers.id, ctx.memberId)),
    ],
    [
      'rebind to a new member row for the same user',
      async (ctx: Ctx) => {
        await ctx.db
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, ctx.memberId));
        await ctx.db.insert(workspaceMembers).values({
          workspaceId: ctx.workspaceId,
          userId: ctx.userId,
          role: WorkspaceRole.OWNER,
          displayName: 'Rebound',
        });
      },
    ],
    [
      'member moved to another user',
      async (ctx: Ctx) => {
        const other = await createUser();
        await ctx.db
          .update(workspaceMembers)
          .set({ userId: other.id })
          .where(eq(workspaceMembers.id, ctx.memberId));
      },
    ],
  ])(
    'refuses with no-store when %s lands between the middleware read and the handler read',
    async (_label, mutate) => {
      const { owner, workspaceId, ownerMemberId } = await createWorkspaceWithOwner();
      const ctx: Ctx = {
        db: testDatabase.db,
        workspaceId,
        memberId: ownerMemberId,
        userId: owner.id,
      };
      let mutated = false;
      const response = await mount(owner, async () => {
        if (mutated) return;
        mutated = true;
        await mutate(ctx);
      })(workspaceId);
      expect(mutated).toBe(true);
      expect(response.status).toBe(404);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      const body = await response.json();
      for (const key of ['permissions', 'memberId', 'currency', 'canCreateOrder']) {
        expect(body).not.toHaveProperty(key);
      }
    }
  );

  it('reports a currency change from the same snapshot that proved the member', async () => {
    const { owner, workspaceId, ownerMemberId } = await createWorkspaceWithOwner();
    const response = await mount(owner, async () => {
      await testDatabase.db
        .update(workspaces)
        .set({ currency: 'USD' })
        .where(eq(workspaces.id, workspaceId));
    })(workspaceId);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      memberId: ownerMemberId,
      currency: 'USD',
      canCreateOrder: false,
      canCreateProduct: false,
      canAdjustStock: true,
    });
  });

  it('fails closed for a well-formed but unsupported persisted currency', async () => {
    const { owner, workspaceId } = await createWorkspaceWithOwner();
    await testDatabase.db
      .update(workspaces)
      .set({ currency: 'QQQ' })
      .where(eq(workspaces.id, workspaceId));
    const response = await mount(owner)(workspaceId);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ currency: null, ...ALL_OFF });
  });

  it('never grants more than the request claimed when the member is promoted in the window', async () => {
    const { owner, workspaceId } = await createWorkspaceWithOwner();
    const agent = await createUser();
    const agentMemberId = await addMember(workspaceId, agent.id, WorkspaceRole.AGENT);
    const response = await mount(agent, async () => {
      await testDatabase.db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.OWNER })
        .where(eq(workspaceMembers.id, agentMemberId));
    })(workspaceId);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.permissions).toEqual(permissionsForRole(WorkspaceRole.AGENT));
    expect(body).toMatchObject({ canCreateOrder: true, canCreateProduct: false });
    expect(owner.id).not.toBe(agent.id);
  });

  it('does not let another user or a foreign workspace read capabilities', async () => {
    const first = await createWorkspaceWithOwner();
    const second = await createWorkspaceWithOwner();
    expect((await mount(first.owner)(second.workspaceId)).status).toBe(404);
    expect((await mount(second.owner)(first.workspaceId)).status).toBe(404);
    expect((await mount(first.owner)(first.workspaceId)).status).toBe(200);
  });

  it('shows a refusal as soon as the change commits, never from a cached earlier read', async () => {
    const { owner, workspaceId, ownerMemberId } = await createWorkspaceWithOwner();
    const read = mount(owner);
    expect((await read(workspaceId)).status).toBe(200);
    await testDatabase.db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, ownerMemberId));
    const refused = await read(workspaceId);
    expect(refused.status).toBe(404);
    expect(refused.headers.get('Cache-Control')).toBe('private, no-store');
  });

  describe('single-statement snapshot', () => {
    it('sees only committed state: an open transaction is invisible until it commits', async () => {
      const { owner, workspaceId, ownerMemberId } = await createWorkspaceWithOwner();
      const readSnapshot = createWriteCapabilitySnapshotReader(testDatabase.db);
      let release!: () => void;
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      let uncommittedWritten!: () => void;
      const written = new Promise<void>((resolve) => {
        uncommittedWritten = resolve;
      });
      const transaction = testDatabase.db.transaction(async (tx) => {
        await tx
          .update(workspaceMembers)
          .set({ role: WorkspaceRole.AGENT })
          .where(eq(workspaceMembers.id, ownerMemberId));
        await tx.update(workspaces).set({ currency: 'USD' }).where(eq(workspaces.id, workspaceId));
        uncommittedWritten();
        await hold;
      });
      await written;
      expect(await readSnapshot(workspaceId, owner.id)).toEqual({
        userId: owner.id,
        workspaceId,
        memberId: ownerMemberId,
        role: WorkspaceRole.OWNER,
        currency: 'INR',
      });
      release();
      await transaction;
      expect(await readSnapshot(workspaceId, owner.id)).toMatchObject({
        role: WorkspaceRole.AGENT,
        currency: 'USD',
      });
    });

    it('never mixes the role of one committed state with the currency of another', async () => {
      const { owner, workspaceId, ownerMemberId } = await createWorkspaceWithOwner();
      const readSnapshot = createWriteCapabilitySnapshotReader(testDatabase.db);
      const states = [
        { role: WorkspaceRole.OWNER, currency: 'INR' },
        { role: WorkspaceRole.AGENT, currency: 'USD' },
      ] as const;
      let stop = false;
      const flipper = (async () => {
        for (let index = 0; !stop; index += 1) {
          const next = states[(index + 1) % 2]!;
          await testDatabase.db.transaction(async (tx) => {
            await tx
              .update(workspaceMembers)
              .set({ role: next.role })
              .where(eq(workspaceMembers.id, ownerMemberId));
            await tx
              .update(workspaces)
              .set({ currency: next.currency })
              .where(eq(workspaces.id, workspaceId));
          });
        }
      })();
      const seen = new Set<string>();
      for (let read = 0; read < 150; read += 1) {
        const snapshot = await readSnapshot(workspaceId, owner.id);
        expect(snapshot).not.toBeNull();
        const pair = `${snapshot!.role}/${snapshot!.currency}`;
        expect(['owner/INR', 'agent/USD']).toContain(pair);
        seen.add(pair);
      }
      stop = true;
      await flipper;
      expect(seen.size).toBeGreaterThan(0);
    });

    it('returns null for a user without an active membership and keeps the active-member index intact', async () => {
      const { workspaceId } = await createWorkspaceWithOwner();
      const stranger = await createUser();
      const readSnapshot = createWriteCapabilitySnapshotReader(testDatabase.db);
      expect(await readSnapshot(workspaceId, stranger.id)).toBeNull();
      const active = await testDatabase.db
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(
          and(eq(workspaceMembers.workspaceId, workspaceId), isNull(workspaceMembers.removedAt))
        );
      expect(active).toHaveLength(1);
    });
  });
});

type Ctx = {
  db: TestDatabase['db'];
  workspaceId: string;
  memberId: string;
  userId: string;
};
