import { OrderDomainError, WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';

import { LedgerRequestError } from '../../../src/modules/orderPayments/errors';
import { createOrderPaymentRoutes } from '../../../src/modules/orderPayments/routes';
import type {
  LedgerRecorder,
  PaymentHistoryActorCapture,
  PaymentHistoryReader,
  RecordLedgerEntryRequest,
} from '../../../src/modules/orderPayments/types';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const ORDER_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const BODY = { amountMinor: 5000, method: 'upi', reference: 'UPI-1' };
const RESULT = {
  entry: { id: 'entry-1' },
  ledger: { paymentStatus: 'partially_paid' },
  replayed: false,
} as never;
const PAYMENTS = `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}/payments`;
const REFUNDS = `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}/refunds`;

type Recorder = jest.Mock<ReturnType<LedgerRecorder>, [RecordLedgerEntryRequest]>;

/** Builds the routes with a fake recorder and a signed-in member of the test workspace. */
function buildApp(
  recordLedgerEntry: LedgerRecorder,
  options: {
    signedIn?: boolean;
    member?: boolean;
    role?: WorkspaceRole;
    writesEnabled?: boolean;
    readPaymentHistory?: PaymentHistoryReader;
    captureHistoryActor?: PaymentHistoryActorCapture | null;
  } = {}
) {
  const {
    signedIn = true,
    member = true,
    role = WorkspaceRole.AGENT,
    writesEnabled = true,
  } = options;
  return new Hono().route(
    '/',
    createOrderPaymentRoutes({
      getSessionUser: async () => (signedIn ? TEST_USER : null),
      findMembership: async (workspaceId) =>
        member && workspaceId === WORKSPACE_ID ? { memberId: MEMBER_ID, role } : null,
      recordLedgerEntry,
      readPaymentHistory: options.readPaymentHistory ?? jest.fn(),
      ...(options.captureHistoryActor === null
        ? {}
        : {
            captureHistoryActor:
              options.captureHistoryActor ??
              (async () => ({
                verify: async () => 'active' as const,
              })),
          }),
      writesEnabled,
    })
  );
}

/** Sends a POST with the given body, headers and path. */
function post(
  app: ReturnType<typeof buildApp>,
  path: string,
  body: unknown = BODY,
  headers: Record<string, string> = { 'Idempotency-Key': 'key-1' }
) {
  return app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** A recorder that resolves with a fixed result. */
function okRecorder(replayed = false): Recorder {
  return jest.fn(
    async (_request: RecordLedgerEntryRequest) => ({ ...(RESULT as object), replayed }) as never
  );
}

describe('POST .../orders/:orderId/payments and /refunds', () => {
  describe('write gate', () => {
    it.each([PAYMENTS, REFUNDS])(
      'answers 503 and never records while gated off: %s',
      async (path) => {
        const recorder = okRecorder();
        const response = await post(
          buildApp(recorder, { writesEnabled: false, role: WorkspaceRole.OWNER }),
          path
        );
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ error: { code: 'service_unavailable' } });
        expect(recorder).not.toHaveBeenCalled();
      }
    );

    it('refuses before reading the body, so even an invalid body is gated, not validated', async () => {
      const recorder = okRecorder();
      const app = buildApp(recorder, { writesEnabled: false });
      expect((await post(app, PAYMENTS, 'not json')).status).toBe(503);
      expect((await post(app, PAYMENTS, { amountMinor: -1 }, {})).status).toBe(503);
      expect(recorder).not.toHaveBeenCalled();
    });

    it('checks sign-in, membership and permission before revealing the gate', async () => {
      const recorder = okRecorder();
      const off = { writesEnabled: false };
      expect((await post(buildApp(recorder, { ...off, signedIn: false }), PAYMENTS)).status).toBe(
        401
      );
      expect((await post(buildApp(recorder, { ...off, member: false }), PAYMENTS)).status).toBe(
        404
      );
      expect((await post(buildApp(recorder, off), REFUNDS)).status).toBe(403);
      expect(recorder).not.toHaveBeenCalled();
    });
  });

  describe('roles', () => {
    it.each([
      WorkspaceRole.OWNER,
      WorkspaceRole.ADMIN,
      WorkspaceRole.MODERATOR,
      WorkspaceRole.AGENT,
    ])('lets %s record a payment', async (role) => {
      const recorder = okRecorder();
      expect((await post(buildApp(recorder, { role }), PAYMENTS)).status).toBe(201);
      expect(recorder).toHaveBeenCalledTimes(1);
    });

    it.each([
      [WorkspaceRole.OWNER, 201],
      [WorkspaceRole.ADMIN, 201],
      [WorkspaceRole.MODERATOR, 403],
      [WorkspaceRole.AGENT, 403],
    ])('answers a refund from %s with %i', async (role, status) => {
      const recorder = okRecorder();
      expect((await post(buildApp(recorder, { role }), REFUNDS)).status).toBe(status);
      expect(recorder).toHaveBeenCalledTimes(status === 201 ? 1 : 0);
    });
  });

  it('builds the request from the session and path, never the body', async () => {
    const recorder = okRecorder();
    const response = await post(buildApp(recorder, { role: WorkspaceRole.ADMIN }), REFUNDS);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      entry: { id: 'entry-1' },
      ledger: { paymentStatus: 'partially_paid' },
    });
    const request = recorder.mock.calls[0]![0];
    expect(request).toMatchObject({
      userId: TEST_USER.id,
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      orderId: ORDER_ID,
      idempotencyKey: 'key-1',
      input: { kind: 'refund', amountMinor: 5000, method: 'upi', reference: 'UPI-1' },
    });
    expect(request.permissions).toContain('orders.recordRefund');
  });

  it('sets the kind from the path for payments', async () => {
    const recorder = okRecorder();
    await post(buildApp(recorder), PAYMENTS);
    expect(recorder.mock.calls[0]![0].input.kind).toBe('payment');
  });

  it('answers 200 when the key already recorded the entry', async () => {
    expect((await post(buildApp(okRecorder(true)), PAYMENTS)).status).toBe(200);
  });

  it('requires a signed-in member and hides other workspaces', async () => {
    const recorder = okRecorder();
    expect((await post(buildApp(recorder, { signedIn: false }), PAYMENTS)).status).toBe(401);
    expect((await post(buildApp(recorder, { member: false }), PAYMENTS)).status).toBe(404);
    const otherWorkspace = `/api/workspaces/9d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d/orders/${ORDER_ID}/payments`;
    expect((await post(buildApp(recorder), otherWorkspace)).status).toBe(404);
    expect(recorder).not.toHaveBeenCalled();
  });

  it.each([
    ['client kind', { ...BODY, kind: 'refund' }],
    ['client status', { ...BODY, paymentStatus: 'paid' }],
    ['client workspace', { ...BODY, workspaceId: WORKSPACE_ID }],
    ['client actor', { ...BODY, recordedByMemberId: MEMBER_ID }],
    ['client user', { ...BODY, userId: 'another-account' }],
    ['client time', { ...BODY, recordedAt: '2026-01-01T00:00:00Z' }],
    ['zero amount', { ...BODY, amountMinor: 0 }],
    ['negative amount', { ...BODY, amountMinor: -5 }],
    ['fractional amount', { ...BODY, amountMinor: 1.5 }],
    ['unknown method', { ...BODY, method: 'card' }],
    ['blank reference', { ...BODY, reference: '  ' }],
    ['missing amount', { method: 'upi' }],
  ])('rejects %s with field errors and never records', async (_label, body) => {
    const recorder = okRecorder();
    const response = await post(buildApp(recorder, { role: WorkspaceRole.OWNER }), PAYMENTS, body);
    expect(response.status).toBe(422);
    const json = await response.json();
    expect(json.error.code).toBe('validation_failed');
    expect(Object.keys(json.error.fields).length).toBeGreaterThan(0);
    expect(recorder).not.toHaveBeenCalled();
  });

  it('requires a valid Idempotency-Key header', async () => {
    const recorder = okRecorder();
    const badHeaders: Record<string, string>[] = [
      {},
      { 'Idempotency-Key': '' },
      { 'Idempotency-Key': 'x'.repeat(129) },
    ];
    for (const headers of badHeaders) {
      const response = await post(buildApp(recorder), PAYMENTS, BODY, headers);
      expect(response.status).toBe(422);
      expect((await response.json()).error.fields).toHaveProperty('Idempotency-Key');
    }
    expect(recorder).not.toHaveBeenCalled();
  });

  it('rejects a body that is not JSON', async () => {
    const recorder = okRecorder();
    const response = await buildApp(recorder).request(PAYMENTS, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', 'Idempotency-Key': 'key-1' },
      body: 'hello',
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(recorder).not.toHaveBeenCalled();
  });

  describe('service refusals', () => {
    /** Posts a payment against a recorder that throws the given error. */
    async function refused(error: unknown) {
      const app = buildApp(async () => {
        throw error;
      });
      return post(app, PAYMENTS);
    }

    it('maps tenant misses to 404, conflicts to 409 and service permission refusals to 403', async () => {
      const notFound = await refused(new LedgerRequestError('not_found'));
      expect(notFound.status).toBe(404);
      expect((await notFound.json()).error.code).toBe('not_found');
      const conflict = await refused(new LedgerRequestError('idempotency_conflict'));
      expect(conflict.status).toBe(409);
      expect((await conflict.json()).error.code).toBe('idempotency_conflict');
      expect((await refused(new LedgerRequestError('forbidden'))).status).toBe(403);
    });

    it('maps overpayment and refund beyond net to 422 validation failures on amountMinor', async () => {
      for (const code of ['OVERPAYMENT', 'REFUND_EXCEEDS_PAID'] as const) {
        const response = await refused(new OrderDomainError(code, 'Too much.'));
        expect(response.status).toBe(422);
        const json = await response.json();
        expect(json.error.code).toBe('validation_failed');
        expect(json.error.fields).toEqual({ amountMinor: 'Too much.' });
      }
    });

    it('maps a cancelled or returned order payment and service validation to 422', async () => {
      const cancelled = await refused(new LedgerRequestError('order_terminal', { orderId: 'x' }));
      expect(cancelled.status).toBe(422);
      expect((await cancelled.json()).error.fields).toEqual({ orderId: 'x' });
      expect((await refused(new LedgerRequestError('validation_failed', { a: 'b' }))).status).toBe(
        422
      );
    });

    it('does not swallow unexpected errors, including other domain errors', async () => {
      const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      for (const error of [
        new Error('database exploded: secret'),
        new OrderDomainError('STOCK_INVARIANT', 'secret'),
      ]) {
        const response = await refused(error);
        expect(response.status).toBe(500);
        expect(await response.text()).not.toContain('secret');
      }
      quiet.mockRestore();
    });
  });
});

describe('GET .../orders/:orderId/payment-history', () => {
  const path = PAYMENTS.replace('/payments', '/payment-history');

  it('reads with the write gate off from the authenticated route and disables caching', async () => {
    const readPaymentHistory = jest.fn(async () => ({ items: [], nextCursor: null }));
    const recorder = okRecorder();
    const response = await buildApp(recorder, { writesEnabled: false, readPaymentHistory }).request(
      path + '?limit=2'
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ items: [], nextCursor: null });
    expect(readPaymentHistory).toHaveBeenCalledWith({
      userId: TEST_USER.id,
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      permissions: expect.arrayContaining(['orders.read']),
      orderId: ORDER_ID,
      query: { limit: 2 },
    });
    expect(recorder).not.toHaveBeenCalled();
  });

  it('refuses absent membership, unauthenticated access, invalid query and malformed order IDs before reading', async () => {
    const readPaymentHistory = jest.fn();
    const options = { readPaymentHistory };
    expect(
      (await buildApp(okRecorder(), { ...options, signedIn: false }).request(path)).status
    ).toBe(401);
    expect((await buildApp(okRecorder(), { ...options, member: false }).request(path)).status).toBe(
      404
    );
    const app = buildApp(okRecorder(), options);
    for (const query of ['?limit=0', '?limit=101', '?cursor=bad', '?workspaceId=' + WORKSPACE_ID]) {
      expect((await app.request(path + query)).status).toBe(422);
    }
    expect((await app.request(path.replace(ORDER_ID, 'bad'))).status).toBe(404);
    expect(readPaymentHistory).not.toHaveBeenCalled();
  });

  it('answers every history refusal as private and uncached', async () => {
    const readPaymentHistory = jest.fn();
    const options = { readPaymentHistory };
    const refusals = [
      await buildApp(okRecorder(), { ...options, signedIn: false }).request(path),
      await buildApp(okRecorder(), { ...options, member: false }).request(path),
      await buildApp(okRecorder(), options).request(path + '?limit=0'),
      await buildApp(okRecorder(), options).request(path.replace(ORDER_ID, 'bad')),
    ];
    expect(refusals.map((refusal) => refusal.status)).toEqual([401, 404, 422, 404]);
    for (const refusal of refusals) {
      expect(refusal.headers.get('Cache-Control')).toBe('private, no-store');
    }
    const forbidden = jest.fn().mockRejectedValue(new LedgerRequestError('forbidden'));
    const refusedRead = await buildApp(okRecorder(), { readPaymentHistory: forbidden }).request(
      path
    );
    expect(refusedRead.status).toBe(403);
    expect(refusedRead.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await refusedRead.json()).not.toHaveProperty('items');
    expect(readPaymentHistory).not.toHaveBeenCalled();
  });
});

describe('payment history final actor boundary', () => {
  const path = PAYMENTS.replace('/payments', '/payment-history');

  it('fails closed without a captured signed actor and never reads the page', async () => {
    const readPaymentHistory = jest.fn();
    const response = await buildApp(okRecorder(), {
      readPaymentHistory,
      captureHistoryActor: null,
    }).request(path);
    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(readPaymentHistory).not.toHaveBeenCalled();
  });

  it.each([
    ['no_session', 401],
    ['no_member', 404],
    ['forbidden', 403],
  ] as const)(
    'does not release the private page after final coherent proof returns %s',
    async (status, code) => {
      const page = { items: [], nextCursor: null };
      const readPaymentHistory = jest.fn(async () => page);
      const verify = jest.fn(async () => {
        expect(readPaymentHistory).toHaveBeenCalledTimes(1);
        return status;
      });
      const captureHistoryActor = jest.fn(async () => ({ verify }));
      const response = await buildApp(okRecorder(), {
        readPaymentHistory,
        captureHistoryActor,
      }).request(path);
      expect(response.status).toBe(code);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await response.json()).not.toHaveProperty('items');
      expect(captureHistoryActor).toHaveBeenCalledWith(expect.any(Headers), TEST_USER.id);
      expect(verify).toHaveBeenCalledWith({
        workspaceId: WORKSPACE_ID,
        memberId: MEMBER_ID,
        role: WorkspaceRole.AGENT,
      });
      expect(verify).toHaveBeenCalledTimes(1);
    }
  );
});
