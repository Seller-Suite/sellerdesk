import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  WorkspaceRole,
  changeMemberRoleResponseSchema,
  memberManagementResponseSchema,
} from '@repo/contracts';
import { auditEvents, sessions, users, workspaceMembers, workspaces } from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import { createAuthService, createDrizzleAuthAdapter } from '../../src/modules/auth/authService';
import { createStagedRoleOnlyRoutes } from '../../src/modules/workspaceMembers/stagedRoleOnly';
import { createMemoryRateLimiter } from '../utils/memoryRateLimiter';
import {
  addSyntheticMember,
  createSyntheticWorkspace,
  readStoredMember,
} from '../utils/memberFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const baseURL = 'http://localhost:3001';
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('explicit staged role-only Team authorization (actual signed Better Auth + disposable PG)', () => {
  let test: TestDatabase;
  beforeAll(async () => {
    test = await createTestDatabase();
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
  });

  async function fixture(actorRole = WorkspaceRole.OWNER) {
    const { db } = test;
    const workspaceId = await createSyntheticWorkspace(db);
    const actor = await addSyntheticMember(db, workspaceId, actorRole);
    const owner = await addSyntheticMember(db, workspaceId, WorkspaceRole.OWNER);
    const target = await addSyntheticMember(db, workspaceId, WorkspaceRole.AGENT);
    const [user] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, actor.userId));
    const auth = createAuthService(createDrizzleAuthAdapter(db), {
      baseURL,
      secret: 'synthetic-only-test-secret-more-than-32-characters',
      trustedOrigins: [baseURL],
      rateLimiter: createMemoryRateLimiter(),
      sendMail: async () => {
        throw new Error('No external mail permitted');
      },
    });
    const otp = await auth.api.createVerificationOTP({
      body: { email: user!.email, type: 'email-verification' },
    });
    const signedIn = await auth.handler(
      new Request(baseURL + '/api/auth/email-otp/verify-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: user!.email, otp }),
      })
    );
    expect(signedIn.status).toBe(200);
    const cookie = signedIn.headers
      .getSetCookie()
      .find((value) => value.startsWith('better-auth.session_token='))!
      .split(';')[0]!;
    const [session] = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, actor.userId));
    let signalAfterReads: { left: number; done: () => void } | null = null;
    const getSession = async (options: Parameters<typeof auth.api.getSession>[0]) => {
      const result = await auth.api.getSession(options);
      if (signalAfterReads && --signalAfterReads.left === 0) {
        signalAfterReads.done();
        signalAfterReads = null;
      }
      return result;
    };
    const current = createStagedRoleOnlyRoutes({ db, getSession, enabled: true });
    const off = createStagedRoleOnlyRoutes({ db, getSession });
    const base = '/api/workspaces/' + workspaceId + '/members';
    function headers(expected = actor.memberId) {
      return {
        Cookie: cookie,
        'X-Expected-Member-Id': expected,
        'Content-Type': 'application/json',
      };
    }
    const roster = async () =>
      memberManagementResponseSchema.parse(
        await (await current.request(base + '/management', { headers: headers() })).json()
      );
    const version = async (memberId = target.memberId) =>
      (await roster()).members.find((member) => member.id === memberId)!.version;
    const patch = (
      expectedVersion: string,
      role = WorkspaceRole.MODERATOR,
      memberId = target.memberId,
      key = 'role-test-key',
      app = current
    ) =>
      app.request(base + '/' + memberId, {
        method: 'PATCH',
        headers: { ...headers(), 'Idempotency-Key': key },
        body: JSON.stringify({ role, expectedVersion }),
      });
    const audit = async () =>
      db.select().from(auditEvents).where(eq(auditEvents.action, AuditAction.MEMBER_ROLE_CHANGED));
    return {
      db,
      workspaceId,
      actor,
      owner,
      target,
      session: session!,
      cookie,
      base,
      current,
      off,
      headers,
      roster,
      version,
      patch,
      audit,
      waitForCapture() {
        const signal = deferred();
        signalAfterReads = { left: 2, done: signal.resolve };
        return signal.promise;
      },
    };
  }

  it('only offers non-owner non-self roles, accepts exact CAS, and confirms explicit same-key replay once', async () => {
    const f = await fixture();
    const roster = await f.roster();
    expect(roster.writesEnabled).toBe(true);
    expect(
      roster.members.every(
        (member) => !member.canRemove && !member.assignableRoles.includes(WorkspaceRole.OWNER)
      )
    ).toBe(true);
    expect(
      roster.members
        .filter((member) => member.role === WorkspaceRole.OWNER || member.isCurrent)
        .every((member) => member.assignableRoles.length === 0)
    ).toBe(true);
    const expectedVersion = await f.version();
    const first = await f.patch(expectedVersion);
    expect(first.status).toBe(200);
    const result = changeMemberRoleResponseSchema.parse(await first.json());
    expect(result).toMatchObject({
      member: { id: f.target.memberId, role: WorkspaceRole.MODERATOR },
      previousRole: WorkspaceRole.AGENT,
      replayed: false,
    });
    expect(result.member.version).not.toBe(expectedVersion);
    const repeat = await f.patch(expectedVersion);
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({ ...result, replayed: true });
    expect(await f.audit()).toHaveLength(1);
    expect((await readStoredMember(f.db, f.target.memberId))?.role).toBe(WorkspaceRole.MODERATOR);
    const stale = await f.patch(
      expectedVersion,
      WorkspaceRole.AGENT,
      f.target.memberId,
      'another-key'
    );
    expect(stale.status).toBe(409);
    expect(await f.audit()).toHaveLength(1);
  });

  it('keeps off by default, mandatory actor claim, removal and owner/self changes closed', async () => {
    const f = await fixture();
    const offRoster = memberManagementResponseSchema.parse(
      await (await f.off.request(f.base + '/management', { headers: f.headers() })).json()
    );
    expect(offRoster.writesEnabled).toBe(false);
    expect(
      offRoster.members.every((member) => !member.canRemove && member.assignableRoles.length === 0)
    ).toBe(true);
    const version = await f.version();
    expect(
      (await f.patch(version, WorkspaceRole.MODERATOR, f.target.memberId, 'off-key', f.off)).status
    ).toBe(503);
    const remove = await f.current.request(f.base + '/' + f.target.memberId + '/remove', {
      method: 'POST',
      headers: { ...f.headers(), 'Idempotency-Key': 'remove-key' },
      body: JSON.stringify({ expectedVersion: version }),
    });
    expect(remove.status).toBe(503);
    expect((await f.patch(version, WorkspaceRole.OWNER)).status).toBe(403);
    expect(
      (await f.patch(await f.version(f.actor.memberId), WorkspaceRole.ADMIN, f.actor.memberId))
        .status
    ).toBe(403);
    expect(
      (await f.patch(await f.version(f.owner.memberId), WorkspaceRole.ADMIN, f.owner.memberId))
        .status
    ).toBe(403);
    expect(
      (await f.current.request(f.base + '/management', { headers: { Cookie: f.cookie } })).status
    ).toBe(404);
    expect(
      (await f.current.request(f.base + '/management', { headers: f.headers(f.target.memberId) }))
        .status
    ).toBe(404);
    expect(
      (
        await f.current.request(f.base + '/management', {
          headers: { ...f.headers(), Cookie: f.cookie + 'tampered' },
        })
      ).status
    ).toBe(401);
    expect(await f.audit()).toHaveLength(0);
    expect((await readStoredMember(f.db, f.target.memberId))?.role).toBe(WorkspaceRole.AGENT);
  });

  it('does not attach the original result to a now-changed target or another payload', async () => {
    const f = await fixture();
    const version = await f.version();
    expect((await f.patch(version)).status).toBe(200);
    expect((await f.patch(version, WorkspaceRole.ADMIN)).status).toBe(409);
    await f.db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.AGENT, updatedAt: sql`clock_timestamp()` })
      .where(eq(workspaceMembers.id, f.target.memberId));
    expect((await f.patch(version)).status).toBe(409);
    expect(await f.audit()).toHaveLength(1);
  });

  it.each([
    ['session revoked', 401],
    ['session expired', 401],
    ['session token replaced', 401],
    ['actor role changed', 403],
    ['actor membership removed', 404],
    ['target owner role changed', 403],
  ] as const)(
    'refuses %s after capture, while transaction waits for workspace lock',
    async (change, expected) => {
      const f = await fixture();
      const version = await f.version();
      const locked = deferred(),
        release = deferred();
      const holding = f.db.transaction(async (tx) => {
        await tx
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(eq(workspaces.id, f.workspaceId))
          .for('no key update');
        locked.resolve();
        await release.promise;
      });
      await locked.promise;
      const captured = f.waitForCapture();
      const pending = f.patch(version);
      try {
        await Promise.race([
          captured,
          Promise.resolve(pending).then(() => {
            throw new Error('Request did not reach captured session');
          }),
        ]);
        if (change === 'session revoked') {
          await f.db.delete(sessions).where(eq(sessions.id, f.session.id));
        } else if (change === 'session expired') {
          await f.db
            .update(sessions)
            .set({ expiresAt: new Date(0) })
            .where(eq(sessions.id, f.session.id));
        } else if (change === 'session token replaced') {
          await f.db
            .update(sessions)
            .set({ token: randomUUID() })
            .where(eq(sessions.id, f.session.id));
        } else if (change === 'actor role changed') {
          await f.db
            .update(workspaceMembers)
            .set({ role: WorkspaceRole.ADMIN })
            .where(eq(workspaceMembers.id, f.actor.memberId));
        } else if (change === 'actor membership removed') {
          await f.db
            .update(workspaceMembers)
            .set({ removedAt: new Date() })
            .where(eq(workspaceMembers.id, f.actor.memberId));
        } else {
          await f.db
            .update(workspaceMembers)
            .set({ role: WorkspaceRole.OWNER })
            .where(eq(workspaceMembers.id, f.target.memberId));
        }
      } finally {
        release.resolve();
        await holding;
      }
      const result = await pending;
      expect(result.status).toBe(expected);
      expect(result.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await result.json()).not.toHaveProperty('member');
      expect(await f.audit()).toHaveLength(0);
      expect((await readStoredMember(f.db, f.target.memberId))?.role).toBe(
        change === 'target owner role changed' ? WorkspaceRole.OWNER : WorkspaceRole.AGENT
      );
    }
  );
});
