import { createApiClient } from '@repo/api-client';
import { IDEMPOTENCY_KEY_HEADER, type CreateManualOrderInput } from '@repo/contracts';
import { createOrderSubmission } from '../../src/createOrderSubmission';
import type { DispatchGuard, SubmissionScope } from '../../src/createOrderSubmission/types';
import { deepFreeze } from '../../src/createOrderSubmission/utils';
import { buildPublicOrder, USER_ID, WORKSPACE_ID } from '../utils/orderFixtures';

const ORDER = buildPublicOrder();
const CREATED = buildPublicOrder({
  status: 'new',
  version: 1,
  fulfilmentStatus: 'unfulfilled',
  returnStatus: 'none',
  paymentStatus: 'unpaid',
  updatedAt: ORDER.createdAt,
});
const SCOPE: SubmissionScope = {
  sessionId: 'session',
  openId: 'open',
  customerId: ORDER.customerId,
  selectionId: 'first',
  userId: USER_ID,
  workspaceId: WORKSPACE_ID,
  permissions: ['orders.create'],
  writeAccess: true,
};

// A fresh reviewed draft on every call.
function draft(): CreateManualOrderInput {
  return {
    customerId: ORDER.customerId,
    shippingMinor: 6000,
    shippingAddress: { ...ORDER.shippingAddress! },
    lines: [{ variantId: ORDER.items[0]!.variantId, quantity: 2, discountMinor: 0 }],
  };
}

// Real typed client over a mock transport only; the guard is the object under test.
function setup() {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
  const key = jest.fn(() => 'TEST-ONLY-key');
  const coordinator = createOrderSubmission();
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const open = (scope = SCOPE) => coordinator.open(client, scope, key);
  return { open, key, fetchMock };
}

// A guard whose currency and signal a test can flip at any moment.
function guardControl(initiallyCurrent = true) {
  const controller = new AbortController();
  const state = { current: initiallyCurrent };
  const isCurrent = jest.fn(() => state.current);
  const guard: DispatchGuard = { signal: controller.signal, isCurrent };
  return { guard, isCurrent, state, abort: () => controller.abort() };
}

describe('stale proof at the moment of dispatch', () => {
  it('sends nothing and keeps no marker when a first submit loses its proof', async () => {
    const { open, fetchMock } = setup();
    const machine = open();
    const { guard, state } = guardControl();
    state.current = false;
    await machine.submit(draft(), guard);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(machine.getState().status).toBe('closed');
    // Nothing left this runtime, so the same customer may start again in a fresh visit.
    expect(open().getState().status).toBe('ready');
  });

  it('sends nothing when the proof signal is already aborted', async () => {
    const { open, fetchMock } = setup();
    const machine = open();
    const { guard, isCurrent, abort } = guardControl();
    abort();
    await machine.submit(draft(), guard);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(isCurrent).not.toHaveBeenCalled();
    expect(machine.getState().status).toBe('closed');
  });

  it('checks the proof synchronously immediately before the request leaves', async () => {
    const { open, fetchMock } = setup();
    const order: string[] = [];
    fetchMock.mockImplementation(async () => {
      order.push('fetch');
      return Response.json({ order: CREATED }, { status: 201 });
    });
    const { guard, isCurrent } = guardControl();
    isCurrent.mockImplementation(() => {
      order.push('guard');
      return true;
    });
    await open().submit(draft(), guard);
    expect(order).toEqual(['guard', 'fetch', 'guard']);
  });

  it('keeps the reconciliation marker when a retry loses its proof, and never sends the retry', async () => {
    const { open, fetchMock } = setup();
    fetchMock.mockRejectedValueOnce(new Error('TEST-ONLY lost response'));
    const first = open();
    await first.submit(draft(), guardControl().guard);
    expect(first.getState().status).toBe('uncertain');
    const { guard, state } = guardControl();
    state.current = false;
    await first.retry(guard);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.getState().status).toBe('closed');
    // The earlier attempt is still unverified, so a fresh visit cannot submit a second order.
    expect(open({ ...SCOPE, selectionId: 'second' }).getState().status).toBe(
      'reconciliationRequired'
    );
  });
});

describe('abort after dispatch', () => {
  it('leaves the outcome unknown, discards a late success and retries the same key and body', async () => {
    const { open, fetchMock, key } = setup();
    let finishFirst: (response: Response) => void = () => undefined;
    fetchMock
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finishFirst = resolve;
          })
      )
      .mockResolvedValueOnce(Response.json({ order: CREATED }, { status: 200 }));
    const machine = open();
    const { guard, abort } = guardControl();
    const request = machine.submit(draft(), guard);
    abort();
    // The response arrives only after the abort: it is not trusted.
    finishFirst(Response.json({ order: CREATED }, { status: 201 }));
    await request;
    expect(machine.getState().status).toBe('uncertain');
    await machine.retry(guardControl().guard);
    expect(machine.getState()).toMatchObject({ status: 'created', outcome: { replayed: true } });
    expect(key).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [[, first], [, second]] = fetchMock.mock.calls as [
      [unknown, RequestInit],
      [unknown, RequestInit],
    ];
    expect(second.body).toBe(first.body);
    expect(new Headers(second.headers).get(IDEMPOTENCY_KEY_HEADER)).toBe(
      new Headers(first.headers).get(IDEMPOTENCY_KEY_HEADER)
    );
  });

  it('does not expose a late receipt after live authority retires before a render', async () => {
    const { open, fetchMock } = setup();
    let finish: (response: Response) => void = () => undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    const machine = open();
    const { guard, state } = guardControl();
    const request = machine.submit(draft(), guard);
    state.current = false;
    finish(Response.json({ order: CREATED }, { status: 201 }));
    await request;
    expect(machine.getState().status).toBe('uncertain');
    machine.close();
    expect(open().getState().status).toBe('reconciliationRequired');
  });

  it('does not turn a visit close into an unknown outcome on a later guard abort', async () => {
    const { open, fetchMock } = setup();
    fetchMock.mockImplementationOnce(() => new Promise<Response>(() => undefined));
    const machine = open();
    const { guard, abort } = guardControl();
    void machine.submit(draft(), guard);
    machine.close();
    abort();
    expect(machine.getState().status).toBe('closed');
  });
});

describe('frozen reviewed payload', () => {
  it('deep-freezes nested values', () => {
    const frozen = deepFreeze({ a: { b: [{ c: 1 }] } });
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(Object.isFrozen(frozen.a.b)).toBe(true);
    expect(Object.isFrozen(frozen.a.b[0])).toBe(true);
  });

  it('sends the original reviewed snapshot on every replay, whatever the caller does afterwards', async () => {
    const { open, fetchMock } = setup();
    fetchMock
      .mockRejectedValueOnce(new Error('TEST-ONLY lost response'))
      .mockResolvedValueOnce(Response.json({ order: ORDER }, { status: 200 }));
    const machine = open();
    const reviewed = draft();
    await machine.submit(reviewed, guardControl().guard);
    reviewed.lines[0]!.quantity = 9;
    reviewed.shippingMinor = 1;
    await machine.retry(guardControl().guard);
    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[1]).toEqual(draft());
  });
});
