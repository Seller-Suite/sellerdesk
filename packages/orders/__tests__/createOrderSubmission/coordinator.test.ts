import { createApiClient } from '@repo/api-client';
import { IDEMPOTENCY_KEY_HEADER, type CreateManualOrderInput } from '@repo/contracts';
import { captureDraftOwner, composeManualOrder } from '../../src/createOrderDraftComposition';
import { createOrderSubmission } from '../../src/createOrderSubmission';
import type { SubmissionScope } from '../../src/createOrderSubmission/types';
import {
  buildPublicOrder,
  USER_ID,
  WORKSPACE_ID,
  SECOND_USER_ID,
  SECOND_WORKSPACE_ID,
} from '../utils/orderFixtures';

// A replay may have advanced; a fresh 201 must match the actual database insertion state.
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

// Supply a new editable draft on every call.
function draft(): CreateManualOrderInput {
  return {
    customerId: ORDER.customerId,
    shippingMinor: 6000,
    shippingAddress: { ...ORDER.shippingAddress! },
    lines: [{ variantId: ORDER.items[0]!.variantId, quantity: 2, discountMinor: 0 }],
  };
}

// Exercise the real typed client over a mock transport only.
function setup(scope = SCOPE) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
  const key = jest.fn(() => 'TEST-ONLY-key');
  const coordinator = createOrderSubmission();
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  // Open a replacement visit with the same in-memory reconciliation history.
  function open(next: SubmissionScope) {
    return coordinator.open(client, next, key);
  }
  return { machine: open(scope), open, key, fetchMock };
}

it.each([
  { writeAccess: false },
  { permissions: ['orders.read'] as const },
  { userId: '' },
  { sessionId: ' ' },
  { workspaceId: '' },
  { openId: '' },
  { selectionId: '' },
  { customerId: '' },
])('requires explicit authority %j', async (change) => {
  const { machine, key } = setup({ ...SCOPE, ...change });
  await machine.submit(draft());
  expect(machine.getState().status).toBe('closed');
  expect(key).not.toHaveBeenCalled();
});

it('rejects missing or guest identities, invalid lines and injected server fields before key allocation', async () => {
  const { machine, key, fetchMock } = setup();
  for (const change of [
    { customerId: undefined },
    { customerId: 'guest' },
    { customerId: '00000000-0000-0000-0000-000000000000' },
    { customerId: 'ffffffff-ffff-ffff-ffff-ffffffffffff' },
    { lines: [] },
    { status: 'paid' },
    { shippingAddress: undefined },
  ]) {
    // Deliberately pass malformed boundary data.
    await machine.submit({ ...draft(), ...change } as CreateManualOrderInput);
    expect(machine.getState().status).toBe('invalid');
  }
  expect(key).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('fails closed on unusable keys', async () => {
  const { machine, key, fetchMock } = setup();
  key.mockReturnValueOnce('bad key').mockImplementationOnce(() => {
    throw new Error();
  });
  await machine.submit(draft());
  expect(machine.getState().status).toBe('keyUnavailable');
  await machine.submit(draft());
  expect(machine.getState().status).toBe('keyUnavailable');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('locks the original nested payload across ambiguous responses and explicit retries', async () => {
  const { machine, key, fetchMock } = setup();
  fetchMock
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json({ order: ORDER }));
  const input = draft();
  await machine.submit(input);
  input.lines[0]!.quantity = 4;
  input.shippingAddress!.city = 'Changed';
  await machine.submit(input);
  expect(machine.getState().status).toBe('uncertain');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await machine.retry();
  expect(machine.getState().status).toBe('uncertain');
  await machine.retry();
  expect(machine.getState()).toEqual({
    status: 'created',
    outcome: { order: ORDER, replayed: true },
  });
  expect(key).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  for (const [url, init] of fetchMock.mock.calls) {
    expect(String(url)).toBe('http://api.test/api/workspaces/' + WORKSPACE_ID + '/orders');
    expect(JSON.parse(String(init?.body))).toEqual(draft());
    expect(new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER)).toBe('TEST-ONLY-key');
  }
});

it('allows only one request through completion', async () => {
  const { machine, fetchMock } = setup();
  fetchMock.mockResolvedValueOnce(Response.json({ order: CREATED }, { status: 201 }));
  machine.updateScope({ ...SCOPE });
  const first = machine.submit(draft());
  expect(machine.getState().status).toBe('submitting');
  await Promise.all([machine.submit(draft()), machine.retry(), first]);
  await machine.submit(draft());
  expect(machine.getState()).toEqual({
    status: 'created',
    outcome: { order: CREATED, replayed: false },
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([
  { sessionId: 'new' },
  { userId: SECOND_USER_ID },
  { workspaceId: SECOND_WORKSPACE_ID },
  { permissions: [] },
  { writeAccess: false },
  { openId: 'new' },
  { selectionId: 'other' },
  { customerId: SECOND_USER_ID },
  null,
])('aborts and discards stale responses for %j', async (change) => {
  const { machine, fetchMock } = setup();
  if (change) fetchMock.mockResolvedValueOnce(Response.json({ order: ORDER }));
  else fetchMock.mockRejectedValueOnce(new Error());
  const first = machine.submit(draft());
  machine.updateScope(change ? { ...SCOPE, ...change } : null);
  expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  await first;
  machine.updateScope(SCOPE);
  await machine.retry();
  await machine.submit(draft());
  expect(machine.getState().status).toBe('closed');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('never retries a definitive refusal', async () => {
  const { machine, fetchMock } = setup();
  fetchMock.mockResolvedValueOnce(Response.json({}, { status: 403 }));
  await machine.submit(draft());
  await machine.retry();
  expect(machine.getState()).toEqual({ status: 'rejected', httpStatus: 403 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('honours closure during key allocation', async () => {
  const { machine, key, fetchMock } = setup();
  key.mockImplementationOnce(() => {
    machine.close();
    return 'TEST-ONLY-key';
  });
  await machine.submit(draft());
  expect(machine.getState().status).toBe('closed');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('respects the server write gate despite local permission', async () => {
  const { machine, fetchMock } = setup();
  fetchMock.mockResolvedValueOnce(
    Response.json(
      { error: { code: 'service_unavailable', message: 'TEST-ONLY disabled' } },
      { status: 503 }
    )
  );
  await machine.submit(draft());
  await machine.retry();
  expect(machine.getState()).toEqual({ status: 'rejected', httpStatus: 503 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('accepts the composed shared contract only for the selected customer', async () => {
  const { machine, key, fetchMock } = setup();
  const scope = { ...SCOPE, currency: ORDER.currency };
  const input = draft();
  const result = composeManualOrder(scope, {
    owner: captureDraftOwner(scope),
    lines: input.lines,
    shippingMinor: input.shippingMinor,
    shippingAddress: ORDER.shippingAddress,
    fulfilmentMethod: 'courier',
    notes: ' private ',
  });
  if (!result.ok) throw new Error(result.field);
  await machine.submit({ ...result.input, customerId: SECOND_USER_ID });
  expect(machine.getState()).toEqual({ status: 'invalid' });
  expect(key).not.toHaveBeenCalled();
  fetchMock.mockResolvedValueOnce(
    Response.json({ order: { ...CREATED, notes: 'private' } }, { status: 201 })
  );
  await machine.submit(result.input);
  expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
    ...input,
    currency: ORDER.currency,
    notes: 'private',
  });
  expect(machine.getState().status).toBe('created');
});

it.each([401, 403, 404])(
  'retires an ambiguous visit after actual %s and only permits external reconciliation under a new authorised opening',
  async (status) => {
    const { machine, open, key, fetchMock } = setup();
    key.mockReturnValueOnce('TEST-first').mockReturnValueOnce('TEST-second');
    fetchMock
      .mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce(Response.json({}, { status }))
      .mockResolvedValueOnce(
        Response.json({ order: { ...CREATED, notes: 'edited' } }, { status: 201 })
      );
    await machine.submit({ ...draft(), notes: 'private data' });
    await machine.retry();
    expect(machine.getState()).toEqual({ status: 'closed' });
    const edited = { ...draft(), notes: 'edited' };
    machine.reconcile('verifiedNotCreated');
    await machine.submit(edited);
    await machine.retry();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const denied = open({ ...SCOPE, permissions: [] });
    denied.reconcile('verifiedNotCreated');
    expect(denied.getState().status).toBe('closed');
    const reopened = open({ ...SCOPE, sessionId: 'fresh-session', openId: 'fresh-open' });
    expect(reopened.getState()).toEqual({ status: 'reconciliationRequired' });
    await reopened.submit(edited);
    await reopened.retry();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    reopened.reconcile('verifiedNotCreated');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await reopened.submit(edited);
    expect(reopened.getState().status).toBe('created');
    expect(
      fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER))
    ).toEqual(['TEST-first', 'TEST-first', 'TEST-second']);
    expect(
      fetchMock.mock.calls.slice(0, 2).map(([, init]) => JSON.parse(String(init?.body)).notes)
    ).toEqual(['private data', 'private data']);
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body)).notes).toBe('edited');
  }
);

it('blocks A after A to B to A, including stale reconciliation and retries', async () => {
  const { machine, open, fetchMock, key } = setup();
  fetchMock.mockRejectedValueOnce(new Error());
  await machine.submit({ ...draft(), notes: 'private' });
  const other = open({ ...SCOPE, selectionId: 'second', customerId: SECOND_USER_ID });
  expect(other.getState()).toEqual({ status: 'reconciliationRequired' });
  await other.retry();
  await other.submit({ ...draft(), customerId: SECOND_USER_ID });
  expect(other.getState().status).toBe('reconciliationRequired');
  expect(key).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const back = open({ ...SCOPE, selectionId: 'third' });
  machine.reconcile('verifiedNotCreated');
  await machine.retry();
  await back.submit(draft());
  await back.retry();
  expect(back.getState()).toEqual({ status: 'reconciliationRequired' });
  expect(key).toHaveBeenCalledTimes(1);
  back.reconcile('verifiedCreated');
  expect(back.getState()).toEqual({ status: 'closed' });
  expect(open({ ...SCOPE, openId: 'new' }).getState()).toEqual({ status: 'ready' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

// Draft for the second customer, never the one whose attempt is unresolved.
function otherDraft(): CreateManualOrderInput {
  return { ...draft(), customerId: SECOND_USER_ID };
}

it.each([
  { label: 'an ambiguous failure', pendingRequest: false },
  { label: 'a request still in flight', pendingRequest: true },
])(
  'blocks another customer in the same opening after $label, without a key or request',
  async ({ pendingRequest }) => {
    const { machine, open, fetchMock, key } = setup();
    let first: Promise<void> | undefined;
    if (pendingRequest) {
      fetchMock.mockReturnValueOnce(new Promise<Response>(() => undefined));
      first = machine.submit(draft());
    } else {
      fetchMock.mockRejectedValueOnce(new Error());
      await machine.submit(draft());
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The host closes the visit on a temporary readiness loss; only the opening survives.
    machine.close();
    const other = open({ ...SCOPE, selectionId: 'second', customerId: SECOND_USER_ID });
    expect(other.getState()).toEqual({ status: 'reconciliationRequired' });
    await other.submit(otherDraft());
    await other.retry();
    other.reconcile('verifiedNotCreated');
    other.reconcile('verifiedCreated');
    await other.submit(otherDraft());
    expect(other.getState()).toEqual({ status: 'reconciliationRequired' });
    expect(key).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(open({ ...SCOPE, selectionId: 'again' }).getState()).toEqual({
      status: 'reconciliationRequired',
    });
    void first;
  }
);

it('lets only the original customer clear the opening, then requires an explicit new submission', async () => {
  const { machine, open, fetchMock, key } = setup();
  key.mockReturnValueOnce('TEST-first').mockReturnValueOnce('TEST-second');
  fetchMock
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(Response.json({ order: CREATED }, { status: 201 }));
  await machine.submit(draft());
  machine.close();
  const other = open({ ...SCOPE, selectionId: 'second', customerId: SECOND_USER_ID });
  other.reconcile('verifiedNotCreated');
  expect(other.getState()).toEqual({ status: 'reconciliationRequired' });
  const original = open({ ...SCOPE, selectionId: 'third' });
  expect(original.getState()).toEqual({ status: 'reconciliationRequired' });
  original.reconcile('verifiedNotCreated');
  // Clearing the marker dispatches nothing.
  expect(original.getState()).toEqual({ status: 'ready' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(open({ ...SCOPE, selectionId: 'fourth', customerId: SECOND_USER_ID }).getState()).toEqual({
    status: 'ready',
  });
  const explicit = open({ ...SCOPE, selectionId: 'fifth' });
  await explicit.submit(draft());
  expect(explicit.getState().status).toBe('created');
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(
    fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER))
  ).toEqual(['TEST-first', 'TEST-second']);
});

it('completes the whole opening for every customer after the original outcome is verified created', async () => {
  const { machine, open, fetchMock, key } = setup();
  fetchMock.mockRejectedValueOnce(new Error());
  await machine.submit(draft());
  machine.close();
  open({ ...SCOPE, selectionId: 'second' }).reconcile('verifiedCreated');
  for (const customerId of [ORDER.customerId, SECOND_USER_ID, WORKSPACE_ID]) {
    const returned = open({ ...SCOPE, selectionId: customerId, customerId });
    expect(returned.getState()).toEqual({ status: 'completed' });
    await returned.submit({ ...draft(), customerId });
    returned.reconcile('verifiedNotCreated');
    expect(returned.getState()).toEqual({ status: 'completed' });
  }
  expect(key).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([
  { label: 'a new selection', change: { selectionId: 'second' } },
  { label: 'the same selection', change: {} },
  { label: 'another customer', change: { selectionId: 'second', customerId: SECOND_USER_ID } },
  { label: 'a refreshed session', change: { sessionId: 'refreshed' } },
])(
  'never creates a second order for the same opening after success: $label',
  async ({ change }) => {
    const { machine, open, fetchMock, key } = setup();
    fetchMock.mockResolvedValueOnce(Response.json({ order: CREATED }, { status: 201 }));
    await machine.submit(draft());
    expect(machine.getState().status).toBe('created');
    // Temporary readiness loss or a host unmount closes the visit; the opening stays complete.
    machine.close();
    const returned = open({ ...SCOPE, ...change });
    expect(returned.getState()).toEqual({ status: 'completed' });
    await returned.submit(draft());
    await returned.retry();
    returned.reconcile('verifiedNotCreated');
    expect(returned.getState()).toEqual({ status: 'completed' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(key).toHaveBeenCalledTimes(1);
  }
);

it('permits a fresh opening or another account after success', async () => {
  const { machine, open, fetchMock } = setup();
  fetchMock.mockResolvedValueOnce(Response.json({ order: CREATED }, { status: 201 }));
  await machine.submit(draft());
  expect(open({ ...SCOPE, openId: 'fresh' }).getState()).toEqual({ status: 'ready' });
  expect(open({ ...SCOPE, userId: SECOND_USER_ID }).getState()).toEqual({ status: 'ready' });
  expect(open({ ...SCOPE, workspaceId: SECOND_WORKSPACE_ID }).getState()).toEqual({
    status: 'ready',
  });
});

it('keeps an uncertain reconciliation across a completed opening and a fresh one', async () => {
  const { machine, open, fetchMock } = setup();
  fetchMock.mockRejectedValueOnce(new Error());
  await machine.submit(draft());
  expect(machine.getState().status).toBe('uncertain');
  machine.close();
  const fresh = open({ ...SCOPE, openId: 'fresh' });
  expect(fresh.getState()).toEqual({ status: 'reconciliationRequired' });
  await fresh.submit(draft());
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fresh.reconcile('verifiedCreated');
  expect(open({ ...SCOPE, openId: 'fresh', selectionId: 'again' }).getState()).toEqual({
    status: 'completed',
  });
  expect(open({ ...SCOPE, openId: 'later' }).getState()).toEqual({ status: 'ready' });
});

it('completes the opening that made the uncertain attempt when another opening verifies it created', async () => {
  const { machine, open, fetchMock } = setup();
  fetchMock.mockRejectedValueOnce(new Error());
  await machine.submit(draft());
  machine.close();
  const verifier = open({ ...SCOPE, openId: 'verifier' });
  expect(verifier.getState()).toEqual({ status: 'reconciliationRequired' });
  verifier.reconcile('verifiedCreated');
  const original = open({ ...SCOPE, selectionId: 'again' });
  expect(original.getState()).toEqual({ status: 'completed' });
  await original.submit(draft());
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(open({ ...SCOPE, openId: 'fresh' }).getState()).toEqual({ status: 'ready' });
});

it('lets the opening that made an uncertain attempt continue after another verifies nothing was created', async () => {
  const { machine, open, fetchMock } = setup();
  fetchMock.mockRejectedValueOnce(new Error());
  await machine.submit(draft());
  machine.close();
  open({ ...SCOPE, openId: 'verifier' }).reconcile('verifiedNotCreated');
  expect(open({ ...SCOPE, selectionId: 'again' }).getState()).toEqual({ status: 'ready' });
});

it.each([
  null,
  { permissions: [] },
  { writeAccess: false },
  { sessionId: 'other' },
  { selectionId: 'new' },
])('keeps only a reconciliation marker after interrupted request %j', async (change) => {
  const { machine, open, fetchMock } = setup();
  fetchMock.mockResolvedValueOnce(Response.json({ order: CREATED }, { status: 201 }));
  const first = machine.submit({ ...draft(), notes: 'private' });
  if (change) machine.updateScope({ ...SCOPE, ...change });
  else machine.close();
  expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  await first;
  expect(machine.getState()).toEqual({ status: 'closed' });
  const denied = open({ ...SCOPE, permissions: [] });
  denied.reconcile('verifiedNotCreated');
  expect(denied.getState()).toEqual({ status: 'closed' });
  expect(open({ ...SCOPE, userId: SECOND_USER_ID }).getState().status).toBe('ready');
  expect(open({ ...SCOPE, workspaceId: SECOND_WORKSPACE_ID }).getState().status).toBe('ready');
  const reopened = open({ ...SCOPE, sessionId: 'refreshed', openId: 'new' });
  await reopened.retry();
  await reopened.submit(draft());
  expect(reopened.getState()).toEqual({ status: 'reconciliationRequired' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  reopened.reconcile('verifiedNotCreated');
  expect(reopened.getState()).toEqual({ status: 'ready' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('observes the exact order-independent permission set and retires a pending visit on any change', async () => {
  const scope: SubmissionScope = {
    ...SCOPE,
    permissions: ['orders.create', 'orders.read', 'products.read', 'inbox.read'],
  };
  const { machine, open, fetchMock } = setup(scope);
  machine.updateScope({ ...scope, permissions: [...scope.permissions].reverse() });
  expect(machine.getState().status).toBe('ready');
  fetchMock.mockResolvedValueOnce(Response.json({ order: CREATED }, { status: 201 }));
  const pending = machine.submit(draft());
  machine.updateScope({
    ...scope,
    permissions: scope.permissions.filter((permission) => permission !== 'inbox.read'),
  });
  await pending;
  expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(machine.getState()).toEqual({ status: 'closed' });
  const replacement = open(scope);
  expect(replacement.getState().status).toBe('reconciliationRequired');
  await machine.retry();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([
  { status: 'processing' },
  { version: 3 },
  { fulfilmentStatus: 'packed' },
  { returnStatus: 'requested' },
  { paymentStatus: 'paid' },
  { customerId: SECOND_USER_ID },
  { conversationId: SECOND_USER_ID },
  { fulfilmentMethod: 'local_delivery' },
  { shippingAddress: { ...CREATED.shippingAddress!, city: 'Wrong city' } },
  { shippingAddress: null },
  { notes: 'unrelated' },
  { items: [{ ...CREATED.items[0]!, variantId: SECOND_USER_ID }] },
  { items: [{ ...CREATED.items[0]!, quantity: 3 }] },
  { items: [{ ...CREATED.items[0]!, discountMinor: 1 }] },
  { totals: { ...CREATED.totals, shippingMinor: 7000 } },
  { orderNumber: 'unrelated' },
] as const)('treats a schema-valid but uncorrelated 201 as uncertain: %j', async (override) => {
  const { machine, fetchMock } = setup();
  fetchMock.mockResolvedValueOnce(
    Response.json({ order: { ...CREATED, ...override } }, { status: 201 })
  );
  await machine.submit(draft());
  expect(machine.getState()).toEqual({ status: 'uncertain' });
  await machine.submit(draft());
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('accepts an evolved replay with edited notes and lifecycle, but not an immutable snapshot mismatch', async () => {
  const { machine, fetchMock, key } = setup();
  fetchMock
    .mockResolvedValueOnce(Response.json({ order: { ...ORDER, customerId: SECOND_USER_ID } }))
    .mockResolvedValueOnce(
      Response.json({
        order: { ...ORDER, notes: 'edited later', version: 6, paymentStatus: 'paid' },
      })
    );
  await machine.submit({ ...draft(), notes: 'submitted notes' });
  expect(machine.getState()).toEqual({ status: 'uncertain' });
  await machine.retry();
  expect(machine.getState()).toEqual({
    status: 'created',
    outcome: {
      order: { ...ORDER, notes: 'edited later', version: 6, paymentStatus: 'paid' },
      replayed: true,
    },
  });
  expect(key).toHaveBeenCalledTimes(1);
  expect(
    fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER))
  ).toEqual(['TEST-ONLY-key', 'TEST-ONLY-key']);
});

it('requires the requested currency and explicit price overrides, not an estimated catalog price', async () => {
  const { machine, fetchMock } = setup();
  const input = {
    ...draft(),
    currency: 'INR' as const,
    lines: [{ ...draft().lines[0]!, unitPriceMinor: 30000 }],
  };
  fetchMock.mockResolvedValueOnce(Response.json({ order: CREATED }, { status: 201 }));
  await machine.submit(input);
  expect(machine.getState().status).toBe('uncertain');
  const actual = {
    ...CREATED,
    items: [
      {
        ...CREATED.items[0]!,
        unitPriceMinor: 30000,
        grossMinor: 60000,
        netMinor: 60000,
        taxMinor: 3000,
        totalMinor: 63000,
      },
    ],
    totals: { ...CREATED.totals, subtotalMinor: 60000, taxMinor: 3000, totalMinor: 69000 },
  };
  fetchMock.mockResolvedValueOnce(Response.json({ order: actual }, { status: 201 }));
  await machine.retry();
  expect(machine.getState()).toEqual({
    status: 'created',
    outcome: { order: actual, replayed: false },
  });
});

it('accepts the zero-total initial paid order and the server price when no override was requested', async () => {
  const { machine, fetchMock } = setup();
  const input = { ...draft(), shippingMinor: 0 };
  const zero = {
    ...CREATED,
    paymentStatus: 'paid',
    items: [
      {
        ...CREATED.items[0]!,
        unitPriceMinor: 0,
        grossMinor: 0,
        netMinor: 0,
        taxMinor: 0,
        totalMinor: 0,
      },
    ],
    totals: { subtotalMinor: 0, discountMinor: 0, taxMinor: 0, shippingMinor: 0, totalMinor: 0 },
  };
  fetchMock.mockResolvedValueOnce(Response.json({ order: zero }, { status: 201 }));
  await machine.submit(input);
  expect(machine.getState()).toEqual({
    status: 'created',
    outcome: { order: zero, replayed: false },
  });
});

it.each(['pickup', 'counter'] as const)(
  'does not accept a %s receipt with a shipping address or mismatched method',
  async (fulfilmentMethod) => {
    const { machine, fetchMock } = setup();
    const { shippingAddress: _address, ...rest } = draft();
    const input = { ...rest, fulfilmentMethod };
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ order: { ...CREATED, fulfilmentMethod } }, { status: 201 })
      )
      .mockResolvedValueOnce(
        Response.json({ order: { ...CREATED, shippingAddress: null, fulfilmentMethod: 'courier' } })
      )
      .mockResolvedValueOnce(
        Response.json({ order: { ...CREATED, shippingAddress: null, fulfilmentMethod } })
      );
    await machine.submit(input);
    expect(machine.getState().status).toBe('uncertain');
    await machine.retry();
    expect(machine.getState().status).toBe('uncertain');
    await machine.retry();
    expect(machine.getState().status).toBe('created');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).not.toHaveProperty(
      'shippingAddress'
    );
  }
);

it('correlates the exact immutable order of lines returned by position, not UUID order', async () => {
  const { machine, fetchMock } = setup();
  const first = { ...CREATED.items[0]! };
  const second = {
    ...first,
    lineId: SECOND_WORKSPACE_ID,
    variantId: SECOND_USER_ID,
  };
  const input = {
    ...draft(),
    lines: [
      { variantId: first.variantId, quantity: first.quantity, discountMinor: first.discountMinor },
      {
        variantId: second.variantId,
        quantity: second.quantity,
        discountMinor: second.discountMinor,
      },
    ],
  };
  const order = {
    ...CREATED,
    items: [first, second],
    totals: {
      subtotalMinor: 199600,
      discountMinor: 0,
      taxMinor: 9980,
      shippingMinor: 6000,
      totalMinor: 215580,
    },
  };
  fetchMock
    .mockResolvedValueOnce(
      Response.json({ order: { ...order, items: [second, first] } }, { status: 201 })
    )
    .mockResolvedValueOnce(Response.json({ order }));
  await machine.submit(input);
  expect(machine.getState().status).toBe('uncertain');
  await machine.retry();
  expect(machine.getState()).toEqual({ status: 'created', outcome: { order, replayed: true } });
});

it('returns detached created snapshots so a consumer cannot change the stored receipt', async () => {
  const { machine, fetchMock } = setup();
  fetchMock.mockResolvedValueOnce(Response.json({ order: CREATED }, { status: 201 }));
  await machine.submit(draft());
  const original = machine.getState();
  if (original.status !== 'created') throw new Error('Expected a receipt');
  original.outcome.order.notes = 'changed';
  original.outcome.order.items[0]!.quantity = 99;
  expect(machine.getState()).toEqual({
    status: 'created',
    outcome: { order: CREATED, replayed: false },
  });
});

it('clears a confirmed result on close without creating an unresolved marker', async () => {
  const { machine, open, fetchMock } = setup();
  fetchMock.mockResolvedValueOnce(Response.json({ order: ORDER }));
  await machine.submit(draft());
  machine.close();
  expect(machine.getState()).toEqual({ status: 'closed' });
  // The same opening is complete, but no uncertain-order marker was left for a fresh one.
  expect(open(SCOPE).getState()).toEqual({ status: 'completed' });
  expect(open({ ...SCOPE, openId: 'fresh' }).getState()).toEqual({ status: 'ready' });
});
