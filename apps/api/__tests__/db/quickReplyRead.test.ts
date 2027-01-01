import { WorkspaceRole, WorkspaceStatus, quickReplyReadResponseSchema } from '@repo/contracts';
import {
  quickReplies,
  workspaceMembers,
  workspaces,
  sessions,
  type Database,
} from '@repo/database';
import { eq } from 'drizzle-orm';
import { createQuickReplyReadRoutes } from '../../src/modules/quickReplies/routes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { quickReplyTenant, type QuickReplyTenant } from '../utils/quickReplyFixtures';

describe('actual read-only quick reply search, synthetic PostgreSQL', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: QuickReplyTenant;
  let other: QuickReplyTenant;
  let sessionId: string;
  const token = 'fixture-only-quick-reply-token';
  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    tenant = await quickReplyTenant(db);
    other = await quickReplyTenant(db);
    const [session] = await db
      .insert(sessions)
      .values({
        userId: tenant.members[WorkspaceRole.AGENT].userId,
        token,
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning();
    sessionId = session!.id;
    await db.insert(quickReplies).values([
      {
        workspaceId: tenant.workspaceId,
        shortcut: 'hours',
        body: 'Hours 10% discount',
        createdByMemberId: tenant.members[WorkspaceRole.OWNER].memberId,
      },
      {
        workspaceId: tenant.workspaceId,
        shortcut: 'shipping',
        body: 'Shipping rules',
        createdByMemberId: tenant.members[WorkspaceRole.OWNER].memberId,
      },
      {
        workspaceId: other.workspaceId,
        shortcut: 'hours',
        body: 'Foreign private text',
        createdByMemberId: other.members[WorkspaceRole.OWNER].memberId,
      },
    ]);
  });
  function request({
    change,
    rotate = false,
    claims = {},
    path = '/search',
    method = 'POST',
  }: {
    change?: () => Promise<unknown>;
    rotate?: boolean;
    claims?: Record<string, unknown>;
    path?: string;
    method?: string;
  } = {}) {
    const actor = tenant.members[WorkspaceRole.AGENT];
    const membership = createWorkspacesDependencies(db, async () => null).findMembership;
    const app = createQuickReplyReadRoutes({
      db,
      getSessionUser: async () => ({ id: actor.userId, name: 'TEST ONLY', role: 'user' }),
      getSession: async () => ({
        user: { id: actor.userId, name: 'TEST ONLY', role: 'user', emailVerified: true },
        session: {
          id: rotate ? other.members[WorkspaceRole.AGENT].memberId : sessionId,
          userId: actor.userId,
          token,
        },
      }),
      findMembership: async (...args) => {
        const found = await membership(...args);
        await change?.();
        return found;
      },
    });
    return app.request(`/api/workspaces/${tenant.workspaceId}/quick-replies${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(method === 'POST'
        ? {
            body: JSON.stringify({
              expectedMemberId: actor.memberId,
              expectedUserId: actor.userId,
              expectedSessionId: sessionId,
              ...claims,
            }),
          }
        : {}),
    });
  }

  it('reads the original workspace, literal search and cursor, no mutations', async () => {
    const before = await db.select().from(quickReplies);
    const first = await request({ claims: { limit: 1 } });
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    const reply = quickReplyReadResponseSchema.parse(await first.json());
    expect(reply.items.map((item) => item.shortcut)).toEqual(['hours']);
    expect(reply.nextCursor).toBe('hours');
    const next = await request({ claims: { limit: 1, cursor: reply.nextCursor } });
    expect(
      quickReplyReadResponseSchema.parse(await next.json()).items.map((item) => item.shortcut)
    ).toEqual(['shipping']);
    const literal = await request({ claims: { search: '%' } });
    expect(
      quickReplyReadResponseSchema.parse(await literal.json()).items.map((item) => item.shortcut)
    ).toEqual(['hours']);
    expect(await db.select().from(quickReplies)).toEqual(before);
  });

  it.each(['removed', 'demoted', 'workspace'] as const)(
    'refuses an actor changed after middleware: %s',
    async (change) => {
      const response = await request({
        change: async () => {
          const actor = tenant.members[WorkspaceRole.AGENT];
          if (change === 'workspace')
            return db
              .update(workspaces)
              .set({ status: WorkspaceStatus.DELETING })
              .where(eq(workspaces.id, tenant.workspaceId));
          if (change === 'removed')
            return db
              .update(workspaceMembers)
              .set({ removedAt: new Date() })
              .where(eq(workspaceMembers.id, actor.memberId));
          return db
            .update(workspaceMembers)
            .set({ role: WorkspaceRole.ADMIN })
            .where(eq(workspaceMembers.id, actor.memberId));
        },
      });
      expect([403, 404]).toContain(response.status);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(await response.text()).not.toContain('Hours');
    }
  );

  it('refuses foreign actor preconditions, rotated session and URL search', async () => {
    expect(
      (await request({ claims: { expectedUserId: other.members[WorkspaceRole.AGENT].userId } }))
        .status
    ).toBe(401);
    expect(
      (await request({ claims: { expectedMemberId: other.members[WorkspaceRole.AGENT].memberId } }))
        .status
    ).toBe(404);
    const rotated = await request({ rotate: true });
    expect(rotated.status).toBe(401);
    expect(await rotated.text()).not.toContain('Hours');
    expect((await request({ path: '/search?search=forbidden' })).status).toBe(422);
  });
  it.each(['expired', 'removed', 'token-rotated'] as const)(
    'denies session %s after authentication and before SQL snapshot',
    async (mode) => {
      const response = await request({
        change: async () => {
          if (mode === 'removed') return db.delete(sessions).where(eq(sessions.id, sessionId));
          if (mode === 'expired')
            return db
              .update(sessions)
              .set({ expiresAt: new Date(0) })
              .where(eq(sessions.id, sessionId));
          return db
            .update(sessions)
            .set({ token: 'fixture-rotated-token' })
            .where(eq(sessions.id, sessionId));
        },
      });
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain('Hours');
    }
  );

  it.each(['POST', 'PATCH', 'DELETE'])('has no %s write route', async (method) => {
    const before = await db.select().from(quickReplies);
    expect((await request({ method, path: '' })).status).toBe(404);
    expect(await db.select().from(quickReplies)).toEqual(before);
  });
});
