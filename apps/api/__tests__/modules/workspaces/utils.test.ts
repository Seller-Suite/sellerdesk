import { AuditAction, WorkspaceRole } from '@repo/contracts';

import type { SessionUser } from '../../../src/middleware/types';
import { createWorkspacesDependencies } from '../../../src/modules/workspaces/utils';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';
import { BUSINESS_DETAILS } from '../../utils/businessDetails';

const getSessionUser = async () => TEST_USER;
const workspaceRow = { id: WORKSPACE_ID, name: 'Acme', timezone: 'Asia/Kolkata' };
const lockRow = [{ id: TEST_USER.id }];

/** Builds the dependencies over a fake database that answers with the queued results. */
function setup(results: unknown[], workspaceLimit: number | null = 3) {
  const { db, calls } = createFakeDatabase(results);
  return { calls, dependencies: createWorkspacesDependencies(db, getSessionUser, workspaceLimit) };
}

describe('findMembership', () => {
  it('returns the member id and role of an active membership', async () => {
    const { dependencies } = setup([[{ memberId: MEMBER_ID, role: 'moderator' }]]);
    expect(await dependencies.findMembership(WORKSPACE_ID, TEST_USER.id)).toEqual({
      memberId: MEMBER_ID,
      role: WorkspaceRole.MODERATOR,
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
  it("adds the role's permissions to each workspace", async () => {
    const { dependencies } = setup([[{ ...workspaceRow, role: 'agent' }]]);
    const [workspace] = await dependencies.listWorkspaces(TEST_USER.id);

    expect(workspace).toMatchObject({ id: WORKSPACE_ID, role: 'agent' });
    expect(workspace?.permissions).toContain('inbox.reply');
    expect(workspace?.permissions).not.toContain('channels.manage');
  });
});

describe('createWorkspace', () => {
  it('creates the workspace, owner membership and audit row, and returns the owner view', async () => {
    const { dependencies, calls } = setup([
      lockRow,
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
    expect(argsOf(calls, 'for')).toEqual([['no key update']]);
  });

  it('omits the timezone so the database default applies, and names a blank-named owner', async () => {
    const blankName: SessionUser = { ...TEST_USER, name: '   ' };
    const { dependencies, calls } = setup([
      lockRow,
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
      lockRow,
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
      lockRow,
      [],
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
    const { dependencies, calls } = setup([lockRow, [workspaceRow]], 1);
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
    const { dependencies, calls } = setup([lockRow, [{ count: 3 }]], 3);
    const result = await dependencies.createWorkspace({
      user: TEST_USER,
      name: 'Acme',
      ...BUSINESS_DETAILS,
    });

    expect(result).toEqual({ status: 'limit_reached' });
    expect(argsOf(calls, 'values')).toEqual([]);
  });

  it('does not count owned workspaces when the plan does not limit them', async () => {
    const { dependencies } = setup([lockRow, [workspaceRow], [{ id: MEMBER_ID }], undefined], null);
    const result = await dependencies.createWorkspace({
      user: TEST_USER,
      name: 'Acme',
      ...BUSINESS_DETAILS,
    });
    expect(result.status).toBe('created');
  });

  it('treats a missing count row as zero', async () => {
    const { dependencies } = setup([lockRow, [], [workspaceRow], [{ id: MEMBER_ID }], undefined]);
    const result = await dependencies.createWorkspace({
      user: TEST_USER,
      name: 'Acme',
      ...BUSINESS_DETAILS,
    });
    expect(result.status).toBe('created');
  });

  it.each([
    ['workspace', [lockRow, [{ count: 0 }], []]],
    ['member', [lockRow, [{ count: 0 }], [workspaceRow], []]],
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
