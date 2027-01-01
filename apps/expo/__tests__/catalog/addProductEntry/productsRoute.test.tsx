import { IDEMPOTENCY_KEY_PATTERN, IDEMPOTENCY_KEY_HEADER } from '@repo/contracts';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import ProductsRoute from '@/app/(workspace)/products';
import { ProductsWithAddProduct } from '@/catalog/addProductEntry/addProductEntry';

import {
  OTHER_WORKSPACE_ID,
  PERMISSIONS,
  WORKSPACE_ID,
  capabilityFor,
  catalogRow,
  createTransport,
  createWrapper,
  createdBody,
  fillAndCreate,
} from '../../utils/productsRouteHarness';

let mockWorkspace: { id: string; permissions: string[] } = {
  id: WORKSPACE_ID,
  permissions: [...PERMISSIONS],
};
let mockSession = 'session-1';
// Exercise the staged flow without changing the production rollout constant.
jest.mock('@/catalog/addProductEntry/constants', () => ({
  ...jest.requireActual('@/catalog/addProductEntry/constants'),
  ADD_PRODUCT_MOUNT_ENABLED: true,
}));

jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({ selectedWorkspace: mockWorkspace, isSelectionReady: true }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      isPending: false,
      isRefetching: false,
      error: undefined,
      data: { user: { id: 'test-user' }, session: { id: mockSession, userId: 'test-user' } },
    }),
  },
}));

const PRODUCT_A = catalogRow('11111111-1111-4111-8111-111111111111', 'TEST-ONLY Existing');
const CREATED_ID = '5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

let capability = capabilityFor();
let listed = [PRODUCT_A];
let create = async () => Response.json(createdBody(CREATED_ID), { status: 201 });

/** Mount the actual Products route over the synthetic transport. */
async function setup() {
  const transport = createTransport({
    capability: () => capability,
    list: () => listed,
    create: () => create(),
  });
  const view = await render(<ProductsRoute />, { wrapper: createWrapper(transport.fetchMock) });
  return { ...transport, view };
}

beforeEach(() => {
  mockWorkspace = { id: WORKSPACE_ID, permissions: [...PERMISSIONS] };
  mockSession = 'session-1';
  capability = capabilityFor();
  listed = [PRODUCT_A];
  create = async () => Response.json(createdBody(CREATED_ID), { status: 201 });
});

it('mounts the Add Product entry as the actual Products route', () => {
  expect(ProductsRoute).toBe(ProductsWithAddProduct);
});

describe('default-off and unauthorized states', () => {
  it('shows no entry and sends no write when the server gate is off', async () => {
    const { count } = await setup();
    await screen.findByLabelText('View variants for TEST-ONLY Existing');
    await waitFor(() => expect(count('GET', '/write-capabilities')).toBe(1));
    expect(screen.queryByRole('button', { name: 'Add product' })).toBeNull();
    expect(count('POST', '/products')).toBe(0);
  });

  it('does not even read capabilities for a member without product write permission', async () => {
    mockWorkspace = { id: WORKSPACE_ID, permissions: ['products.read'] };
    const { count } = await setup();
    await screen.findByLabelText('View variants for TEST-ONLY Existing');
    expect(count('GET', '/write-capabilities')).toBe(0);
    expect(screen.queryByRole('button', { name: 'Add product' })).toBeNull();
  });

  it('hides the entry for an unsupported currency or a capability for another workspace', async () => {
    capability = capabilityFor({ canCreateProduct: true, currency: 'USD' });
    const first = await setup();
    await screen.findByLabelText('View variants for TEST-ONLY Existing');
    await waitFor(() => expect(first.count('GET', '/write-capabilities')).toBe(1));
    expect(screen.queryByRole('button', { name: 'Add product' })).toBeNull();
    await first.view.unmount();
    capability = capabilityFor({ canCreateProduct: true, workspaceId: OTHER_WORKSPACE_ID });
    const second = await setup();
    await screen.findByLabelText('View variants for TEST-ONLY Existing');
    await waitFor(() => expect(second.count('GET', '/write-capabilities')).toBe(1));
    expect(screen.queryByRole('button', { name: 'Add product' })).toBeNull();
    expect(second.count('POST', '/products')).toBe(0);
  });
});

describe('enabled flow', () => {
  beforeEach(() => {
    capability = capabilityFor({ canCreateProduct: true });
  });

  it('creates once with a fresh key, then refetches the catalog on close', async () => {
    const { count, calls } = await setup();
    await screen.findByLabelText('View variants for TEST-ONLY Existing');
    expect(count('GET', '/products')).toBe(1);
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await fillAndCreate();
    expect(await screen.findByText('Product created · Test product')).toBeOnTheScreen();
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    const key = new Headers(posts[0].init?.headers).get(IDEMPOTENCY_KEY_HEADER);
    expect(key).toMatch(IDEMPOTENCY_KEY_PATTERN);
    listed = [PRODUCT_A, catalogRow(CREATED_ID, 'Test product')];
    await fireEvent.press(screen.getByRole('button', { name: 'Back to products' }));
    expect(await screen.findByLabelText('View variants for Test product')).toBeOnTheScreen();
    expect(count('GET', '/products')).toBe(2);
    expect(count('POST', '/products')).toBe(1);
  });

  it('opens a fresh empty form after a completed open and uses a different key', async () => {
    const { calls } = await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await fillAndCreate();
    await screen.findByText('Product created · Test product');
    await fireEvent.press(screen.getByRole('button', { name: 'Back to products' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    expect((await screen.findByLabelText('Product name')).props.value).toBe('');
    await fillAndCreate();
    await screen.findByText('Product created · Test product');
    const keys = calls
      .filter((call) => call.method === 'POST')
      .map((call) => new Headers(call.init?.headers).get(IDEMPOTENCY_KEY_HEADER));
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('re-verifies the gate before writing and stops if it was turned off', async () => {
    const { count, view } = await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await screen.findByLabelText('Product name');
    capability = capabilityFor({ canCreateProduct: false });
    await fillAndCreate();
    await screen.findByRole('alert');
    expect(count('POST', '/products')).toBe(0);
    expect(screen.queryByLabelText('Product name')).toBeNull();
    await view.unmount();
  });

  it('closes the form and sends nothing when the workspace changes', async () => {
    const { count, view } = await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await screen.findByLabelText('Product name');
    mockWorkspace = { id: OTHER_WORKSPACE_ID, permissions: [...PERMISSIONS] };
    capability = capabilityFor({ canCreateProduct: false, workspaceId: OTHER_WORKSPACE_ID });
    await view.rerender(<ProductsRoute />);
    await waitFor(() => expect(screen.queryByLabelText('Product name')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Back to products' })).toBeNull();
    expect(count('POST', '/products')).toBe(0);
  });

  it('retires the open form on a session change instead of reopening it later', async () => {
    const { count, view } = await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await screen.findByLabelText('Product name');
    mockSession = 'session-2';
    await view.rerender(<ProductsRoute />);
    await waitFor(() => expect(screen.queryByLabelText('Product name')).toBeNull());
    mockSession = 'session-1';
    await view.rerender(<ProductsRoute />);
    expect(screen.queryByLabelText('Product name')).toBeNull();
    expect(count('POST', '/products')).toBe(0);
  });
});
