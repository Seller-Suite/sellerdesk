import { createOrderSubmission } from '../../src/createOrderSubmission';
import { ApiClientProvider } from '@repo/api-client';
import { ORDER_NOTES_MAX_LENGTH } from '@repo/contracts';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import {
  CreateOrderDraftScreen,
  type CreateOrderDraftScreenProps,
  type VerifyOrderWrite,
} from '../../src/createOrderDraftScreen';
import type { ProductPickerVariant } from '../../src/manualOrder/productPicker/types';
import {
  ASHA,
  ROHAN,
  buildPickerScope,
  PICKER_PERMISSIONS,
  searchError,
  searchResponse,
} from '../manualOrder/utils/pickerApi';
import { createFakeApi, type FakeRequest } from '../utils/fakeApi';
import { buildPublicOrder } from '../utils/orderFixtures';

// The latest press handler the screen gave each button, so a test can call one after its render is replaced.
const mockPresses = new Map<string, () => void>();
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  return {
    ...actual,
    Button: (props: { testID?: string; onPress?: () => void }) => {
      if (props.testID && props.onPress) mockPresses.set(props.testID, props.onPress);
      return <actual.Button {...props} />;
    },
  };
});

const ORDER = buildPublicOrder();
const SCOPE: CreateOrderDraftScreenProps['scope'] = {
  ...buildPickerScope(),
  permissions: [...PICKER_PERMISSIONS, 'products.read'],
  openId: 'open',
  sessionId: 'session',
  currency: 'INR',
};
const VARIANT: ProductPickerVariant = {
  id: ORDER.items[0]!.variantId,
  productId: ORDER.id,
  productName: 'TEST-ONLY shirt',
  label: 'Blue',
  sku: null,
  currency: 'INR',
  salePriceMinor: 24900,
  taxBasisPoints: 500,
  onHand: 10,
  reserved: 3,
  available: 7,
  version: 2,
};
const QUANTITY = 'draft-order-quantity-' + VARIANT.id;

type Check = Parameters<VerifyOrderWrite>[0];
const MEMBER = '88888888-8888-4888-8888-888888888888';

// Bind a synthetic server decision to the one read that produced it.
function proof({
  signal,
  client,
  scope,
  memberId,
}: Check): NonNullable<Awaited<ReturnType<VerifyOrderWrite>>> {
  return {
    signal,
    client,
    proof: {
      memberId,
      workspaceId: scope.workspaceId,
      currency: 'INR',
      permissions: scope.permissions,
      canCreateOrder: true,
    },
    isCurrent: () => true,
  };
}

// Keep both real picker clients and accept only the two scoped lookup endpoints.
async function setup(
  scope = SCOPE,
  write?: () => Promise<Response>,
  grantScope = scope,
  verify: VerifyOrderWrite | null = async (request) => proof(request),
  catalog?: (request: FakeRequest) => Response | Promise<Response> | undefined,
  online?: boolean
) {
  const onAccessLost = jest.fn();
  let refused = false;
  const api = createFakeApi((request) => {
    const prefix = '/api/workspaces/' + SCOPE.workspaceId;
    if (refused) return searchError(403, 'forbidden');
    const custom = request.path === prefix + '/products/variants' ? catalog?.(request) : undefined;
    if (custom) return custom;
    if (request.method === 'POST' && request.path === prefix + '/order-customers/search')
      return searchResponse([ASHA, ROHAN]);
    if (request.method === 'GET' && request.path === prefix + '/products/variants')
      return Response.json({ items: [VARIANT], cursor: null });
    if (write && request.method === 'POST' && request.path === prefix + '/orders') return write();
    throw new Error('Unexpected request');
  });
  const capability = write
    ? {
        memberId: MEMBER,
        coordinator: createOrderSubmission(),
        orderWritesEnabled: true as const,
        scope: grantScope,
        client: api.client,
      }
    : undefined;
  let connected = online;
  // Keep the same provider while changing the visit.
  function view(current: typeof SCOPE, open = true, granted = capability) {
    return (
      <ApiClientProvider client={api.client}>
        <CreateOrderDraftScreen
          capability={granted}
          verifyWrite={verify ?? undefined}
          scope={current}
          open={open}
          onAccessLost={onAccessLost}
          online={connected}
        />
      </ApiClientProvider>
    );
  }
  const rendered = await render(view(scope));
  return {
    api,
    // Change the host connection state while keeping the same visit mounted.
    setOnline: (next: boolean) => {
      connected = next;
      return rendered.rerender(view(scope));
    },
    capability,
    onAccessLost,
    refuse: () => {
      refused = true;
    },
    change: (next: typeof SCOPE, open = true) => rendered.rerender(view(next, open)),
    // Open a new opening that the host has granted for exactly its own scope.
    reopen: (next: typeof SCOPE) =>
      rendered.rerender(view(next, true, capability && { ...capability, scope: next })),
  };
}

// Submit a synthetic customer lookup through the visible controls.
async function search() {
  await fireEvent.changeText(screen.getByTestId('customer-picker-input'), 'Test');
  await fireEvent.press(screen.getByTestId('customer-picker-submit'));
}

// Select the server-shaped customer and wait for the scoped catalog.
async function select(customer = ASHA) {
  await search();
  await fireEvent.press(await screen.findByTestId('customer-picker-result-' + customer.customerId));
  await screen.findByTestId('product-picker-variant-' + VARIANT.id);
}

// Use the actual picker and line editor to add a variant.
async function add() {
  await fireEvent.press(screen.getByTestId('product-picker-variant-' + VARIANT.id));
}

it('reviews a saved customer and real variant with explicit zero shipping and never creates', async () => {
  const { api } = await setup();
  expect(api.requests).toHaveLength(0);
  expect(screen.queryByTestId('customer-picker-guest')).toBeNull();
  expect(screen.getByTestId('draft-create')).toBeDisabled();
  await select();
  await fireEvent.press(screen.getByTestId('draft-review'));
  expect(screen.getByText('Add a product and check all quantities.')).toBeOnTheScreen();
  await add();
  expect(screen.getByText('Check the delivery address.')).toBeOnTheScreen();
  await fireEvent.press(screen.getByTestId('order-fulfilment-method-pickup'));
  expect(screen.queryByTestId('order-fulfilment-phone')).toBeNull();
  for (const value of ['', '-1', '1.123', '1,2']) {
    await fireEvent.changeText(screen.getByTestId('draft-shipping'), value);
    expect(screen.queryByTestId('draft-summary')).toBeNull();
  }
  await fireEvent.changeText(screen.getByTestId('draft-shipping'), '0');
  await fireEvent.changeText(screen.getByTestId(QUANTITY), '3');
  expect(screen.getByText('Quantity: 3')).toBeOnTheScreen();
  expect(screen.getByText(/Shipping: .*0.00 INR/)).toBeOnTheScreen();
  await fireEvent.changeText(
    screen.getByTestId('draft-notes'),
    'x'.repeat(ORDER_NOTES_MAX_LENGTH + 1)
  );
  expect(screen.queryByTestId('draft-summary')).toBeNull();
  await fireEvent.changeText(screen.getByTestId('draft-notes'), 'TEST-ONLY private');
  expect(screen.getByTestId('draft-summary')).toBeOnTheScreen();
  expect(screen.queryByText(/payable|total/i)).toBeNull();
  await fireEvent.press(screen.getByTestId('draft-create'));
  expect(api.requests.map((request) => request.path)).toEqual([
    '/api/workspaces/' + SCOPE.workspaceId + '/order-customers/search',
    '/api/workspaces/' + SCOPE.workspaceId + '/products/variants',
  ]);
  await fireEvent.changeText(screen.getByTestId(QUANTITY), '0');
  expect(screen.queryByTestId('draft-summary')).toBeNull();
});

it('validates delivery fields and drops the shipping charge on method change', async () => {
  await setup();
  await select();
  await add();
  for (const [field, value] of Object.entries(ORDER.shippingAddress!)) {
    await fireEvent.changeText(screen.getByTestId('order-fulfilment-' + field), value);
  }
  await fireEvent.changeText(screen.getByTestId('draft-shipping'), '12.34');
  await fireEvent.press(screen.getByTestId('draft-review'));
  expect(screen.getByText(/Shipping: .*12.34 INR/)).toBeOnTheScreen();
  await fireEvent.press(screen.getByTestId('order-fulfilment-method-counter'));
  expect(screen.getByTestId('draft-shipping').props.value).toBe('');
  expect(screen.queryByTestId('draft-summary')).toBeNull();
});

it('clears private fields and lines across customer A to B to A', async () => {
  await setup();
  await select();
  await add();
  await fireEvent.changeText(screen.getByTestId('draft-notes'), 'private');
  await fireEvent.changeText(screen.getByTestId('order-fulfilment-city'), 'Testville');
  for (const customer of [ROHAN, ASHA]) {
    await fireEvent.press(screen.getByTestId('customer-picker-selection-clear'));
    expect(screen.queryByTestId('draft-notes')).toBeNull();
    await select(customer);
    expect(screen.getByTestId('draft-notes').props.value).toBe('');
    expect(screen.getByTestId('order-fulfilment-city').props.value).toBe('');
    expect(screen.queryByTestId(QUANTITY)).toBeNull();
  }
});

it.each(['catalog', 'customer'])('closes the entire draft after %s access loss', async (source) => {
  const { refuse, onAccessLost, change } = await setup();
  await select();
  await add();
  await fireEvent.changeText(screen.getByTestId('draft-notes'), 'private');
  refuse();
  if (source === 'catalog') {
    const input = screen.getByTestId('product-picker-search-input');
    await fireEvent.changeText(input, 'shirt');
    await fireEvent(input, 'submitEditing');
  } else {
    await fireEvent.changeText(screen.getByTestId('customer-picker-input'), 'refused');
    await fireEvent.press(screen.getByTestId('customer-picker-submit'));
  }
  await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId('manual-order-draft')).toBeNull();
  await change(SCOPE);
  expect(screen.queryByTestId('customer-picker-input')).toBeNull();
  await change({ ...SCOPE, openId: 'new' });
  expect(screen.getByTestId('customer-picker-input').props.value).toBe('');
  expect(screen.queryByTestId('draft-notes')).toBeNull();
});

it('never carries selections across sessions, close, or permission loss', async () => {
  const { change, onAccessLost } = await setup();
  await select();
  await change({ ...SCOPE, sessionId: 'new' });
  expect(screen.queryByTestId('draft-notes')).toBeNull();
  await change(SCOPE, false);
  expect(screen.queryByTestId('manual-order-draft')).toBeNull();
  await change(SCOPE);
  await select();
  await change({ ...SCOPE, permissions: PICKER_PERMISSIONS });
  expect(onAccessLost).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('manual-order-draft')).toBeNull();
});

it('declines unsupported workspace currency before any lookup', async () => {
  const { api } = await setup({ ...SCOPE, currency: 'USD' });
  expect(screen.queryByTestId('customer-picker-input')).toBeNull();
  expect(api.requests).toHaveLength(0);
});

// Review a valid courier draft. Keep server pricing different from the catalog snapshot.
async function prepare() {
  await select();
  await add();
  await fireEvent.changeText(screen.getByTestId(QUANTITY), '2');
  for (const [field, value] of Object.entries(ORDER.shippingAddress!)) {
    await fireEvent.changeText(screen.getByTestId('order-fulfilment-' + field), value);
  }
  await fireEvent.changeText(screen.getByTestId('draft-shipping'), '60');
  await fireEvent.press(screen.getByTestId('draft-review'));
}

// Return only a server receipt shaped by the shared order fixture.
function receipt() {
  return Response.json({ order: { ...ORDER, customerId: ASHA.customerId } });
}

it('requires matching proof and closes on an unrelated grant', async () => {
  const { api, onAccessLost } = await setup(SCOPE, async () => receipt(), {
    ...SCOPE,
    sessionId: 'other',
  });
  expect(onAccessLost).toHaveBeenCalledTimes(1);
  expect(api.requests).toHaveLength(0);
  expect(screen.queryByTestId('manual-order-draft')).toBeNull();
});

it('sends only after explicit action, locks the selection and retries the identical request', async () => {
  const write = jest
    .fn<Promise<Response>, []>()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(receipt());
  const { api } = await setup(SCOPE, write);
  await prepare();
  expect(write).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('draft-create'));
  expect(await screen.findByTestId('draft-retry')).toBeOnTheScreen();
  expect(screen.queryByTestId('customer-picker-input')).toBeNull();
  expect(screen.queryByTestId('draft-notes')).toBeNull();
  expect(write).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByTestId('draft-retry'));
  expect(await screen.findByTestId('draft-receipt')).toBeOnTheScreen();
  expect(screen.getByText(ORDER.orderNumber)).toBeOnTheScreen();
  expect(screen.getByText(/Recorded order total: .*1,107.90 INR/)).toBeOnTheScreen();
  const requests = api.requests.filter((r) => r.path.endsWith('/orders'));
  expect(requests).toHaveLength(2);
  expect(requests[0]?.idempotencyKey).toBeTruthy();
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[0]?.body).toEqual({
    customerId: ASHA.customerId,
    lines: [{ variantId: VARIANT.id, quantity: 2, discountMinor: 0 }],
    shippingAddress: ORDER.shippingAddress,
    shippingMinor: 6000,
    currency: 'INR',
  });
});

it('retires a denied retry and blocks a fresh order for the unresolved customer', async () => {
  const write = jest
    .fn<Promise<Response>, []>()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(searchError(403, 'forbidden'));
  const { change, onAccessLost } = await setup(SCOPE, write);
  await prepare();
  await fireEvent.press(screen.getByTestId('draft-create'));
  await fireEvent.press(await screen.findByTestId('draft-retry'));
  await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId('draft-create')).toBeNull();
  await change(SCOPE, false);
  await change(SCOPE);
  await search();
  await fireEvent.press(await screen.findByTestId('customer-picker-result-' + ASHA.customerId));
  expect(screen.getByText(/Verify the previous order/)).toBeOnTheScreen();
  expect(write).toHaveBeenCalledTimes(2);
});

// Reload the same opening after a temporary readiness loss and choose another saved customer.
async function remountAndChoose(
  change: (next: typeof SCOPE, open?: boolean) => Promise<void>,
  customer: typeof ASHA
) {
  await change(SCOPE, false);
  await change(SCOPE);
  await search();
  await fireEvent.press(await screen.findByTestId('customer-picker-result-' + customer.customerId));
}

// An ambiguous first attempt leaves the opening unresolved for its original customer only.
async function leaveUnknownAttempt(
  write: jest.Mock<Promise<Response>, []>,
  mode: 'failure' | 'inFlight'
) {
  const setupResult = await setup(SCOPE, write);
  await prepare();
  await fireEvent.press(screen.getByTestId('draft-create'));
  if (mode === 'failure') await screen.findByTestId('draft-retry');
  return setupResult;
}

it.each(['failure', 'inFlight'] as const)(
  'fails closed for another customer after the same opening left an unknown order (%s)',
  async (mode) => {
    const write = jest.fn<Promise<Response>, []>(() =>
      mode === 'failure' ? Promise.reject(new Error()) : new Promise<Response>(() => undefined)
    );
    const { api, change } = await leaveUnknownAttempt(write, mode);
    await remountAndChoose(change, ROHAN);
    expect(screen.getByText(/Verify the previous order/)).toBeOnTheScreen();
    expect(screen.queryByTestId('draft-create')).toBeNull();
    expect(screen.queryByTestId('draft-review')).toBeNull();
    expect(write).toHaveBeenCalledTimes(1);
    expect(api.requests.filter((r) => r.path.endsWith('/orders'))).toHaveLength(1);
    // The original customer is equally blocked until its outcome is verified independently.
    await remountAndChoose(change, ASHA);
    expect(screen.getByText(/Verify the previous order/)).toBeOnTheScreen();
    expect(write).toHaveBeenCalledTimes(1);
  }
);

it('allows a new explicit order only after the original customer verifies nothing was created', async () => {
  const write = jest
    .fn<Promise<Response>, []>()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(created());
  const { api, change, capability } = await leaveUnknownAttempt(write, 'failure');
  await change(SCOPE, false);
  const verifier = capability!.coordinator.open(
    api.client,
    { ...SCOPE, customerId: ASHA.customerId, selectionId: 'verify', writeAccess: true },
    () => 'TEST-ONLY-verifier-key'
  );
  expect(verifier.getState()).toEqual({ status: 'reconciliationRequired' });
  verifier.reconcile('verifiedNotCreated');
  // Verification alone dispatches nothing.
  expect(write).toHaveBeenCalledTimes(1);
  await change(SCOPE);
  await prepare();
  expect(write).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByTestId('draft-create'));
  expect(await screen.findByText('Order created')).toBeOnTheScreen();
  const keys = api.requests.filter((r) => r.path.endsWith('/orders')).map((r) => r.idempotencyKey);
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBeTruthy();
  expect(keys[1]).not.toBe(keys[0]);
});

it('blocks every customer in the opening after the original outcome is verified created', async () => {
  const write = jest.fn<Promise<Response>, []>().mockRejectedValueOnce(new Error());
  const { api, change, capability } = await leaveUnknownAttempt(write, 'failure');
  await change(SCOPE, false);
  capability!.coordinator
    .open(
      api.client,
      { ...SCOPE, customerId: ASHA.customerId, selectionId: 'verify', writeAccess: true },
      () => 'TEST-ONLY-verifier-key'
    )
    .reconcile('verifiedCreated');
  for (const customer of [ROHAN, ASHA]) {
    await remountAndChoose(change, customer);
    expect(screen.getByText(/order was already created from this opening/i)).toBeOnTheScreen();
    expect(screen.queryByTestId('draft-create')).toBeNull();
    await change(SCOPE, false);
  }
  expect(write).toHaveBeenCalledTimes(1);
});

it('ignores a late receipt after closing and requires reconciliation on return', async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const write = jest.fn(() => pending);
  const { change } = await setup(SCOPE, write);
  await prepare();
  await fireEvent.press(screen.getByTestId('draft-create'));
  expect(screen.getByText('Sending order…')).toBeOnTheScreen();
  expect(screen.queryByTestId('draft-create')).toBeNull();
  await change(SCOPE, false);
  await act(async () => {
    finish(receipt());
    await pending;
  });
  await change(SCOPE);
  await search();
  await fireEvent.press(await screen.findByTestId('customer-picker-result-' + ASHA.customerId));
  expect(screen.getByText(/Verify the previous order/)).toBeOnTheScreen();
  expect(screen.queryByTestId('draft-receipt')).toBeNull();
  expect(write).toHaveBeenCalledTimes(1);
});

it('honours a server gate refusal without replay or a success message', async () => {
  const write = jest.fn(async () => searchError(503, 'service_unavailable'));
  await setup(SCOPE, write);
  await prepare();
  await fireEvent.press(screen.getByTestId('draft-create'));
  expect(await screen.findByText('Order creation is unavailable.')).toBeOnTheScreen();
  expect(screen.queryByTestId('draft-retry')).toBeNull();
  expect(screen.queryByTestId('draft-receipt')).toBeNull();
  expect(write).toHaveBeenCalledTimes(1);
});

it('clears the whole draft when the first write loses permission', async () => {
  const { onAccessLost } = await setup(SCOPE, async () => searchError(403, 'forbidden'));
  await prepare();
  await fireEvent.press(screen.getByTestId('draft-create'));
  await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId('manual-order-draft')).toBeNull();
  expect(screen.queryByTestId('draft-retry')).toBeNull();
});

it('shows a new order only after a correlated 201 receipt', async () => {
  const created = {
    ...ORDER,
    status: 'new',
    version: 1,
    updatedAt: ORDER.createdAt,
    customerId: ASHA.customerId,
  };
  const write = jest.fn(async () => Response.json({ order: created }, { status: 201 }));
  await setup(SCOPE, write);
  await prepare();
  expect(screen.queryByTestId('draft-receipt')).toBeNull();
  await fireEvent.press(screen.getByTestId('draft-create'));
  expect(await screen.findByText('Order created')).toBeOnTheScreen();
  expect(screen.getByText(ORDER.orderNumber)).toBeOnTheScreen();
  expect(screen.queryByTestId('draft-create')).toBeNull();
  expect(write).toHaveBeenCalledTimes(1);
});

it('cannot submit on the static grant alone', async () => {
  const write = jest.fn(async () => receipt());
  await setup(SCOPE, write, SCOPE, null);
  await prepare();
  expect(screen.getByTestId('draft-create')).toBeDisabled();
  expect(write).not.toHaveBeenCalled();
});

it.each([
  'denied',
  'expired',
  'different member',
  'different client',
  'permissions',
  'currency',
  'network',
  'null currency',
  'workspace',
])('does not post with %s proof', async (failure) => {
  const write = jest.fn(async () => receipt());
  const { onAccessLost } = await setup(SCOPE, write, SCOPE, async (request) => {
    const result = proof(request);
    switch (failure) {
      case 'denied':
        return { ...result, proof: { ...result.proof, canCreateOrder: false } };
      case 'expired':
        return { ...result, isCurrent: () => false };
      case 'different member':
        return { ...result, proof: { ...result.proof, memberId: ASHA.customerId } };
      case 'different client':
        return { ...result, client: createFakeApi(() => receipt()).client };
      case 'permissions':
        return { ...result, proof: { ...result.proof, permissions: ['orders.create'] } };
      case 'null currency':
        return { ...result, proof: { ...result.proof, currency: null } };
      case 'workspace':
        return { ...result, proof: { ...result.proof, workspaceId: ASHA.customerId } };
      case 'currency':
        return { ...result, proof: { ...result.proof, currency: 'USD' } };
      default:
        throw new Error('TEST-ONLY unavailable');
    }
  });
  await prepare();
  await fireEvent.press(screen.getByTestId('draft-create'));
  await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
  expect(write).not.toHaveBeenCalled();
  expect(screen.queryByTestId('draft-receipt')).toBeNull();
});

it('does not post when the proof goes stale after verification, immediately before dispatch', async () => {
  const write = jest.fn(async () => receipt());
  let checks = 0;
  const { onAccessLost } = await setup(SCOPE, write, SCOPE, async (request) => ({
    ...proof(request),
    // Current for the screen's own check; stale by the time the coordinator re-proves it.
    isCurrent: () => ++checks <= 1,
  }));
  await prepare();
  await fireEvent.press(screen.getByTestId('draft-create'));
  await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
  expect(checks).toBe(2);
  expect(write).not.toHaveBeenCalled();
  expect(screen.queryByTestId('draft-receipt')).toBeNull();
});

it('keeps the entries but disables and ignores sending while the host has no live connection', async () => {
  const write = jest.fn(async () => receipt());
  const verify = jest.fn(async (request: Check) => proof(request));
  const { onAccessLost } = await setup(SCOPE, write, SCOPE, verify, undefined, false);
  await prepare();
  expect(screen.getByTestId('draft-offline')).toBeOnTheScreen();
  expect(screen.getByTestId('draft-create')).toBeDisabled();
  await fireEvent.press(screen.getByTestId('draft-create'));
  expect(verify).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(onAccessLost).not.toHaveBeenCalled();
  expect(screen.getByTestId('draft-summary')).toBeOnTheScreen();
});

it('ignores a retry handler retained from before the connection dropped, then retries the same request', async () => {
  const write = jest
    .fn<Promise<Response>, []>()
    .mockRejectedValueOnce(new Error('TEST-ONLY lost response'))
    .mockResolvedValue(receipt());
  const verify = jest.fn(async (request: Check) => proof(request));
  const { onAccessLost, setOnline, api } = await setup(SCOPE, write, SCOPE, verify);
  await prepare();
  await fireEvent.press(screen.getByTestId('draft-create'));
  await screen.findByTestId('draft-retry');
  const retained = mockPresses.get('draft-retry');
  expect(retained).toBeDefined();
  await setOnline(false);
  const verifications = verify.mock.calls.length;
  await act(async () => retained?.());
  expect(verify).toHaveBeenCalledTimes(verifications);
  expect(write).toHaveBeenCalledTimes(1);
  expect(onAccessLost).not.toHaveBeenCalled();
  expect(screen.getByTestId('draft-offline')).toBeOnTheScreen();
  await setOnline(true);
  await fireEvent.press(screen.getByTestId('draft-retry'));
  expect(await screen.findByTestId('draft-receipt')).toBeOnTheScreen();
  const posts = api.requests.filter((request) => request.path.endsWith('/orders'));
  expect(posts).toHaveLength(2);
});

it('aborts a pending read on scope loss and ignores a late positive answer', async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const write = jest.fn(async () => receipt());
  const verify = jest.fn(async (request: Check) => {
    await pending;
    return proof(request);
  });
  const { change } = await setup(SCOPE, write, SCOPE, verify);
  await prepare();
  await fireEvent.press(screen.getByTestId('draft-create'));
  expect(screen.getByText('Checking order access…')).toBeOnTheScreen();
  expect(write).not.toHaveBeenCalled();
  await change({ ...SCOPE, sessionId: 'other' });
  expect(verify.mock.calls[0]?.[0].signal.aborted).toBe(true);
  await act(async () => {
    release();
    await pending;
  });
  expect(write).not.toHaveBeenCalled();
  expect(screen.queryByTestId('draft-receipt')).toBeNull();
});

it.each(['old proof', 'refusal', 'repackaged'])(
  'retains the reconciliation marker when retry gets %s',
  async (failure) => {
    let first: ReturnType<typeof proof> | undefined;
    const verify = jest.fn(async (request: Check) => {
      if (request.action === 'submit') {
        first = proof(request);
        return first;
      }
      if (failure === 'repackaged' && first) return { ...first, signal: request.signal };
      return failure === 'old proof' ? (first ?? null) : null;
    });
    const write = jest.fn(async () => {
      throw new Error('ambiguous');
    });
    const { change, onAccessLost } = await setup(SCOPE, write, SCOPE, verify);
    await prepare();
    await fireEvent.press(screen.getByTestId('draft-create'));
    await fireEvent.press(await screen.findByTestId('draft-retry'));
    await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
    expect(verify.mock.calls.map(([r]) => r.action)).toEqual(['submit', 'retry']);
    expect(write).toHaveBeenCalledTimes(1);
    await change(SCOPE, false);
    await change(SCOPE);
    await search();
    await fireEvent.press(await screen.findByTestId('customer-picker-result-' + ASHA.customerId));
    expect(screen.getByText(/Verify the previous order/)).toBeOnTheScreen();
  }
);

it('refreshes separately before each dispatch while preserving the retry body and key', async () => {
  const verify = jest.fn(async (request: Check) => proof(request));
  const write = jest
    .fn<Promise<Response>, []>()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(receipt());
  const { api } = await setup(SCOPE, write, SCOPE, verify);
  await prepare();
  expect(verify).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('draft-create'));
  await fireEvent.press(await screen.findByTestId('draft-retry'));
  expect(await screen.findByTestId('draft-receipt')).toBeOnTheScreen();
  expect(verify.mock.calls.map(([r]) => r.action)).toEqual(['submit', 'retry']);
  expect(verify.mock.calls[0]?.[0].signal).not.toBe(verify.mock.calls[1]?.[0].signal);
  const writes = api.requests.filter((r) => r.path.endsWith('/orders'));
  expect(writes).toHaveLength(2);
  expect(writes[0]?.idempotencyKey).toBeTruthy();
  expect(writes[1]).toEqual(writes[0]);
});

// Return a server-shaped 201 that matches the prepared draft.
function created() {
  return Response.json(
    {
      order: {
        ...ORDER,
        status: 'new',
        version: 1,
        updatedAt: ORDER.createdAt,
        customerId: ASHA.customerId,
      },
    },
    { status: 201 }
  );
}

it('never posts a second order for the same opening after success, then allows a fresh opening', async () => {
  const write = jest.fn(async () => created());
  const { api, change, reopen } = await setup(SCOPE, write);
  await prepare();
  await fireEvent.press(screen.getByTestId('draft-create'));
  expect(await screen.findByText('Order created')).toBeOnTheScreen();
  // The host unmounts and the same caller opening returns, as after a temporary readiness loss.
  await change(SCOPE, false);
  await change(SCOPE);
  await search();
  await fireEvent.press(await screen.findByTestId('customer-picker-result-' + ASHA.customerId));
  expect(screen.getByText(/order was already created from this opening/i)).toBeOnTheScreen();
  expect(screen.queryByTestId('draft-create')).toBeNull();
  expect(write).toHaveBeenCalledTimes(1);
  await reopen({ ...SCOPE, openId: 'fresh' });
  await prepare();
  await fireEvent.press(screen.getByTestId('draft-create'));
  expect(await screen.findByText('Order created')).toBeOnTheScreen();
  const keys = api.requests.filter((r) => r.path.endsWith('/orders')).map((r) => r.idempotencyKey);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBeTruthy();
  expect(keys[1]).not.toBe(keys[0]);
});

/** Answers catalog search A only when released, and search B at once. */
function lateCatalog() {
  let refuse!: () => void;
  const pending = new Promise<Response>((resolve) => {
    refuse = () => resolve(searchError(403, 'forbidden'));
  });
  const catalog = (request: FakeRequest) => {
    if (request.search.includes('q=a')) return pending;
    if (request.search.includes('q=b')) return Response.json({ items: [VARIANT], cursor: null });
    return undefined;
  };
  return { catalog, refuse };
}

/** Submits a literal catalog search through the visible product picker. */
async function searchCatalog(text: string) {
  const input = screen.getByTestId('product-picker-search-input');
  await fireEvent.changeText(input, text);
  await fireEvent(input, 'submitEditing');
}

it('closes the entire editor when catalog search A is refused after search B succeeded', async () => {
  const write = jest.fn(async () => created());
  const verify = jest.fn(async (request: Check) => proof(request));
  const { catalog, refuse } = lateCatalog();
  const { onAccessLost } = await setup(SCOPE, write, SCOPE, verify, catalog);
  await prepare();
  // Keep the live review action, as a delayed native press would.
  const retainedCreate = screen.getByTestId('draft-create');
  await searchCatalog('a');
  await searchCatalog('b');
  await waitFor(() => expect(screen.getByTestId('product-picker-results')).toBeOnTheScreen());
  await act(async () => refuse());
  await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId('manual-order-draft')).toBeNull();
  expect(screen.queryByTestId('draft-create')).toBeNull();
  // A stale press has nothing to act on, and must not reach verification or the network.
  await act(async () => {
    try {
      fireEvent.press(retainedCreate);
    } catch {
      // The element was unmounted with the editor.
    }
  });
  expect(verify).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it('ignores a late catalog refusal from an old authenticated identity', async () => {
  const { catalog, refuse } = lateCatalog();
  const { onAccessLost, change } = await setup(SCOPE, undefined, SCOPE, undefined, catalog);
  await select();
  await searchCatalog('a');
  await change({ ...SCOPE, sessionId: 'next' });
  await select();
  await act(async () => refuse());
  expect(onAccessLost).not.toHaveBeenCalled();
  expect(screen.getByTestId('manual-order-draft')).toBeOnTheScreen();
});
