import { adjustStock, ApiError, type AdjustStockOutcome, type ApiClient } from '@repo/api-client';
import {
  createStockAdjustmentPermissionKey,
  validateStockAdjustmentDraft,
} from '@/inventory/stockAdjustmentDraft';
import { createStockAdjustmentSubmission } from '@/inventory/stockAdjustmentSubmission/stockAdjustmentSubmission';
import {
  createStockAdjustmentMarkerKey,
  stockAdjustmentUncertainty,
} from '@/inventory/stockAdjustmentSubmission/uncertainty';
import type { StockAdjustmentSubmissionContext } from '@/inventory/stockAdjustmentSubmission/types';
import { resetUncertaintyDouble } from '../../utils/stockAdjustmentUncertaintyDouble';

jest.mock('@/inventory/stockAdjustmentSubmission/uncertainty', () =>
  jest.requireActual('../../utils/stockAdjustmentUncertaintyDouble').uncertaintyModuleDouble()
);

jest.mock('@repo/api-client', () => ({
  ApiError: jest.requireActual('@repo/api-client').ApiError,
  adjustStock: jest.fn(),
}));
const request = jest.mocked(adjustStock);
const scope = {
  userId: 'test-user',
  sessionId: 'test-session',
  openId: 'test-open',
  workspaceId: '00000000-0000-4000-8000-000000000001',
  variantId: '00000000-0000-4000-8000-000000000002',
};
const permissions = ['products.read', 'products.write'];
const permissionKey = createStockAdjustmentPermissionKey(permissions);
const key = 'test-stock-adjust-0001';
const client = {} as ApiClient;
function context(): StockAdjustmentSubmissionContext {
  return {
    client,
    active: true,
    scope: { ...scope },
    permissions: [...permissions],
    capability: { ...scope, permissionKey, enabled: true },
    stock: { ...scope, permissionKey, version: 3, onHand: 10, reserved: 3, available: 7 },
  };
}
function draft(ctx = context(), quantity = '-2', reason = ' Damaged packing ') {
  return validateStockAdjustmentDraft({
    scope: ctx.scope,
    permissions: ctx.permissions,
    stock: ctx.stock,
    text: { quantity, reason },
  });
}
const outcome: AdjustStockOutcome = {
  adjustment: {
    id: '00000000-0000-4000-8000-000000000003',
    variantId: scope.variantId,
    quantity: -2,
    reason: 'Damaged packing',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  variant: {
    id: scope.variantId,
    productId: '00000000-0000-4000-8000-000000000004',
    label: null,
    sku: null,
    status: 'active',
    stock: { onHand: 8, reserved: 3, available: 5 },
    version: 4,
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  replayed: false,
};
beforeEach(() => {
  resetUncertaintyDouble(stockAdjustmentUncertainty);
  request.mockReset();
  request.mockResolvedValue(outcome);
});

it('does nothing before explicit valid submit and dispatches exactly the canonical shared input', async () => {
  const owner = createStockAdjustmentSubmission();
  const actions = owner.sync(context())!;
  expect(request).not.toHaveBeenCalled();
  await expect(actions.retry()).resolves.toEqual({ status: 'inactive' });
  await expect(actions.submit(draft(), key)).resolves.toEqual({ status: 'confirmed', outcome });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith(
    client,
    { workspaceId: scope.workspaceId, variantId: scope.variantId },
    { quantity: -2, reason: 'Damaged packing' },
    { idempotencyKey: key, signal: expect.anything() }
  );
  expect(owner.needsReconciliation()).toBe(false);
  await expect(actions.submit(draft(), 'test-stock-adjust-0002')).resolves.toEqual({
    status: 'completed',
  });
  owner.sync(null);
  await expect(owner.sync(context())!.submit(draft(), 'test-stock-adjust-0002')).resolves.toEqual({
    status: 'completed',
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it.each(['capability', 'permission', 'identity', 'stock', 'inactive'] as const)(
  'does not offer an action on missing/stale %s',
  (failure) => {
    const ctx = context();
    if (failure === 'capability') ctx.capability = undefined;
    if (failure === 'permission') ctx.permissions = ['products.read'];
    if (failure === 'identity') ctx.capability!.openId = 'retired';
    if (failure === 'stock') ctx.stock!.available = 100;
    if (failure === 'inactive') ctx.active = false;
    expect(createStockAdjustmentSubmission().sync(ctx)).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  }
);

it('revalidates stale drafts, signed delta and reason, forged previews and keys before dispatch', async () => {
  const owner = createStockAdjustmentSubmission();
  const actions = owner.sync(context())!;
  await expect(actions.submit(draft(context(), '-8'), key)).resolves.toEqual({ status: 'invalid' });
  await expect(actions.submit(draft(context(), '2', 'a@b.com'), key)).resolves.toEqual({
    status: 'invalid',
  });
  await expect(actions.submit({ ...draft(), stockVersion: 2 }, key)).resolves.toEqual({
    status: 'invalid',
  });
  await expect(
    actions.submit(
      {
        ...draft(),
        preview: {
          before: { onHand: 10, reserved: 3, available: 7 },
          after: { onHand: 99, reserved: 3, available: 96 },
        },
      },
      key
    )
  ).resolves.toEqual({ status: 'invalid' });
  await expect(actions.submit(draft(), 'bad key')).resolves.toEqual({ status: 'invalidKey' });
  expect(request).not.toHaveBeenCalled();
});

it('blocks concurrent submits and only explicitly retries the unchanged canonical body/key on unknown outcome', async () => {
  let reject!: (error: Error) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      })
  );
  const owner = createStockAdjustmentSubmission();
  const actions = owner.sync(context())!;
  const candidate = draft();
  const first = actions.submit(candidate, key);
  await expect(actions.submit(candidate, key)).resolves.toEqual({ status: 'busy' });
  await expect(actions.retry()).resolves.toEqual({ status: 'busy' });
  reject(new Error('network'));
  await expect(first).resolves.toEqual({ status: 'ambiguous' });
  expect(owner.needsReconciliation()).toBe(true);
  expect(request).toHaveBeenCalledTimes(1);
  candidate.input!.reason = 'Mutated caller data';
  await expect(actions.submit(candidate, 'test-stock-adjust-0002')).resolves.toEqual({
    status: 'reconcile',
  });
  const replay: AdjustStockOutcome = {
    ...outcome,
    replayed: true,
    variant: { ...outcome.variant, version: 9, stock: { onHand: 20, reserved: 4, available: 16 } },
  };
  request.mockResolvedValueOnce(replay);
  await expect(actions.retry()).resolves.toEqual({ status: 'confirmed', outcome: replay });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1]!.slice(0, 3)).toEqual([
    client,
    { workspaceId: scope.workspaceId, variantId: scope.variantId },
    { quantity: -2, reason: 'Damaged packing' },
  ]);
  expect(request.mock.calls[1]![3].idempotencyKey).toBe(key);
  expect(owner.needsReconciliation()).toBe(false);
});

it.each([
  [401, 'unauthenticated', 'denied'],
  [403, 'forbidden', 'denied'],
  [404, 'not_found', 'denied'],
  [409, 'stock_conflict', 'stockConflict'],
  [422, 'validation_failed', 'rejected'],
  [409, 'idempotency_conflict', 'reconcile'],
  [503, 'service_unavailable', 'ambiguous'],
])('maps first response %s/%s conservatively', async (status, code, expected) => {
  const owner = createStockAdjustmentSubmission();
  const actions = owner.sync(context())!;
  request.mockRejectedValueOnce(new ApiError(Number(status), String(code), 'private'));
  await expect(actions.submit(draft(), key)).resolves.toEqual({ status: expected });
  expect(owner.needsReconciliation()).toBe(expected === 'reconcile' || expected === 'ambiguous');
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([
  [403, 'forbidden'],
  [409, 'stock_conflict'],
  [422, 'validation_failed'],
  [409, 'idempotency_conflict'],
])('does not resolve the original unknown result from retry refusal %s', async (status, code) => {
  const owner = createStockAdjustmentSubmission();
  const actions = owner.sync(context())!;
  request
    .mockRejectedValueOnce(new Error('connection lost'))
    .mockRejectedValueOnce(new ApiError(Number(status), String(code), 'private'));
  await expect(actions.submit(draft(), key)).resolves.toEqual({ status: 'ambiguous' });
  await expect(actions.retry()).resolves.toEqual({ status: 'reconcile' });
  expect(owner.needsReconciliation()).toBe(true);
  await expect(actions.submit(draft(), 'test-stock-adjust-0002')).resolves.toEqual({
    status: 'reconcile',
  });
  expect(request).toHaveBeenCalledTimes(2);
});

it.each([
  'session',
  'user',
  'workspace',
  'variant',
  'open',
  'permission',
  'capability',
  'transport',
  'stock',
] as const)('retires pending attempts and old handles on %s change', async (change) => {
  const ctx = context();
  const owner = createStockAdjustmentSubmission();
  const actions = owner.sync(ctx)!;
  let finish!: (response: AdjustStockOutcome) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const pending = actions.submit(draft(ctx), key);
  const signal = request.mock.calls[0]![3].signal!;
  const next = context();
  if (change === 'session') next.scope.sessionId = 'new-session';
  if (change === 'user') next.scope.userId = 'new-user';
  if (change === 'workspace') next.scope.workspaceId = '00000000-0000-4000-8000-000000000005';
  if (change === 'variant') next.scope.variantId = '00000000-0000-4000-8000-000000000006';
  if (change === 'open') next.scope.openId = 'new-open';
  if (change === 'permission') next.permissions = ['products.read'];
  if (change === 'capability') next.capability = undefined;
  if (change === 'transport') next.client = {} as ApiClient;
  if (change === 'stock') next.stock!.version += 1;
  owner.sync(next);
  expect(signal.aborted).toBe(true);
  finish(outcome);
  await expect(pending).resolves.toEqual({ status: 'inactive' });
  expect(owner.needsReconciliation()).toBe(true);
  await expect(actions.retry()).resolves.toEqual({ status: 'inactive' });
  await expect(owner.sync(context())!.submit(draft(), 'test-stock-adjust-0002')).resolves.toEqual({
    status: 'reconcile',
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it('requires the current actual version and retires ordinary stale callbacks without a pending attempt', async () => {
  const owner = createStockAdjustmentSubmission();
  const old = owner.sync(context())!;
  const next = context();
  next.stock!.version += 1;
  const current = owner.sync(next)!;
  await expect(old.submit(draft(), key)).resolves.toEqual({ status: 'inactive' });
  await expect(current.submit(draft(), key)).resolves.toEqual({ status: 'invalid' });
  await expect(current.submit(draft(next), key)).resolves.toEqual({ status: 'confirmed', outcome });
});

it('does not let a transport or permission change clear a completed opening', async () => {
  const owner = createStockAdjustmentSubmission();
  await expect(owner.sync(context())!.submit(draft(), key)).resolves.toEqual({
    status: 'confirmed',
    outcome,
  });
  const next = context();
  next.client = {} as ApiClient;
  next.permissions = [...permissions, 'orders.read'];
  const nextPermissionKey = createStockAdjustmentPermissionKey(next.permissions);
  next.stock!.permissionKey = nextPermissionKey;
  next.capability!.permissionKey = nextPermissionKey;
  await expect(owner.sync(next)!.submit(draft(next), 'test-stock-adjust-0002')).resolves.toEqual({
    status: 'completed',
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it('uses the real typed HTTP client and treats malformed success as unknown until explicit same-key replay', async () => {
  const actual = jest.requireActual<typeof import('@repo/api-client')>('@repo/api-client');
  request.mockImplementation(actual.adjustStock);
  const wire = { adjustment: outcome.adjustment, variant: outcome.variant };
  const later = {
    ...wire,
    variant: { ...wire.variant, version: 7, stock: { onHand: 13, reserved: 5, available: 8 } },
  };
  const fetchMock = jest
    .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
    .mockResolvedValueOnce(
      Response.json({ ...wire, adjustment: { ...wire.adjustment, quantity: 99 } }, { status: 201 })
    )
    .mockResolvedValueOnce(Response.json(later, { status: 200 }));
  const ctx = context();
  ctx.client = actual.createApiClient('http://api.test', { fetch: fetchMock });
  const owner = createStockAdjustmentSubmission();
  const actions = owner.sync(ctx)!;
  await expect(actions.submit(draft(ctx), key)).resolves.toEqual({ status: 'ambiguous' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(owner.needsReconciliation()).toBe(true);
  await expect(actions.retry()).resolves.toEqual({
    status: 'confirmed',
    outcome: { ...later, replayed: true },
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  for (const [url, init] of fetchMock.mock.calls) {
    expect(String(url)).toBe(
      `http://api.test/api/workspaces/${scope.workspaceId}/products/variants/${scope.variantId}/stock-adjustments`
    );
    expect(new Headers(init?.headers).get('Idempotency-Key')).toBe(key);
    expect(JSON.parse(String(init?.body))).toEqual({ quantity: -2, reason: 'Damaged packing' });
    expect(init?.cache).toBe('no-store');
    expect(init?.signal).toBeTruthy();
  }
});

/** A fully consistent context for a different session, opening, variant or account. */
function replaced(patch: Partial<typeof scope>) {
  const ctx = context();
  Object.assign(ctx.scope, patch);
  Object.assign(ctx.stock!, patch);
  Object.assign(ctx.capability!, patch);
  return ctx;
}

describe('runtime uncertainty marker', () => {
  const markerKey = () => createStockAdjustmentMarkerKey(scope);

  it('is opaque, set when the key is committed, and cleared only by a definitive answer', async () => {
    const owner = createStockAdjustmentSubmission();
    const actions = owner.sync(context())!;
    request.mockRejectedValueOnce(new Error('connection lost'));
    await expect(actions.submit(draft(), key)).resolves.toEqual({ status: 'ambiguous' });
    expect(stockAdjustmentUncertainty.has(markerKey())).toBe(true);
    expect(markerKey()).toBe(JSON.stringify([scope.userId, scope.workspaceId, scope.variantId]));
    request.mockResolvedValueOnce(outcome);
    await expect(actions.retry()).resolves.toMatchObject({ status: 'confirmed' });
    expect(stockAdjustmentUncertainty.has(markerKey())).toBe(false);
  });

  it('clears the marker after a definitive refusal of the first send', async () => {
    const owner = createStockAdjustmentSubmission();
    const actions = owner.sync(context())!;
    request.mockRejectedValueOnce(new ApiError(409, 'stock_conflict', 'private'));
    await expect(actions.submit(draft(), key)).resolves.toEqual({ status: 'stockConflict' });
    expect(stockAdjustmentUncertainty.has(markerKey())).toBe(false);
  });

  it('marks an attempt while it is in flight, before any answer', async () => {
    const owner = createStockAdjustmentSubmission();
    const actions = owner.sync(context())!;
    request.mockImplementationOnce(() => new Promise(() => undefined));
    void actions.submit(draft(), key);
    expect(stockAdjustmentUncertainty.has(markerKey())).toBe(true);
    actions.close();
    expect(stockAdjustmentUncertainty.has(markerKey())).toBe(true);
  });

  it.each(['session', 'transport', 'open', 'owner'] as const)(
    'still blocks a fresh adjustment of that variant after a %s replacement and sends nothing',
    async (replacement) => {
      const first = createStockAdjustmentSubmission();
      request.mockRejectedValueOnce(new Error('connection lost'));
      await expect(first.sync(context())!.submit(draft(), key)).resolves.toEqual({
        status: 'ambiguous',
      });
      const next =
        replacement === 'session'
          ? replaced({ sessionId: 'replacement-session' })
          : replacement === 'open'
            ? replaced({ openId: 'replacement-open' })
            : context();
      if (replacement === 'transport') next.client = {} as ApiClient;
      const owner = replacement === 'owner' ? createStockAdjustmentSubmission() : first;
      const actions = owner.sync(next)!;
      expect(owner.needsReconciliation(next.scope)).toBe(true);
      await expect(actions.submit(draft(next), 'test-stock-adjust-0002')).resolves.toEqual({
        status: 'reconcile',
      });
      await expect(actions.retry()).resolves.toEqual({ status: 'reconcile' });
      expect(request).toHaveBeenCalledTimes(1);
    }
  );

  it('does not block another variant or another account', async () => {
    const first = createStockAdjustmentSubmission();
    request.mockRejectedValueOnce(new Error('connection lost'));
    await first.sync(context())!.submit(draft(), key);
    const otherVariant = replaced({ variantId: '00000000-0000-4000-8000-000000000006' });
    const owner = createStockAdjustmentSubmission();
    expect(owner.needsReconciliation(otherVariant.scope)).toBe(false);
    await expect(
      owner.sync(otherVariant)!.submit(draft(otherVariant), 'test-stock-adjust-0003')
    ).resolves.toMatchObject({ status: 'confirmed' });
    const otherAccount = replaced({ userId: 'other-account' });
    expect(owner.needsReconciliation(otherAccount.scope)).toBe(false);
  });
});
