import { randomUUID } from 'node:crypto';

import { WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import { orderPaymentEntries, sessions, users, workspaceMembers, workspaces } from '@repo/database';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { createAuthService, createDrizzleAuthAdapter } from '../../src/modules/auth/authService';
import { createSessionUserReader } from '../../src/modules/auth/utils';
import { createPaymentHistoryActorCapture } from '../../src/modules/orderPayments/capturePaymentHistoryActor';
import { readPaymentHistory } from '../../src/modules/orderPayments/readPaymentHistory';
import { createOrderPaymentRoutes } from '../../src/modules/orderPayments/routes';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import { createMemoryRateLimiter } from '../utils/memoryRateLimiter';
import { createOrder, fakeRequestHash, orderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const baseURL = 'http://localhost:3001';

describe('payment history release: real signed credential and coherent current database actor', () => {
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

  async function fixture() {
    const { db } = test;
    const actor = await orderTenant(db);
    const other = await orderTenant(db);
    const orderId = (await createOrder(db, actor)).order.id;
    const [entry] = await db
      .insert(orderPaymentEntries)
      .values({
        workspaceId: actor.workspaceId,
        orderId,
        kind: 'payment',
        amountMinor: 1000,
        method: 'upi',
        recordedByMemberId: actor.memberId,
        idempotencyKey: 'test-only-payment',
        requestHash: fakeRequestHash(),
      })
      .returning({ id: orderPaymentEntries.id });
    const [account] = await db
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
      body: { email: account!.email, type: 'email-verification' },
    });
    const login = await auth.handler(
      new Request(baseURL + '/api/auth/email-otp/verify-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: account!.email, otp }),
      })
    );
    expect(login.status).toBe(200);
    const cookie = login.headers
      .getSetCookie()
      .find((value) => value.startsWith('better-auth.session_token='))!
      .split(';')[0]!;
    const [session] = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, actor.userId));
    const reader = createSessionUserReader(auth.api.getSession, { requireVerifiedEmail: false });
    const { findMembership } = createWorkspacesDependencies(db, reader);
    let entered!: () => void;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      release = resolve;
    });
    const app = new Hono().route(
      '/',
      createOrderPaymentRoutes({
        getSessionUser: reader,
        findMembership,
        captureHistoryActor: createPaymentHistoryActorCapture(db, auth.api.getSession),
        recordLedgerEntry: jest.fn(),
        readPaymentHistory: async (request) => {
          const history = await readPaymentHistory(db, request);
          entered();
          await resume;
          return history;
        },
        writesEnabled: false,
      })
    );
    const path = '/api/workspaces/' + actor.workspaceId + '/orders/' + orderId + '/payment-history';
    return { actor, other, entry: entry!, session: session!, cookie, app, path, held, release };
  }

  it.each(['browser', 'native'] as const)(
    'returns only a current exact private page (%s credential)',
    async (kind) => {
      const f = await fixture();
      const response = f.app.request(f.path, {
        headers: {
          Cookie: f.cookie,
          ...(kind === 'native' ? { 'expo-origin': 'sellerset://' } : {}),
        },
      });
      await f.held;
      f.release();
      const result = await response;
      expect(result.status).toBe(200);
      expect(result.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await result.json()).toMatchObject({ items: [{ id: f.entry.id }], nextCursor: null });
      const tampered = await f.app.request(f.path, { headers: { Cookie: f.cookie + 'tampered' } });
      expect(tampered.status).toBe(401);
    }
  );

  it.each([
    ['session revoked', 401],
    ['session expired', 401],
    ['session token replaced', 401],
    ['different session for same account', 401],
    ['member removed', 404],
    ['member rebound', 404],
    ['workspace no longer active', 404],
    ['role replaced despite still having read permission', 403],
  ] as const)(
    'refuses a completed history snapshot when %s before its final proof',
    async (change, code) => {
      const { db } = test;
      const f = await fixture();
      const response = f.app.request(f.path, { headers: { Cookie: f.cookie } });
      await f.held;
      try {
        if (change === 'session revoked' || change === 'different session for same account') {
          await db.delete(sessions).where(eq(sessions.id, f.session.id));
          if (change === 'different session for same account') {
            await db.insert(sessions).values({
              userId: f.actor.userId,
              token: randomUUID(),
              expiresAt: new Date(Date.now() + 60_000),
            });
          }
        } else if (change === 'session expired') {
          await db
            .update(sessions)
            .set({ expiresAt: new Date(0) })
            .where(eq(sessions.id, f.session.id));
        } else if (change === 'session token replaced') {
          await db
            .update(sessions)
            .set({ token: randomUUID() })
            .where(eq(sessions.id, f.session.id));
        } else if (change === 'member removed') {
          await db
            .update(workspaceMembers)
            .set({ removedAt: new Date() })
            .where(eq(workspaceMembers.id, f.actor.memberId));
        } else if (change === 'member rebound') {
          await db
            .update(workspaceMembers)
            .set({ userId: f.other.userId })
            .where(eq(workspaceMembers.id, f.actor.memberId));
        } else if (change === 'workspace no longer active') {
          await db
            .update(workspaces)
            .set({ status: WorkspaceStatus.DELETING })
            .where(eq(workspaces.id, f.actor.workspaceId));
        } else {
          await db
            .update(workspaceMembers)
            .set({ role: WorkspaceRole.ADMIN })
            .where(eq(workspaceMembers.id, f.actor.memberId));
        }
      } finally {
        f.release();
      }
      const result = await response;
      expect(result.status).toBe(code);
      expect(result.headers.get('Cache-Control')).toBe('private, no-store');
      const raw = await result.text();
      expect(raw).not.toContain(f.entry.id);
      expect(JSON.parse(raw)).not.toHaveProperty('items');
    }
  );
});
