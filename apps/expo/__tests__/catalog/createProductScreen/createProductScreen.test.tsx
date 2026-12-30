import { createApiClient } from '@repo/api-client';
import { IDEMPOTENCY_KEY_HEADER } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { act, render, screen, fireEvent } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import {
  CreateProductScreen,
  type ProductWriteProof,
  type ProductScreenContext,
} from '@/catalog/createProductScreen/createProductScreen';
import { createProductSubmission } from '@/catalog/createProductSubmission/createProductSubmission';

const id = '5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const timestamp = '2026-12-30T10:00:00.000Z';
const metadata = { version: 1, status: 'active', createdAt: timestamp, updatedAt: timestamp };
const product = {
  ...metadata,
  id,
  name: 'Test tea',
  category: null,
  description: null,
  currency: 'INR',
  variants: [
    {
      ...metadata,
      id: '6b2c3d4e-5f6a-4b7c-8d8e-0f1a2b3c4d5e',
      productId: id,
      sku: null,
      label: null,
      salePriceMinor: 4200,
      taxBasisPoints: 0,
      stock: { onHand: 0, reserved: 0, available: 0 },
      details: { regularPriceMinor: 4200, discount: null, options: [] },
    },
  ],
};

/** Exercise the real Hono transport and product helper without sending traffic. */
function setup() {
  const transport = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
  const initial: ProductWriteProof = {
    canCreateProduct: true,
    memberId: '8dbbc3a4-939c-4043-874e-15ef064131e0',
    currency: 'INR',
    client: createApiClient('http://api.test', { fetch: transport }),
    sessionId: 'session',
    userId: 'user',
    workspaceId: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
    openId: 'one',
    permissions: ['products.write'],
    active: true,
    writeEnabled: true,
  };
  const refresh = jest.fn<Promise<ProductWriteProof | null>, []>(async () => ({ ...initial }));
  const isCurrent = jest.fn((_proof: ProductWriteProof) => true);
  const context: ProductScreenContext = { ...initial, verifier: { initial, refresh, isCurrent } };
  let sequence = 0;
  const key = jest.fn(() => 'test-key-' + ++sequence);
  const owner = createProductSubmission(key);

  return { owner, transport, context, key, refresh, isCurrent, initial };
}

/** A new visit needs its own server proof even when the authenticated scope is unchanged. */
function reopen(context: ProductScreenContext, openId: string): ProductScreenContext {
  const initial = { ...context.verifier.initial, openId };
  return {
    ...initial,
    verifier: { initial, refresh: async () => ({ ...initial }), isCurrent: () => true },
  };
}

/** Build a disposable server response. */
function response(status: number, body: unknown = { product }) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Mount the actual editor and coordinator with synthetic workspace data. */
function Wrapper({ children }: PropsWithChildren) {
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      {children}
    </ThemeModeProvider>
  );
}

/** Enter data through the visible native field. */
function edit(label: string, value: string) {
  return fireEvent.changeText(screen.getByLabelText(label), value);
}

/** Trigger only the requested action. */
function press(name = 'Create product') {
  return fireEvent.press(screen.getByRole('button', { name }));
}

/** Enter a valid default variant and explicitly request creation. */
async function submitTea() {
  await edit('Product name', 'Test tea');
  await edit('Price for Default variant', '42');
  await press();
}

it.each<Partial<ProductScreenContext>>([
  { permissions: ['products.read'] },
  { active: false },
  { writeEnabled: false },
  { sessionId: '' },
  { openId: '' },
  { userId: '' },
  { workspaceId: 'wrong' },
])('hides private fields without complete write context %j', async (change) => {
  const { owner, context, transport, key } = setup();
  await render(<CreateProductScreen owner={owner} context={{ ...context, ...change }} />, {
    wrapper: Wrapper,
  });
  expect(screen.getByRole('alert')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Product name')).toBeNull();
  expect(screen.queryByText('Create product')).toBeNull();
  expect(key).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it('checks required fields and sends the real per-variant draft only after a press', async () => {
  const { owner, context, transport } = setup();
  await render(<CreateProductScreen owner={owner} context={context} />, { wrapper: Wrapper });
  await press();
  expect(screen.getByText('Enter a product name.')).toBeOnTheScreen();
  await edit('Product name', 'Shirt');
  await edit('Description', 'Blue');
  await press('Add option');
  await edit('Option 1 name', 'Size');
  await edit('Size value 1', 'S');
  await press('Add value to Size');
  await edit('Size value 2', 'M');
  await edit('Price for Size: S', '42');
  await press();
  expect(screen.getByText('Enter a price.')).toBeOnTheScreen();
  await edit('Price for Size: M', '55.25');
  expect(transport).not.toHaveBeenCalled();
  transport.mockResolvedValueOnce(
    response(409, { error: { code: 'sku_conflict', message: 'private' } })
  );
  await press();
  expect(await screen.findByText(/SKU is already in use/)).toBeOnTheScreen();
  expect(JSON.parse(String(transport.mock.calls[0][1]?.body))).toEqual({
    name: 'Shirt',
    description: 'Blue',
    variants: [
      { regularPriceMinor: 4200, options: [{ name: 'Size', value: 'S' }] },
      { regularPriceMinor: 5525, options: [{ name: 'Size', value: 'M' }] },
    ],
  });
  expect(screen.queryByText('private')).toBeNull();
  await edit('SKU for Size: S', 'TEST-S');
  expect(screen.queryByText(/SKU is already in use/)).toBeNull();
});

it('freezes uncertain input and explicitly replays identical bytes and key', async () => {
  const { owner, context, transport, key } = setup();
  transport.mockResolvedValueOnce(response(201, {})).mockResolvedValueOnce(response(200));
  await render(<CreateProductScreen owner={owner} context={context} />, { wrapper: Wrapper });
  await submitTea();
  expect(await screen.findByText(/may already be saved/)).toBeOnTheScreen();
  expect(screen.getByLabelText('Product name')).toBeDisabled();
  expect(screen.getByLabelText('Price for Default variant')).toBeDisabled();
  expect(transport).toHaveBeenCalledTimes(1);
  await press('Retry same request');
  expect(await screen.findByText('Previously saved · Test tea')).toBeOnTheScreen();
  expect(key).toHaveBeenCalledTimes(1);
  expect(
    transport.mock.calls.map(([, init]) => new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER))
  ).toEqual(['test-key-1', 'test-key-1']);
  expect(transport.mock.calls[0][1]?.body).toBe(transport.mock.calls[1][1]?.body);
});

it('shows only a confirmed creation and never repeats it', async () => {
  const { owner, context, transport } = setup();
  transport.mockResolvedValueOnce(response(201));
  await render(<CreateProductScreen owner={owner} context={context} />, { wrapper: Wrapper });
  await submitTea();
  expect(await screen.findByText('Product created · Test tea')).toBeOnTheScreen();
  expect(screen.queryByText('Create product')).toBeNull();
  expect(transport).toHaveBeenCalledTimes(1);
});

it.each([401, 403, 404])('removes the private draft on server denial %i', async (status) => {
  const { owner, context, transport } = setup();
  transport.mockResolvedValueOnce(response(status, {}));
  await render(<CreateProductScreen owner={owner} context={context} />, { wrapper: Wrapper });
  await submitTea();
  expect(await screen.findByText(/creation is unavailable/)).toBeOnTheScreen();
  expect(screen.queryByLabelText('Product name')).toBeNull();
  expect(transport).toHaveBeenCalledTimes(1);
});

it('aborts on access loss, suppresses late confirmation and requires reconciliation on reopen', async () => {
  const { owner, context, transport } = setup();
  let finish!: (value: Response) => void;
  transport.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const view = await render(<CreateProductScreen owner={owner} context={context} />, {
    wrapper: Wrapper,
  });
  await submitTea();
  expect(screen.getByLabelText('Product name')).toBeDisabled();
  await view.rerender(<CreateProductScreen owner={owner} context={null} />);
  expect(transport.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => {
    finish(response(201));
  });
  await view.rerender(<CreateProductScreen owner={owner} context={reopen(context, 'two')} />);
  expect(screen.getByText(/Check the catalog/)).toBeOnTheScreen();
  expect(screen.queryByText(/Test tea/)).toBeNull();
  expect(screen.queryByText('Create product')).toBeNull();
});

it('retains edits for permission reordering and requires a new proof on tenant switch', async () => {
  const { owner, context, initial, transport } = setup();
  initial.permissions = ['products.read', 'products.write'];
  const view = await render(
    <CreateProductScreen
      owner={owner}
      context={{ ...context, permissions: initial.permissions }}
    />,
    { wrapper: Wrapper }
  );
  await edit('Product name', 'Private');
  await view.rerender(
    <CreateProductScreen
      owner={owner}
      context={{ ...context, permissions: ['products.write', 'products.read'] }}
    />
  );
  expect(screen.getByLabelText('Product name').props.value).toBe('Private');
  await view.rerender(
    <CreateProductScreen owner={owner} context={{ ...context, workspaceId: id }} />
  );
  expect(screen.queryByLabelText('Product name')).toBeNull();
  expect(transport).not.toHaveBeenCalled();
});

it('keeps a rejected draft editable and requires another press for a corrected request', async () => {
  const { owner, context, transport, key } = setup();
  transport.mockResolvedValueOnce(response(422, {})).mockResolvedValueOnce(response(201));
  await render(<CreateProductScreen owner={owner} context={context} />, { wrapper: Wrapper });
  await submitTea();
  expect(await screen.findByText(/Check the product details/)).toBeOnTheScreen();
  await edit('Product name', 'Test tea ');
  expect(transport).toHaveBeenCalledTimes(1);
  await press();
  expect(await screen.findByText('Product created · Test tea')).toBeOnTheScreen();
  expect(key).toHaveBeenCalledTimes(2);
});

it('retires an uncertain draft on unmount and prevents replay from a reopened screen', async () => {
  const { owner, context, transport } = setup();
  transport.mockRejectedValueOnce(new Error('offline'));
  const view = await render(<CreateProductScreen owner={owner} context={context} />, {
    wrapper: Wrapper,
  });
  await submitTea();
  await screen.findByText('Retry same request');
  await view.unmount();
  await render(<CreateProductScreen owner={owner} context={reopen(context, 'another')} />, {
    wrapper: Wrapper,
  });
  expect(screen.getByText(/Check the catalog/)).toBeOnTheScreen();
  expect(screen.queryByText('Retry same request')).toBeNull();
  expect(transport).toHaveBeenCalledTimes(1);
});

it.each([
  'cached',
  'denied',
  'error',
  'stale',
  'workspaceId',
  'userId',
  'sessionId',
  'openId',
  'memberId',
  'currency',
  'permissions',
  'client',
])('rejects %s proof immediately before submission', async (field) => {
  const { owner, context, transport, key, refresh, isCurrent, initial } = setup();
  await render(<CreateProductScreen owner={owner} context={context} />, { wrapper: Wrapper });
  if (field === 'cached') refresh.mockResolvedValueOnce(initial);
  else if (field === 'denied') refresh.mockResolvedValueOnce(null);
  else if (field === 'error') refresh.mockRejectedValueOnce(new Error('private'));
  else if (field === 'stale') isCurrent.mockReturnValue(false);
  else if (field === 'permissions')
    refresh.mockResolvedValueOnce({ ...initial, permissions: ['products.write', 'products.read'] });
  else if (field === 'client')
    refresh.mockResolvedValueOnce({ ...initial, client: setup().context.client });
  else refresh.mockResolvedValueOnce({ ...initial, [field]: 'different' });
  await submitTea();
  expect(await screen.findByText(/creation is unavailable/)).toBeOnTheScreen();
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(key).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it('blocks reuse of the first dispatch proof on retry and preserves unresolved state', async () => {
  const { owner, context, transport, key, refresh, initial } = setup();
  refresh.mockResolvedValue({ ...initial });
  transport.mockRejectedValueOnce(new Error('offline'));
  await render(<CreateProductScreen owner={owner} context={context} />, { wrapper: Wrapper });
  await submitTea();
  await screen.findByText('Retry same request');
  await press('Retry same request');
  expect(await screen.findByText(/Check the catalog/)).toBeOnTheScreen();
  expect(owner.needsReconciliation()).toBe(true);
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(key).toHaveBeenCalledTimes(1);
  expect(transport).toHaveBeenCalledTimes(1);
});

it('drops a late verification across a close and reopen even with identical ids', async () => {
  const { owner, context, transport, key, refresh, initial } = setup();
  let finish!: (proof: ProductWriteProof) => void;
  refresh.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const view = await render(<CreateProductScreen owner={owner} context={context} />, {
    wrapper: Wrapper,
  });
  await submitTea();
  await view.rerender(<CreateProductScreen owner={owner} context={null} />);
  await view.rerender(<CreateProductScreen owner={owner} context={context} />);
  await act(async () => {
    finish({ ...initial });
  });
  expect(screen.getByLabelText('Product name').props.value).toBe('');
  expect(key).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it.each([{ currency: null }, { currency: 'USD' as const }, { canCreateProduct: false }])(
  'refuses a non-operational initial proof %j',
  async (change) => {
    const { owner, context, initial, transport } = setup();
    Object.assign(initial, change);
    await render(<CreateProductScreen owner={owner} context={{ ...context, ...initial }} />, {
      wrapper: Wrapper,
    });
    expect(screen.queryByLabelText('Product name')).toBeNull();
    expect(transport).not.toHaveBeenCalled();
  }
);

it.each([{ currency: null }, { canCreateProduct: false }])(
  'refuses a fresh but unavailable product capability %j on retry',
  async (change) => {
    const { owner, context, initial, transport, refresh, key } = setup();
    transport.mockRejectedValueOnce(new Error('lost'));
    await render(<CreateProductScreen owner={owner} context={context} />, { wrapper: Wrapper });
    await submitTea();
    await screen.findByText('Retry same request');
    refresh.mockResolvedValueOnce({ ...initial, ...change });
    await press('Retry same request');
    expect(await screen.findByText(/Check the catalog/)).toBeOnTheScreen();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(key).toHaveBeenCalledTimes(1);
    expect(owner.needsReconciliation()).toBe(true);
  }
);
