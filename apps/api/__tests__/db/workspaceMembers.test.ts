import { PERMISSIONS, AuditAction, WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import { auditEvents, workspaceMembers, workspaces, type Database } from '@repo/database';
import { and, eq, inArray, isNull } from 'drizzle-orm';

import { changeMemberRole } from '../../src/modules/workspaceMembers/changeMemberRole';
import { readMemberRoster } from '../../src/modules/workspaceMembers/readMemberRoster';
import { removeMember } from '../../src/modules/workspaceMembers/removeMember';
import type { MemberAdminErrorKind } from '../../src/modules/workspaceMembers/errors';
import {
  addSyntheticMember,
  createSyntheticWorkspace,
  readStoredMember,
  readVersion,
  rosterRequest,
  type SyntheticMember,
} from '../utils/memberFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('workspace member administration (real Postgres, synthetic data)', () => {
  let test: TestDatabase;
  let db: Database;
  let workspaceId: string;
  let keyCounter = 0;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    workspaceId = await createSyntheticWorkspace(db);
  });

  /** A fresh idempotency key for one request. */
  const nextKey = () => `key-${(keyCounter += 1)}`;

  /** Changes a role as `actor`, reading the current version first unless one is given. */
  async function change(
    actor: SyntheticMember,
    target: SyntheticMember,
    role: WorkspaceRole,
    options: { key?: string; version?: string; inWorkspace?: string } = {}
  ) {
    const scope = options.inWorkspace ?? workspaceId;
    return changeMemberRole(db, {
      workspaceId: scope,
      actorMemberId: actor.memberId,
      actorUserId: actor.userId,
      idempotencyKey: options.key ?? nextKey(),
      targetMemberId: target.memberId,
      input: {
        role,
        expectedVersion:
          options.version ?? (await readVersion(db, workspaceId, actor, target.memberId)),
      },
    });
  }

  /** Removes (or lets leave) as `actor`, reading the current version first unless one is given. */
  async function remove(
    actor: SyntheticMember,
    target: SyntheticMember,
    options: { key?: string; version?: string } = {}
  ) {
    return removeMember(db, {
      workspaceId,
      actorMemberId: actor.memberId,
      actorUserId: actor.userId,
      idempotencyKey: options.key ?? nextKey(),
      targetMemberId: target.memberId,
      input: {
        expectedVersion:
          options.version ?? (await readVersion(db, workspaceId, actor, target.memberId)),
      },
    });
  }

  /** Expects a promise to be refused with the given administration error kind. */
  async function expectRefused(promise: Promise<unknown>, kind: MemberAdminErrorKind) {
    await expect(promise).rejects.toMatchObject({ name: 'MemberAdminError', kind });
  }

  /** The audit rows of member administration in the workspace, oldest first. */
  async function memberAuditRows() {
    return db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          inArray(auditEvents.action, [
            AuditAction.MEMBER_ROLE_CHANGED,
            AuditAction.MEMBER_REMOVED,
            AuditAction.MEMBER_LEFT,
          ])
        )
      )
      .orderBy(auditEvents.occurredAt);
  }

  describe('role changes follow the documented matrix (RP-T 3 and 4)', () => {
    it('lets an admin assign moderator and agent to a lower member', async () => {
      const admin = await addSyntheticMember(db, workspaceId, WorkspaceRole.ADMIN);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);

      const toModerator = await change(admin, agent, WorkspaceRole.MODERATOR);
      expect(toModerator).toMatchObject({
        member: { id: agent.memberId, role: WorkspaceRole.MODERATOR },
        previousRole: WorkspaceRole.AGENT,
        replayed: false,
      });
      await change(admin, agent, WorkspaceRole.AGENT);
      expect((await readStoredMember(db, agent.memberId))?.role).toBe(WorkspaceRole.AGENT);
    });

    it('stops an admin assigning admin or owner, and changing another admin or an owner', async () => {
      const admin = await addSyntheticMember(db, workspaceId, WorkspaceRole.ADMIN);
      const otherAdmin = await addSyntheticMember(db, workspaceId, WorkspaceRole.ADMIN);
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);

      await expectRefused(change(admin, agent, WorkspaceRole.ADMIN), 'forbidden');
      await expectRefused(change(admin, agent, WorkspaceRole.OWNER), 'forbidden');
      await expectRefused(change(admin, otherAdmin, WorkspaceRole.AGENT), 'forbidden');
      await expectRefused(change(admin, owner, WorkspaceRole.AGENT), 'forbidden');
      await expectRefused(change(admin, admin, WorkspaceRole.AGENT), 'forbidden');
      expect(await memberAuditRows()).toHaveLength(0);
    });

    it('stops moderators and agents changing anyone', async () => {
      const moderator = await addSyntheticMember(db, workspaceId, WorkspaceRole.MODERATOR);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);

      await expectRefused(change(moderator, agent, WorkspaceRole.MODERATOR), 'forbidden');
      await expectRefused(change(agent, moderator, WorkspaceRole.AGENT), 'forbidden');
      await expectRefused(change(agent, agent, WorkspaceRole.MODERATOR), 'forbidden');
    });

    it('lets an owner make another owner and demote an admin', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const admin = await addSyntheticMember(db, workspaceId, WorkspaceRole.ADMIN);

      await change(owner, admin, WorkspaceRole.OWNER);
      expect((await readStoredMember(db, admin.memberId))?.role).toBe(WorkspaceRole.OWNER);
      await change(owner, admin, WorkspaceRole.ADMIN);
      expect((await readStoredMember(db, admin.memberId))?.role).toBe(WorkspaceRole.ADMIN);
    });

    it('refuses to demote the last active owner but allows it once a second owner exists', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const admin = await addSyntheticMember(db, workspaceId, WorkspaceRole.ADMIN);

      await expectRefused(change(owner, owner, WorkspaceRole.ADMIN), 'last_owner_protected');
      expect((await readStoredMember(db, owner.memberId))?.role).toBe(WorkspaceRole.OWNER);

      await change(owner, admin, WorkspaceRole.OWNER);
      await change(owner, owner, WorkspaceRole.ADMIN);
      expect((await readStoredMember(db, owner.memberId))?.role).toBe(WorkspaceRole.ADMIN);
    });

    it('does not count a removed owner as an active owner', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const secondOwner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      await remove(owner, secondOwner);

      await expectRefused(change(owner, owner, WorkspaceRole.ADMIN), 'last_owner_protected');
    });

    it('refuses a change to the role the member already has', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      await expectRefused(change(owner, agent, WorkspaceRole.AGENT), 'role_unchanged');
    });
  });

  describe('removal and leaving', () => {
    it('lets an admin remove a lower member but not an admin or an owner', async () => {
      const admin = await addSyntheticMember(db, workspaceId, WorkspaceRole.ADMIN);
      const otherAdmin = await addSyntheticMember(db, workspaceId, WorkspaceRole.ADMIN);
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const moderator = await addSyntheticMember(db, workspaceId, WorkspaceRole.MODERATOR);

      await expectRefused(remove(admin, otherAdmin), 'forbidden');
      await expectRefused(remove(admin, owner), 'forbidden');
      expect(await remove(admin, moderator)).toMatchObject({
        memberId: moderator.memberId,
        outcome: 'removed',
        replayed: false,
      });
      expect((await readStoredMember(db, moderator.memberId))?.removedAt).not.toBeNull();
    });

    it('lets an owner remove an admin and another owner, never the last owner', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const secondOwner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const admin = await addSyntheticMember(db, workspaceId, WorkspaceRole.ADMIN);

      await remove(owner, admin);
      await remove(owner, secondOwner);
      await expectRefused(remove(owner, owner), 'last_owner_protected');
      expect((await readStoredMember(db, owner.memberId))?.removedAt).toBeNull();
    });

    it('lets any member leave, recorded as a leave, and keeps the row for history', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);

      expect(await remove(agent, agent)).toMatchObject({ outcome: 'left' });
      const [audit] = await memberAuditRows();
      expect(audit).toMatchObject({
        action: AuditAction.MEMBER_LEFT,
        actorMemberId: agent.memberId,
        targetId: agent.memberId,
      });
      expect(await readStoredMember(db, agent.memberId)).toBeDefined();
      await expectRefused(
        change(owner, agent, WorkspaceRole.MODERATOR, { version: '1' }),
        'member_not_found'
      );
    });

    it('stops a moderator or agent removing someone else', async () => {
      const moderator = await addSyntheticMember(db, workspaceId, WorkspaceRole.MODERATOR);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);

      await expectRefused(remove(moderator, agent), 'forbidden');
      await expectRefused(remove(agent, moderator), 'forbidden');
    });

    it('makes a removed member invisible to the active-membership rule and lets a later re-add work', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      await remove(owner, agent);

      const active = await db
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(
          and(eq(workspaceMembers.workspaceId, workspaceId), isNull(workspaceMembers.removedAt))
        );
      expect(active.map((row) => row.id)).toEqual([owner.memberId]);
      await expectRefused(remove(owner, agent, { version: '1' }), 'member_not_found');
    });
  });

  describe('compare-and-swap on the member version', () => {
    it('refuses a stale version without changing anything', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const stale = await readVersion(db, workspaceId, owner, agent.memberId);

      await change(owner, agent, WorkspaceRole.MODERATOR);
      await expectRefused(
        change(owner, agent, WorkspaceRole.ADMIN, { version: stale }),
        'version_conflict'
      );
      await expectRefused(remove(owner, agent, { version: stale }), 'version_conflict');
      expect((await readStoredMember(db, agent.memberId))?.role).toBe(WorkspaceRole.MODERATOR);
      expect(await memberAuditRows()).toHaveLength(1);
    });

    it('lets exactly one of two concurrent changes from the same version win', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const otherOwner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const version = await readVersion(db, workspaceId, owner, agent.memberId);

      const results = await Promise.allSettled([
        change(owner, agent, WorkspaceRole.MODERATOR, { version }),
        change(otherOwner, agent, WorkspaceRole.ADMIN, { version }),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((result) => result.status === 'rejected');
      expect(rejected).toMatchObject({ reason: { kind: 'version_conflict' } });
      expect(await memberAuditRows()).toHaveLength(1);
    });

    it('moves the version on every change so a replayed old version cannot swap back', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const first = await readVersion(db, workspaceId, owner, agent.memberId);
      await change(owner, agent, WorkspaceRole.MODERATOR);
      await change(owner, agent, WorkspaceRole.AGENT);
      expect(await readVersion(db, workspaceId, owner, agent.memberId)).not.toBe(first);
    });
  });

  describe('concurrency never leaves a workspace without an owner', () => {
    it('lets only one of two owners demote the other at the same moment', async () => {
      const first = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const second = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const firstSeesSecond = await readVersion(db, workspaceId, first, second.memberId);
      const secondSeesFirst = await readVersion(db, workspaceId, second, first.memberId);

      const results = await Promise.allSettled([
        change(first, second, WorkspaceRole.AGENT, { version: firstSeesSecond }),
        change(second, first, WorkspaceRole.AGENT, { version: secondSeesFirst }),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const owners = await db
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.role, WorkspaceRole.OWNER),
            isNull(workspaceMembers.removedAt)
          )
        );
      expect(owners).toHaveLength(1);
    });

    it('lets only one of two owners leave at the same moment', async () => {
      const first = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const second = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);

      const results = await Promise.allSettled([remove(first, first), remove(second, second)]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { kind: expect.stringMatching(/last_owner_protected|not_a_member/) },
      });
    });

    it('lets only one of an owner removing the other and the other leaving succeed', async () => {
      const first = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const second = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const firstSeesSecond = await readVersion(db, workspaceId, first, second.memberId);
      const secondSeesSelf = await readVersion(db, workspaceId, second, second.memberId);

      const results = await Promise.allSettled([
        remove(first, second, { version: firstSeesSecond }),
        remove(second, second, { version: secondSeesSelf }),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const owners = await db
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.role, WorkspaceRole.OWNER),
            isNull(workspaceMembers.removedAt)
          )
        );
      expect(owners).toHaveLength(1);
    });
  });

  describe('idempotent retries', () => {
    it('returns the first role-change outcome for a repeated key and writes one audit row', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const version = await readVersion(db, workspaceId, owner, agent.memberId);

      const first = await change(owner, agent, WorkspaceRole.MODERATOR, { key: 'same', version });
      const replay = await change(owner, agent, WorkspaceRole.MODERATOR, { key: 'same', version });

      expect(first.replayed).toBe(false);
      expect(replay).toEqual({ ...first, replayed: true });
      expect(await memberAuditRows()).toHaveLength(1);
    });

    it('returns the first removal outcome for a repeated key', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const version = await readVersion(db, workspaceId, owner, agent.memberId);
      // After the removal the target is gone, but the actor's retry is still answered from the record.
      const first = await remove(owner, agent, { key: 'same-remove', version });
      const replay = await remove(owner, agent, { key: 'same-remove', version });

      expect(first.replayed).toBe(false);
      expect(replay).toEqual({ ...first, replayed: true });
      expect(await memberAuditRows()).toHaveLength(1);
    });

    it('refuses the same key for a different request', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const version = await readVersion(db, workspaceId, owner, agent.memberId);
      await change(owner, agent, WorkspaceRole.MODERATOR, { key: 'reused', version });

      await expectRefused(
        change(owner, agent, WorkspaceRole.ADMIN, { key: 'reused', version }),
        'idempotency_conflict'
      );
      await expectRefused(remove(owner, agent, { key: 'reused', version }), 'idempotency_conflict');
      expect((await readStoredMember(db, agent.memberId))?.role).toBe(WorkspaceRole.MODERATOR);
    });

    it('scopes a key to the acting member', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const otherOwner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const other = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);

      await change(owner, agent, WorkspaceRole.MODERATOR, { key: 'shared-key' });
      const result = await change(otherOwner, other, WorkspaceRole.MODERATOR, {
        key: 'shared-key',
      });
      expect(result.replayed).toBe(false);
    });

    it('creates exactly one change when the same key arrives many times at once', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const version = await readVersion(db, workspaceId, owner, agent.memberId);

      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          change(owner, agent, WorkspaceRole.MODERATOR, { key: 'burst', version })
        )
      );
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(await memberAuditRows()).toHaveLength(1);
    });

    it("holds a replay to the actor's current membership", async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const admin = await addSyntheticMember(db, workspaceId, WorkspaceRole.ADMIN);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const version = await readVersion(db, workspaceId, admin, agent.memberId);
      await change(admin, agent, WorkspaceRole.MODERATOR, { key: 'gone', version });
      await remove(owner, admin);

      await expectRefused(
        change(admin, agent, WorkspaceRole.MODERATOR, { key: 'gone', version }),
        'not_a_member'
      );
    });
  });

  describe('tenancy and live authority', () => {
    it('treats a target from another workspace as not found and changes nothing', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const otherWorkspaceId = await createSyntheticWorkspace(db);
      const stranger = await addSyntheticMember(db, otherWorkspaceId, WorkspaceRole.AGENT);

      await expectRefused(
        change(owner, stranger, WorkspaceRole.MODERATOR, { version: '1' }),
        'member_not_found'
      );
      await expectRefused(remove(owner, stranger, { version: '1' }), 'member_not_found');
      expect((await readStoredMember(db, stranger.memberId))?.role).toBe(WorkspaceRole.AGENT);
    });

    it('does not let an owner of another workspace act here', async () => {
      await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const otherWorkspaceId = await createSyntheticWorkspace(db);
      const outsider = await addSyntheticMember(db, otherWorkspaceId, WorkspaceRole.OWNER);

      await expectRefused(
        change(outsider, agent, WorkspaceRole.MODERATOR, { version: '1' }),
        'not_a_member'
      );
      expect((await readStoredMember(db, agent.memberId))?.role).toBe(WorkspaceRole.AGENT);
    });

    it('uses the role stored now, not any earlier claim: a demoted actor loses authority at once', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const admin = await addSyntheticMember(db, workspaceId, WorkspaceRole.ADMIN);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const version = await readVersion(db, workspaceId, admin, agent.memberId);

      await change(owner, admin, WorkspaceRole.AGENT);
      await expectRefused(
        change({ ...admin, role: WorkspaceRole.ADMIN }, agent, WorkspaceRole.MODERATOR, {
          version,
        }),
        'forbidden'
      );
    });

    it('refuses a removed actor and an actor whose user does not match the member', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const admin = await addSyntheticMember(db, workspaceId, WorkspaceRole.ADMIN);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const version = await readVersion(db, workspaceId, admin, agent.memberId);

      await expectRefused(
        change({ ...owner, userId: admin.userId }, agent, WorkspaceRole.MODERATOR, { version }),
        'not_a_member'
      );
      await remove(owner, admin);
      await expectRefused(
        change(admin, agent, WorkspaceRole.MODERATOR, { version }),
        'not_a_member'
      );
    });

    it('refuses everything in a workspace that is being deleted', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const version = await readVersion(db, workspaceId, owner, agent.memberId);
      await db
        .update(workspaces)
        .set({ status: WorkspaceStatus.DELETING })
        .where(eq(workspaces.id, workspaceId));

      await expectRefused(
        change(owner, agent, WorkspaceRole.MODERATOR, { version }),
        'workspace_unavailable'
      );
      await expectRefused(remove(owner, agent, { version }), 'workspace_unavailable');
    });
  });

  describe('audit trail', () => {
    it('records who did what to whom, with roles and ids only', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER, 'Private Name');
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT, 'Other Name');
      await change(owner, agent, WorkspaceRole.MODERATOR, { key: 'audit-key' });
      await remove(owner, agent);

      const rows = await memberAuditRows();
      expect(rows.map((row) => row.action)).toEqual([
        AuditAction.MEMBER_ROLE_CHANGED,
        AuditAction.MEMBER_REMOVED,
      ]);
      expect(rows[0]).toMatchObject({
        workspaceId,
        actorUserId: owner.userId,
        actorMemberId: owner.memberId,
        targetType: 'workspace_member',
        targetId: agent.memberId,
        metadata: expect.objectContaining({
          idempotencyKey: 'audit-key',
          fromRole: WorkspaceRole.AGENT,
          toRole: WorkspaceRole.MODERATOR,
        }),
      });
      expect(JSON.stringify(rows)).not.toMatch(/Private Name|Other Name|@example\.test/);
    });

    it('writes no audit row for a refused request', async () => {
      const admin = await addSyntheticMember(db, workspaceId, WorkspaceRole.ADMIN);
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      await expectRefused(change(admin, owner, WorkspaceRole.AGENT), 'forbidden');
      await expectRefused(remove(admin, owner), 'forbidden');
      expect(await memberAuditRows()).toHaveLength(0);
    });
  });

  describe('roster', () => {
    it('lists active members of this workspace only, with what the viewer may do', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const secondOwner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const admin = await addSyntheticMember(db, workspaceId, WorkspaceRole.ADMIN);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const gone = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      await remove(owner, gone);
      const otherWorkspaceId = await createSyntheticWorkspace(db);
      await addSyntheticMember(db, otherWorkspaceId, WorkspaceRole.AGENT);

      const ownerView = await readMemberRoster(db, rosterRequest(workspaceId, owner));
      expect(ownerView.currentMemberId).toBe(owner.memberId);
      expect(ownerView.members.map((member) => member.id).sort()).toEqual(
        [owner, secondOwner, admin, agent].map((member) => member.memberId).sort()
      );
      const forOwner = (member: SyntheticMember) =>
        ownerView.members.find((entry) => entry.id === member.memberId)!;
      expect(forOwner(admin).assignableRoles.sort()).toEqual(
        [WorkspaceRole.AGENT, WorkspaceRole.MODERATOR, WorkspaceRole.OWNER].sort()
      );
      expect(forOwner(admin).canRemove).toBe(true);
      expect(forOwner(owner)).toMatchObject({ isCurrent: true, canRemove: true });

      const adminView = await readMemberRoster(db, rosterRequest(workspaceId, admin));
      const forAdmin = (member: SyntheticMember) =>
        adminView.members.find((entry) => entry.id === member.memberId)!;
      expect(forAdmin(agent).assignableRoles.sort()).toEqual([WorkspaceRole.MODERATOR]);
      expect(forAdmin(agent).canRemove).toBe(true);
      expect(forAdmin(owner)).toMatchObject({ assignableRoles: [], canRemove: false });
      expect(forAdmin(admin)).toMatchObject({ assignableRoles: [], isCurrent: true });

      const agentView = await readMemberRoster(db, rosterRequest(workspaceId, agent));
      for (const entry of agentView.members) {
        expect(entry.assignableRoles).toEqual([]);
        expect(entry.canRemove).toBe(entry.isCurrent);
      }
    });

    it('offers nothing for the last owner', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const view = await readMemberRoster(db, rosterRequest(workspaceId, owner));
      expect(view.members.find((member) => member.id === owner.memberId)).toMatchObject({
        assignableRoles: [],
        canRemove: false,
      });
    });

    it('lets a claim narrow, never widen: without members.manage an owner can only leave', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const other = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      const view = await readMemberRoster(
        db,
        rosterRequest(workspaceId, owner, { permissions: ['members.view'] })
      );
      const byId = (id: string) => view.members.find((member) => member.id === id)!;
      expect(byId(owner.memberId)).toMatchObject({ assignableRoles: [], canRemove: true });
      expect(byId(other.memberId)).toMatchObject({ assignableRoles: [], canRemove: false });
      expect(byId(agent.memberId)).toMatchObject({ assignableRoles: [], canRemove: false });

      const agentClaimingManage = await readMemberRoster(
        db,
        rosterRequest(workspaceId, agent, { permissions: PERMISSIONS })
      );
      for (const member of agentClaimingManage.members) {
        expect(member.assignableRoles).toEqual([]);
        expect(member.canRemove).toBe(member.isCurrent);
      }
    });

    it('refuses a viewer who is not an active member', async () => {
      const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
      const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
      await remove(owner, agent);
      await expectRefused(readMemberRoster(db, rosterRequest(workspaceId, agent)), 'not_a_member');
    });

    describe('rebinding and fresh verification', () => {
      it('gives nothing to a member id presented with another user’s identity', async () => {
        const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
        const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
        await expectRefused(
          readMemberRoster(db, rosterRequest(workspaceId, owner, { actorUserId: agent.userId })),
          'not_a_member'
        );
        await expectRefused(
          readMemberRoster(
            db,
            rosterRequest(workspaceId, agent, { actorMemberId: owner.memberId })
          ),
          'not_a_member'
        );
      });

      it('gives nothing when the member belongs to another workspace', async () => {
        await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
        const otherWorkspaceId = await createSyntheticWorkspace(db);
        const outsider = await addSyntheticMember(db, otherWorkspaceId, WorkspaceRole.OWNER);
        await expectRefused(
          readMemberRoster(db, rosterRequest(workspaceId, outsider)),
          'not_a_member'
        );
      });

      it('gives nothing to a removed member, or in a workspace that is being deleted', async () => {
        const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
        const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
        await remove(owner, agent);
        await expectRefused(
          readMemberRoster(db, rosterRequest(workspaceId, agent)),
          'not_a_member'
        );

        await db
          .update(workspaces)
          .set({ status: WorkspaceStatus.DELETING })
          .where(eq(workspaces.id, workspaceId));
        await expectRefused(
          readMemberRoster(db, rosterRequest(workspaceId, owner)),
          'not_a_member'
        );
      });

      it('gives nothing for malformed identifiers', async () => {
        const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
        for (const overrides of [
          { workspaceId: 'nope' },
          { actorMemberId: 'nope' },
          { actorUserId: 'nope' },
        ]) {
          await expectRefused(
            readMemberRoster(db, rosterRequest(workspaceId, owner, overrides)),
            'forbidden'
          );
        }
      });

      it('lets the request narrow the claimed permissions but never widen what the stored role grants', async () => {
        const agent = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
        await expect(
          readMemberRoster(db, rosterRequest(workspaceId, agent, { permissions: ['members.view'] }))
        ).resolves.toMatchObject({ currentMemberId: agent.memberId });
        await expectRefused(
          readMemberRoster(db, rosterRequest(workspaceId, agent, { permissions: ['inbox.read'] })),
          'forbidden'
        );
        await expectRefused(
          readMemberRoster(db, rosterRequest(workspaceId, agent, { permissions: [] })),
          'forbidden'
        );
      });

      it('reads on a repeatable-read, read-only snapshot', async () => {
        const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
        const transaction = jest.spyOn(db, 'transaction');
        await readMemberRoster(db, rosterRequest(workspaceId, owner));
        expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
          isolationLevel: 'repeatable read',
          accessMode: 'read only',
        });
        transaction.mockRestore();
      });

      it('reports the verified workspace and the gate, and offers no change while writes are off', async () => {
        const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
        await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
        const off = await readMemberRoster(
          db,
          rosterRequest(workspaceId, owner, { writesEnabled: false })
        );
        expect(off).toMatchObject({
          workspaceId,
          currentMemberId: owner.memberId,
          writesEnabled: false,
        });
        expect(off.members).toHaveLength(2);
        for (const member of off.members) {
          expect(member.assignableRoles).toEqual([]);
          expect(member.canRemove).toBe(false);
        }
        const on = await readMemberRoster(db, rosterRequest(workspaceId, owner));
        expect(on.writesEnabled).toBe(true);
        expect(on.members.some((member) => member.assignableRoles.length > 0)).toBe(true);
      });
    });
  });
});
