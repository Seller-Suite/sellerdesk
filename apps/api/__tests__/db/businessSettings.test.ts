import {
  AuditAction,
  BUSINESS_SETTINGS_VERSION_PATTERN,
  WorkspaceRole,
  WorkspaceStatus,
  businessSettingsAuditMetadataSchema,
  businessSettingsResponseSchema,
  permissionsForRole,
} from '@repo/contracts';
import { auditEvents, users, workspaceMembers, workspaces } from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { hc } from 'hono/client';

import { createApp } from '../../src/app';
import type { SessionUser } from '../../src/middleware/types';
import { authorizeSettingsActor } from '../../src/modules/businessSettings/authorizeSettingsActor';
import { readBusinessSettings } from '../../src/modules/businessSettings/readBusinessSettings';
import { createBusinessSettingsRoutes } from '../../src/modules/businessSettings/routes';
import { updateBusinessSettings } from '../../src/modules/businessSettings/updateBusinessSettings';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import type { AppType } from '../../src/types';
import { setCurrentPlanLimits } from '../utils/billingFixtures';
import { BUSINESS_DETAILS } from '../utils/businessDetails';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

/** Synthetic values only; nothing here is a real person, business or tax number. */
const SYNTHETIC_TAX_ID = 'SYNTH-TAX-0001';
const SYNTHETIC_EMAIL = 'owner@example.test';

describe('business settings (real Postgres)', () => {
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

  /** Inserts a synthetic user with a plan that allows a few workspaces. */
  async function createUser(): Promise<SessionUser> {
    userCounter += 1;
    const [user] = await testDatabase.db
      .insert(users)
      .values({
        name: 'Asha Rao',
        email: `user${userCounter}@example.test`,
        username: `user_${userCounter}`,
      })
      .returning({ id: users.id });
    await setCurrentPlanLimits(testDatabase.db, user!.id, { 'workspaces.max': 5 });
    return { id: user!.id, name: 'Asha Rao', role: 'user' };
  }

  /** Creates a workspace owned by a new user through the real create path, with synthetic optional details. */
  async function createWorkspace(name = 'Asha Crafts') {
    const user = await createUser();
    const dependencies = createWorkspacesDependencies(testDatabase.db, async () => user);
    const result = await dependencies.createWorkspace({
      user,
      name,
      ...BUSINESS_DETAILS,
      taxId: SYNTHETIC_TAX_ID,
      companyEmail: SYNTHETIC_EMAIL,
    });
    if (result.status !== 'created') throw new Error('Workspace was not created.');
    const [member] = await testDatabase.db
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.workspaceId, result.workspace.id));
    return { user, workspaceId: result.workspace.id, memberId: member!.id, dependencies };
  }

  /** Applies one update as the workspace owner. */
  async function update(
    fixture: Awaited<ReturnType<typeof createWorkspace>>,
    input: Parameters<typeof updateBusinessSettings>[1]['input']
  ) {
    return updateBusinessSettings(testDatabase.db, {
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.user.id,
      actorMemberId: fixture.memberId,
      permissions: permissionsForRole(WorkspaceRole.OWNER),
      input,
    });
  }

  /** Lists the settings-change audit rows of one workspace (creation rows are left out). */
  async function settingsAudit(workspaceId: string) {
    return testDatabase.db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.workspaceId, workspaceId),
          eq(auditEvents.action, AuditAction.WORKSPACE_SETTINGS_UPDATED)
        )
      );
  }

  /** Reads the settings and fails the test if the workspace is missing. */
  async function read(workspaceId: string) {
    const [member] = await testDatabase.db
      .select({ id: workspaceMembers.id, userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, 'owner'))
      );
    const result = await readBusinessSettings(testDatabase.db, {
      workspaceId,
      actorUserId: member!.userId!,
      actorMemberId: member!.id,
      permissions: permissionsForRole(WorkspaceRole.OWNER),
    });
    if (result.status !== 'ok') throw new Error('Workspace settings are missing.');
    return result.settings;
  }

  it('reads the stored profile with a millisecond version and the locked fields', async () => {
    const { workspaceId } = await createWorkspace();
    const settings = await read(workspaceId);
    expect(settings).toMatchObject({
      workspaceId,
      name: 'Asha Crafts',
      category: BUSINESS_DETAILS.category,
      country: 'IN',
      currency: 'INR',
      taxId: SYNTHETIC_TAX_ID,
      companyEmail: SYNTHETIC_EMAIL,
      description: null,
      lockedFields: ['country', 'currency'],
      readiness: { orderCurrencySupported: true, taxIdProvided: true, companyEmailProvided: true },
    });
    expect(settings.version).toMatch(BUSINESS_SETTINGS_VERSION_PATTERN);
    expect(
      await readBusinessSettings(testDatabase.db, {
        workspaceId: '11111111-1111-4111-8111-111111111111',
        actorUserId: '22222222-2222-4222-8222-222222222222',
        actorMemberId: '33333333-3333-4333-8333-333333333333',
        permissions: permissionsForRole(WorkspaceRole.OWNER),
      })
    ).toEqual({ status: 'not_found' });
  });

  it('applies a change, moves the version forward and audits field names only', async () => {
    const fixture = await createWorkspace();
    const before = await read(fixture.workspaceId);
    const result = await update(fixture, {
      expectedVersion: before.version,
      name: 'Asha Studio',
      taxId: null,
      description: 'Handmade bags',
    });

    expect(result.status).toBe('updated');
    if (result.status !== 'updated') return;
    expect(result.changedFields).toEqual(['name', 'description', 'taxId']);
    expect(result.settings).toMatchObject({
      name: 'Asha Studio',
      description: 'Handmade bags',
      taxId: null,
      country: 'IN',
      currency: 'INR',
      readiness: { taxIdProvided: false, companyEmailProvided: true },
    });
    expect(result.settings.version > before.version).toBe(true);
    expect(await read(fixture.workspaceId)).toEqual(result.settings);

    const events = await settingsAudit(fixture.workspaceId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.user.id,
      actorMemberId: fixture.memberId,
      action: AuditAction.WORKSPACE_SETTINGS_UPDATED,
      targetType: 'workspace',
      targetId: fixture.workspaceId,
    });
    const metadata = businessSettingsAuditMetadataSchema.parse(events[0]!.metadata);
    expect(metadata).toEqual({
      changedFields: ['name', 'description', 'taxId'],
      fromVersion: before.version,
      toVersion: result.settings.version,
    });
    const serialized = JSON.stringify(events[0]);
    for (const secret of [SYNTHETIC_TAX_ID, SYNTHETIC_EMAIL, 'Handmade bags', 'Asha Studio']) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('refuses a stale version without writing or auditing', async () => {
    const fixture = await createWorkspace();
    const first = await read(fixture.workspaceId);
    await update(fixture, { expectedVersion: first.version, name: 'First Edit' });
    const auditCount = (await settingsAudit(fixture.workspaceId)).length;

    const stale = await update(fixture, { expectedVersion: first.version, name: 'Second Edit' });
    expect(stale).toEqual({ status: 'conflict' });
    expect((await read(fixture.workspaceId)).name).toBe('First Edit');
    expect(await settingsAudit(fixture.workspaceId)).toHaveLength(auditCount);
  });

  it('lets exactly one of two concurrent updates with the same version win', async () => {
    const fixture = await createWorkspace();
    const { version } = await read(fixture.workspaceId);
    const results = await Promise.all([
      update(fixture, { expectedVersion: version, name: 'Writer A' }),
      update(fixture, { expectedVersion: version, name: 'Writer B' }),
      update(fixture, { expectedVersion: version, name: 'Writer C' }),
    ]);

    expect(results.filter((result) => result.status === 'updated')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'conflict')).toHaveLength(2);
    const winner = results.find((result) => result.status === 'updated');
    expect((await read(fixture.workspaceId)).name).toBe(
      winner?.status === 'updated' ? winner.settings.name : ''
    );
    expect(await settingsAudit(fixture.workspaceId)).toHaveLength(1);
  });

  it('gives every rapid sequential write a new, strictly larger version', async () => {
    const fixture = await createWorkspace();
    let version = (await read(fixture.workspaceId)).version;
    const seen = new Set([version]);
    for (let index = 0; index < 8; index += 1) {
      const result = await update(fixture, { expectedVersion: version, name: `Name ${index}` });
      expect(result.status).toBe('updated');
      if (result.status !== 'updated') return;
      expect(result.settings.version > version).toBe(true);
      expect(seen.has(result.settings.version)).toBe(false);
      seen.add(result.settings.version);
      version = result.settings.version;
    }
  });

  it('treats a change to the stored values as a no-op with no write and no audit', async () => {
    const fixture = await createWorkspace();
    const before = await read(fixture.workspaceId);
    const result = await update(fixture, {
      expectedVersion: before.version,
      name: 'Asha Crafts',
      description: null,
    });
    expect(result).toEqual({ status: 'unchanged', settings: before });
    expect(await settingsAudit(fixture.workspaceId)).toHaveLength(0);
    expect((await read(fixture.workspaceId)).version).toBe(before.version);
  });

  it('never writes country or currency, even if they reach the updater', async () => {
    const fixture = await createWorkspace();
    const before = await read(fixture.workspaceId);
    const smuggled = {
      expectedVersion: before.version,
      name: 'Renamed',
      currency: 'USD',
      country: 'US',
    };
    const result = await update(fixture, smuggled as Parameters<typeof update>[1]);
    expect(result.status).toBe('updated');
    const after = await read(fixture.workspaceId);
    expect(after).toMatchObject({ name: 'Renamed', country: 'IN', currency: 'INR' });
  });

  it('keeps tenants apart: an update touches only the addressed workspace', async () => {
    const first = await createWorkspace('Workspace One');
    const second = await createWorkspace('Workspace Two');
    const secondBefore = await read(second.workspaceId);
    const firstBefore = await read(first.workspaceId);

    await update(first, { expectedVersion: firstBefore.version, name: 'Workspace One Edited' });
    expect(await read(second.workspaceId)).toEqual(secondBefore);

    // Give the second workspace a different version, so the first workspace's version cannot unlock it.
    await testDatabase.db
      .update(workspaces)
      .set({ updatedAt: new Date('2020-01-01T00:00:00.000Z') })
      .where(eq(workspaces.id, second.workspaceId));
    const crossed = await updateBusinessSettings(testDatabase.db, {
      workspaceId: second.workspaceId,
      actorUserId: first.user.id,
      actorMemberId: first.memberId,
      permissions: permissionsForRole(WorkspaceRole.OWNER),
      input: { expectedVersion: firstBefore.version, name: 'Hijacked' },
    });
    // The first workspace's owner is not a member of the second, so the fresh check refuses before any version is compared.
    expect(crossed).toEqual({ status: 'not_found' });
    expect((await read(second.workspaceId)).name).toBe('Workspace Two');
    expect(await settingsAudit(second.workspaceId)).toHaveLength(0);
    const missing = await updateBusinessSettings(testDatabase.db, {
      workspaceId: '11111111-1111-4111-8111-111111111111',
      actorUserId: first.user.id,
      actorMemberId: first.memberId,
      permissions: permissionsForRole(WorkspaceRole.OWNER),
      input: { expectedVersion: firstBefore.version, name: 'Ghost' },
    });
    expect(missing).toEqual({ status: 'not_found' });
  });

  it('rolls the change back when the audit row cannot be written', async () => {
    const fixture = await createWorkspace();
    const before = await read(fixture.workspaceId);
    await testDatabase.db
      .execute(sql`create function public.block_audit_for_test() returns trigger language plpgsql as $$
      begin raise exception 'audit blocked for test'; end $$`);
    await testDatabase.db
      .execute(sql`create trigger block_audit_for_test before insert on audit_events
      for each row execute function public.block_audit_for_test()`);
    try {
      await expect(
        update(fixture, { expectedVersion: before.version, name: 'Should Not Stick' })
      ).rejects.toThrow();
    } finally {
      await testDatabase.db.execute(sql`drop trigger block_audit_for_test on audit_events`);
      await testDatabase.db.execute(sql`drop function public.block_audit_for_test()`);
    }
    expect(await read(fixture.workspaceId)).toEqual(before);
  });

  it('does not change membership, billing or the workspace status', async () => {
    const fixture = await createWorkspace();
    const [rowBefore] = await testDatabase.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, fixture.workspaceId));
    const membersBefore = await testDatabase.db.select().from(workspaceMembers);
    const { version } = await read(fixture.workspaceId);
    await update(fixture, {
      expectedVersion: version,
      category: 'Electronics',
      timezone: 'Asia/Dubai',
    });
    const [rowAfter] = await testDatabase.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, fixture.workspaceId));
    expect(rowAfter).toMatchObject({
      status: rowBefore!.status,
      billingAccountId: rowBefore!.billingAccountId,
      businessCategory: 'Electronics',
      timezone: 'Asia/Dubai',
    });
    expect(await testDatabase.db.select().from(workspaceMembers)).toEqual(membersBefore);
  });

  /** Waits until a statement in the test database is blocked on a lock, so a race test does not depend on a sleep. */
  async function waitForBlockedStatement() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const rows = await testDatabase.db.execute<{ blocked: number }>(
        sql`select count(*)::int as blocked from pg_stat_activity
            where datname = ${testDatabase.name} and wait_event_type = 'Lock'`
      );
      if ((rows[0]?.blocked ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('No statement became blocked on a lock.');
  }

  describe('fresh authorization (revocation, role replacement, mismatch, suspension)', () => {
    /** The owner's actor, with the permissions the middleware would have claimed. */
    function ownerActor(fixture: Awaited<ReturnType<typeof createWorkspace>>) {
      return {
        workspaceId: fixture.workspaceId,
        actorUserId: fixture.user.id,
        actorMemberId: fixture.memberId,
        permissions: permissionsForRole(WorkspaceRole.OWNER),
      };
    }

    /** Applies a change as the given actor, and expects the service to refuse with `status` and leave no trace. */
    async function expectRefusedWrite(
      fixture: Awaited<ReturnType<typeof createWorkspace>>,
      actor: ReturnType<typeof ownerActor>,
      status: 'forbidden' | 'not_found'
    ) {
      // Compared straight from the table: the revoked caller can no longer read through the service.
      const [before] = await testDatabase.db
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, fixture.workspaceId));
      const result = await updateBusinessSettings(testDatabase.db, {
        ...actor,
        input: {
          expectedVersion: before!.updatedAt.toISOString(),
          name: 'Must Not Stick',
          taxId: 'LEAKED-1',
        },
      });
      expect(result).toEqual({ status });
      const [after] = await testDatabase.db
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, fixture.workspaceId));
      expect(after).toEqual(before);
      expect(await settingsAudit(fixture.workspaceId)).toHaveLength(0);
    }

    it('refuses a removed member on read and write, even if the route still claims the permission', async () => {
      const fixture = await createWorkspace();
      await testDatabase.db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, fixture.memberId));
      await expectRefusedWrite(fixture, ownerActor(fixture), 'not_found');
      expect(await readBusinessSettings(testDatabase.db, ownerActor(fixture))).toEqual({
        status: 'not_found',
      });
    });

    it('refuses a member whose role was replaced by one without the permission', async () => {
      const fixture = await createWorkspace();
      await testDatabase.db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.AGENT })
        .where(eq(workspaceMembers.id, fixture.memberId));
      await expectRefusedWrite(fixture, ownerActor(fixture), 'forbidden');
      expect(await readBusinessSettings(testDatabase.db, ownerActor(fixture))).toEqual({
        status: 'forbidden',
      });
    });

    it('lets claimed permissions narrow access but never widen it', async () => {
      const fixture = await createWorkspace();
      await expectRefusedWrite(fixture, { ...ownerActor(fixture), permissions: [] }, 'forbidden');
      expect(
        await readBusinessSettings(testDatabase.db, { ...ownerActor(fixture), permissions: [] })
      ).toEqual({ status: 'forbidden' });
    });

    it('refuses a member id that does not belong to this user or this workspace', async () => {
      const first = await createWorkspace('Workspace One');
      const second = await createWorkspace('Workspace Two');
      // Another workspace's member id.
      await expectRefusedWrite(
        first,
        { ...ownerActor(first), actorMemberId: second.memberId },
        'not_found'
      );
      // The right member id with another user's id.
      await expectRefusedWrite(
        first,
        { ...ownerActor(first), actorUserId: second.user.id },
        'not_found'
      );
      // Not identifiers at all.
      await expectRefusedWrite(
        first,
        { ...ownerActor(first), actorMemberId: 'not-a-uuid' },
        'not_found'
      );
    });

    it('refuses everyone in a workspace that is no longer active', async () => {
      const fixture = await createWorkspace();
      await testDatabase.db
        .update(workspaces)
        .set({ status: WorkspaceStatus.DELETING })
        .where(eq(workspaces.id, fixture.workspaceId));
      await expectRefusedWrite(fixture, ownerActor(fixture), 'not_found');
      expect(await readBusinessSettings(testDatabase.db, ownerActor(fixture))).toEqual({
        status: 'not_found',
      });
    });

    it('does not write when a removal is in flight: the write waits and then sees it', async () => {
      const fixture = await createWorkspace();
      const before = await read(fixture.workspaceId);
      let pending: ReturnType<typeof update> | undefined;
      await testDatabase.db.transaction(async (tx) => {
        await tx
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, fixture.memberId));
        // The middleware already let this request through; its write starts while the removal is uncommitted.
        pending = update(fixture, { expectedVersion: before.version, name: 'Raced Write' });
        await waitForBlockedStatement();
      });
      expect(await pending).toEqual({ status: 'not_found' });
      expect(await settingsAudit(fixture.workspaceId)).toHaveLength(0);
      const [row] = await testDatabase.db
        .select({ name: workspaces.name })
        .from(workspaces)
        .where(eq(workspaces.id, fixture.workspaceId));
      expect(row?.name).toBe('Asha Crafts');
    });

    it('does not write when a demotion is in flight', async () => {
      const fixture = await createWorkspace();
      const before = await read(fixture.workspaceId);
      let pending: ReturnType<typeof update> | undefined;
      await testDatabase.db.transaction(async (tx) => {
        await tx
          .update(workspaceMembers)
          .set({ role: WorkspaceRole.MODERATOR })
          .where(eq(workspaceMembers.id, fixture.memberId));
        pending = update(fixture, { expectedVersion: before.version, name: 'Raced Write' });
        await waitForBlockedStatement();
      });
      expect(await pending).toEqual({ status: 'forbidden' });
      expect(await settingsAudit(fixture.workspaceId)).toHaveLength(0);
    });

    it('does not return settings when a removal is in flight during a read', async () => {
      const fixture = await createWorkspace();
      let pending: ReturnType<typeof readBusinessSettings> | undefined;
      await testDatabase.db.transaction(async (tx) => {
        await tx
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, fixture.memberId));
        pending = readBusinessSettings(testDatabase.db, ownerActor(fixture));
        await waitForBlockedStatement();
      });
      expect(await pending).toEqual({ status: 'not_found' });
    });

    it('returns nothing when the workspace is being deleted while a read is in flight', async () => {
      const fixture = await createWorkspace();
      let pending: ReturnType<typeof readBusinessSettings> | undefined;
      await testDatabase.db.transaction(async (tx) => {
        await tx
          .update(workspaces)
          .set({ status: WorkspaceStatus.DELETING })
          .where(eq(workspaces.id, fixture.workspaceId));
        pending = readBusinessSettings(testDatabase.db, ownerActor(fixture));
        await waitForBlockedStatement();
      });
      const result = await pending;
      expect(result).toEqual({ status: 'not_found' });
      expect(JSON.stringify(result)).not.toContain(SYNTHETIC_TAX_ID);
    });

    it('does not write when the workspace is being deleted while a write is in flight', async () => {
      const fixture = await createWorkspace();
      const before = await read(fixture.workspaceId);
      let pending: ReturnType<typeof update> | undefined;
      await testDatabase.db.transaction(async (tx) => {
        await tx
          .update(workspaces)
          .set({ status: WorkspaceStatus.DELETING })
          .where(eq(workspaces.id, fixture.workspaceId));
        pending = update(fixture, { expectedVersion: before.version, name: 'Raced Write' });
        await waitForBlockedStatement();
      });
      expect(await pending).toEqual({ status: 'not_found' });
      expect(await settingsAudit(fixture.workspaceId)).toHaveLength(0);
    });

    it('serializes a deletion behind a read that already holds the workspace row', async () => {
      const fixture = await createWorkspace();
      let finishRead!: () => void;
      const gate = new Promise<void>((resolve) => (finishRead = resolve));
      let deletion: Promise<unknown> | undefined;
      // A read transaction that has passed both checks holds the shares until it ends.
      const holder = testDatabase.db.transaction(async (tx) => {
        expect(await authorizeSettingsActor(tx, ownerActor(fixture), { lock: true })).toBe(
          'allowed'
        );
        await tx
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, fixture.workspaceId))
          .for('share');
        deletion = testDatabase.db
          .update(workspaces)
          .set({ status: WorkspaceStatus.DELETING })
          .where(eq(workspaces.id, fixture.workspaceId))
          // A drizzle query only runs once awaited or chained, so chain it to start it now.
          .then((result) => result);
        await waitForBlockedStatement();
        finishRead();
        await gate;
      });
      await holder;
      await deletion;
      expect(await readBusinessSettings(testDatabase.db, ownerActor(fixture))).toEqual({
        status: 'not_found',
      });
    });

    it('lets an in-flight write finish before a later removal takes effect', async () => {
      const fixture = await createWorkspace();
      const before = await read(fixture.workspaceId);
      const saved = await update(fixture, { expectedVersion: before.version, name: 'Saved First' });
      expect(saved.status).toBe('updated');
      await testDatabase.db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, fixture.memberId));
      expect(await settingsAudit(fixture.workspaceId)).toHaveLength(1);
    });

    it('answers over HTTP with 404 for a stale removed member and 403 for a stale demoted one', async () => {
      const fixture = await createWorkspace();
      const path = `/api/workspaces/${fixture.workspaceId}/business-settings`;
      // The membership lookup is stale: it still says owner, as it did when the request passed the middleware.
      const staleApp = new Hono().route(
        '/',
        createBusinessSettingsRoutes({
          getSessionUser: async () => fixture.user,
          findMembership: async () => ({ memberId: fixture.memberId, role: WorkspaceRole.OWNER }),
          readBusinessSettings: (actor) => readBusinessSettings(testDatabase.db, actor),
          updateBusinessSettings: (command) => updateBusinessSettings(testDatabase.db, command),
        })
      );
      const body = JSON.stringify({
        expectedVersion: (await read(fixture.workspaceId)).version,
        name: 'Nope',
      });
      const send = () =>
        staleApp.request(path, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body,
        });

      await testDatabase.db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.AGENT })
        .where(eq(workspaceMembers.id, fixture.memberId));
      const demotedRead = await staleApp.request(path);
      expect(demotedRead.status).toBe(403);
      expect(JSON.stringify(await demotedRead.json())).not.toContain(SYNTHETIC_TAX_ID);
      expect((await send()).status).toBe(403);

      await testDatabase.db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, fixture.memberId));
      const removedRead = await staleApp.request(path);
      expect(removedRead.status).toBe(404);
      expect(JSON.stringify(await removedRead.json())).not.toContain(SYNTHETIC_TAX_ID);
      expect((await send()).status).toBe(404);
      expect(await settingsAudit(fixture.workspaceId)).toHaveLength(0);
    });
  });

  describe('through the composed app and the typed client', () => {
    const SESSION_HEADER = 'x-test-user-id';

    /** Builds the real app with the real membership lookup and services; the session comes from a test header. */
    function buildApp() {
      const dependencies = createWorkspacesDependencies(testDatabase.db, async (headers) => {
        const id = headers.get(SESSION_HEADER);
        return id ? { id, name: 'Session User', role: 'user' } : null;
      });
      return createApp({
        corsOrigins: [],
        authHandler: new Hono() as never,
        inboxRoutes: new Hono() as never,
        productRoutes: new Hono() as never,
        workspaceRoutes: new Hono() as never,
        businessSettingsRoutes: createBusinessSettingsRoutes({
          getSessionUser: dependencies.getSessionUser,
          findMembership: dependencies.findMembership,
          readBusinessSettings: (actor) => readBusinessSettings(testDatabase.db, actor),
          updateBusinessSettings: (command) => updateBusinessSettings(testDatabase.db, command),
        }),
      });
    }

    /** The typed Hono RPC client over the composed app, signed in as the given user (or nobody). */
    function client(userId: string | null) {
      const app = buildApp();
      return hc<AppType>('http://api.test', {
        fetch: (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          if (userId) request.headers.set(SESSION_HEADER, userId);
          return Promise.resolve(app.fetch(request));
        },
      })['api'].workspaces[':workspaceId']['business-settings'];
    }

    it('reads, saves, conflicts and refuses through real routing, membership and transport', async () => {
      const fixture = await createWorkspace();
      const param = { workspaceId: fixture.workspaceId };
      const owner = client(fixture.user.id);

      const first = await owner.$get({ param });
      expect(first.status).toBe(200);
      expect(first.headers.get('cache-control')).toBe('private, no-store');
      const { settings } = businessSettingsResponseSchema.parse(await first.json());
      expect(settings).toMatchObject({ workspaceId: fixture.workspaceId, taxId: SYNTHETIC_TAX_ID });

      const saved = await owner.$patch({
        param,
        json: { expectedVersion: settings.version, name: 'Saved Over RPC' },
      });
      expect(saved.status).toBe(200);
      expect(businessSettingsResponseSchema.parse(await saved.json()).settings.name).toBe(
        'Saved Over RPC'
      );

      const stale = await owner.$patch({
        param,
        json: { expectedVersion: settings.version, name: 'Stale' },
      });
      expect(stale.status).toBe(409);
      expect(((await stale.json()) as { error: { code: string } }).error.code).toBe(
        'settings_version_conflict'
      );

      const nobody = await client(null).$get({ param });
      expect(nobody.status).toBe(401);

      const agent = await createUser();
      await testDatabase.db.insert(workspaceMembers).values({
        workspaceId: fixture.workspaceId,
        userId: agent.id,
        role: WorkspaceRole.AGENT,
        displayName: 'Agent',
      });
      const denied = await client(agent.id).$get({ param });
      expect(denied.status).toBe(403);
      expect(await denied.text()).not.toContain(SYNTHETIC_TAX_ID);

      const outsider = await createUser();
      const hidden = await client(outsider.id).$get({ param });
      expect(hidden.status).toBe(404);
      expect(await hidden.text()).not.toContain(SYNTHETIC_TAX_ID);

      // Revocation takes effect on the very next request, with no cached membership.
      await testDatabase.db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, fixture.memberId));
      expect((await owner.$get({ param })).status).toBe(404);
      expect(await settingsAudit(fixture.workspaceId)).toHaveLength(1);
    });
  });

  describe('through the real routes and membership lookup', () => {
    /** Mounts the routes over the real database, signing in the given user. */
    function mount(fixture: Awaited<ReturnType<typeof createWorkspace>>, user: SessionUser) {
      return new Hono().route(
        '/',
        createBusinessSettingsRoutes({
          getSessionUser: async () => user,
          findMembership: fixture.dependencies.findMembership,
          readBusinessSettings: (actor) => readBusinessSettings(testDatabase.db, actor),
          updateBusinessSettings: (command) => updateBusinessSettings(testDatabase.db, command),
        })
      );
    }

    it('lets the owner read and save, and refuses an agent and an outsider', async () => {
      const fixture = await createWorkspace();
      const path = `/api/workspaces/${fixture.workspaceId}/business-settings`;
      const owner = mount(fixture, fixture.user);

      const read = await owner.request(path);
      expect(read.status).toBe(200);
      const { settings } = await read.json();
      expect(settings.taxId).toBe(SYNTHETIC_TAX_ID);
      const saved = await owner.request(path, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expectedVersion: settings.version, name: 'Saved Over HTTP' }),
      });
      expect(saved.status).toBe(200);
      expect((await saved.json()).settings.name).toBe('Saved Over HTTP');

      const agent = await createUser();
      await testDatabase.db.insert(workspaceMembers).values({
        workspaceId: fixture.workspaceId,
        userId: agent.id,
        role: WorkspaceRole.AGENT,
        displayName: 'Agent',
      });
      expect((await mount(fixture, agent).request(path)).status).toBe(403);

      const outsider = await createUser();
      expect((await mount(fixture, outsider).request(path)).status).toBe(404);
    });
  });
});
