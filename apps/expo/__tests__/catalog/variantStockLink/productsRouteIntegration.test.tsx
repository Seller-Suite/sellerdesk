import { ApiClientProvider, createApiClient } from '@repo/api-client';
import type { Permission, StockHistoryResponse } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { Dimensions, Platform } from 'react-native';

import ProductsRoute from '@/app/(workspace)/products';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { VariantStockLinkedRow } from '@/catalog/variantStockLink/variantStockLinkedRow';

jest.mock('@/catalog/variantStockLink/constants', () => ({
  ...jest.requireActual('@/catalog/variantStockLink/constants'),
  VARIANT_STOCK_LINK_ENABLED: true,
}));

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const PRODUCT = '33333333-3333-4333-8333-333333333333';
const VARIANT = '44444444-4444-4444-8444-444444444444';
const READ: Permission[] = ['products.read'];

let mockWorkspace: { id: string; permissions: Permission[] } | undefined;
let mockSession: string | undefined;
let mockRefetching = false;
let mockSelection = createWorkspaceSelectionProof();
let mockClient: ReturnType<typeof createApiClient>;
let mockRoot: ReturnType<typeof createRootSessionProofFixture>;
const mockSessionListeners = new Set<() => void>();
const USER = 'TEST-ONLY user';
const SESSION = 'TEST-ONLY session';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: true,
    selectionProof: mockSelection.proof,
  }),
}));
function mockSnapshot() {
  return {
    isPending: false,
    isRefetching: mockRefetching,
    data: {
      user: { id: USER },
      session: mockSession ? { id: mockSession, userId: USER } : undefined,
    },
  };
}
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSnapshot(),
    $store: {
      atoms: {
        session: {
          get: () => mockSnapshot(),
          listen: (notify: () => void) => {
            mockSessionListeners.add(notify);
            return () => {
              mockSessionListeners.delete(notify);
            };
          },
        },
      },
    },
  },
}));
jest.mock('@/catalog/variantStockLink/variantStockLinkedRow', () => {
  const row = jest.requireActual('@/catalog/variantStockLink/variantStockLinkedRow');
  return { ...row, VariantStockLinkedRow: jest.fn(row.VariantStockLinkedRow) };
});
function notifySession() {
  mockRoot.notify();
  mockSessionListeners.forEach((notify) => notify());
}
function commitSelection() {
  mockSelection.commit(WORKSPACE, READ.join(','), {
    userId: USER,
    sessionId: SESSION,
    client: mockClient,
  });
}

const product = {
  id: PRODUCT,
  name: 'TEST-ONLY shirt',
  description: null,
  category: null,
  version: 1,
};
const variant = {
  id: VARIANT,
  productId: PRODUCT,
  productName: product.name,
  label: 'TEST-ONLY Blue',
  sku: 'TEST-SKU',
  currency: 'INR',
  salePriceMinor: 12000,
  taxBasisPoints: 0,
  onHand: 9,
  reserved: 4,
  available: 5,
  version: 1,
};
const history: StockHistoryResponse = {
  items: [
    {
      id: '66666666-6666-4666-8666-666666666666',
      kind: 'restock',
      source: 'order',
      occurredAt: '2026-12-30T10:00:00.000Z',
      variant: {
        id: VARIANT,
        productId: PRODUCT,
        productName: product.name,
        variantLabel: variant.label,
        sku: variant.sku,
      },
      onHandDelta: 3,
      reservedDelta: 0,
      availableDelta: 3,
      availableBefore: null,
      availableAfter: null,
      order: null,
      actor: null,
      note: null,
    },
  ],
  access: { order: true, actor: true, note: true },
  nextCursor: null,
};

const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
const paths = () => fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname);

function Wrapper({ children }: PropsWithChildren) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  );
  useEffect(() => () => queryClient.clear(), [queryClient]);
  const Root = mockRoot.Wrapper;
  return (
    <Root>
      <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
        <QueryClientProvider client={queryClient}>
          <ApiClientProvider client={mockClient}>{children}</ApiClientProvider>
        </QueryClientProvider>
      </ThemeModeProvider>
    </Root>
  );
}

const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');
let platform: ReturnType<typeof jest.replaceProperty>;
const originalNavigatorOnline = Object.getOwnPropertyDescriptor(navigator, 'onLine');
beforeEach(() => {
  jest.clearAllMocks();
  mockWorkspace = { id: WORKSPACE, permissions: READ };
  mockSession = SESSION;
  mockRefetching = false;
  mockSessionListeners.clear();
  mockRoot = createRootSessionProofFixture(mockSnapshot);
  mockClient = createApiClient('http://api.test', {
    fetch: fetchMock,
    auth: { usesBrowserCookies: true },
  });
  mockSelection = createWorkspaceSelectionProof();
  commitSelection();
  platform = jest.replaceProperty(Platform, 'OS', 'web');
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  onlineManager.setOnline(true);
  fetchMock.mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/write-capabilities'))
      return Response.json({
        workspaceId: WORKSPACE,
        memberId: '88888888-8888-4888-8888-888888888888',
        permissions: READ,
        currency: 'INR',
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      });
    if (path.endsWith('/products/variants'))
      return Response.json({ items: [variant], cursor: null });
    if (path.endsWith('/products')) return Response.json({ items: [product], cursor: null });
    if (path.endsWith('/inventory/stock-movements')) return Response.json(history);
    throw new Error('Unexpected test request');
  });
});
afterEach(() => {
  platform.restore();
  if (originalNavigatorOnline) Object.defineProperty(navigator, 'onLine', originalNavigatorOnline);
  else Reflect.deleteProperty(navigator, 'onLine');
  onlineManager.setOnline(true);
});
afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

describe.each([
  ['narrow', 390],
  ['desktop', 1280],
])('products route, %s', (_name, width) => {
  it('walks products, variants and one variant stock history with typed read-only requests, then back', async () => {
    const size = { width, height: 900, scale: 1, fontScale: 1 };
    Dimensions.set({ window: size, screen: size });
    await render(<ProductsRoute />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByLabelText('View variants for TEST-ONLY shirt'));
    await fireEvent.press(
      await screen.findByLabelText('View stock history: TEST-ONLY shirt, TEST-ONLY Blue')
    );
    expect(await screen.findByText('On hand change: +3')).toBeOnTheScreen();
    expect(paths()).toEqual([
      `/api/workspaces/${WORKSPACE}/products`,
      `/api/workspaces/${WORKSPACE}/write-capabilities`,
      `/api/workspaces/${WORKSPACE}/products/variants`,
      `/api/workspaces/${WORKSPACE}/inventory/stock-movements`,
    ]);
    expect(
      fetchMock.mock.calls.every(([, init]) => init?.method === 'GET' && init.cache === 'no-store')
    ).toBe(true);
    const url = new URL(String(fetchMock.mock.calls.at(-1)![0]));
    expect(Object.fromEntries(url.searchParams)).toEqual({ limit: '25', variantId: VARIANT });

    await fireEvent.press(screen.getByRole('button', { name: 'Back to inventory' }));
    expect(
      await screen.findByLabelText('View stock history: TEST-ONLY shirt, TEST-ONLY Blue')
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Back to products' }));
    expect(await screen.findByLabelText('View variants for TEST-ONLY shirt')).toBeOnTheScreen();
  });
});

it('reads nothing and offers no stock link while the session id is missing', async () => {
  mockSession = undefined;
  await render(<ProductsRoute />, { wrapper: Wrapper });
  // Without a session id the catalog itself stays on its loading state and reads nothing.
  expect(await screen.findByText('Loading catalog…')).toBeOnTheScreen();
  expect(paths()).toEqual([]);
});

it.each([
  [
    'session revalidation',
    () => {
      mockRefetching = true;
    },
  ],
  [
    'retired workspace selection',
    () => {
      mockSelection.retire();
    },
  ],
  [
    'unknown/offline transport',
    () => {
      onlineManager.setOnline(false);
    },
  ],
] as const)('reads nothing from the parent during %s', async (_name, arrange) => {
  arrange();
  await render(<ProductsRoute />, { wrapper: Wrapper });
  expect(await screen.findByText('Loading catalog…')).toBeOnTheScreen();
  expect(paths()).toEqual([]);
});

it('never admits a standalone selection without the exact root account/client receipt', async () => {
  mockSelection.commit(WORKSPACE, READ.join(','));
  await render(<ProductsRoute />, { wrapper: Wrapper });
  expect(await screen.findByText('Loading catalog…')).toBeOnTheScreen();
  expect(paths()).toEqual([]);
});

it('retires a retained row across same-tick connectivity ABA and requires a fresh product selection', async () => {
  await render(<ProductsRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText('View variants for TEST-ONLY shirt'));
  await screen.findByLabelText('View stock history: TEST-ONLY shirt, TEST-ONLY Blue');
  const retained = jest.mocked(VariantStockLinkedRow).mock.calls.at(-1)![0].onOpen!;
  await act(async () => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    retained();
  });
  expect(paths().filter((p) => p.endsWith('/stock-movements'))).toEqual([]);
  await screen.findByLabelText('View variants for TEST-ONLY shirt');
  expect(screen.queryByText('On hand change: +3')).toBeNull();
  await fireEvent.press(screen.getByLabelText('View variants for TEST-ONLY shirt'));
  await fireEvent.press(
    await screen.findByLabelText('View stock history: TEST-ONLY shirt, TEST-ONLY Blue')
  );
  expect(await screen.findByText('On hand change: +3')).toBeOnTheScreen();
});

it.each(['selection', 'root session'] as const)(
  'retires earlier navigation after a same-tick %s ABA',
  async (change) => {
    await render(<ProductsRoute />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByLabelText('View variants for TEST-ONLY shirt'));
    await screen.findByLabelText('View stock history: TEST-ONLY shirt, TEST-ONLY Blue');
    const retained = jest.mocked(VariantStockLinkedRow).mock.calls.at(-1)![0].onOpen!;
    const oldVariantCalls = paths().filter((p) => p.endsWith('/products/variants')).length;
    await act(async () => {
      if (change === 'selection') {
        mockSelection.retire();
        commitSelection();
      } else {
        mockRefetching = true;
        notifySession();
        mockRefetching = false;
        notifySession();
      }
      retained();
    });
    expect(paths().filter((p) => p.endsWith('/stock-movements'))).toEqual([]);
    await screen.findByLabelText('View variants for TEST-ONLY shirt');
    await fireEvent.press(screen.getByLabelText('View variants for TEST-ONLY shirt'));
    await screen.findByLabelText('View stock history: TEST-ONLY shirt, TEST-ONLY Blue');
    await waitFor(() =>
      expect(paths().filter((p) => p.endsWith('/products/variants')).length).toBeGreaterThan(
        oldVariantCalls
      )
    );
  }
);

it('conceals the route when a coherent rendered hook disagrees with the actual root session', async () => {
  mockRoot = createRootSessionProofFixture(() => ({
    ...mockSnapshot(),
    data: { user: { id: USER }, session: { id: SESSION, userId: USER } },
  }));
  mockSession = 'TEST-ONLY different session';
  await render(<ProductsRoute />, { wrapper: Wrapper });
  expect(await screen.findByText('Loading catalog…')).toBeOnTheScreen();
  expect(paths()).toEqual([]);
});

it('shows a settled read denial without sending private requests', async () => {
  mockWorkspace = { id: WORKSPACE, permissions: [] };
  mockSelection.commit(WORKSPACE, '', {
    userId: USER,
    sessionId: SESSION,
    client: mockClient,
  });
  await render(<ProductsRoute />, { wrapper: Wrapper });
  expect(
    await screen.findByText('You do not have access to products in this workspace.')
  ).toBeOnTheScreen();
  expect(paths()).toEqual([]);
});

it('latches a late capability refusal in the same outer catalog visit after a retired connectivity opening', async () => {
  let settle!: (response: Response) => void;
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((input, init) => {
    if (new URL(String(input)).pathname.endsWith('/write-capabilities'))
      return new Promise<Response>((resolve) => {
        settle = resolve;
      });
    return original(input, init);
  });

  await render(<ProductsRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText('View variants for TEST-ONLY shirt'));
  await waitFor(() =>
    expect(paths().filter((path) => path.endsWith('/write-capabilities'))).toHaveLength(1)
  );
  // The old capability transport intentionally ignores its abort; its reader is unmounted,
  // but the original authenticated catalog visit survives the connectivity ABA.
  await act(async () => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
  });
  await screen.findByLabelText('View variants for TEST-ONLY shirt');
  const requestsBeforeRefusal = fetchMock.mock.calls.length;
  await act(async () => {
    settle(
      Response.json({ error: { code: 'not_found', message: 'Retired member' } }, { status: 404 })
    );
  });
  expect(
    await screen.findByText('You do not have access to products in this workspace.')
  ).toBeOnTheScreen();
  expect(screen.queryByLabelText('View variants for TEST-ONLY shirt')).toBeNull();

  // Another reconnect is the same visit, not a reason to read private rows or capabilities again.
  await act(async () => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
  });
  expect(
    await screen.findByText('You do not have access to products in this workspace.')
  ).toBeOnTheScreen();
  expect(fetchMock.mock.calls).toHaveLength(requestsBeforeRefusal);
});
