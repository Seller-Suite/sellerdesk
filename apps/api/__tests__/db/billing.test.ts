import {
  BillingAccountStatus,
  PLAN_CATALOGUE,
  PlanCode,
  SubscriptionEndedReason,
  SubscriptionSource,
  SubscriptionStatus,
} from '@repo/contracts';
import { billingAccounts, subscriptions, users, workspaces } from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import type { SessionUser } from '../../src/middleware/types';
import { PlanConfigurationError } from '../../src/modules/entitlements/errors';
import { ensureBillingAccount } from '../../src/modules/entitlements/utils';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { insertBillingAccount, setCurrentPlanLimits } from '../utils/billingFixtures';
import { BUSINESS_DETAILS } from '../utils/businessDetails';
import { PG_ERROR_CODES, rejectedPgCode } from '../utils/pgError';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('billing module (real Postgres)', () => {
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

  /** Inserts a user with unique credentials and returns the session view of it. */
  async function createUser(name = 'Asha Rao'): Promise<SessionUser> {
    userCounter += 1;
    const [user] = await testDatabase.db
      .insert(users)
      .values({
        name,
        email: `user${userCounter}@example.test`,
        username: `user_${userCounter}`,
      })
      .returning({ id: users.id });
    return { id: user!.id, name, role: 'user' };
  }

  /** Builds a valid current subscription row for the account; each test overrides only the field it checks. */
  function subscriptionValues(
    billingAccountId: string,
    overrides: Partial<typeof subscriptions.$inferInsert> = {}
  ): typeof subscriptions.$inferInsert {
    return {
      billingAccountId,
      planCode: PlanCode.BASIC,
      source: SubscriptionSource.SYSTEM,
      limits: PLAN_CATALOGUE[PlanCode.BASIC].limits,
      ...overrides,
    };
  }

  /** Runs createWorkspace over the test database for the given user with the standard business details. */
  function createWorkspaceFor(user: SessionUser, name: string) {
    return createWorkspacesDependencies(testDatabase.db, async () => null).createWorkspace({
      user,
      name,
      ...BUSINESS_DETAILS,
    });
  }

  describe('ensureBillingAccount', () => {
    it('creates one billing account with one current Basic subscription from the system', async () => {
      const user = await createUser();
      const billingAccountId = await ensureBillingAccount(testDatabase.db, user.id);

      const accounts = await testDatabase.db.select().from(billingAccounts);
      expect(accounts).toEqual([
        expect.objectContaining({
          id: billingAccountId,
          ownerUserId: user.id,
          status: BillingAccountStatus.ACTIVE,
        }),
      ]);
      const rows = await testDatabase.db.select().from(subscriptions);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        billingAccountId,
        planCode: PlanCode.BASIC,
        status: SubscriptionStatus.ACTIVE,
        source: SubscriptionSource.SYSTEM,
        providerSubscriptionId: null,
        endedAt: null,
        endedReason: null,
      });
      expect(rows[0]?.limits).toEqual(PLAN_CATALOGUE[PlanCode.BASIC].limits);
    });

    it('returns the same account and adds no rows when called again', async () => {
      const user = await createUser();
      const first = await ensureBillingAccount(testDatabase.db, user.id);
      const second = await ensureBillingAccount(testDatabase.db, user.id);

      expect(second).toBe(first);
      expect(await testDatabase.db.select().from(billingAccounts)).toHaveLength(1);
      expect(await testDatabase.db.select().from(subscriptions)).toHaveLength(1);
    });

    it('creates one account and one subscription when called ten times at once', async () => {
      const user = await createUser();
      const ids = await Promise.all(
        Array.from({ length: 10 }, () => ensureBillingAccount(testDatabase.db, user.id))
      );

      expect(new Set(ids).size).toBe(1);
      expect(await testDatabase.db.select().from(billingAccounts)).toHaveLength(1);
      expect(await testDatabase.db.select().from(subscriptions)).toHaveLength(1);
    });
  });

  describe('billing schema', () => {
    it('allows only one current subscription per billing account', async () => {
      const billingAccountId = await insertBillingAccount(testDatabase.db);
      await testDatabase.db.insert(subscriptions).values(subscriptionValues(billingAccountId));

      const code = await rejectedPgCode(
        testDatabase.db.insert(subscriptions).values(subscriptionValues(billingAccountId))
      );
      expect(code).toBe(PG_ERROR_CODES.UNIQUE_VIOLATION);
    });

    it('allows an ended row beside a new current row', async () => {
      const billingAccountId = await insertBillingAccount(testDatabase.db);
      await testDatabase.db.insert(subscriptions).values(
        subscriptionValues(billingAccountId, {
          endedAt: new Date(),
          endedReason: SubscriptionEndedReason.REPLACED,
        })
      );

      await expect(
        testDatabase.db.insert(subscriptions).values(subscriptionValues(billingAccountId))
      ).resolves.toBeDefined();
      expect(await testDatabase.db.select().from(subscriptions)).toHaveLength(2);
    });

    it.each([
      ['an end time without an ended reason', { endedAt: new Date() }],
      ['an ended reason without an end time', { endedReason: SubscriptionEndedReason.CANCELED }],
    ])(
      'requires an ended reason exactly when there is an end time: %s',
      async (_label, overrides) => {
        const billingAccountId = await insertBillingAccount(testDatabase.db);
        const code = await rejectedPgCode(
          testDatabase.db
            .insert(subscriptions)
            .values(subscriptionValues(billingAccountId, overrides))
        );
        expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
      }
    );

    it.each([
      ['plan code', { planCode: 'enterprise' }],
      ['status', { status: 'paused' }],
      ['source', { source: 'manual' }],
      ['ended reason', { endedAt: new Date(), endedReason: 'refunded' }],
    ])('rejects an unknown subscription %s', async (_label, overrides) => {
      const billingAccountId = await insertBillingAccount(testDatabase.db);
      const code = await rejectedPgCode(
        testDatabase.db
          .insert(subscriptions)
          .values(subscriptionValues(billingAccountId, overrides))
      );
      expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
    });

    it('requires limits to be a JSON object, not an array', async () => {
      const billingAccountId = await insertBillingAccount(testDatabase.db);
      const code = await rejectedPgCode(
        testDatabase.db.insert(subscriptions).values({
          ...subscriptionValues(billingAccountId),
          limits: sql`'["workspaces.max"]'::jsonb`,
        })
      );
      expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
    });

    it('keeps provider subscription ids unique and lets several rows leave them empty', async () => {
      const firstAccount = await insertBillingAccount(testDatabase.db);
      const secondAccount = await insertBillingAccount(testDatabase.db);
      const thirdAccount = await insertBillingAccount(testDatabase.db);
      await testDatabase.db.insert(subscriptions).values(
        subscriptionValues(firstAccount, {
          source: SubscriptionSource.GATEWAY,
          providerSubscriptionId: 'sub_gateway_1',
        })
      );

      const code = await rejectedPgCode(
        testDatabase.db.insert(subscriptions).values(
          subscriptionValues(secondAccount, {
            source: SubscriptionSource.GATEWAY,
            providerSubscriptionId: 'sub_gateway_1',
          })
        )
      );
      expect(code).toBe(PG_ERROR_CODES.UNIQUE_VIOLATION);

      await testDatabase.db.insert(subscriptions).values(subscriptionValues(secondAccount));
      await testDatabase.db.insert(subscriptions).values(subscriptionValues(thirdAccount));
      expect(await testDatabase.db.select().from(subscriptions)).toHaveLength(3);
    });

    it('rejects an unknown billing account status', async () => {
      const code = await rejectedPgCode(
        testDatabase.db.insert(billingAccounts).values({ status: 'closed' })
      );
      expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
    });

    it('lets several accounts have no owner but only one account per owner user', async () => {
      await expect(
        testDatabase.db
          .insert(billingAccounts)
          .values([{ ownerUserId: null }, { ownerUserId: null }, { ownerUserId: null }])
      ).resolves.toBeDefined();

      const user = await createUser();
      await testDatabase.db.insert(billingAccounts).values({ ownerUserId: user.id });
      const code = await rejectedPgCode(
        testDatabase.db.insert(billingAccounts).values({ ownerUserId: user.id })
      );
      expect(code).toBe(PG_ERROR_CODES.UNIQUE_VIOLATION);
    });

    it('clears the owner of a billing account when the owner user is deleted', async () => {
      const user = await createUser();
      const billingAccountId = await ensureBillingAccount(testDatabase.db, user.id);

      await testDatabase.db.delete(users).where(eq(users.id, user.id));

      const [account] = await testDatabase.db
        .select()
        .from(billingAccounts)
        .where(eq(billingAccounts.id, billingAccountId));
      expect(account).toMatchObject({ id: billingAccountId, ownerUserId: null });
      expect(await testDatabase.db.select().from(subscriptions)).toHaveLength(1);
    });

    it('refuses to delete a billing account that still has a subscription', async () => {
      const user = await createUser();
      const billingAccountId = await ensureBillingAccount(testDatabase.db, user.id);

      const code = await rejectedPgCode(
        testDatabase.db.delete(billingAccounts).where(eq(billingAccounts.id, billingAccountId))
      );
      expect(code).toBe(PG_ERROR_CODES.FOREIGN_KEY_VIOLATION);
      expect(await testDatabase.db.select().from(billingAccounts)).toHaveLength(1);
    });

    it('refuses to delete a billing account that still has a workspace', async () => {
      const billingAccountId = await insertBillingAccount(testDatabase.db);
      await testDatabase.db.insert(workspaces).values({ name: 'Acme', billingAccountId });

      const code = await rejectedPgCode(
        testDatabase.db.delete(billingAccounts).where(eq(billingAccounts.id, billingAccountId))
      );
      expect(code).toBe(PG_ERROR_CODES.FOREIGN_KEY_VIOLATION);
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(1);
    });

    it('enables row-level security on both billing tables', async () => {
      const rows = await testDatabase.db.execute<{ relname: string; relrowsecurity: boolean }>(sql`
        select relname, relrowsecurity
        from pg_class
        where relname in ('billing_accounts', 'subscriptions')
        order by relname
      `);
      expect(rows.map((row) => [row.relname, row.relrowsecurity])).toEqual([
        ['billing_accounts', true],
        ['subscriptions', true],
      ]);
    });
  });

  describe('workspaces billing account column', () => {
    it('rejects a workspace with no billing account', async () => {
      const code = await rejectedPgCode(
        testDatabase.db.insert(workspaces).values({ name: 'Acme', billingAccountId: sql`null` })
      );
      expect(code).toBe(PG_ERROR_CODES.NOT_NULL_VIOLATION);
    });

    it('rejects a workspace that names a billing account which does not exist', async () => {
      const code = await rejectedPgCode(
        testDatabase.db.insert(workspaces).values({
          name: 'Acme',
          billingAccountId: '00000000-0000-4000-8000-000000000000',
        })
      );
      expect(code).toBe(PG_ERROR_CODES.FOREIGN_KEY_VIOLATION);
    });
  });

  describe('createWorkspace plan limits', () => {
    it('refuses every workspace on a suspended billing account', async () => {
      const user = await createUser();
      const billingAccountId = await ensureBillingAccount(testDatabase.db, user.id);
      await testDatabase.db
        .update(billingAccounts)
        .set({ status: BillingAccountStatus.SUSPENDED })
        .where(eq(billingAccounts.id, billingAccountId));

      // Basic allows one workspace, so only the suspension can refuse this create.
      expect(await createWorkspaceFor(user, 'Acme')).toEqual({ status: 'limit_reached' });
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(0);
    });

    it('fails closed when the current subscription has no workspaces.max limit', async () => {
      const user = await createUser();
      await setCurrentPlanLimits(testDatabase.db, user.id, { 'members.max': 1 });

      const attempt = createWorkspaceFor(user, 'Acme');
      await expect(attempt).rejects.toBeInstanceOf(PlanConfigurationError);
      await expect(attempt).rejects.toThrow('workspaces.max');
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(0);
    });

    it('counts every active workspace on the account, so a lower limit refuses a new one', async () => {
      const user = await createUser();
      await setCurrentPlanLimits(testDatabase.db, user.id, { 'workspaces.max': 2 });
      expect((await createWorkspaceFor(user, 'First')).status).toBe('created');
      expect((await createWorkspaceFor(user, 'Second')).status).toBe('created');

      // The account now holds two workspaces; a limit of one must refuse a third.
      await setCurrentPlanLimits(testDatabase.db, user.id, { 'workspaces.max': 1 });
      expect(await createWorkspaceFor(user, 'Third')).toEqual({ status: 'limit_reached' });
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(2);
    });

    it('creates the account on a first create and lets only one of five racing creates through', async () => {
      // A fresh user has no billing account yet, so every racing create has to create or find it.
      const user = await createUser();

      const results = await Promise.all(
        Array.from({ length: 5 }, (_unused, index) => createWorkspaceFor(user, `Racing ${index}`))
      );

      expect(results.filter((result) => result.status === 'created')).toHaveLength(1);
      expect(results.filter((result) => result.status === 'limit_reached')).toHaveLength(4);
      const accounts = await testDatabase.db.select().from(billingAccounts);
      expect(accounts).toEqual([expect.objectContaining({ ownerUserId: user.id })]);
      const rows = await testDatabase.db.select().from(subscriptions);
      expect(rows).toEqual([
        expect.objectContaining({
          billingAccountId: accounts[0]?.id,
          planCode: PlanCode.BASIC,
          source: SubscriptionSource.SYSTEM,
          endedAt: null,
        }),
      ]);
      const [workspace] = await testDatabase.db.select().from(workspaces);
      expect(workspace).toMatchObject({ billingAccountId: accounts[0]?.id });
    });
  });
});
