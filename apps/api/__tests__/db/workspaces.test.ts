import { AuditAction, WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import {
  auditEvents,
  users,
  workspaceCreationRequests,
  workspaceMembers,
  workspaces,
} from '@repo/database';
import { and, eq } from 'drizzle-orm';

import type { SessionUser } from '../../src/middleware/types';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { setCurrentPlanLimits } from '../utils/billingFixtures';
import { BUSINESS_DETAILS } from '../utils/businessDetails';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

/** The workspace limit a test user gets unless a test sets its own. */
const TEST_WORKSPACE_LIMIT = 3;

describe('workspaces module (real Postgres)', () => {
  let testDatabase: TestDatabase;
  let userCounter = 0;

  beforeAll(async () => {
    testDatabase = await createTestDatabase();
  });

  afterAll(async () => {
    await testDatabase?.dispose();
  });

  beforeEach(async () => {
    await testDatabase.truncateAll();
  });

  /** Builds the dependencies over the test database; each user's limit comes from its own billing account. */
  function setup() {
    return createWorkspacesDependencies(testDatabase.db, async () => null);
  }

  /** Inserts a user, sets the workspace limit on its billing account, and returns the session view of it. */
  async function createUser(
    name = 'Asha Rao',
    workspaceLimit: number | null = TEST_WORKSPACE_LIMIT
  ): Promise<SessionUser> {
    userCounter += 1;
    const [user] = await testDatabase.db
      .insert(users)
      .values({
        name,
        email: `user${userCounter}@example.test`,
        username: `user_${userCounter}`,
      })
      .returning({ id: users.id });
    await setCurrentPlanLimits(testDatabase.db, user!.id, { 'workspaces.max': workspaceLimit });
    return { id: user!.id, name, role: 'user' };
  }

  describe('createWorkspace', () => {
    it('makes the creator the only owner and writes one audit row', async () => {
      const dependencies = setup();
      const user = await createUser();
      const result = await dependencies.createWorkspace({
        user,
        name: 'Acme',
        ...BUSINESS_DETAILS,
      });

      expect(result).toMatchObject({
        status: 'created',
        workspace: { name: 'Acme', timezone: 'Asia/Kolkata', role: 'owner' },
      });
      const members = await testDatabase.db.select().from(workspaceMembers);
      expect(members).toHaveLength(1);
      expect(members[0]).toMatchObject({
        userId: user.id,
        role: WorkspaceRole.OWNER,
        displayName: 'Asha Rao',
        removedAt: null,
      });
      const events = await testDatabase.db.select().from(auditEvents);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        action: AuditAction.WORKSPACE_CREATED,
        actorUserId: user.id,
        actorMemberId: members[0]!.id,
        metadata: {},
      });
    });

    it('stores the requested timezone', async () => {
      const user = await createUser();
      const result = await setup().createWorkspace({
        user,
        name: 'Acme',
        ...BUSINESS_DETAILS,
        timezone: 'Europe/London',
      });
      expect(result).toMatchObject({ workspace: { timezone: 'Europe/London' } });
    });

    it('stores the business details on the workspace row', async () => {
      const user = await createUser();
      const result = await setup().createWorkspace({
        user,
        name: 'Acme',
        category: 'Clothing & Accessories',
        country: 'IN',
        currency: 'INR',
        description: 'Handloom sarees',
        websiteUrl: 'https://acme.example.test',
        taxId: '27AAPFU0939F1ZV',
        companyEmail: 'hello@acme.example.test',
      });
      expect(result).toMatchObject({ status: 'created' });
      if (result.status !== 'created') throw new Error('expected a created workspace');
      expect(result.workspace).not.toHaveProperty('taxId');
      expect(result.workspace).not.toHaveProperty('companyEmail');
      const [row] = await testDatabase.db.select().from(workspaces);
      expect(row).toMatchObject({
        id: result.workspace.id,
        name: 'Acme',
        businessCategory: 'Clothing & Accessories',
        country: 'IN',
        currency: 'INR',
        description: 'Handloom sarees',
        websiteUrl: 'https://acme.example.test',
        taxId: '27AAPFU0939F1ZV',
        companyEmail: 'hello@acme.example.test',
      });
    });

    it('leaves the optional details empty when they are not given', async () => {
      const user = await createUser();
      await setup().createWorkspace({ user, name: 'Acme', ...BUSINESS_DETAILS });
      const [row] = await testDatabase.db.select().from(workspaces);
      expect(row).toMatchObject({
        businessCategory: 'Other',
        country: 'IN',
        currency: 'INR',
        description: null,
        websiteUrl: null,
        taxId: null,
        companyEmail: null,
      });
    });

    it('keeps the tax id and company email out of the audit row', async () => {
      const user = await createUser();
      await setup().createWorkspace({
        user,
        name: 'Acme',
        ...BUSINESS_DETAILS,
        taxId: '27AAPFU0939F1ZV',
        companyEmail: 'hello@acme.example.test',
      });
      const [event] = await testDatabase.db.select().from(auditEvents);
      expect(JSON.stringify(event)).not.toContain('27AAPFU0939F1ZV');
      expect(JSON.stringify(event)).not.toContain('hello@acme.example.test');
    });

    it('refuses a creation past the limit and leaves no partial rows', async () => {
      const dependencies = setup();
      const user = await createUser('Asha Rao', 1);
      await dependencies.createWorkspace({ user, name: 'First', ...BUSINESS_DETAILS });

      expect(
        await dependencies.createWorkspace({ user, name: 'Second', ...BUSINESS_DETAILS })
      ).toEqual({
        status: 'limit_reached',
        limitKey: 'workspaces.max',
        limit: 1,
        current: 1,
      });
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(1);
      expect(await testDatabase.db.select().from(auditEvents)).toHaveLength(1);
    });

    it('returns the first workspace for a repeated key even at the limit, and creates nothing new', async () => {
      const dependencies = setup();
      const user = await createUser('Asha Rao', 1);
      const first = await dependencies.createWorkspace({
        user,
        name: 'First',
        ...BUSINESS_DETAILS,
        idempotencyKey: 'req-1',
      });
      const retry = await dependencies.createWorkspace({
        user,
        name: 'First',
        ...BUSINESS_DETAILS,
        idempotencyKey: 'req-1',
      });

      expect(first).toMatchObject({ status: 'created', replayed: false });
      expect(retry).toMatchObject({ status: 'created', replayed: true });
      if (first.status === 'created' && retry.status === 'created') {
        expect(retry.workspace.id).toBe(first.workspace.id);
      }
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(1);
      expect(await testDatabase.db.select().from(auditEvents)).toHaveLength(1);
    });

    it('creates one workspace when the same key arrives many times at once', async () => {
      const dependencies = setup();
      const user = await createUser();
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          dependencies.createWorkspace({
            user,
            name: 'Once',
            ...BUSINESS_DETAILS,
            idempotencyKey: 'req-1',
          })
        )
      );

      expect(results.every((result) => result.status === 'created')).toBe(true);
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(1);
    });

    it('lets different keys, and different users with the same key, create their own workspaces', async () => {
      const dependencies = setup();
      const user = await createUser();
      const other = await createUser();
      await dependencies.createWorkspace({
        user,
        name: 'A',
        ...BUSINESS_DETAILS,
        idempotencyKey: 'req-1',
      });
      await dependencies.createWorkspace({
        user,
        name: 'B',
        ...BUSINESS_DETAILS,
        idempotencyKey: 'req-2',
      });
      await dependencies.createWorkspace({
        user: other,
        name: 'C',
        ...BUSINESS_DETAILS,
        idempotencyKey: 'req-1',
      });

      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(3);
    });

    it('lets two different users each create up to the limit', async () => {
      const dependencies = setup();
      const first = await createUser('Asha Rao', 1);
      const second = await createUser('Asha Rao', 1);

      expect(
        (await dependencies.createWorkspace({ user: first, name: 'A', ...BUSINESS_DETAILS })).status
      ).toBe('created');
      expect(
        (await dependencies.createWorkspace({ user: second, name: 'B', ...BUSINESS_DETAILS }))
          .status
      ).toBe('created');
    });

    it('does not count workspaces where the user is only an admin', async () => {
      const dependencies = setup();
      const user = await createUser('Asha Rao', 1);
      const other = await createUser();
      const owned = await dependencies.createWorkspace({
        user: other,
        name: 'Theirs',
        ...BUSINESS_DETAILS,
      });
      const [ownedWorkspace] = await testDatabase.db.select().from(workspaces);
      await testDatabase.db.insert(workspaceMembers).values({
        workspaceId: ownedWorkspace!.id,
        userId: user.id,
        role: WorkspaceRole.ADMIN,
        displayName: 'Admin elsewhere',
      });

      expect(owned.status).toBe('created');
      expect(
        (await dependencies.createWorkspace({ user, name: 'Mine', ...BUSINESS_DETAILS })).status
      ).toBe('created');
    });

    it('allows exactly the limit when many creates arrive at the same moment', async () => {
      const limit = 2;
      const dependencies = setup();
      const user = await createUser('Asha Rao', limit);
      const results = await Promise.all(
        Array.from({ length: 6 }, (_unused, index) =>
          dependencies.createWorkspace({ user, name: `Parallel ${index}`, ...BUSINESS_DETAILS })
        )
      );

      expect(results.filter((result) => result.status === 'created')).toHaveLength(limit);
      expect(results.filter((result) => result.status === 'limit_reached')).toHaveLength(
        results.length - limit
      );
      const owned = await testDatabase.db
        .select()
        .from(workspaceMembers)
        .where(
          and(eq(workspaceMembers.userId, user.id), eq(workspaceMembers.role, WorkspaceRole.OWNER))
        );
      expect(owned).toHaveLength(limit);
    });

    it('rolls everything back when the caller is not a known user', async () => {
      const dependencies = setup();
      const missingUser: SessionUser = {
        id: '00000000-0000-4000-8000-000000000000',
        name: 'Ghost',
        role: 'user',
      };

      await expect(
        dependencies.createWorkspace({ user: missingUser, name: 'Acme', ...BUSINESS_DETAILS })
      ).rejects.toThrow();
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(0);
      expect(await testDatabase.db.select().from(auditEvents)).toHaveLength(0);
    });

    it('rolls back the workspace and the member when a later write fails', async () => {
      const dependencies = setup();
      const user = await createUser();

      // The key is one character over the 128 the table allows. A direct call skips the route's Zod check,
      // so the database refuses it only after the workspace and the member have been written.
      await expect(
        dependencies.createWorkspace({
          user,
          name: 'Acme',
          ...BUSINESS_DETAILS,
          idempotencyKey: 'x'.repeat(129),
        })
      ).rejects.toThrow();
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(0);
      expect(await testDatabase.db.select().from(workspaceMembers)).toHaveLength(0);
      expect(await testDatabase.db.select().from(workspaceCreationRequests)).toHaveLength(0);
      expect(await testDatabase.db.select().from(auditEvents)).toHaveLength(0);
    });
  });

  describe('listWorkspaces and findMembership', () => {
    it('lists only the active memberships of the caller', async () => {
      const dependencies = setup();
      const asha = await createUser();
      const ravi = await createUser('Ravi');
      await dependencies.createWorkspace({ user: asha, name: 'Ashas shop', ...BUSINESS_DETAILS });
      await dependencies.createWorkspace({ user: ravi, name: 'Ravis shop', ...BUSINESS_DETAILS });

      const list = await dependencies.listWorkspaces(asha.id);
      expect(list.map((workspace) => workspace.name)).toEqual(['Ashas shop']);
      expect(list[0]?.permissions).toContain('workspace.owner');
    });

    it('stops listing a workspace once the member is removed or the workspace is deleting', async () => {
      const dependencies = setup();
      const user = await createUser();
      await dependencies.createWorkspace({ user, name: 'One', ...BUSINESS_DETAILS });
      await dependencies.createWorkspace({ user, name: 'Two', ...BUSINESS_DETAILS });
      const [one, two] = await testDatabase.db.select().from(workspaces).orderBy(workspaces.name);

      await testDatabase.db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.workspaceId, one!.id));
      await testDatabase.db
        .update(workspaces)
        .set({ status: WorkspaceStatus.DELETING })
        .where(eq(workspaces.id, two!.id));

      expect(await dependencies.listWorkspaces(user.id)).toEqual([]);
    });

    it('finds the membership of a member, and nothing for a stranger, a removed member or a deleting workspace', async () => {
      const dependencies = setup();
      const owner = await createUser();
      const stranger = await createUser('Stranger');
      const created = await dependencies.createWorkspace({
        user: owner,
        name: 'Acme',
        ...BUSINESS_DETAILS,
      });
      if (created.status !== 'created') throw new Error('workspace was not created');
      const workspaceId = created.workspace.id;

      expect(await dependencies.findMembership(workspaceId, owner.id)).toMatchObject({
        role: WorkspaceRole.OWNER,
      });
      expect(await dependencies.findMembership(workspaceId, stranger.id)).toBeNull();

      await testDatabase.db
        .update(workspaces)
        .set({ status: WorkspaceStatus.DELETING })
        .where(eq(workspaces.id, workspaceId));
      expect(await dependencies.findMembership(workspaceId, owner.id)).toBeNull();

      await testDatabase.db
        .update(workspaces)
        .set({ status: WorkspaceStatus.ACTIVE })
        .where(eq(workspaces.id, workspaceId));
      await testDatabase.db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.workspaceId, workspaceId));
      expect(await dependencies.findMembership(workspaceId, owner.id)).toBeNull();
    });
  });

  describe('listMembers', () => {
    it('lists active members of that workspace only', async () => {
      const dependencies = setup();
      const owner = await createUser();
      const other = await createUser('Other');
      const mine = await dependencies.createWorkspace({
        user: owner,
        name: 'Mine',
        ...BUSINESS_DETAILS,
      });
      await dependencies.createWorkspace({ user: other, name: 'Theirs', ...BUSINESS_DETAILS });
      if (mine.status !== 'created') throw new Error('workspace was not created');
      const removed = await createUser('Removed');
      await testDatabase.db.insert(workspaceMembers).values({
        workspaceId: mine.workspace.id,
        userId: removed.id,
        role: WorkspaceRole.AGENT,
        displayName: 'Removed',
        removedAt: new Date(),
      });

      const members = await dependencies.listMembers(mine.workspace.id);
      expect(members).toHaveLength(1);
      expect(members[0]).toMatchObject({ displayName: 'Asha Rao', role: 'owner' });
      expect(Object.keys(members[0]!).sort()).toEqual(['displayName', 'id', 'joinedAt', 'role']);
    });
  });
});
