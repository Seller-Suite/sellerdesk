import { BillingAccountStatus, PLAN_CATALOGUE, PlanCode } from '@repo/contracts';

import { PlanConfigurationError } from '../../../src/modules/entitlements/errors';
import {
  ensureBillingAccount,
  getCurrentSubscription,
  getLimit,
  getWorkspaceLimit,
  lockBillingAccount,
} from '../../../src/modules/entitlements/utils';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';

describe('ensureBillingAccount', () => {
  it('returns the existing account without writing anything', async () => {
    const { db, calls } = createFakeDatabase([[{ id: ACCOUNT_ID }]]);
    expect(await ensureBillingAccount(db, USER_ID, 'INR')).toBe(ACCOUNT_ID);
    expect(argsOf(calls, 'values')).toEqual([]);
  });

  it('creates the account and a free system subscription that snapshots the plan limits', async () => {
    const { db, calls } = createFakeDatabase([[], [{ id: ACCOUNT_ID }], undefined]);
    expect(await ensureBillingAccount(db, USER_ID, 'INR')).toBe(ACCOUNT_ID);

    const [account, subscription] = argsOf(calls, 'values').map(([values]) => values);
    expect(account).toEqual({ ownerUserId: USER_ID, currency: 'INR' });
    expect(subscription).toEqual({
      billingAccountId: ACCOUNT_ID,
      planCode: PlanCode.BASIC,
      source: 'system',
      limits: PLAN_CATALOGUE[PlanCode.BASIC].limits,
      priceMinor: 0,
      currency: 'INR',
    });
  });

  it('creates the account and its subscription in the given billing currency', async () => {
    const { db, calls } = createFakeDatabase([[], [{ id: ACCOUNT_ID }], undefined]);
    await ensureBillingAccount(db, USER_ID, 'USD');

    const [account, subscription] = argsOf(calls, 'values').map(([values]) => values);
    expect(account).toEqual({ ownerUserId: USER_ID, currency: 'USD' });
    expect(subscription).toMatchObject({ priceMinor: 0, currency: 'USD' });
  });

  it('reads the winner back when a concurrent call created the account first', async () => {
    const { db, calls } = createFakeDatabase([[], [], [{ id: ACCOUNT_ID }]]);
    expect(await ensureBillingAccount(db, USER_ID, 'INR')).toBe(ACCOUNT_ID);
    expect(argsOf(calls, 'values')).toHaveLength(1);
  });

  it('fails when the account can neither be created nor found', async () => {
    const { db } = createFakeDatabase([[], [], []]);
    await expect(ensureBillingAccount(db, USER_ID, 'INR')).rejects.toThrow(PlanConfigurationError);
  });
});

describe('lockBillingAccount', () => {
  it('locks the row for update and returns its status', async () => {
    const { db, calls } = createFakeDatabase([[{ status: 'suspended' }]]);
    expect(await lockBillingAccount(db, ACCOUNT_ID)).toEqual({
      status: BillingAccountStatus.SUSPENDED,
    });
    expect(argsOf(calls, 'for')).toEqual([['update']]);
  });

  it.each([
    ['is missing', []],
    ['holds an unknown status', [{ status: 'paused' }]],
  ])('fails closed when the account %s', async (_label, rows) => {
    const { db } = createFakeDatabase([rows]);
    await expect(lockBillingAccount(db, ACCOUNT_ID)).rejects.toThrow(PlanConfigurationError);
  });
});

describe('getCurrentSubscription', () => {
  it('returns the plan code and the stored limits', async () => {
    const limits = { 'workspaces.max': 2, 'members.max': null };
    const { db } = createFakeDatabase([[{ planCode: 'growth', limits }]]);
    expect(await getCurrentSubscription(db, ACCOUNT_ID)).toEqual({
      planCode: PlanCode.GROWTH,
      limits,
    });
  });

  it.each([
    ['no row', [], 'no subscription'],
    ['an unknown plan code', [{ planCode: 'platinum', limits: {} }], 'unknown plan code'],
    ['a negative limit', [{ planCode: 'basic', limits: { 'workspaces.max': -1 } }], 'malformed'],
    ['an unknown limit key', [{ planCode: 'basic', limits: { 'seats.max': 1 } }], 'malformed'],
    ['limits that are not an object', [{ planCode: 'basic', limits: [] }], 'malformed'],
  ])('fails closed on %s', async (_label, rows, message) => {
    const { db } = createFakeDatabase([rows]);
    await expect(getCurrentSubscription(db, ACCOUNT_ID)).rejects.toThrow(message);
  });
});

describe('getLimit', () => {
  it('returns a number, and null for a limit the plan does not count', () => {
    expect(getLimit({ 'workspaces.max': 1, 'members.max': null }, 'workspaces.max')).toBe(1);
    expect(getLimit({ 'workspaces.max': 1, 'members.max': null }, 'members.max')).toBeNull();
  });

  it('fails closed for a limit the snapshot does not hold, rather than treating it as unlimited', () => {
    expect(() => getLimit({}, 'workspaces.max')).toThrow('workspaces.max');
  });
});

describe('getWorkspaceLimit', () => {
  const subscription = (limit: number | null) => [
    { planCode: 'basic', limits: { 'workspaces.max': limit } },
  ];

  it("returns the snapshot's workspace limit for an active account", async () => {
    const { db } = createFakeDatabase([subscription(2)]);
    expect(await getWorkspaceLimit(db, ACCOUNT_ID, BillingAccountStatus.ACTIVE)).toBe(2);
  });

  it('returns null when the plan does not count workspaces', async () => {
    const { db } = createFakeDatabase([subscription(null)]);
    expect(await getWorkspaceLimit(db, ACCOUNT_ID, BillingAccountStatus.ACTIVE)).toBeNull();
  });

  it('returns 0 for a suspended account whatever its plan allows', async () => {
    const { db } = createFakeDatabase([subscription(5)]);
    expect(await getWorkspaceLimit(db, ACCOUNT_ID, BillingAccountStatus.SUSPENDED)).toBe(0);
  });

  it('returns 0 for a suspended account whose snapshot has no workspaces.max key, without reading the plan', async () => {
    const { db, calls } = createFakeDatabase([[{ planCode: 'basic', limits: {} }]]);
    expect(await getWorkspaceLimit(db, ACCOUNT_ID, BillingAccountStatus.SUSPENDED)).toBe(0);
    expect(calls).toEqual([]);
  });

  it('still fails closed for an active account whose snapshot has no workspaces.max key', async () => {
    const { db } = createFakeDatabase([[{ planCode: 'basic', limits: {} }]]);
    const attempt = getWorkspaceLimit(db, ACCOUNT_ID, BillingAccountStatus.ACTIVE);
    await expect(attempt).rejects.toBeInstanceOf(PlanConfigurationError);
    await expect(attempt).rejects.toThrow('workspaces.max');
  });
});
