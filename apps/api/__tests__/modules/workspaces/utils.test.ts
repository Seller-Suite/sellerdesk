import { AuditAction, PLAN_CATALOGUE, WorkspaceRole } from '@repo/contracts';

import type { SessionUser } from '../../../src/middleware/types';
import { WorkspaceListActorGoneError } from '../../../src/modules/workspaces/list/listWorkspaces';
import { createWorkspacesDependencies } from '../../../src/modules/workspaces/utils';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';
import { BUSINESS_DETAILS } from '../../utils/businessDetails';

const getSessionUser = async () => TEST_USER;
const workspaceRow = { id: WORKSPACE_ID, name: 'Acme', timezone: 'Asia/Kolkata' };
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const accountRow = [{ id: ACCOUNT_ID }];
const lockRow = [{ status: 'active' }];

/** The queued answer for the current-subscription read, with the given workspace limit in its snapshot. */
function subscriptionRow(limit: number | null = 3) {
  return [{ planCode: 'basic', limits: { 'workspaces.max': limit } }];
}

/** Builds the dependencies over a fake database that answers with the queued results. */
function setup(results: unknown[]) {
  const { db, calls } = createFakeDatabase(results);
  return { calls, dependencies: createWorkspacesDependencies(db, getSessionUser) };
}

describe('findMembership', () => {
  it('returns the member id and role of an active membership', async () => {
    const { dependencies } = setup([[{ memberId: MEMBER_ID, role: 'moderator', currency: 'USD' }]]);
    expect(await dependencies.findMembership(WORKSPACE_ID, TEST_USER.id)).toEqual({
      memberId: MEMBER_ID,
      role: WorkspaceRole.MODERATOR,
      currency: 'USD',
    });
  });

  it('returns null when there is no active membership', async () => {
    const { dependencies } = setup([[]]);
    expect(await dependencies.findMembership(WORKSPACE_ID, TEST_USER.id)).toBeNull();
  });

  it('fails loudly instead of granting access for an unknown stored role', async () => {
    const { dependencies } = setup([[{ memberId: MEMBER_ID, role: 'superuser' }]]);
    await expect(dependencies.findMembership(WORKSPACE_ID, TEST_USER.id)).rejects.toThrow(
      'unknown role'
    );
  });
});

describe('listWorkspaces', () => {
  const LISTED_USER_ID = '33333333-3333-4333-8333-333333333333';

  it("adds the role's permissions to each workspace, after re-reading the account", async () => {
    const { dependencies } = setup([
      [{ id: LISTED_USER_ID }],
      [{ ...workspaceRow, role: 'agent' }],
    ]);
    const [workspace] = await dependencies.listWorkspaces(LISTED_USER_ID);

    expect(workspace).toMatchObject({ id: WORKSPACE_ID, role: 'agent' });
    expect(workspace?.permissions).toContain('inbox.reply');
    expect(workspace?.permissions).not.toContain('channels.manage');
  });

  it('refuses, instead of listing nothing, when the account is no longer there', async () => {
    const { dependencies, calls } = setup([[]]);

    await expect(dependencies.listWorkspaces(LISTED_USER_ID)).rejects.toBeInstanceOf(
      WorkspaceListActorGoneError
    );
    // Only the account was read; no membership is touched once it is gone.
    expect(argsOf(calls, 'from')).toHaveLength(1);
  });
});

describe('createWorkspace', () => {
  it('creates the workspace, owner membership and audit row, and returns the owner view', async () => {
    const { dependencies, calls } = setup([
      accountRow,
      lockRow,
      subscriptionRow(),
      [{ count: 0 }],
      [workspaceRow],
      [{ id: MEMBER_ID }],
      undefined,
    ]);
    const result = await dependencies.createWorkspace({
      user: TEST_USER,
      name: 'Acme',
      ...BUSINESS_DETAILS,
      timezone: 'Asia/Kolkata',
    });

    expect(result).toMatchObject({
      status: 'created',
      workspace: { id: WORKSPACE_ID, role: 'owner' },
    });
    const inserted = argsOf(calls, 'values').map(([values]) => values);
    expect(inserted[0]).toMatchObject({
      billingAccountId: ACCOUNT_ID,
      name: 'Acme',
      timezone: 'Asia/Kolkata',
      businessCategory: 'Other',
      country: 'IN',
      currency: 'INR',
    });
    expect(inserted[1]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      userId: TEST_USER.id,
      role: WorkspaceRole.OWNER,
      displayName: 'Asha Rao',
    });
    expect(inserted[2]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      actorUserId: TEST_USER.id,
      actorMemberId: MEMBER_ID,
      action: AuditAction.WORKSPACE_CREATED,
      targetId: WORKSPACE_ID,
    });
    expect(argsOf(calls, 'for')).toEqual([['update']]);
  });

  it('creates the free billing account first when the caller has none yet', async () => {
    const { dependencies, calls } = setup([
      [],
      accountRow,
      undefined,
      lockRow,
      subscriptionRow(),
      [{ count: 0 }],
      [workspaceRow],
      [{ id: MEMBER_ID }],
      undefined,
    ]);
    const result = await dependencies.createWorkspace({
      user: TEST_USER,
      name: 'Acme',
      ...BUSINESS_DETAILS,
    });

    expect(result.status).toBe('created');
    const inserted = argsOf(calls, 'values').map(([values]) => values);
    expect(inserted[0]).toEqual({ ownerUserId: TEST_USER.id, currency: 'INR' });
    expect(inserted[1]).toMatchObject({
      billingAccountId: ACCOUNT_ID,
      planCode: 'basic',
      source: 'system',
      limits: PLAN_CATALOGUE.basic.limits,
      priceMinor: 0,
      currency: 'INR',
    });
    expect(inserted[2]).toMatchObject({ billingAccountId: ACCOUNT_ID });
  });

  it.each([
    ['IN', 'INR', 'INR'],
    ['IN', 'USD', 'INR'],
    ['GB', 'INR', 'INR'],
    ['US', 'USD', 'USD'],
    ['GB', 'GBP', 'USD'],
  ])(
    'bills the new account in the currency the server derives from country %s and currency %s',
    async (country, currency, expected) => {
      const { dependencies, calls } = setup([
        [],
        accountRow,
        undefined,
        lockRow,
        subscriptionRow(),
        [{ count: 0 }],
        [workspaceRow],
        [{ id: MEMBER_ID }],
        undefined,
      ]);
      await dependencies.createWorkspace({
        user: TEST_USER,
        name: 'Acme',
        ...BUSINESS_DETAILS,
        country,
        currency,
      });

      const inserted = argsOf(calls, 'values').map(([values]) => values);
      expect(inserted[0]).toEqual({ ownerUserId: TEST_USER.id, currency: expected });
      expect(inserted[1]).toMatchObject({ currency: expected });
    }
  );

  it('omits the timezone so the database default applies, and names a blank-named owner', async () => {
    const blankName: SessionUser = { ...TEST_USER, name: '   ' };
    const { dependencies, calls } = setup([
      accountRow,
      lockRow,
      subscriptionRow(),
      [{ count: 0 }],
      [workspaceRow],
      [{ id: MEMBER_ID }],
      undefined,
    ]);
    await dependencies.createWorkspace({ user: blankName, name: 'Acme', ...BUSINESS_DETAILS });

    const inserted = argsOf(calls, 'values').map(([values]) => values);
    expect(inserted[0]).toMatchObject({
      name: 'Acme',
      businessCategory: 'Other',
      country: 'IN',
      currency: 'INR',
    });
    expect(inserted[1]).toMatchObject({ displayName: 'Owner' });
  });

  it('still creates the workspace when the audit write fails', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dependencies } = setup([
      accountRow,
      lockRow,
      subscriptionRow(),
      [{ count: 0 }],
      [workspaceRow],
      [{ id: MEMBER_ID }],
      new Error('permission denied for table audit_events'),
    ]);
    const result = await dependencies.createWorkspace({
      user: TEST_USER,
      name: 'Acme',
      ...BUSINESS_DETAILS,
    });

    expect(result).toMatchObject({ status: 'created', replayed: false });
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('permission denied');
    consoleError.mockRestore();
  });

  it('records the idempotency key with the new workspace', async () => {
    const { dependencies, calls } = setup([
      accountRow,
      lockRow,
      [],
      subscriptionRow(),
      [{ count: 0 }],
      [workspaceRow],
      [{ id: MEMBER_ID }],
      undefined,
      undefined,
    ]);
    const result = await dependencies.createWorkspace({
      user: TEST_USER,
      name: 'Acme',
      ...BUSINESS_DETAILS,
      idempotencyKey: 'req-123',
    });

    expect(result).toMatchObject({ status: 'created', replayed: false });
    const inserted = argsOf(calls, 'values').map(([values]) => values);
    expect(inserted[2]).toEqual({
      userId: TEST_USER.id,
      idempotencyKey: 'req-123',
      workspaceId: WORKSPACE_ID,
    });
  });

  it('returns the first workspace for a repeated key without checking the limit or inserting', async () => {
    const { dependencies, calls } = setup([accountRow, lockRow, [workspaceRow]]);
    const result = await dependencies.createWorkspace({
      user: TEST_USER,
      name: 'Acme',
      ...BUSINESS_DETAILS,
      idempotencyKey: 'req-123',
    });

    expect(result).toMatchObject({
      status: 'created',
      replayed: true,
      workspace: { id: WORKSPACE_ID, role: 'owner' },
    });
    expect(argsOf(calls, 'values')).toEqual([]);
  });

  it('stops at the plan limit without inserting anything', async () => {
    const { dependencies, calls } = setup([
      accountRow,
      lockRow,
      subscriptionRow(3),
      [{ count: 3 }],
    ]);
    const result = await dependencies.createWorkspace({
      user: TEST_USER,
      name: 'Acme',
      ...BUSINESS_DETAILS,
    });

    expect(result).toEqual({
      status: 'limit_reached',
      limitKey: 'workspaces.max',
      limit: 3,
      current: 3,
    });
    expect(argsOf(calls, 'values')).toEqual([]);
  });

  it('refuses every create for a suspended billing account, with a limit of 0, even without a workspaces.max key', async () => {
    // No subscription row is queued: a suspended account must be refused before its plan is read.
    const { dependencies, calls } = setup([accountRow, [{ status: 'suspended' }], [{ count: 0 }]]);
    const result = await dependencies.createWorkspace({
      user: TEST_USER,
      name: 'Acme',
      ...BUSINESS_DETAILS,
    });

    expect(result).toEqual({
      status: 'limit_reached',
      limitKey: 'workspaces.max',
      limit: 0,
      current: 0,
    });
    expect(argsOf(calls, 'values')).toEqual([]);
  });

  it('does not count workspaces when the plan does not limit them', async () => {
    const { dependencies } = setup([
      accountRow,
      lockRow,
      subscriptionRow(null),
      [workspaceRow],
      [{ id: MEMBER_ID }],
      undefined,
    ]);
    const result = await dependencies.createWorkspace({
      user: TEST_USER,
      name: 'Acme',
      ...BUSINESS_DETAILS,
    });
    expect(result.status).toBe('created');
  });

  it('treats a missing count row as zero', async () => {
    const { dependencies } = setup([
      accountRow,
      lockRow,
      subscriptionRow(),
      [],
      [workspaceRow],
      [{ id: MEMBER_ID }],
      undefined,
    ]);
    const result = await dependencies.createWorkspace({
      user: TEST_USER,
      name: 'Acme',
      ...BUSINESS_DETAILS,
    });
    expect(result.status).toBe('created');
  });

  it.each([
    ['has no subscription', [], 'no subscription'],
    ['holds an unknown plan code', [{ planCode: 'platinum', limits: {} }], 'unknown plan code'],
    ['has no workspace limit', [{ planCode: 'basic', limits: {} }], 'workspaces.max'],
    ['holds malformed limits', [{ planCode: 'basic', limits: 'x' }], 'malformed'],
  ])('fails closed, creating nothing, when the subscription %s', async (_label, row, message) => {
    const { dependencies, calls } = setup([accountRow, lockRow, row]);
    await expect(
      dependencies.createWorkspace({ user: TEST_USER, name: 'Acme', ...BUSINESS_DETAILS })
    ).rejects.toThrow(message);
    expect(argsOf(calls, 'values')).toEqual([]);
  });

  it.each([
    ['workspace', [accountRow, lockRow, subscriptionRow(), [{ count: 0 }], []]],
    ['member', [accountRow, lockRow, subscriptionRow(), [{ count: 0 }], [workspaceRow], []]],
  ])(
    'fails, so the transaction rolls back, when the %s insert returns no row',
    async (_label, results) => {
      const { dependencies } = setup(results);
      await expect(
        dependencies.createWorkspace({ user: TEST_USER, name: 'Acme', ...BUSINESS_DETAILS })
      ).rejects.toThrow('returned no row');
    }
  );
});

describe('listMembers', () => {
  it('returns ids, names, roles and ISO join dates only, within the list cap', async () => {
    const joinedAt = new Date('2026-12-05T10:00:00.000Z');
    const { dependencies, calls } = setup([
      [{ id: MEMBER_ID, displayName: 'Asha', role: 'owner', joinedAt }],
    ]);

    expect(await dependencies.listMembers(WORKSPACE_ID)).toEqual([
      { id: MEMBER_ID, displayName: 'Asha', role: 'owner', joinedAt: '2026-12-05T10:00:00.000Z' },
    ]);
    expect(argsOf(calls, 'limit')).toEqual([[200]]);
  });
});
