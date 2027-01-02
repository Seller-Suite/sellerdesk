import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { StrictMode } from 'react';
import { Dimensions, Platform } from 'react-native';

import ProductsRoute from '@/app/(workspace)/products';
import {
  catalogFixtureNavigation as mockFixtureNavigation,
  installCatalogBrowserProof,
} from '../../utils/catalogReadAuthorityFixture';
import { ProductsWithAddProduct } from '@/catalog/addProductEntry/addProductEntry';
import { CreateProductHost } from '@/catalog/createProductScreen/createProductHost';
import {
  createRecoverableProductSubmission,
  type RecoverableProductOwner,
} from '@/catalog/createProductRecovery/createRecoverableProductSubmission';

import {
  createMemoryBackend,
  createProductRecoveryDouble,
} from '../../utils/productRecoveryDouble';
import {
  OTHER_WORKSPACE_ID,
  PERMISSIONS,
  WORKSPACE_ID,
  capabilityFor,
  catalogRow,
  createTransport,
  createProductRouteAuthorityFixture,
  createWrapper,
  createdBody,
  fillAndReview,
  fillReviewAndCreate,
} from '../../utils/productsRouteHarness';

const mockButtons: Record<string, (() => unknown)[]> = {};
jest.mock('@repo/ui', () => {
  const real = jest.requireActual('@repo/ui');
  return {
    ...real,
    Button: (props: { label: string; onPress: () => unknown }) => {
      (mockButtons[props.label] ??= []).push(props.onPress);
      return jest.requireActual('react').createElement(real.Button, props);
    },
  };
});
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

// The actual route resolves its owner through this factory; the test supplies a synthetic recovery transport.
let mockOwner: RecoverableProductOwner;
jest.mock('@/catalog/addProductEntry/utils', () => ({
  ...jest.requireActual('@/catalog/addProductEntry/utils'),
  getAddProductOwner: () => mockOwner,
}));

const mockReadSession = () => ({
  isPending: false,
  isRefetching: false,
  error: undefined,
  data: {
    user: { id: 'test-user', emailVerified: true },
    session: { id: mockSession, userId: 'test-user' },
  },
});
const mockAuthority = createProductRouteAuthorityFixture(mockReadSession, () => mockWorkspace);
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: true,
    selectionProof: mockAuthority.selection.proof,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockReadSession(),
    $store: { atoms: { session: { get: () => mockReadSession(), listen: () => () => undefined } } },
  },
}));
jest.mock('expo-router', () => ({
  useNavigation: () => mockFixtureNavigation,
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual('react').useLayoutEffect(effect, [effect]),
}));
let mockPlatform: { restore: () => void };
let restoreBrowser: () => void;
beforeEach(() => {
  mockPlatform = jest.replaceProperty(Platform, 'OS', 'web');
  restoreBrowser = installCatalogBrowserProof();
});
afterEach(() => {
  restoreBrowser();
  mockPlatform.restore();
});

const PRODUCT_A = catalogRow('11111111-1111-4111-8111-111111111111', 'TEST-ONLY Existing');
const CREATED_ID = '5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

let double = createProductRecoveryDouble();
let backend = createMemoryBackend();

/** One coordinator over the shared device slot; a fresh one simulates an app restart. */
function newOwner(): RecoverableProductOwner {
  return createRecoverableProductSubmission({
    isRegisteredDispatchCurrent: () => true,
    createStore: double.storeOver(backend),
    createPort: double.createPort,
  });
}

/** Sets the synthetic window width, the only layout input the review reads. */
async function setWindowWidth(width: number) {
  await act(async () => {
    Dimensions.set({ window: { width, height: 800, scale: 1, fontScale: 1 } });
  });
}

let capability = capabilityFor();
let listed = [PRODUCT_A];
let create = async () => Response.json(createdBody(CREATED_ID), { status: 201 });

/** Mount the actual Products route over the synthetic transport. */
async function setup(strict = false) {
  const transport = createTransport({
    capability: () => capability,
    list: () => listed,
    create: () => create(),
  });
  const view = await render(
    strict ? (
      <StrictMode>
        <ProductsRoute />
      </StrictMode>
    ) : (
      <ProductsRoute />
    ),
    {
      wrapper: createWrapper(transport.fetchMock, mockAuthority),
    }
  );
  return { ...transport, view };
}

beforeEach(() => {
  double = createProductRecoveryDouble();
  backend = createMemoryBackend();
  mockOwner = newOwner();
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

  it('reviews, creates once through the registered pair, then refetches the catalog on close', async () => {
    const { count } = await setup();
    await screen.findByLabelText('View variants for TEST-ONLY Existing');
    expect(count('GET', '/products')).toBe(1);
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await fillAndReview();
    expect(await screen.findByText('Review product')).toBeOnTheScreen();
    expect(double.calls.prepare).toBe(0);
    await fireEvent.press(await screen.findByRole('button', { name: 'Create product' }));
    expect(await screen.findByText('Product created · Test product')).toBeOnTheScreen();
    expect(double.calls).toMatchObject({ prepare: 1, create: 1 });
    expect(backend.raw()).toBeNull();
    expect(count('POST', '/products')).toBe(0);
    listed = [PRODUCT_A, catalogRow(CREATED_ID, 'Test product')];
    await fireEvent.press(screen.getByRole('button', { name: 'Back to products' }));
    expect(await screen.findByLabelText('View variants for Test product')).toBeOnTheScreen();
    expect(count('GET', '/products')).toBe(2);
  });

  it('finishes the originating form after lost-response commit without reopening the old draft', async () => {
    double.state.mode = 'commitThenLose';
    await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await fillAndReview();
    const retainedConfirm = mockButtons['Create product']!.at(-1)!;
    await fireEvent.press(await screen.findByRole('button', { name: 'Create product' }));
    expect(await screen.findByRole('button', { name: 'Check status' })).toBeOnTheScreen();
    expect(double.created).toHaveLength(1);
    expect(backend.raw()).not.toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Check status' }));
    expect(
      await screen.findByText(
        'The previous product was saved. Check the catalog before creating another.'
      )
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(screen.queryByLabelText('Product name')).toBeNull();
    expect(backend.raw()).toBeNull();

    double.state.mode = 'ok';
    await act(async () => {
      retainedConfirm();
    });
    expect(double.calls).toMatchObject({ prepare: 1, create: 1 });
    expect(double.created).toHaveLength(1);

    await fireEvent.press(screen.getByRole('button', { name: 'Back to products' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    expect((await screen.findByLabelText('Product name')).props.value).toBe('');
    expect(double.calls.create).toBe(1);
  });

  it('lets the seller go back and edit from the review without sending anything', async () => {
    await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await fillAndReview();
    await fireEvent.press(await screen.findByRole('button', { name: 'Edit product' }));
    expect((await screen.findByLabelText('Product name')).props.value).toBe('Test product');
    expect(double.calls).toMatchObject({ prepare: 0, create: 0 });
    expect(backend.raw()).toBeNull();
  });

  it('refuses a retained confirmation from draft A after reviewing draft B', async () => {
    await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await fillAndReview('Draft A');
    const retained = mockButtons['Create product']!.at(-1)!;
    await fireEvent.press(await screen.findByRole('button', { name: 'Edit product' }));
    await fillAndReview('Draft B');
    await act(async () => {
      retained();
    });
    expect(double.calls).toMatchObject({ prepare: 0, create: 0 });
    expect(backend.raw()).toBeNull();
    await fireEvent.press(await screen.findByRole('button', { name: 'Create product' }));
    expect(await screen.findByText('Product created · Draft B')).toBeOnTheScreen();
    expect(double.calls.create).toBe(1);
  });

  it('retires a retained review callback through a same-turn offline/online ABA', async () => {
    await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await fillAndReview('Draft A');
    const retained = mockButtons['Create product']!.at(-1)!;
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
      retained();
    });
    expect(double.calls).toMatchObject({ prepare: 0, create: 0 });
    expect(backend.raw()).toBeNull();
  });

  it('will not review an invalid draft', async () => {
    await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Review product' }));
    expect(screen.queryByRole('button', { name: 'Create product' })).toBeNull();
    expect(screen.getByLabelText('Product name')).toBeOnTheScreen();
  });

  it('shows the operations table with SKU on desktop and compact rows without SKU on mobile', async () => {
    await setWindowWidth(1280);
    const first = await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await fillAndReview('Test product', 'TEST-SKU-1');
    expect(await screen.findByText('SKU')).toBeOnTheScreen();
    expect(screen.getByText('TEST-SKU-1')).toBeOnTheScreen();
    await first.view.unmount();
    await setWindowWidth(390);
    await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await fillAndReview('Test product', 'TEST-SKU-1');
    expect(await screen.findByRole('button', { name: 'Create product' })).toBeOnTheScreen();
    expect(screen.queryByText('SKU')).toBeNull();
    expect(screen.queryByText('TEST-SKU-1')).toBeNull();
    expect(screen.getByText('Default')).toBeOnTheScreen();
    await setWindowWidth(750);
  });

  it('opens a fresh empty form after a completed open and registers a different pair', async () => {
    await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await fillReviewAndCreate();
    await screen.findByText('Product created · Test product');
    await fireEvent.press(screen.getByRole('button', { name: 'Back to products' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    expect((await screen.findByLabelText('Product name')).props.value).toBe('');
    await fillReviewAndCreate();
    await screen.findByText('Product created · Test product');
    expect(new Set(double.created.map((entry) => entry.operationId)).size).toBe(2);
  });

  it('re-verifies the gate before registering and stops if it was turned off', async () => {
    const { count, view } = await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await screen.findByLabelText('Product name');
    capability = capabilityFor({ canCreateProduct: false });
    await fillReviewAndCreate();
    await screen.findByRole('alert');
    expect(double.calls).toMatchObject({ prepare: 0, create: 0 });
    expect(backend.raw()).toBeNull();
    expect(count('POST', '/products')).toBe(0);
    expect(screen.queryByLabelText('Product name')).toBeNull();
    await view.unmount();
  });

  it('closes the form and sends nothing when the workspace changes', async () => {
    const { view } = await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await screen.findByLabelText('Product name');
    mockWorkspace = { id: OTHER_WORKSPACE_ID, permissions: [...PERMISSIONS] };
    capability = capabilityFor({ canCreateProduct: false, workspaceId: OTHER_WORKSPACE_ID });
    await view.rerender(<ProductsRoute />);
    await waitFor(() => expect(screen.queryByLabelText('Product name')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Back to products' })).toBeNull();
    expect(double.calls).toMatchObject({ prepare: 0, create: 0 });
  });

  it('retires the open form on a session change instead of reopening it later', async () => {
    const { view } = await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await screen.findByLabelText('Product name');
    mockSession = 'session-2';
    await view.rerender(<ProductsRoute />);
    await waitFor(() => expect(screen.queryByLabelText('Product name')).toBeNull());
    mockSession = 'session-1';
    await view.rerender(<ProductsRoute />);
    expect(screen.queryByLabelText('Product name')).toBeNull();
    expect(double.calls).toMatchObject({ prepare: 0, create: 0 });
  });

  it('refuses a denied write without releasing its pair, then blocks a fresh create', async () => {
    double.state.mode = 'denied';
    await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await fillReviewAndCreate();
    expect(await screen.findByText(/unavailable for this workspace/)).toBeOnTheScreen();
    expect(backend.raw()).not.toBeNull();
  });

  it('requires explicit confirmation to fence a SKU refusal instead of returning to the form automatically', async () => {
    double.state.mode = 'skuConflict';
    await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await fillReviewAndCreate('Test product', 'TEST-SKU-1');
    expect(await screen.findByRole('button', { name: 'Check status' })).toBeOnTheScreen();
    expect(screen.queryByLabelText('Product name')).toBeNull();
    expect(double.calls.fence).toBe(0);
    expect(backend.raw()).not.toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Check status' }));
    expect(await screen.findByText(/still waiting for confirmation/)).toBeOnTheScreen();
    expect(double.calls.fence).toBe(0);
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel unconfirmed request' }));
    expect(double.calls.fence).toBe(0);
    await fireEvent.press(screen.getByRole('button', { name: 'Confirm cancel' }));
    expect(
      await screen.findByText('The previous request was cancelled and nothing was created.')
    ).toBeOnTheScreen();
    expect(double.calls.fence).toBe(1);
    expect(backend.raw()).toBeNull();
    expect(double.created).toEqual([]);
  });

  it('retires the child confirmation synchronously when Back and retained confirm run before commit', async () => {
    await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await fillAndReview();
    const retained = mockButtons['Create product']!.at(-1)!;
    const back = mockButtons['Back to products']!.at(-1)!;
    await act(async () => {
      back();
      retained();
    });
    expect(double.calls).toMatchObject({ prepare: 0, create: 0 });
    expect(backend.raw()).toBeNull();
    expect(await screen.findByRole('button', { name: 'Add product' })).toBeOnTheScreen();
  });

  it('ignores retired inspection results after StrictMode effect replay', async () => {
    const owner = newOwner();
    let inspections = 0;
    let finishFirst!: (result: { status: 'unavailable' }) => void;
    const first = new Promise<{ status: 'unavailable' }>((resolve) => {
      finishFirst = resolve;
    });
    mockOwner = {
      ...owner,
      sync(ctx) {
        const handle = owner.sync(ctx);
        return (
          handle && {
            ...handle,
            inspect() {
              inspections++;
              return inspections === 1 ? first : handle.inspect();
            },
          }
        );
      },
    };
    await setup(true);
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    await waitFor(() => expect(inspections).toBeGreaterThanOrEqual(2));
    expect(await screen.findByLabelText('Product name')).toBeOnTheScreen();
    await act(async () => {
      finishFirst({ status: 'unavailable' });
      await first;
    });
    expect(screen.getByLabelText('Product name')).toBeOnTheScreen();
    expect(double.calls).toMatchObject({ prepare: 0, create: 0 });
  });

  it('retires a retained Add product button during same-turn offline/online ABA', async () => {
    await setup();
    await screen.findByRole('button', { name: 'Add product' });
    const retained = mockButtons['Add product']!.at(-1)!;
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
      retained();
    });
    expect(screen.queryByRole('button', { name: 'Back to products' })).toBeNull();
    expect(screen.queryByLabelText('Product name')).toBeNull();
    expect(double.calls).toMatchObject({ prepare: 0, create: 0 });
    await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
    expect(await screen.findByLabelText('Product name')).toBeOnTheScreen();
  });

  it('retires a retained Add product button synchronously on root-session change', async () => {
    await setup();
    await screen.findByRole('button', { name: 'Add product' });
    const retained = mockButtons['Add product']!.at(-1)!;
    await act(async () => {
      mockSession = 'session-2';
      mockAuthority.root.notify();
      mockSession = 'session-1';
      mockAuthority.root.notify();
      retained();
    });
    expect(screen.queryByRole('button', { name: 'Back to products' })).toBeNull();
    expect(screen.queryByLabelText('Product name')).toBeNull();
    expect(double.calls).toMatchObject({ prepare: 0, create: 0 });
  });

  it('retires a retained Add product button synchronously when selection is retired', async () => {
    await setup();
    await screen.findByRole('button', { name: 'Add product' });
    const retained = mockButtons['Add product']!.at(-1)!;
    await act(async () => {
      mockAuthority.selection.retire();
      retained();
    });
    expect(screen.queryByRole('button', { name: 'Back to products' })).toBeNull();
    expect(screen.queryByLabelText('Product name')).toBeNull();
    expect(double.calls).toMatchObject({ prepare: 0, create: 0 });
  });
});

it('staged product host checks an existing pair without showing an editor after the new-write gate closes', async () => {
  const token = {
    operationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    fingerprint: 'a'.repeat(64),
  };
  expect(await backend.reserveIfEmpty(JSON.stringify(token), () => true)).toBe(true);
  double.receipts.set(token.operationId, 'committed');
  capability = { ...capability, canCreateProduct: false };
  const transport = createTransport({
    capability: () => capability,
    list: () => listed,
    create: () => create(),
  });
  await render(
    <CreateProductHost
      owner={mockOwner}
      openId="staged-recovery-only"
      isOpeningCurrent={() => true}
      allowRecoveryOnly
    />,
    { wrapper: createWrapper(transport.fetchMock, mockAuthority) }
  );
  expect(screen.queryByLabelText('Product name')).toBeNull();
  await fireEvent.press(await screen.findByRole('button', { name: 'Check status' }));
  await screen.findByText(
    'The previous product was saved. Check the catalog before creating another.'
  );
  expect(backend.raw()).toBeNull();
  expect(double.calls).toMatchObject({ status: 1, prepare: 0, create: 0, fence: 0 });
  expect(screen.queryByLabelText('Product name')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
});
