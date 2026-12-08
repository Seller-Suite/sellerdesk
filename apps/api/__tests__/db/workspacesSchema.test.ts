import { WorkspaceRole } from '@repo/contracts';
import { auditEvents, users, workspaceMembers, workspaces } from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import { insertBillingAccount } from '../utils/billingFixtures';
import { PG_ERROR_CODES, rejectedPgCode } from '../utils/pgError';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('workspaces, members and audit schema (real Postgres)', () => {
  let testDatabase: TestDatabase;
  let userCounter = 0;
  // The billing account every workspace in a test is billed to; a fresh one per test.
  let billingAccountId: string;

  beforeAll(async () => {
    testDatabase = await createTestDatabase();
  });

  afterAll(async () => {
    await testDatabase?.dispose();
  });

  beforeEach(async () => {
    await testDatabase.truncateAll();
    billingAccountId = await insertBillingAccount(testDatabase.db);
  });

  /** Inserts a user with unique credentials and returns its id. */
  async function createUser() {
    userCounter += 1;
    const [user] = await testDatabase.db
      .insert(users)
      .values({
        name: `User ${userCounter}`,
        email: `user${userCounter}@example.test`,
        username: `user_${userCounter}`,
      })
      .returning({ id: users.id });
    return user!.id;
  }

  /** Inserts a workspace billed to the test's billing account and returns its id. */
  async function createWorkspace(name = 'Acme') {
    const [workspace] = await testDatabase.db
      .insert(workspaces)
      .values({ name, billingAccountId })
      .returning({ id: workspaces.id });
    return workspace!.id;
  }

  /** Builds a member row for the workspace and user with sensible defaults. */
  function memberValues(
    workspaceId: string,
    userId: string | null,
    overrides: Partial<typeof workspaceMembers.$inferInsert> = {}
  ) {
    return {
      workspaceId,
      userId,
      role: WorkspaceRole.AGENT,
      displayName: 'Member',
      ...overrides,
    };
  }

  describe('workspaces', () => {
    it('defaults the timezone to Asia/Kolkata and the status to active', async () => {
      const id = await createWorkspace();
      const [workspace] = await testDatabase.db
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, id));
      expect(workspace?.timezone).toBe('Asia/Kolkata');
      expect(workspace?.status).toBe('active');
    });

    it.each([
      ['an empty name', ''],
      ['a name over 120 characters', 'x'.repeat(121)],
    ])('rejects %s', async (_label, name) => {
      const code = await rejectedPgCode(
        testDatabase.db.insert(workspaces).values({ name, billingAccountId })
      );
      expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
    });

    it('accepts a name of exactly 120 characters', async () => {
      await expect(createWorkspace('x'.repeat(120))).resolves.toEqual(expect.any(String));
    });

    it('rejects an unknown status', async () => {
      const code = await rejectedPgCode(
        testDatabase.db
          .insert(workspaces)
          .values({ name: 'Acme', billingAccountId, status: 'archived' })
      );
      expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
    });
  });

  describe('workspace members', () => {
    it('allows one active membership per user per workspace', async () => {
      const workspaceId = await createWorkspace();
      const userId = await createUser();
      await testDatabase.db.insert(workspaceMembers).values(memberValues(workspaceId, userId));

      const code = await rejectedPgCode(
        testDatabase.db.insert(workspaceMembers).values(memberValues(workspaceId, userId))
      );
      expect(code).toBe(PG_ERROR_CODES.UNIQUE_VIOLATION);
    });

    it('lets a removed member join again and lets a user join several workspaces', async () => {
      const firstWorkspace = await createWorkspace('First');
      const secondWorkspace = await createWorkspace('Second');
      const userId = await createUser();

      await testDatabase.db
        .insert(workspaceMembers)
        .values(memberValues(firstWorkspace, userId, { removedAt: new Date() }));
      await testDatabase.db.insert(workspaceMembers).values(memberValues(firstWorkspace, userId));
      await testDatabase.db.insert(workspaceMembers).values(memberValues(secondWorkspace, userId));

      const rows = await testDatabase.db
        .select()
        .from(workspaceMembers)
        .where(eq(workspaceMembers.userId, userId));
      expect(rows).toHaveLength(3);
    });

    it('accepts each workspace role and rejects an unknown one', async () => {
      const workspaceId = await createWorkspace();
      for (const role of Object.values(WorkspaceRole)) {
        const userId = await createUser();
        await testDatabase.db
          .insert(workspaceMembers)
          .values(memberValues(workspaceId, userId, { role }));
      }

      const userId = await createUser();
      const code = await rejectedPgCode(
        testDatabase.db
          .insert(workspaceMembers)
          .values(memberValues(workspaceId, userId, { role: 'superuser' }))
      );
      expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
    });

    it.each([
      ['an empty display name', ''],
      ['a display name over 120 characters', 'x'.repeat(121)],
    ])('rejects %s', async (_label, displayName) => {
      const workspaceId = await createWorkspace();
      const userId = await createUser();
      const code = await rejectedPgCode(
        testDatabase.db
          .insert(workspaceMembers)
          .values(memberValues(workspaceId, userId, { displayName }))
      );
      expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
    });

    it('requires a user unless the member has been removed', async () => {
      const workspaceId = await createWorkspace();
      const code = await rejectedPgCode(
        testDatabase.db.insert(workspaceMembers).values(memberValues(workspaceId, null))
      );
      expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);

      await expect(
        testDatabase.db
          .insert(workspaceMembers)
          .values(memberValues(workspaceId, null, { removedAt: new Date() }))
      ).resolves.toBeDefined();
    });

    it('blocks deleting a user that has a membership', async () => {
      const workspaceId = await createWorkspace();
      const userId = await createUser();
      await testDatabase.db.insert(workspaceMembers).values(memberValues(workspaceId, userId));

      const code = await rejectedPgCode(testDatabase.db.delete(users).where(eq(users.id, userId)));
      expect(code).toBe(PG_ERROR_CODES.FOREIGN_KEY_VIOLATION);
    });

    it('rejects a member of a workspace that does not exist', async () => {
      const userId = await createUser();
      const code = await rejectedPgCode(
        testDatabase.db
          .insert(workspaceMembers)
          .values(memberValues('00000000-0000-4000-8000-000000000000', userId))
      );
      expect(code).toBe(PG_ERROR_CODES.FOREIGN_KEY_VIOLATION);
    });

    it('has a unique (workspace_id, id) key for composite foreign keys', async () => {
      const rows = await testDatabase.db.execute<{ definition: string }>(sql`
        select pg_get_constraintdef(oid) as definition
        from pg_constraint
        where conrelid = 'public.workspace_members'::regclass and contype = 'u'
      `);
      expect(rows.map((row) => row.definition)).toContain('UNIQUE (workspace_id, id)');
    });
  });

  describe('row-level security', () => {
    it('is enabled on every new table', async () => {
      const rows = await testDatabase.db.execute<{ relname: string; relrowsecurity: boolean }>(sql`
        select relname, relrowsecurity
        from pg_class
        where relname in ('workspaces', 'workspace_members', 'workspace_creation_requests', 'audit_events')
        order by relname
      `);
      expect(rows.map((row) => [row.relname, row.relrowsecurity])).toEqual([
        ['audit_events', true],
        ['workspace_creation_requests', true],
        ['workspace_members', true],
        ['workspaces', true],
      ]);
    });
  });

  describe('audit events', () => {
    /** Inserts one audit event and returns its id. */
    async function createAuditEvent() {
      const [event] = await testDatabase.db
        .insert(auditEvents)
        .values({
          workspaceId: '00000000-0000-4000-8000-000000000001',
          action: 'workspace.created',
          targetType: 'workspace',
        })
        .returning({ id: auditEvents.id });
      return event!.id;
    }

    it('stores an event with an empty metadata object by default', async () => {
      const id = await createAuditEvent();
      const [event] = await testDatabase.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.id, id));
      expect(event?.metadata).toEqual({});
      expect(event?.occurredAt).toBeInstanceOf(Date);
    });

    it('refuses every UPDATE', async () => {
      const id = await createAuditEvent();
      const code = await rejectedPgCode(
        testDatabase.db
          .update(auditEvents)
          .set({ targetType: 'changed' })
          .where(eq(auditEvents.id, id))
      );
      expect(code).toBe(PG_ERROR_CODES.RESTRICT_VIOLATION);
    });

    it('refuses every DELETE', async () => {
      const id = await createAuditEvent();
      const code = await rejectedPgCode(
        testDatabase.db.delete(auditEvents).where(eq(auditEvents.id, id))
      );
      expect(code).toBe(PG_ERROR_CODES.RESTRICT_VIOLATION);
      expect(await testDatabase.db.select().from(auditEvents)).toHaveLength(1);
    });

    it('rejects an action outside the documented list', async () => {
      const code = await rejectedPgCode(
        testDatabase.db.insert(auditEvents).values({ action: 'made.up', targetType: 'workspace' })
      );
      expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
    });

    it('requires a workspace for workspace actions but not for account-wide billing actions', async () => {
      const code = await rejectedPgCode(
        testDatabase.db
          .insert(auditEvents)
          .values({ action: 'workspace.created', targetType: 'workspace' })
      );
      expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
      await expect(
        testDatabase.db
          .insert(auditEvents)
          .values({ action: 'billing.subscription_assigned', targetType: 'account' })
      ).resolves.toBeDefined();
    });

    it('has no foreign key, so an event can name a workspace that no longer exists', async () => {
      await expect(
        testDatabase.db.insert(auditEvents).values({
          workspaceId: '00000000-0000-4000-8000-000000000000',
          action: 'workspace.deleted',
          targetType: 'workspace',
        })
      ).resolves.toBeDefined();
    });
  });

  describe('workspace business detail columns', () => {
    it.each([
      ['empty category', { businessCategory: '' }],
      ['long category', { businessCategory: 'x'.repeat(81) }],
      ['country', { country: 'india' }],
      ['country length', { country: 'IND' }],
      ['currency', { currency: 'inr' }],
      ['currency length', { currency: 'RS' }],
      ['empty description', { description: '' }],
      ['long description', { description: 'x'.repeat(1001) }],
      ['website without scheme', { websiteUrl: 'acme.example.test' }],
      ['website with spaces', { websiteUrl: 'https://acme example.test' }],
      ['empty tax id', { taxId: '' }],
      ['long tax id', { taxId: 'x'.repeat(51) }],
      ['company email', { companyEmail: 'not-an-email' }],
    ])('rejects a bad %s', async (_label, values) => {
      const code = await rejectedPgCode(
        testDatabase.db.insert(workspaces).values({ name: 'Acme', billingAccountId, ...values })
      );
      expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
    });

    it('defaults a bare workspace to category Other, India and INR', async () => {
      const [row] = await testDatabase.db
        .insert(workspaces)
        .values({ name: 'Acme', billingAccountId })
        .returning();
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

    it('accepts valid values', async () => {
      await expect(
        testDatabase.db.insert(workspaces).values({
          name: 'Acme',
          billingAccountId,
          businessCategory: 'Handmade candles',
          country: 'US',
          currency: 'USD',
          description: 'Handloom sarees',
          websiteUrl: 'https://acme.example.test/shop?x=1',
          taxId: '27AAPFU0939F1ZV',
          companyEmail: 'hello@acme.example.test',
        })
      ).resolves.toBeDefined();
    });
  });
});
