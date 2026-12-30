import {
  ORDER_NOTES_MAX_LENGTH,
  ORDER_LINES_MAX,
  createManualOrderInputSchema,
} from '@repo/contracts';
import { captureDraftOwner, composeManualOrder } from '../../src/createOrderDraftComposition';
import type { DraftScope, ManualOrderDraft } from '../../src/createOrderDraftComposition/types';
import {
  buildPublicOrder,
  USER_ID,
  WORKSPACE_ID,
  SECOND_WORKSPACE_ID,
  SECOND_USER_ID,
} from '../utils/orderFixtures';

const ORDER = buildPublicOrder();
const SCOPE: DraftScope = {
  sessionId: 'session',
  openId: 'open',
  selectionId: 'selection',
  userId: USER_ID,
  workspaceId: WORKSPACE_ID,
  customerId: ORDER.customerId,
  currency: ORDER.currency,
  permissions: ['orders.create'],
};
const LINE = { variantId: ORDER.items[0]!.variantId, quantity: 2, discountMinor: 0 };

// Build a synthetic draft with independent mutable address and line data.
function draft(overrides: Partial<ManualOrderDraft> = {}): ManualOrderDraft {
  return {
    owner: captureDraftOwner(SCOPE),
    lines: [{ ...LINE }],
    shippingMinor: 6000,
    fulfilmentMethod: 'courier',
    shippingAddress: { ...ORDER.shippingAddress! },
    notes: '  TEST-ONLY private  ',
    ...overrides,
  };
}

it.each(['courier', 'local_delivery'] as const)(
  'requires a valid address for %s',
  (fulfilmentMethod) => {
    for (const shippingAddress of [null, { ...ORDER.shippingAddress!, postalCode: '123' }]) {
      expect(composeManualOrder(SCOPE, draft({ fulfilmentMethod, shippingAddress }))).toEqual({
        ok: false,
        field: 'shippingAddress',
      });
    }
    const source = draft({ fulfilmentMethod });
    const result = composeManualOrder(SCOPE, source);
    source.lines[0]!.quantity = 7;
    source.shippingAddress!.city = 'Changed';
    expect(result).toEqual({
      ok: true,
      input: createManualOrderInputSchema.parse({
        customerId: ORDER.customerId,
        currency: ORDER.currency,
        lines: [LINE],
        shippingMinor: 6000,
        shippingAddress: ORDER.shippingAddress,
        fulfilmentMethod,
        notes: 'TEST-ONLY private',
      }),
    });
  }
);

it.each(['pickup', 'counter'] as const)(
  'omits stale addresses and blank notes for %s',
  (fulfilmentMethod) => {
    expect(
      composeManualOrder(SCOPE, draft({ fulfilmentMethod, notes: '   ', shippingMinor: 0 }))
    ).toStrictEqual({
      ok: true,
      input: {
        customerId: ORDER.customerId,
        currency: ORDER.currency,
        lines: [LINE],
        shippingMinor: 0,
        fulfilmentMethod,
      },
    });
  }
);

it.each([
  null,
  { permissions: ['orders.read'] as const },
  { userId: SECOND_USER_ID },
  { workspaceId: SECOND_WORKSPACE_ID },
  { openId: 'other' },
  { sessionId: 'other' },
  { selectionId: 'reselected' },
  { customerId: SECOND_USER_ID },
  { currency: 'USD' },
])('discards private fields on scope change %j', (change) => {
  expect(composeManualOrder(change ? { ...SCOPE, ...change } : null, draft())).toEqual({
    ok: false,
    field: 'scope',
  });
});

it('accepts reordered permissions but refuses a changed permission set even when order create remains', () => {
  const scope: DraftScope = {
    ...SCOPE,
    permissions: ['orders.create', 'orders.read', 'inbox.read', 'products.read'],
  };
  const source = draft({ owner: captureDraftOwner(scope) });
  expect(
    composeManualOrder({ ...scope, permissions: [...scope.permissions].reverse() }, source).ok
  ).toBe(true);
  expect(
    composeManualOrder(
      {
        ...scope,
        permissions: scope.permissions.filter((permission) => permission !== 'products.read'),
      },
      source
    )
  ).toEqual({
    ok: false,
    field: 'scope',
  });
});

it('captures ownership before later mutations or permission grants', () => {
  const scope = { ...SCOPE };
  const source = draft({ owner: captureDraftOwner(scope) });
  scope.customerId = SECOND_USER_ID;
  expect(composeManualOrder(scope, source)).toEqual({ ok: false, field: 'scope' });
  expect(
    composeManualOrder(SCOPE, draft({ owner: captureDraftOwner({ ...SCOPE, permissions: [] }) }))
  ).toEqual({ ok: false, field: 'scope' });
});

it.each([
  null,
  'guest',
  '00000000-0000-0000-0000-000000000000',
  'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF',
])('requires saved customer %s', (customerId) => {
  const scope = { ...SCOPE, customerId };
  expect(composeManualOrder(scope, draft({ owner: captureDraftOwner(scope) }))).toEqual({
    ok: false,
    field: 'customerId',
  });
});

it.each(['USD', null])('rejects unsupported or missing workspace currency %s', (currency) => {
  const scope = { ...SCOPE, currency };
  expect(composeManualOrder(scope, draft({ owner: captureDraftOwner(scope) }))).toEqual({
    ok: false,
    field: 'currency',
  });
});

it('requires explicit method and shipping amount', () => {
  expect(composeManualOrder(SCOPE, draft({ fulfilmentMethod: null }))).toEqual({
    ok: false,
    field: 'fulfilmentMethod',
  });
  for (const shippingMinor of [null, -1, 0.5, NaN]) {
    expect(composeManualOrder(SCOPE, draft({ shippingMinor }))).toEqual({
      ok: false,
      field: 'shippingMinor',
    });
  }
});

it('checks the trimmed private notes limit', () => {
  const notes = 'x'.repeat(ORDER_NOTES_MAX_LENGTH);
  expect(composeManualOrder(SCOPE, draft({ notes: ' ' + notes + ' ' }))).toMatchObject({
    ok: true,
    input: { notes },
  });
  expect(composeManualOrder(SCOPE, draft({ notes: notes + 'x' }))).toEqual({
    ok: false,
    field: 'notes',
  });
});

it('rejects empty, overlong, malformed and server-enriched line sets', () => {
  for (const lines of [
    [],
    Array.from({ length: ORDER_LINES_MAX + 1 }, () => LINE),
    ...[
      { variantId: 'guest' },
      { variantId: '00000000-0000-0000-0000-000000000000' },
      { quantity: 0 },
      { quantity: 1.5 },
      { unitPriceMinor: -1 },
      { discountMinor: -1 },
      { totalMinor: 500 },
    ].map((change) => [{ ...LINE, ...change }]),
  ]) {
    expect(composeManualOrder(SCOPE, draft({ lines }))).toEqual({ ok: false, field: 'lines' });
  }
});
