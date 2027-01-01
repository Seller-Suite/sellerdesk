import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { AppState, Dimensions } from 'react-native';

import CatalogRoute from '@/app/(workspace)/products';
import {
  createCatalogReadAuthorityFixture,
  catalogFixtureNavigation as mockFixtureNavigation,
  catalogFixtureNativeProof as mockFixtureNativeProof,
} from '../utils/catalogReadAuthorityFixture';

let cache: QueryClient;
const mockClient = {};
const mockProducts = jest.fn();
const mockVariants = jest.fn();
const mockWorkspace = { id: 'workspace-test-1', permissions: ['products.read'] };
const mockReadSession = () => ({
  isPending: false,
  isRefetching: false,
  error: undefined,
  data: {
    session: { id: 'session-1', userId: 'test-user' },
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
// Only the two list reads exist on this synthetic transport, so any write or other call would throw.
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

const PRODUCT_LABEL = 'View variants for TEST-ONLY Product';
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
const variantWithoutSku = { ...variant, id: 'test-variant-2', label: 'TEST-ONLY Red', sku: null };
const NARROW_WIDTHS = [320, 390, 768, 1023];
const WIDE_WIDTHS = [1024, 1280, 1440];

/** Uses the actual route and React Query with a synthetic read-only transport. */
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

/** Sets the synthetic window size, the only layout input the row density reads. */
async function setWindowWidth(width: number) {
  await act(async () => {
    Dimensions.set({ window: { width, height: 800, scale: 1, fontScale: 1 } });
  });
}

/** Mounts the real Products route at a width and opens the variant list of the synthetic product. */
async function openVariants(width: number) {
  await setWindowWidth(width);
  await render(<CatalogRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByRole('button', { name: PRODUCT_LABEL }));
  await screen.findByText('TEST-ONLY Blue');
}

/** Reads the class list a host element was rendered with. */
function classesOf(element: { props: { className?: string } }): string[] {
  return (element.props.className ?? '').split(/\s+/);
}

/** Walks up from a row's text to the bordered card surface that sets the row's density. */
function surfaceOf(element: ReturnType<typeof screen.getByText>) {
  let node = element.parent;
  while (node && !classesOf(node).includes('rounded-lg')) node = node.parent;
  if (!node) throw new Error('Row surface not found');
  return node;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockProducts.mockResolvedValue({ items: [product], cursor: null });
  mockVariants.mockResolvedValue({ items: [variant, variantWithoutSku], cursor: null });
});

afterEach(() => setWindowWidth(750));

describe.each(NARROW_WIDTHS)('narrow mounted catalog at %i wide', (width) => {
  it('omits the SKU from variant rows but keeps the real price and every stock figure', async () => {
    await openVariants(width);
    expect(screen.queryByText(/SKU/)).toBeNull();
    expect(screen.queryByText('No SKU')).toBeNull();
    expect(screen.getAllByText('₹120.00')).toHaveLength(2);
    expect(screen.getAllByText('Available')).toHaveLength(2);
    expect(screen.getAllByText('On hand')).toHaveLength(2);
    expect(screen.getAllByText('Reserved')).toHaveLength(2);
    expect(screen.getAllByText('5')).toHaveLength(2);
    expect(screen.getAllByText('9')).toHaveLength(2);
    expect(screen.getAllByText('4')).toHaveLength(2);
  });

  it('truncates the name to one line while the price is never truncated', async () => {
    await openVariants(width);
    // The first match is the page header; the last is inside a variant row.
    expect(screen.getAllByText('TEST-ONLY Product').at(-1)?.props.numberOfLines).toBe(1);
    expect(screen.getAllByText('₹120.00')[0]?.props.numberOfLines).toBeUndefined();
    expect(classesOf(screen.getAllByText('₹120.00')[0]!)).toContain('shrink-0');
  });

  it('renders compact product rows that keep the action and a touch-sized target', async () => {
    await setWindowWidth(width);
    await render(<CatalogRoute />, { wrapper: Wrapper });
    const row = await screen.findByRole('button', { name: PRODUCT_LABEL });
    expect(classesOf(row)).toEqual(expect.arrayContaining(['min-h-11', 'py-2']));
    expect(classesOf(row)).not.toContain('min-h-16');
    expect(screen.getByText('View variants')).toBeOnTheScreen();
    expect(screen.getByText('TEST')).toBeOnTheScreen();
    expect(screen.getByText('TEST-ONLY Product').props.numberOfLines).toBe(1);
    // Product-level rows stay free of any price or aggregate stock; only variants carry them.
    expect(screen.queryByText('₹120.00')).toBeNull();
    expect(screen.queryByText('Available')).toBeNull();
    expect(screen.queryByText('TEST-ONLY Description')).toBeNull();
  });
});

describe.each(WIDE_WIDTHS)('wide mounted catalog at %i wide', (width) => {
  it('keeps the SKU, the missing-SKU state, price and stock on variant rows', async () => {
    await openVariants(width);
    expect(screen.getByText('SKU: TEST-SKU')).toBeOnTheScreen();
    expect(screen.getByText('No SKU')).toBeOnTheScreen();
    expect(screen.getAllByText('₹120.00')).toHaveLength(2);
    expect(screen.getAllByText('Available')).toHaveLength(2);
    expect(screen.getAllByText('On hand')).toHaveLength(2);
    expect(screen.getAllByText('Reserved')).toHaveLength(2);
  });

  it('keeps the roomier product row with its description and action', async () => {
    await setWindowWidth(width);
    await render(<CatalogRoute />, { wrapper: Wrapper });
    const row = await screen.findByRole('button', { name: PRODUCT_LABEL });
    expect(classesOf(row)).toEqual(expect.arrayContaining(['min-h-16', 'p-3']));
    expect(classesOf(row)).not.toContain('min-h-11');
    expect(screen.getByText('TEST-ONLY Description')).toBeOnTheScreen();
    expect(screen.getByText('View variants')).toBeOnTheScreen();
  });
});

describe('density', () => {
  it('uses a smaller row surface on mobile than on desktop for the same variant', async () => {
    await openVariants(390);
    const compact = surfaceOf(screen.getAllByText('TEST-ONLY Blue')[0]!);
    expect(classesOf(compact)).toEqual(expect.arrayContaining(['mb-1.5', 'px-3', 'py-2']));
    expect(classesOf(compact)).not.toContain('p-3');
    await setWindowWidth(1280);
    const desktop = surfaceOf(screen.getAllByText('TEST-ONLY Blue')[0]!);
    expect(classesOf(desktop)).toEqual(expect.arrayContaining(['mb-2', 'p-3']));
  });

  it('switches layout live when the viewport crosses the laptop breakpoint, with no refetch', async () => {
    await openVariants(1023);
    expect(screen.queryByText(/SKU/)).toBeNull();
    const productCalls = mockProducts.mock.calls.length;
    const variantCalls = mockVariants.mock.calls.length;
    await setWindowWidth(1024);
    expect(screen.getByText('SKU: TEST-SKU')).toBeOnTheScreen();
    await setWindowWidth(1023);
    expect(screen.queryByText(/SKU/)).toBeNull();
    expect(mockProducts).toHaveBeenCalledTimes(productCalls);
    expect(mockVariants).toHaveBeenCalledTimes(variantCalls);
  });
});

describe('read-only guarantees', () => {
  it.each([390, 1280])(
    'only reads the synthetic catalog at %i wide and stores nothing new',
    async (width) => {
      await openVariants(width);
      expect(mockProducts).toHaveBeenCalled();
      expect(mockVariants).toHaveBeenCalled();
      expect(
        screen.queryByRole('button', { name: /save|delete|adjust|add product|edit/i })
      ).toBeNull();
      const mutations = cache.getMutationCache().getAll();
      expect(mutations).toHaveLength(0);
    }
  );
});
