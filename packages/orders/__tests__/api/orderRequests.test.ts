import { ApiError } from '@repo/api-client';

import {
  runLedgerEntry,
  runOrderStep,
  runRestock,
  type OrderStepRequest,
  type OrderTarget,
} from '../../src/api/orderRequests';
import type { OrderActionId } from '../../src/types';
import { createFakeApi, errorResponse, jsonResponse, type FakeRequest } from '../utils/fakeApi';
import {
  buildPublicOrder,
  buildRestockResult,
  LEDGER_RESULT,
  LINE_ID,
  ORDER_ID,
  WORKSPACE_ID,
  buildOrderTarget,
} from '../utils/orderFixtures';

const TARGET: OrderTarget = buildOrderTarget();
const BASE_PATH = `/api/workspaces/${WORKSPACE_ID}/orders/${ORDER_ID}`;
const EXPECTED_VERSION = 3;

/** Each step id with the path segment its endpoint uses, so the dispatch is checked for every step. */
const STEP_SEGMENTS: [OrderActionId, string][] = [
  ['confirm', 'confirm'],
  ['process', 'process'],
  ['cancel', 'cancel'],
  ['pack', 'pack'],
  ['unpack', 'unpack'],
  ['ship', 'ship'],
  ['deliver', 'deliver'],
  ['returnToOrigin', 'return-to-origin'],
  ['requestReturn', 'return/request'],
  ['approveReturn', 'return/approve'],
  ['rejectReturn', 'return/reject'],
  ['receiveReturn', 'return/receive'],
  ['closeReturn', 'return/close'],
];

describe('runOrderStep', () => {
  it.each(STEP_SEGMENTS)(
    'posts the %s step to its endpoint and returns the order the server sends',
    async (id, segment) => {
      const api = createFakeApi(() => jsonResponse({ order: buildPublicOrder() }));

      const order = await runOrderStep(api.client, TARGET, {
        id,
        expectedVersion: EXPECTED_VERSION,
      });

      expect(api.requests).toHaveLength(1);
      expect(api.requests[0]).toMatchObject({ method: 'POST', path: `${BASE_PATH}/${segment}` });
      expect(order.orderNumber).toBe('ORD-000123');
    }
  );

  it('sends the version on screen for pack and unpack, which the server checks', async () => {
    const api = createFakeApi(() =>
      jsonResponse({ order: buildPublicOrder({ fulfilmentStatus: 'packed' }) })
    );

    await runOrderStep(api.client, TARGET, { id: 'pack', expectedVersion: EXPECTED_VERSION });

    expect(api.requests[0]?.body).toEqual({ expectedVersion: EXPECTED_VERSION });
  });

  it('rejects with the server error so the screen can show its code and status', async () => {
    const api = createFakeApi(() => errorResponse(409, 'order_version_conflict', 'Changed.'));
    const request: OrderStepRequest = { id: 'pack', expectedVersion: EXPECTED_VERSION };

    const outcome = runOrderStep(api.client, TARGET, request);

    await expect(outcome).rejects.toBeInstanceOf(ApiError);
    await expect(outcome).rejects.toMatchObject({ status: 409, code: 'order_version_conflict' });
  });
});

describe('runRestock', () => {
  it('posts the inspected lines to the restock endpoint and returns what was restocked', async () => {
    const api = createFakeApi(() => jsonResponse(buildRestockResult(1)));

    const result = await runRestock(api.client, TARGET, [{ orderItemId: LINE_ID, quantity: 1 }]);

    expect(api.requests[0]).toMatchObject({ method: 'POST', path: `${BASE_PATH}/return/restock` });
    expect(api.requests[0]?.body).toEqual({ lines: [{ orderItemId: LINE_ID, quantity: 1 }] });
    expect(result.restocked).toEqual([{ orderItemId: LINE_ID, quantity: 1 }]);
  });
});

describe('runLedgerEntry', () => {
  const PAYMENT_BODY = { amountMinor: 50000, method: 'upi' as const, reference: 'TEST-ONLY-REF-1' };

  it('posts a payment to the payments endpoint with the key chosen for the submission', async () => {
    const api = createFakeApi(() => jsonResponse(LEDGER_RESULT, 201));

    const entry = await runLedgerEntry(
      api.client,
      TARGET,
      'payment',
      PAYMENT_BODY,
      'key-payment-1'
    );

    const sent: FakeRequest | undefined = api.requests[0];
    expect(sent).toMatchObject({
      method: 'POST',
      path: `${BASE_PATH}/payments`,
      idempotencyKey: 'key-payment-1',
    });
    expect(sent?.body).toEqual(PAYMENT_BODY);
    expect(entry.entry.amountMinor).toBe(50000);
  });

  it('posts a refund to the refunds endpoint', async () => {
    const api = createFakeApi(() => jsonResponse(LEDGER_RESULT, 201));

    await runLedgerEntry(api.client, TARGET, 'refund', PAYMENT_BODY, 'key-refund-1');

    expect(api.requests[0]).toMatchObject({
      path: `${BASE_PATH}/refunds`,
      idempotencyKey: 'key-refund-1',
    });
  });

  it('accepts a replay of the same submission, which the server answers with 200', async () => {
    const api = createFakeApi(() => jsonResponse(LEDGER_RESULT, 200));

    const entry = await runLedgerEntry(
      api.client,
      TARGET,
      'payment',
      PAYMENT_BODY,
      'key-payment-1'
    );

    expect(entry.ledger.paidMinor).toBe(50000);
  });
});
