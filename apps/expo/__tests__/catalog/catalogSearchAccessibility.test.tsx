import { ApiError } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { AppState, Dimensions } from 'react-native';

import CatalogRoute from '@/app/(workspace)/products';
import {
  createCatalogReadAuthorityFixture,
  catalogFixtureNavigation as mockFixtureNavigation,
  catalogFixtureNativeProof as mockFixtureNativeProof,
} from '../utils/catalogReadAuthorityFixture';
import { CatalogSearch } from '@/catalog/catalogResults';

// Record the real props of the mounted search control so retired callbacks can be replayed.
jest.mock('@/catalog/catalogResults', () => {
  const results = jest.requireActual('@/catalog/catalogResults');
  return { ...results, CatalogSearch: jest.fn(results.CatalogSearch) };
});

let cache: QueryClient;
let mockSession = 'session-1';
const mockClient = {};
const mockProducts = jest.fn();
const mockVariants = jest.fn();
const mockWorkspace = { id: 'workspace-test-1', permissions: ['products.read'] };
const mockReadSession = () => ({
  isPending: false,
  isRefetching: false,
  error: undefined,
  data: {
    session: { id: mockSession, userId: 'test-user' },
    user: { id: 'test-user', emailVerified: true },
  },
});
const mockAuthority = createCatalogReadAuthorityFixture(
  mockReadSession,
  () => mockWorkspace,
  () => mockClient
);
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
const PRODUCT_ROW = 'View variants for TEST-ONLY Product';

/** Renders the actual route inside a synthetic read-only query client. */
function Wrapper({ children }: PropsWithChildren) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  );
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

/** A promise whose settlement the test controls, so loading states can be observed. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Product-level props of the most recently committed search control. */
const latestSearch = () => jest.mocked(CatalogSearch).mock.calls.at(-1)![0];

const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');
afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

beforeEach(() => {
  jest.clearAllMocks();
  mockSession = 'session-1';
  mockProducts.mockResolvedValue({ items: [product], cursor: null });
  mockVariants.mockResolvedValue({ items: [variant], cursor: null });
});

describe.each([
  ['desktop', 1280],
  ['narrow', 390],
])('catalog search and results at %s width (%ipx)', (_layout, width) => {
  beforeEach(() =>
    Dimensions.set({
      window: { width, height: 800, scale: 2, fontScale: 1 },
      screen: { width, height: 800, scale: 2, fontScale: 1 },
    })
  );

  it('exposes a labelled search region whose controls are all reachable', async () => {
    await render(<CatalogRoute />, { wrapper: Wrapper });
    expect(await screen.findByRole('button', { name: PRODUCT_ROW })).toBeOnTheScreen();
    // The region is not made accessible itself (that would merge its controls on iOS), so check the prop.
    const input = screen.getByLabelText('Search products or SKU');
    let region = input.parent;
    while (region && region.props.accessibilityRole !== 'search') region = region.parent;
    expect(region).toBeTruthy();
    expect(input.props.returnKeyType).toBe('search');
    expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Clear search' })).toBeEnabled();
    expect(screen.getByLabelText('Products')).toBeOnTheScreen();
  });

  it('never queries while typing and sends one trimmed query per submitted keyboard search', async () => {
    await render(<CatalogRoute />, { wrapper: Wrapper });
    await screen.findByRole('button', { name: PRODUCT_ROW });
    const input = screen.getByLabelText('Search products or SKU');
    await fireEvent.changeText(input, ' TEST%_ ');
    await fireEvent.changeText(input, ' TEST%_ x ');
    expect(mockProducts).toHaveBeenCalledTimes(1);
    await fireEvent(input, 'submitEditing');
    await waitFor(() => expect(mockProducts).toHaveBeenCalledTimes(2));
    expect(mockProducts.mock.calls[1]?.[1]).toBe('workspace-test-1');
    expect(mockProducts.mock.calls[1]?.[2]).toMatchObject({ q: 'TEST%_ x', limit: 25 });
    await screen.findByRole('button', { name: PRODUCT_ROW });
    // A repeated keyboard submit and the Search button apply the same filter without a new query.
    await fireEvent(screen.getByLabelText('Search products or SKU'), 'submitEditing');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    expect(mockProducts).toHaveBeenCalledTimes(2);
    // The control keeps the typed draft, proving it was not remounted and lost its focus.
    expect(screen.getByLabelText('Search products or SKU').props.value).toBe(' TEST%_ x ');
  });

  it('blocks keyboard submit of unsupported characters and explains why', async () => {
    await render(<CatalogRoute />, { wrapper: Wrapper });
    await screen.findByRole('button', { name: PRODUCT_ROW });
    const input = screen.getByLabelText('Search products or SKU');
    await fireEvent.changeText(input, 'TEST\0invalid');
    await fireEvent(input, 'submitEditing');
    expect(screen.getByRole('alert')).toHaveTextContent('Remove unsupported characters.');
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
    expect(mockProducts).toHaveBeenCalledTimes(1);
  });

  it('applies the same keyboard submit contract to product variants', async () => {
    await render(<CatalogRoute />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: PRODUCT_ROW }));
    await screen.findByText('TEST-ONLY Blue');
    expect(screen.getByLabelText('Variants')).toBeOnTheScreen();
    const input = screen.getByLabelText('Search variants or SKU');
    expect(input.props.returnKeyType).toBe('search');
    await fireEvent.changeText(input, ' TEST-SKU ');
    expect(mockVariants).toHaveBeenCalledTimes(1);
    await fireEvent(input, 'submitEditing');
    await waitFor(() => expect(mockVariants).toHaveBeenCalledTimes(2));
    expect(mockVariants.mock.calls[1]?.[2]).toMatchObject({ q: 'TEST-SKU', productId: product.id });
    await fireEvent(screen.getByLabelText('Search variants or SKU'), 'submitEditing');
    expect(mockVariants).toHaveBeenCalledTimes(2);
  });

  it('announces first load as a busy progress state, then the products', async () => {
    const first = deferred<{ items: unknown[]; cursor: null }>();
    mockProducts.mockReturnValueOnce(first.promise);
    await render(<CatalogRoute />, { wrapper: Wrapper });
    const progress = await screen.findByRole('progressbar', { name: 'Loading catalog…' });
    expect(progress).toBeBusy();
    expect(progress.props.accessibilityLiveRegion).toBe('polite');
    expect(screen.getByLabelText('Search products or SKU')).toBeOnTheScreen();
    await act(async () => first.resolve({ items: [product], cursor: null }));
    expect(await screen.findByRole('button', { name: PRODUCT_ROW })).toBeOnTheScreen();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('shows a generic assertive first-load error and retries into the busy progress state', async () => {
    const retry = deferred<{ items: unknown[]; cursor: null }>();
    mockProducts
      .mockRejectedValueOnce(new Error('TEST-ONLY private backend detail'))
      .mockReturnValueOnce(retry.promise);
    await render(<CatalogRoute />, { wrapper: Wrapper });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load products.');
    expect(alert.props.accessibilityLiveRegion).toBe('assertive');
    expect(screen.queryByText(/private backend detail/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('progressbar', { name: 'Loading catalog…' })).toBeBusy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(mockProducts).toHaveBeenCalledTimes(2);
    await act(async () => retry.resolve({ items: [], cursor: null }));
    expect(await screen.findByText('No products yet')).toBeOnTheScreen();
  });

  it('keeps a failed refresh retry busy and single-flight while loaded data exists', async () => {
    const retry = deferred<{ items: unknown[]; cursor: null }>();
    mockProducts
      .mockResolvedValueOnce({ items: [product], cursor: 'next' })
      .mockRejectedValueOnce(new Error('TEST-ONLY private backend detail'))
      .mockReturnValueOnce(retry.promise);
    await render(<CatalogRoute />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load products.');
    expect(screen.queryByText(/private backend detail/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeBusy());
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(mockProducts).toHaveBeenCalledTimes(3);
    await act(async () => retry.resolve({ items: [], cursor: null }));
    expect(await screen.findByText('No products yet')).toBeOnTheScreen();
  });

  it('keeps the empty and no-match states in polite regions and the search reachable', async () => {
    mockProducts.mockResolvedValue({ items: [], cursor: null });
    await render(<CatalogRoute />, { wrapper: Wrapper });
    const empty = await screen.findByText('No products yet');
    expect(empty.parent?.props.accessibilityLiveRegion).toBe('polite');
    await fireEvent.changeText(screen.getByLabelText('Search products or SKU'), 'zzz');
    await fireEvent(screen.getByLabelText('Search products or SKU'), 'submitEditing');
    const none = await screen.findByText('No matching products');
    expect(none.parent?.props.accessibilityLiveRegion).toBe('polite');
    expect(screen.getByRole('button', { name: 'Clear search' })).toBeEnabled();
  });

  it('marks the list and Load more busy while the next page loads', async () => {
    const next = deferred<{ items: unknown[]; cursor: null }>();
    mockProducts
      .mockResolvedValueOnce({ items: [product], cursor: 'next' })
      .mockReturnValueOnce(next.promise);
    await render(<CatalogRoute />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getByLabelText('Products')).toBeBusy());
    expect(screen.getByRole('button', { name: 'Load more' })).toBeBusy();
    await fireEvent.press(screen.getByRole('button', { name: 'Load more' }));
    expect(mockProducts).toHaveBeenCalledTimes(2);
    await act(async () =>
      next.resolve({ items: [{ ...product, id: 'p2', name: 'TEST-ONLY Two' }], cursor: null })
    );
    expect(
      await screen.findByRole('button', { name: 'View variants for TEST-ONLY Two' })
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('Products')).not.toBeBusy();
  });

  it.each([401, 403, 404])(
    'replaces the screen with a retry-free refusal on HTTP %s and ignores the retired search',
    async (status) => {
      mockProducts
        .mockResolvedValueOnce({ items: [product], cursor: 'next' })
        .mockRejectedValueOnce(new ApiError(status, 'denied', 'private'));
      await render(<CatalogRoute />, { wrapper: Wrapper });
      await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
      const refusal = await screen.findByRole('alert');
      expect(refusal).toHaveTextContent('You do not have access to products in this workspace.');
      expect(refusal.props.accessibilityLiveRegion).toBe('assertive');
      expect(screen.queryByLabelText('Search products or SKU')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(screen.queryByText(product.name)).toBeNull();
      const retired = latestSearch();
      await act(async () => {
        retired.onSearch('retired');
      });
      expect(mockProducts).toHaveBeenCalledTimes(2);
      expect(cache.getQueryCache().getAll()).toHaveLength(0);
    }
  );

  it('ignores a retained search callback after the session is replaced', async () => {
    const view = await render(<CatalogRoute />, { wrapper: Wrapper });
    await screen.findByRole('button', { name: PRODUCT_ROW });
    const retired = latestSearch();
    mockSession = 'session-2';
    mockProducts.mockResolvedValue({ items: [], cursor: null });
    await view.rerender(<CatalogRoute />);
    expect(await screen.findByText('No products yet')).toBeOnTheScreen();
    const calls = mockProducts.mock.calls.length;
    await act(async () => {
      retired.onSearch('stale');
    });
    expect(mockProducts).toHaveBeenCalledTimes(calls);
    expect(mockProducts.mock.calls.some((call) => call[2]?.q === 'stale')).toBe(false);
    expect(screen.getByText('No products yet')).toBeOnTheScreen();
  });

  it('ignores the product search callback once a product drill is open', async () => {
    await render(<CatalogRoute />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: PRODUCT_ROW }));
    await screen.findByText('TEST-ONLY Blue');
    const retiredProductSearch = jest
      .mocked(CatalogSearch)
      .mock.calls.find(([props]) => props.label === 'Search products or SKU')![0];
    await act(async () => {
      retiredProductSearch.onSearch('stale');
    });
    expect(mockProducts).toHaveBeenCalledTimes(1);
    expect(mockVariants).toHaveBeenCalledTimes(1);
  });
});
