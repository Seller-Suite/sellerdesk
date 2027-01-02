import { ApiError } from '@repo/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { ThemeModeProvider } from '@repo/ui';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { AppState, Dimensions } from 'react-native';

import CatalogRoute from '@/app/(workspace)/products';
import {
  createCatalogReadAuthorityFixture,
  catalogFixtureNavigation as mockFixtureNavigation,
  catalogFixtureNativeProof as mockFixtureNativeProof,
} from '../utils/catalogReadAuthorityFixture';

import { CatalogProductRow } from '@/catalog/catalogRows';
import { CatalogResults } from '@/catalog/catalogResults';

// Record real component props before React Native translates press handlers into responder events.
jest.mock('@/catalog/catalogRows', () => {
  const rows = jest.requireActual('@/catalog/catalogRows');
  return { ...rows, CatalogProductRow: jest.fn(rows.CatalogProductRow) };
});
jest.mock('@/catalog/catalogResults', () => {
  const results = jest.requireActual('@/catalog/catalogResults');
  return { ...results, CatalogResults: jest.fn(results.CatalogResults) };
});

/** Capture callbacks from the same committed product page. */
async function productActions() {
  await screen.findByLabelText('View variants for TEST-ONLY Product');
  const row = jest.mocked(CatalogProductRow).mock.calls.at(-1);
  const results = jest.mocked(CatalogResults).mock.calls.at(-1);
  if (!row || !results) throw new Error('Missing product controls');
  return { open: row[0].onOpen, more: results[0].onMore };
}

let cache: QueryClient;
let holdDisabledPlaceholderGc = false;
let heldDisabledPlaceholderGc = 0;
let mockClient = {};
let mockSession = 'session-1';
let mockPending = false;
let mockSessionError: Error | undefined;
const mockProducts = jest.fn();
const mockVariants = jest.fn();
let mockWorkspace: { id: string; permissions: string[] } | undefined = {
  id: 'workspace-test-1',
  permissions: ['products.read'],
};
let mockSelectionReady = true;
let mockUserId: string | undefined = 'test-user';
const mockReadSession = () => ({
  isPending: mockPending,
  isRefetching: false,
  error: mockSessionError,
  data: mockUserId
    ? {
        session: { id: mockSession, userId: mockUserId },
        user: { id: mockUserId, emailVerified: true },
      }
    : undefined,
});
const mockAuthority = createCatalogReadAuthorityFixture(
  mockReadSession,
  () => mockWorkspace,
  () => mockClient,
  () => mockSelectionReady
);
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: mockSelectionReady,
    selectionProof: mockAuthority.selection.proof,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockReadSession(),
  },
}));
jest.mock('expo-router', () => ({ useNavigation: () => mockFixtureNavigation }));
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockFixtureNativeProof,
}));
const originalAppState = AppState.currentState;
beforeEach(() => {
  AppState.currentState = 'active';
});
afterEach(() => {
  AppState.currentState = originalAppState;
});
jest.mock('@repo/api-client', () => ({
  ApiError: jest.requireActual('@repo/api-client').ApiError,
  createScopedApiClient: (client: object, current: () => boolean) => (current() ? client : null),
  useApiClient: () => mockClient,
  listCatalogProducts: (...args: unknown[]) => mockProducts(...args),
  listCatalogVariants: (...args: unknown[]) => mockVariants(...args),
}));

const product = {
  id: 'test-product',
  name: 'TEST-ONLY Product',
  description: 'TEST-ONLY Description',
  category: 'TEST',
  version: 1,
};
const variant = {
  id: 'test-variant',
  productId: product.id,
  productName: product.name,
  label: 'TEST-ONLY Blue',
  sku: 'TEST-SKU',
  currency: 'INR',
  salePriceMinor: 12000,
  onHand: 9,
  reserved: 4,
  available: 5,
  version: 1,
};

/** Uses the actual route and React Query with a synthetic read-only transport. */
function Wrapper({ children }: PropsWithChildren) {
  const [client] = useState(() => {
    const next = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    if (holdDisabledPlaceholderGc) {
      // Reproduce CI's delayed zero-time GC deterministically, only for the real disabled
      // placeholder created by useInfiniteQuery before the committed registration.
      next.getQueryCache().subscribe((event) => {
        if (
          event.type === 'added' &&
          event.query.queryKey[0] === 'catalog-products' &&
          event.query.queryKey.at(-1) === null
        ) {
          const query = event.query as unknown as { optionalRemove: () => void };
          jest.spyOn(query, 'optionalRemove').mockImplementation(() => undefined);
          heldDisabledPlaceholderGc++;
        }
      });
    }
    return next;
  });
  useEffect(() => {
    cache = client;
    return () => client.clear();
  }, [client]);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>
        <mockAuthority.Wrapper>{children}</mockAuthority.Wrapper>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** Sets the synthetic window size, the only layout input the row density reads. */
async function setWindowWidth(width: number) {
  await act(async () => {
    Dimensions.set({ window: { width, height: 800, scale: 1, fontScale: 1 } });
  });
}

afterEach(() => setWindowWidth(750));

beforeEach(() => {
  jest.clearAllMocks();
  holdDisabledPlaceholderGc = false;
  heldDisabledPlaceholderGc = 0;
  mockSession = 'session-1';
  mockPending = false;
  mockSessionError = undefined;
  mockSelectionReady = true;
  mockUserId = 'test-user';
  mockWorkspace = { id: 'workspace-test-1', permissions: ['products.read'] };
  mockProducts.mockResolvedValue({ items: [product], cursor: null });
  mockVariants.mockResolvedValue({ items: [variant], cursor: null });
});

it('opens product-specific inventory and displays each server stock figure', async () => {
  await render(<CatalogRoute />, { wrapper: Wrapper });
  await fireEvent.press(
    await screen.findByRole('button', { name: 'View variants for TEST-ONLY Product' })
  );
  expect(await screen.findByText('TEST-ONLY Blue')).toBeOnTheScreen();
  expect(screen.getByText('Available')).toBeOnTheScreen();
  expect(screen.getByText('On hand')).toBeOnTheScreen();
  expect(screen.getByText('Reserved')).toBeOnTheScreen();
  expect(screen.getByText('5')).toBeOnTheScreen();
  expect(screen.getByText('9')).toBeOnTheScreen();
  expect(screen.getByText('4')).toBeOnTheScreen();
  expect(mockVariants.mock.calls[0]?.slice(1, 3)).toEqual([
    'workspace-test-1',
    expect.objectContaining({ productId: product.id }),
  ]);
  await fireEvent.press(screen.getByRole('button', { name: 'Back to products' }));
  expect(
    await screen.findByRole('button', { name: 'View variants for TEST-ONLY Product' })
  ).toBeOnTheScreen();
});

it('pages and searches the product-specific variants using exact literal filters', async () => {
  mockVariants
    .mockResolvedValueOnce({ items: [variant], cursor: 'next-test' })
    .mockResolvedValue({ items: [], cursor: null });
  await render(<CatalogRoute />, { wrapper: Wrapper });
  expect(screen.queryByRole('tab', { name: 'Inventory' })).toBeNull();
  expect(mockVariants).not.toHaveBeenCalled();
  await fireEvent.press(
    await screen.findByRole('button', { name: 'View variants for TEST-ONLY Product' })
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
  await waitFor(() =>
    expect(mockVariants.mock.calls.at(-1)?.[2]).toMatchObject({ cursor: 'next-test' })
  );
  await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), ' TEST%_ ');
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() =>
    expect(mockVariants.mock.calls.at(-1)?.[2]).toMatchObject({
      q: 'TEST%_',
      productId: product.id,
    })
  );
  expect(await screen.findByText('No matching variants')).toBeOnTheScreen();
});

it('clears product selection on workspace switch and never reuses the previous inventory', async () => {
  const view = await render(<CatalogRoute />, { wrapper: Wrapper });
  await fireEvent.press(
    await screen.findByRole('button', { name: 'View variants for TEST-ONLY Product' })
  );
  expect(await screen.findByText('TEST-ONLY Blue')).toBeOnTheScreen();
  mockWorkspace = { id: 'workspace-test-2', permissions: ['products.read'] };
  mockProducts.mockResolvedValue({ items: [], cursor: null });
  await view.rerender(<CatalogRoute />);
  expect(await screen.findByText('No products yet')).toBeOnTheScreen();
  expect(screen.queryByText('TEST-ONLY Blue')).toBeNull();
  expect(mockProducts.mock.calls.at(-1)?.[1]).toBe('workspace-test-2');
});

it('does not query when the workspace permission is missing', async () => {
  mockWorkspace = { id: 'workspace-test-1', permissions: [] };
  await render(<CatalogRoute />, { wrapper: Wrapper });
  expect(screen.getByRole('alert')).toHaveTextContent(
    'You do not have access to products in this workspace.'
  );
  expect(mockProducts).not.toHaveBeenCalled();
  expect(mockVariants).not.toHaveBeenCalled();
});

it('retries a failed products list instead of misreporting zero products', async () => {
  mockProducts
    .mockRejectedValueOnce(new Error('TEST-ONLY error'))
    .mockResolvedValue({ items: [], cursor: null });
  await render(<CatalogRoute />, { wrapper: Wrapper });
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load products.');
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No products yet')).toBeOnTheScreen();
});

it.each(['selection', 'user', 'workspace'])(
  'does not query while the %s is unavailable',
  async (missing) => {
    if (missing === 'selection') mockSelectionReady = false;
    if (missing === 'user') mockUserId = undefined;
    if (missing === 'workspace') mockWorkspace = undefined;
    await render(<CatalogRoute />, { wrapper: Wrapper });
    expect(screen.getByText('Loading catalog…')).toBeOnTheScreen();
    expect(mockProducts).not.toHaveBeenCalled();
    expect(mockVariants).not.toHaveBeenCalled();
  }
);

it('pages products, applies valid product search only on submission, and clears it', async () => {
  const plain = {
    ...product,
    id: 'test-product-2',
    name: 'TEST-ONLY Plain',
    category: null,
    description: null,
  };
  mockProducts
    .mockResolvedValueOnce({ items: [product], cursor: 'product-page-2' })
    .mockResolvedValueOnce({ items: [plain], cursor: null })
    .mockResolvedValueOnce({ items: [], cursor: null })
    .mockResolvedValue({ items: [plain], cursor: null });
  await render(<CatalogRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
  expect(
    await screen.findByRole('button', { name: 'View variants for TEST-ONLY Plain' })
  ).toBeOnTheScreen();
  expect(mockProducts.mock.calls[1]?.[2]).toMatchObject({ cursor: 'product-page-2' });
  await fireEvent.changeText(screen.getByLabelText('Search products or SKU'), 'TEST missing');
  expect(mockProducts).toHaveBeenCalledTimes(2);
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
  expect(await screen.findByText('No matching products')).toBeOnTheScreen();
  expect(mockProducts.mock.calls.at(-1)?.[2]).toMatchObject({ q: 'TEST missing' });
  await fireEvent.press(screen.getByRole('button', { name: 'Clear search' }));
  await waitFor(() => expect(mockProducts.mock.calls.at(-1)?.[2]).toMatchObject({ q: undefined }));
  expect(
    await screen.findByRole('button', { name: 'View variants for TEST-ONLY Plain' })
  ).toBeOnTheScreen();
  expect(screen.queryByText('TEST-ONLY Description')).toBeNull();
});

it('blocks a NUL-containing search instead of contacting the catalog API', async () => {
  await render(<CatalogRoute />, { wrapper: Wrapper });
  await screen.findByRole('button', { name: 'View variants for TEST-ONLY Product' });
  await fireEvent.changeText(screen.getByLabelText('Search products or SKU'), 'TEST\0invalid');
  expect(screen.getByRole('alert')).toHaveTextContent('Remove unsupported characters.');
  expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
  expect(mockProducts).toHaveBeenCalledTimes(1);
});

it('recovers failed inventory and shows default label and missing SKU truthfully', async () => {
  const plain = { ...variant, label: null, sku: null, onHand: 0, reserved: 0, available: 0 };
  mockVariants
    .mockRejectedValueOnce(new Error('TEST-ONLY inventory failure'))
    .mockResolvedValue({ items: [plain], cursor: null });
  await setWindowWidth(1280);
  await render(<CatalogRoute />, { wrapper: Wrapper });
  await fireEvent.press(
    await screen.findByRole('button', { name: 'View variants for TEST-ONLY Product' })
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load inventory.');
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Default variant')).toBeOnTheScreen();
  expect(screen.getByText('No SKU')).toBeOnTheScreen();
  expect(screen.getAllByText('0')).toHaveLength(3);
});

it.each([401, 403, 404])('revokes loaded pages and controls on HTTP %s', async (status) => {
  mockProducts
    .mockResolvedValueOnce({ items: [product], cursor: 'next' })
    .mockRejectedValueOnce(new ApiError(status, 'denied', 'private'));
  await render(<CatalogRoute />, { wrapper: Wrapper });
  const { open, more } = await productActions();
  await fireEvent.press(screen.getByRole('button', { name: 'Load more' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'You do not have access to products in this workspace.'
  );
  expect(screen.queryByText(product.name)).toBeNull();
  expect(screen.queryByText('Try again')).toBeNull();
  await act(async () => {
    open();
    more();
  });
  expect(cache.getQueryCache().getAll()).toHaveLength(0);
  expect(mockProducts).toHaveBeenCalledTimes(2);
  expect(mockVariants).not.toHaveBeenCalled();
});

it.each(['session', 'user', 'permissions', 'client', 'loss'])(
  'isolates the mounted product list across %s changes',
  async (change) => {
    mockWorkspace = { id: 'workspace-test-1', permissions: ['products.read', 'orders.read'] };
    const view = await render(<CatalogRoute />, { wrapper: Wrapper });
    const { open } = await productActions();
    const old = cache.getQueryCache().getAll()[0];
    mockWorkspace.permissions.reverse();
    await view.rerender(<CatalogRoute />);
    expect(mockProducts).toHaveBeenCalledTimes(1);
    mockProducts.mockResolvedValue({ items: [], cursor: null });
    if (change === 'session') mockSession = 'session-2';
    if (change === 'user') mockUserId = 'user-2';
    if (change === 'permissions') mockWorkspace.permissions = ['products.read'];
    if (change === 'client') mockClient = {};
    if (change === 'loss') mockWorkspace.permissions = [];
    await view.rerender(<CatalogRoute />);
    await act(async () => {
      open();
    });
    if (change === 'loss') expect(screen.getByRole('alert')).toBeOnTheScreen();
    else expect(await screen.findByText('No products yet')).toBeOnTheScreen();
    expect(cache.getQueryCache().getAll()).not.toContain(old);
    expect(mockVariants).not.toHaveBeenCalled();
  }
);

it('cancels in-flight paging on search and ignores retired actions and late responses', async () => {
  let finish!: () => void;
  mockProducts
    .mockResolvedValueOnce({ items: [product], cursor: 'next' })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ items: [product], cursor: null });
        })
    )
    .mockResolvedValue({ items: [], cursor: null });
  await render(<CatalogRoute />, { wrapper: Wrapper });
  const { open, more } = await productActions();
  await act(async () => {
    more();
    more();
  });
  expect(mockProducts).toHaveBeenCalledTimes(2);
  const signal = mockProducts.mock.calls[1][3].signal;
  await fireEvent.changeText(screen.getByLabelText('Search products or SKU'), ' other ');
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
  expect(signal.aborted).toBe(true);
  await act(async () => {
    finish();
    more();
    open();
  });
  expect(await screen.findByText('No matching products')).toBeOnTheScreen();
  expect(mockProducts).toHaveBeenCalledTimes(3);
  expect(mockVariants).not.toHaveBeenCalled();
});

it('stops repeated cursors and opens only the latest row for a product', async () => {
  mockProducts.mockResolvedValueOnce({ items: [product], cursor: 'next' }).mockResolvedValueOnce({
    items: [{ ...product, name: 'Updated', version: 2 }],
    cursor: 'next',
  });
  await render(<CatalogRoute />, { wrapper: Wrapper });
  const { open } = await productActions();
  await fireEvent.press(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByText('Updated');
  await act(async () => {
    open();
  });
  expect(screen.queryByText('Load more')).toBeNull();
  expect(screen.queryByText(product.name)).toBeNull();
  expect(mockVariants).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText('View variants for Updated'));
  expect(await screen.findByText('TEST-ONLY Blue')).toBeOnTheScreen();
});

it.each([401, 403, 404])(
  'revokes variant drill data and retained callbacks on HTTP %s',
  async (status) => {
    mockVariants
      .mockResolvedValueOnce({ items: [variant], cursor: 'next' })
      .mockRejectedValueOnce(new ApiError(status, 'denied', 'private'));
    await render(<CatalogRoute />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByLabelText('View variants for TEST-ONLY Product'));
    await screen.findByText(variant.label);
    const controls = jest.mocked(CatalogResults).mock.calls.at(-1)![0];
    await fireEvent.press(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have access to products in this workspace.'
    );
    expect(screen.queryByText(variant.label)).toBeNull();
    expect(screen.queryByText(product.name)).toBeNull();
    await act(async () => {
      controls.onMore();
      controls.onRetry();
    });
    expect(cache.getQueryCache().getAll()).toHaveLength(0);
    expect(mockVariants).toHaveBeenCalledTimes(2);
  }
);

it('aborts retired variant paging on search and rejects stale controls', async () => {
  let finish!: () => void;
  mockVariants
    .mockResolvedValueOnce({ items: [variant], cursor: 'next' })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ items: [variant], cursor: null });
        })
    )
    .mockResolvedValue({ items: [], cursor: null });
  await render(<CatalogRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText('View variants for TEST-ONLY Product'));
  await screen.findByText(variant.label);
  const controls = jest.mocked(CatalogResults).mock.calls.at(-1)![0];
  await act(async () => {
    controls.onMore();
    controls.onMore();
  });
  expect(mockVariants).toHaveBeenCalledTimes(2);
  const signal = mockVariants.mock.calls[1][3].signal;
  await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), ' other ');
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
  expect(signal.aborted).toBe(true);
  await act(async () => {
    finish();
    controls.onMore();
    controls.onRetry();
  });
  expect(await screen.findByText('No matching variants')).toBeOnTheScreen();
  expect(mockVariants).toHaveBeenCalledTimes(3);
  expect(mockVariants.mock.calls[2][2]).toMatchObject({ productId: product.id, q: 'other' });
  expect(screen.queryByText(variant.label)).toBeNull();
});

it('deduplicates variant rows and stops repeated cursors', async () => {
  mockVariants
    .mockResolvedValueOnce({ items: [variant], cursor: 'next' })
    .mockResolvedValueOnce({ items: [{ ...variant, label: 'Updated variant' }], cursor: 'next' });
  await render(<CatalogRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText('View variants for TEST-ONLY Product'));
  await screen.findByText(variant.label);
  const controls = jest.mocked(CatalogResults).mock.calls.at(-1)![0];
  await fireEvent.press(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByText('Updated variant');
  await act(async () => {
    controls.onMore();
  });
  expect(screen.queryByText(variant.label)).toBeNull();
  expect(screen.queryByText('Load more')).toBeNull();
  expect(mockVariants).toHaveBeenCalledTimes(2);
});

it('rejects a variant for another product without rendering that row', async () => {
  mockVariants.mockResolvedValue({
    items: [{ ...variant, productId: 'other-product' }],
    cursor: null,
  });
  await render(<CatalogRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText('View variants for TEST-ONLY Product'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load inventory.');
  expect(screen.queryByText(variant.label)).toBeNull();
});

it('retires a drill on session replacement and ignores its old controls', async () => {
  mockVariants.mockResolvedValue({ items: [variant], cursor: 'next' });
  const view = await render(<CatalogRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText('View variants for TEST-ONLY Product'));
  await screen.findByText(variant.label);
  const controls = jest.mocked(CatalogResults).mock.calls.at(-1)![0];
  const old = cache
    .getQueryCache()
    .getAll()
    .find((query) => query.queryKey[0] === 'catalog-variants');
  mockSession = 'session-2';
  mockProducts.mockResolvedValue({ items: [], cursor: null });
  await view.rerender(<CatalogRoute />);
  await act(async () => {
    controls.onMore();
    controls.onRetry();
  });
  expect(await screen.findByText('No products yet')).toBeOnTheScreen();
  expect(screen.queryByText(variant.label)).toBeNull();
  expect(cache.getQueryCache().getAll()).not.toContain(old);
  expect(mockVariants).toHaveBeenCalledTimes(1);
});

it.each([401, 403, 404])(
  'latches delayed HTTP %s from a retired product filter in the same visit',
  async (status) => {
    let rejectOld!: (error: Error) => void;
    mockProducts.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectOld = reject;
        })
    );
    await render(<CatalogRoute />, { wrapper: Wrapper });
    await waitFor(() => expect(mockProducts).toHaveBeenCalledTimes(1));
    await fireEvent.changeText(screen.getByLabelText('Search products or SKU'), 'new');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await screen.findByRole('button', { name: 'View variants for TEST-ONLY Product' });
    expect(mockProducts.mock.calls[0][3].signal.aborted).toBe(true);
    await act(async () => rejectOld(new ApiError(status, 'denied', 'private')));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have access to products in this workspace.'
    );
    expect(screen.queryByText(product.name)).toBeNull();
    expect(screen.queryByLabelText('Search products or SKU')).toBeNull();
    expect(cache.getQueryCache().getAll()).toHaveLength(0);
  }
);

it('latches a late real variant refusal after returning to products', async () => {
  let rejectOld!: (error: Error) => void;
  mockVariants.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectOld = reject;
      })
  );
  await render(<CatalogRoute />, { wrapper: Wrapper });
  await fireEvent.press(
    await screen.findByRole('button', { name: 'View variants for TEST-ONLY Product' })
  );
  await waitFor(() => expect(mockVariants).toHaveBeenCalledTimes(1));
  await fireEvent.press(screen.getByRole('button', { name: 'Back to products' }));
  await screen.findByRole('button', { name: 'View variants for TEST-ONLY Product' });
  await act(async () => rejectOld(new ApiError(403, 'denied', 'private')));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'You do not have access to products in this workspace.'
  );
});

it.each(['older session refusal', 'same-visit abort'])(
  'ignores %s from a retired request',
  async (kind) => {
    let rejectOld!: (error: Error) => void;
    mockProducts.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectOld = reject;
        })
    );
    const view = await render(<CatalogRoute />, { wrapper: Wrapper });
    await waitFor(() => expect(mockProducts).toHaveBeenCalledTimes(1));
    if (kind === 'older session refusal') {
      mockSession = 'session-2';
      await view.rerender(<CatalogRoute />);
    } else {
      await fireEvent.changeText(screen.getByLabelText('Search products or SKU'), 'new');
      await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    }
    await screen.findByRole('button', { name: 'View variants for TEST-ONLY Product' });
    await act(async () =>
      rejectOld(
        kind === 'older session refusal'
          ? new ApiError(403, 'denied', 'private')
          : Object.assign(new Error('aborted'), { name: 'AbortError' })
      )
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'View variants for TEST-ONLY Product' })
    ).toBeOnTheScreen();
  }
);

it.each(['pending', 'error'])(
  'withdraws retained catalog data during session %s without latching a network failure',
  async (kind) => {
    const view = await render(<CatalogRoute />, { wrapper: Wrapper });
    await screen.findByRole('button', { name: 'View variants for TEST-ONLY Product' });
    if (kind === 'pending') mockPending = true;
    else mockSessionError = new Error('temporary session refresh failure');
    await view.rerender(<CatalogRoute />);
    expect(screen.getByText('Loading catalog…')).toBeOnTheScreen();
    expect(screen.queryByText(product.name)).toBeNull();
    expect(cache.getQueryCache().getAll()).toHaveLength(0);
    expect(mockProducts).toHaveBeenCalledTimes(1);
    mockPending = false;
    mockSessionError = undefined;
    await view.rerender(<CatalogRoute />);
    expect(
      await screen.findByRole('button', { name: 'View variants for TEST-ONLY Product' })
    ).toBeOnTheScreen();
  }
);

it.each(['before', 'during'])(
  'keeps a real denial %s a temporary readiness outage in the same authorization visit',
  async (when) => {
    holdDisabledPlaceholderGc = when === 'during';
    let rejectRead!: (error: Error) => void;
    mockProducts.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectRead = reject;
        })
    );
    const view = await render(<CatalogRoute />, { wrapper: Wrapper });
    await waitFor(() => expect(mockProducts).toHaveBeenCalledTimes(1));
    if (when === 'during') {
      expect(heldDisabledPlaceholderGc).toBeGreaterThan(0);
      expect(
        cache
          .getQueryCache()
          .getAll()
          .some((query) => query.queryKey.at(-1) === null)
      ).toBe(true);
    }
    if (when === 'before') {
      await act(async () => rejectRead(new ApiError(403, 'forbidden', 'private')));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'You do not have access to products in this workspace.'
      );
    }
    mockPending = true;
    await view.rerender(<CatalogRoute />);
    expect(screen.getByText('Loading catalog…')).toBeOnTheScreen();
    expect(cache.getQueryCache().getAll()).toHaveLength(0);
    if (when === 'during') {
      expect(mockProducts.mock.calls[0][3].signal.aborted).toBe(true);
      await act(async () => rejectRead(new ApiError(404, 'not-found', 'private')));
    }
    mockPending = false;
    mockSessionError = new Error('temporary outage');
    await view.rerender(<CatalogRoute />);
    expect(screen.getByText('Loading catalog…')).toBeOnTheScreen();
    mockSessionError = undefined;
    await view.rerender(<CatalogRoute />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have access to products in this workspace.'
    );
    expect(mockProducts).toHaveBeenCalledTimes(1);
    mockSession = 'session-new';
    await view.rerender(<CatalogRoute />);
    expect(
      await screen.findByRole('button', { name: 'View variants for TEST-ONLY Product' })
    ).toBeOnTheScreen();
  }
);
