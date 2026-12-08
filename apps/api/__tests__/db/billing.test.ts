import {
  BILLING_CURRENCIES,
  BillingAccountStatus,
  PLAN_CATALOGUE,
  PlanCode,
  SubscriptionEndedReason,
  SubscriptionSource,
  SubscriptionStatus,
} from '@repo/contracts';
import {
  billingAccounts,
  subscriptions,
  users,
  workspaceMembers,
  workspaces,
} from '@repo/database';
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

  /** Builds a valid current subscription row for the account, priced free in INR; each test overrides only the field it checks. Its limits are a fixed fixture, not the catalogue. */
  function subscriptionValues(
    billingAccountId: string,
    overrides: Partial<typeof subscriptions.$inferInsert> = {}
  ): typeof subscriptions.$inferInsert {
    return {
      billingAccountId,
      planCode: PlanCode.BASIC,
      source: SubscriptionSource.SYSTEM,
      limits: { 'workspaces.max': 1 },
      priceMinor: 0,
      currency: 'INR',
      ...overrides,
    };
  }

  /** Runs createWorkspace for the given user billed by the given country and business currency; defaults to the standard test business. */
  function createWorkspaceFor(
    user: SessionUser,
    name: string,
    { country, currency }: { country: string; currency: string } = BUSINESS_DETAILS
  ) {
    return createWorkspacesDependencies(testDatabase.db, async () => null).createWorkspace({
      user,
      name,
      ...BUSINESS_DETAILS,
      country,
      currency,
    });
  }

  describe('ensureBillingAccount', () => {
    it('creates one billing account with one current Basic subscription from the system', async () => {
      const user = await createUser();
      const billingAccountId = await ensureBillingAccount(testDatabase.db, user.id, 'INR');

      const accounts = await testDatabase.db.select().from(billingAccounts);
      expect(accounts).toEqual([
        expect.objectContaining({
          id: billingAccountId,
          ownerUserId: user.id,
          status: BillingAccountStatus.ACTIVE,
          currency: 'INR',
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
        priceMinor: 0,
        currency: 'INR',
      });
      expect(rows[0]?.limits).toEqual(PLAN_CATALOGUE[PlanCode.BASIC].limits);
    });

    it.each(BILLING_CURRENCIES)(
      'stores the %s currency on the account and a free Basic subscription in that currency',
      async (currency) => {
        const user = await createUser();
        const billingAccountId = await ensureBillingAccount(testDatabase.db, user.id, currency);

        const [account] = await testDatabase.db
          .select()
          .from(billingAccounts)
          .where(eq(billingAccounts.id, billingAccountId));
        expect(account).toMatchObject({ ownerUserId: user.id, currency });
        const rows = await testDatabase.db.select().from(subscriptions);
        expect(rows).toEqual([
          expect.objectContaining({
            billingAccountId,
            planCode: PlanCode.BASIC,
            priceMinor: 0,
            currency,
          }),
        ]);
      }
    );

    it('returns the same account and adds no rows when called again', async () => {
      const user = await createUser();
      const first = await ensureBillingAccount(testDatabase.db, user.id, 'INR');
      const second = await ensureBillingAccount(testDatabase.db, user.id, 'INR');

      expect(second).toBe(first);
      expect(await testDatabase.db.select().from(billingAccounts)).toHaveLength(1);
      expect(await testDatabase.db.select().from(subscriptions)).toHaveLength(1);
    });

    it.each([
      ['INR', 'USD'],
      ['USD', 'INR'],
    ] as const)(
      'keeps the %s currency when called again with %s',
      async (firstCurrency, laterCurrency) => {
        const user = await createUser();
        const first = await ensureBillingAccount(testDatabase.db, user.id, firstCurrency);
        const second = await ensureBillingAccount(testDatabase.db, user.id, laterCurrency);

        // The later currency is ignored: the account and its only subscription keep the first currency.
        expect(second).toBe(first);
        expect(await testDatabase.db.select().from(billingAccounts)).toEqual([
          expect.objectContaining({ id: first, currency: firstCurrency }),
        ]);
        expect(await testDatabase.db.select().from(subscriptions)).toEqual([
          expect.objectContaining({
            billingAccountId: first,
            priceMinor: 0,
            currency: firstCurrency,
          }),
        ]);
      }
    );

    it('creates one account and one subscription when called ten times at once', async () => {
      const user = await createUser();
      const ids = await Promise.all(
        Array.from({ length: 10 }, () => ensureBillingAccount(testDatabase.db, user.id, 'INR'))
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

    it.each(['GBP', 'inr'])(
      'rejects a billing account in the currency %s, which is not INR or USD',
      async (currency) => {
        const code = await rejectedPgCode(
          testDatabase.db.insert(billingAccounts).values({ currency })
        );
        expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
      }
    );

    it.each(['GBP', 'inr'])(
      'rejects a subscription priced in the currency %s, which is not INR or USD',
      async (currency) => {
        const billingAccountId = await insertBillingAccount(testDatabase.db);
        const code = await rejectedPgCode(
          testDatabase.db
            .insert(subscriptions)
            .values(subscriptionValues(billingAccountId, { currency }))
        );
        expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
      }
    );

    it('rejects a negative subscription price', async () => {
      const billingAccountId = await insertBillingAccount(testDatabase.db);
      const code = await rejectedPgCode(
        testDatabase.db
          .insert(subscriptions)
          .values(subscriptionValues(billingAccountId, { priceMinor: -1 }))
      );
      expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
    });

    it('requires a currency on the billing account', async () => {
      const code = await rejectedPgCode(
        testDatabase.db.insert(billingAccounts).values({ currency: sql`null` })
      );
      expect(code).toBe(PG_ERROR_CODES.NOT_NULL_VIOLATION);
    });

    it.each([
      ['price', { priceMinor: sql`null` }],
      ['currency', { currency: sql`null` }],
    ])('requires a subscription %s', async (_label, overrides) => {
      const billingAccountId = await insertBillingAccount(testDatabase.db);
      const code = await rejectedPgCode(
        testDatabase.db
          .insert(subscriptions)
          .values({ ...subscriptionValues(billingAccountId), ...overrides })
      );
      expect(code).toBe(PG_ERROR_CODES.NOT_NULL_VIOLATION);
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
        testDatabase.db.insert(billingAccounts).values({ status: 'closed', currency: 'INR' })
      );
      expect(code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
    });

    it('lets several accounts have no owner but only one account per owner user', async () => {
      await expect(
        testDatabase.db.insert(billingAccounts).values([
          { ownerUserId: null, currency: 'INR' },
          { ownerUserId: null, currency: 'USD' },
          { ownerUserId: null, currency: 'INR' },
        ])
      ).resolves.toBeDefined();

      const user = await createUser();
      await testDatabase.db
        .insert(billingAccounts)
        .values({ ownerUserId: user.id, currency: 'INR' });
      const code = await rejectedPgCode(
        testDatabase.db.insert(billingAccounts).values({ ownerUserId: user.id, currency: 'USD' })
      );
      expect(code).toBe(PG_ERROR_CODES.UNIQUE_VIOLATION);
    });

    it('clears the owner of a billing account when the owner user is deleted', async () => {
      const user = await createUser();
      const billingAccountId = await ensureBillingAccount(testDatabase.db, user.id, 'INR');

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
      const billingAccountId = await ensureBillingAccount(testDatabase.db, user.id, 'INR');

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

  describe('createWorkspace billing currency', () => {
    it.each([
      ['IN', 'INR', 'INR'],
      ['US', 'USD', 'USD'],
      ['IN', 'USD', 'INR'],
      ['GB', 'INR', 'INR'],
      ['GB', 'GBP', 'USD'],
    ])(
      'with country %s and business currency %s opens the account in %s',
      async (country, currency, billingCurrency) => {
        const user = await createUser();
        const result = await createWorkspaceFor(user, 'Acme', { country, currency });
        expect(result.status).toBe('created');

        const [account] = await testDatabase.db.select().from(billingAccounts);
        expect(account).toMatchObject({ ownerUserId: user.id, currency: billingCurrency });
        const rows = await testDatabase.db.select().from(subscriptions);
        expect(rows).toEqual([
          expect.objectContaining({
            billingAccountId: account?.id,
            priceMinor: 0,
            currency: billingCurrency,
          }),
        ]);
        // The business currency is kept on the workspace itself, separate from the billing currency.
        const [workspace] = await testDatabase.db.select().from(workspaces);
        expect(workspace).toMatchObject({ country, currency });
      }
    );

    it('keeps the account currency when a later workspace has another country and currency', async () => {
      const user = await createUser();
      expect((await createWorkspaceFor(user, 'Acme')).status).toBe('created');

      // The first create takes the account's first slot; the fixture then raises the limit on the existing account, so its currency argument is unused here.
      await setCurrentPlanLimits(testDatabase.db, user.id, { 'workspaces.max': 2 });
      expect(
        (await createWorkspaceFor(user, 'Shop', { country: 'US', currency: 'USD' })).status
      ).toBe('created');

      expect(await testDatabase.db.select().from(billingAccounts)).toEqual([
        expect.objectContaining({ ownerUserId: user.id, currency: 'INR' }),
      ]);
      expect(await testDatabase.db.select().from(subscriptions)).toHaveLength(1);
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(2);
    });
  });

  describe('createWorkspace plan limits', () => {
    it('refuses every workspace on a suspended billing account', async () => {
      const user = await createUser();
      const billingAccountId = await setCurrentPlanLimits(testDatabase.db, user.id, {
        'workspaces.max': 1,
      });
      await testDatabase.db
        .update(billingAccounts)
        .set({ status: BillingAccountStatus.SUSPENDED })
        .where(eq(billingAccounts.id, billingAccountId));

      // The limit is one and no workspace exists, so only the suspension can refuse this create; its limit is 0.
      expect(await createWorkspaceFor(user, 'Acme')).toEqual({
        status: 'limit_reached',
        limitKey: 'workspaces.max',
        limit: 0,
        current: 0,
      });
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(0);
    });

    it('leaves no billing account, subscription or workspace when the first create fails after the account is ensured', async () => {
      const user = await createUser();
      const dependencies = createWorkspacesDependencies(testDatabase.db, async () => null);

      // The key is one character over the 128 the table allows, so the insert fails after the account was ensured in the same transaction.
      await expect(
        dependencies.createWorkspace({
          user,
          name: 'Acme',
          ...BUSINESS_DETAILS,
          idempotencyKey: 'x'.repeat(129),
        })
      ).rejects.toThrow();
      expect(await testDatabase.db.select().from(billingAccounts)).toHaveLength(0);
      expect(await testDatabase.db.select().from(subscriptions)).toHaveLength(0);
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(0);
      expect(await testDatabase.db.select().from(workspaceMembers)).toHaveLength(0);
    });

    it('fails closed when the current subscription has no workspaces.max limit', async () => {
      const user = await createUser();
      await setCurrentPlanLimits(testDatabase.db, user.id, { 'members.max': 1 });

      const attempt = createWorkspaceFor(user, 'Acme');
      await expect(attempt).rejects.toBeInstanceOf(PlanConfigurationError);
      await expect(attempt).rejects.toThrow('workspaces.max');
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(0);
    });

    it('counts every active workspace billed to the account, including one the caller is not a member of', async () => {
      const user = await createUser();
      const billingAccountId = await setCurrentPlanLimits(testDatabase.db, user.id, {
        'workspaces.max': 2,
      });
      expect((await createWorkspaceFor(user, 'First')).status).toBe('created');
      // A workspace billed to the account with no membership of the caller still takes a slot.
      await testDatabase.db
        .insert(workspaces)
        .values({ name: 'Billed elsewhere', billingAccountId });

      // The caller belongs to one of the two workspaces, so counting memberships would allow this create.
      expect(await createWorkspaceFor(user, 'Second')).toEqual({
        status: 'limit_reached',
        limitKey: 'workspaces.max',
        limit: 2,
        current: 2,
      });
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(2);
    });

    it('counts every active workspace on the account, so a lower limit refuses a new one', async () => {
      const user = await createUser();
      await setCurrentPlanLimits(testDatabase.db, user.id, { 'workspaces.max': 2 });
      expect((await createWorkspaceFor(user, 'First')).status).toBe('created');
      expect((await createWorkspaceFor(user, 'Second')).status).toBe('created');

      // The account now holds two workspaces; a limit of one must refuse a third.
      await setCurrentPlanLimits(testDatabase.db, user.id, { 'workspaces.max': 1 });
      expect(await createWorkspaceFor(user, 'Third')).toEqual({
        status: 'limit_reached',
        limitKey: 'workspaces.max',
        limit: 1,
        current: 2,
      });
      expect(await testDatabase.db.select().from(workspaces)).toHaveLength(2);
    });

    it('lets only one of five racing creates through the account lock', async () => {
      // The account and its limit are set before the race, so the limit is explicit and the racing creates contend only on the lock.
      const user = await createUser();
      await setCurrentPlanLimits(testDatabase.db, user.id, { 'workspaces.max': 1 });

      const results = await Promise.all(
        Array.from({ length: 5 }, (_unused, index) => createWorkspaceFor(user, `Racing ${index}`))
      );

      expect(results.filter((result) => result.status === 'created')).toHaveLength(1);
      expect(results.filter((result) => result.status === 'limit_reached')).toEqual(
        Array.from({ length: 4 }, () => ({
          status: 'limit_reached',
          limitKey: 'workspaces.max',
          limit: 1,
          current: 1,
        }))
      );
      const accounts = await testDatabase.db.select().from(billingAccounts);
      expect(accounts).toEqual([
        expect.objectContaining({ ownerUserId: user.id, currency: 'INR' }),
      ]);
      const rows = await testDatabase.db.select().from(subscriptions);
      expect(rows).toEqual([
        expect.objectContaining({
          billingAccountId: accounts[0]?.id,
          planCode: PlanCode.BASIC,
          source: SubscriptionSource.SYSTEM,
          endedAt: null,
          priceMinor: 0,
          currency: 'INR',
          limits: { 'workspaces.max': 1 },
        }),
      ]);
      const [workspace] = await testDatabase.db.select().from(workspaces);
      expect(workspace).toMatchObject({ billingAccountId: accounts[0]?.id });
    });
  });
});
