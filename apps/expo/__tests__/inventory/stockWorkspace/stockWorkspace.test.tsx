import { ApiError } from '@repo/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react-native';
import { ThemeModeProvider } from '@repo/ui';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { Dimensions, Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { StockWorkspace } from '@/inventory/stockWorkspace';

const mockVariants = jest.fn();
let mockClient = {};
const mockListRender = jest.fn();
const mockDetailRender = jest.fn();
let mockWorkspace: { id: string; permissions: string[] } | undefined;
let mockSelectionReady = true;
let mockUserId: string | undefined;
let mockSessionId: string | undefined;
let mockPending = false;
let mockSessionError: Error | undefined;
let mockBottomInset = 0;

// The package's own jest mock supplies zero insets without a provider and honours an explicit one.
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: mockSelectionReady,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      isPending: mockPending,
      error: mockSessionError,
      data: mockUserId
        ? { user: { id: mockUserId }, session: { id: mockSessionId, userId: mockUserId } }
        : undefined,
    }),
  },
}));
jest.mock('@repo/api-client', () => ({
  ApiError: jest.requireActual('@repo/api-client').ApiError,
  useApiClient: () => mockClient,
  listCatalogVariants: (...args: unknown[]) => mockVariants(...args),
}));

jest.mock('@/inventory/stockWorkspace/stockVariantList', () => {
  const actual = jest.requireActual<typeof import('@/inventory/stockWorkspace/stockVariantList')>(
    '@/inventory/stockWorkspace/stockVariantList'
  );
  return {
    ...actual,
    StockVariantList: (props: Parameters<typeof actual.StockVariantList>[0]) => {
      mockListRender(props);
      return <actual.StockVariantList {...props} />;
    },
  };
});
jest.mock('@/inventory/stockWorkspace/stockVariantDetail', () => {
  const actual = jest.requireActual<typeof import('@/inventory/stockWorkspace/stockVariantDetail')>(
    '@/inventory/stockWorkspace/stockVariantDetail'
  );
  return {
    ...actual,
    StockVariantDetail: (props: Parameters<typeof actual.StockVariantDetail>[0]) => {
      mockDetailRender(props);
      return <actual.StockVariantDetail {...props} />;
    },
  };
});

/** Builds a synthetic variant whose figures obey available = onHand - reserved. */
function makeVariant(id: string, onHand: number, reserved: number, overrides = {}) {
  return {
    id,
    productId: 'test-product',
    productName: 'TEST-ONLY Product',
    sku: `SKU-${id}`,
    label: `TEST-ONLY ${id}`,
    currency: 'INR',
    salePriceMinor: 12000,
    taxBasisPoints: 0,
    onHand,
    reserved,
    available: onHand - reserved,
    version: 1,
    ...overrides,
  };
}

const blue = makeVariant('blue', 9, 4);
const red = makeVariant('red', 3, 3);
const green = makeVariant('green', 7, 0);

/** Sets the window width that decides between the side-by-side layout and the selection sheet. */
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

/** Provides an isolated QueryClient and the theme the shared UI reads. */
function Wrapper({ children }: PropsWithChildren) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  );
  useEffect(() => () => client.clear(), [client]);
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 900 },
        insets: { top: 0, left: 0, right: 0, bottom: mockBottomInset },
      }}
    >
      <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </ThemeModeProvider>
    </SafeAreaProvider>
  );
}

type JsonNode = { props?: { accessibilityLabel?: string }; children?: unknown } | string;

/** Lists accessibility labels in document order, to prove what sits above what. */
function collectLabels(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(collectLabels);
  if (!node || typeof node === 'string') return [];
  const { props, children } = node as Exclude<JsonNode, string>;
  return [
    ...(props?.accessibilityLabel ? [props.accessibilityLabel] : []),
    ...collectLabels(children),
  ];
}

/** Triggers the list's pull-to-refresh, which refetches the loaded pages. */
async function refreshList() {
  const refresh = screen.getByLabelText('Stock variants').props.refreshControl.props.onRefresh;
  await act(async () => {
    refresh();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Finds a row by its spoken summary. */
function row(label: string) {
  return screen.findByRole('button', { name: new RegExp(`${label}\\. On hand`) });
}

beforeEach(() => {
  jest.clearAllMocks();
  setWindowWidth(390);
  mockBottomInset = 0;
  mockSelectionReady = true;
  mockClient = {};
  mockUserId = 'test-user';
  mockSessionId = 'test-session';
  mockPending = false;
  mockSessionError = undefined;
  mockWorkspace = { id: 'workspace-test-1', permissions: ['products.read'] };
  mockVariants.mockResolvedValue({ items: [blue, red, green], cursor: null });
});

describe('access and scope', () => {
  it('reads with the session user, the selected workspace and the server limit', async () => {
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await row('TEST-ONLY blue');
    expect(mockVariants).toHaveBeenCalledTimes(1);
    const [, workspaceId, query, options] = mockVariants.mock.calls[0] ?? [];
    expect(workspaceId).toBe('workspace-test-1');
    expect(query).toMatchObject({ limit: 25, q: undefined });
    expect(query.productId).toBeUndefined();
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it('does not query without products.read', async () => {
    mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read'] };
    await render(<StockWorkspace />, { wrapper: Wrapper });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'You do not have access to inventory in this workspace.'
    );
    expect(mockVariants).not.toHaveBeenCalled();
  });

  it.each(['selection', 'user', 'workspace', 'session'])(
    'does not query while the %s is unavailable',
    async (missing) => {
      if (missing === 'selection') mockSelectionReady = false;
      if (missing === 'user') mockUserId = undefined;
      if (missing === 'session') mockSessionId = undefined;
      if (missing === 'workspace') mockWorkspace = undefined;
      await render(<StockWorkspace />, { wrapper: Wrapper });
      expect(screen.getByText('Loading inventory…')).toBeOnTheScreen();
      expect(mockVariants).not.toHaveBeenCalled();
    }
  );

  it('drops selection and cached rows on workspace switch', async () => {
    const view = await render(<StockWorkspace />, { wrapper: Wrapper });
    await fireEvent.press(await row('TEST-ONLY blue'));
    expect(await screen.findByLabelText('Selected variant stock details')).toBeOnTheScreen();
    mockWorkspace = { id: 'workspace-test-2', permissions: ['products.read'] };
    mockVariants.mockResolvedValue({ items: [], cursor: null });
    await view.rerender(<StockWorkspace />);
    expect(await screen.findByText('No active variants')).toBeOnTheScreen();
    expect(screen.queryByText('TEST-ONLY blue')).toBeNull();
    expect(screen.queryByLabelText('Selected variant stock details')).toBeNull();
    expect(mockVariants.mock.calls.at(-1)?.[1]).toBe('workspace-test-2');
  });
});

describe('stock counts and columns', () => {
  it('shows counts above the search and server figures per variant', async () => {
    setWindowWidth(1280);
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await row('TEST-ONLY blue');
    const labels = collectLabels(screen.toJSON());
    expect(labels.indexOf('Variants: 3')).toBeGreaterThanOrEqual(0);
    expect(labels.indexOf('Variants: 3')).toBeLessThan(labels.indexOf('Search variants or SKU'));
    expect(screen.getByLabelText('Variants: 3')).toBeOnTheScreen();
    expect(screen.getByLabelText('Out of stock: 1')).toBeOnTheScreen();
    expect(screen.getByLabelText('Has reserved: 2')).toBeOnTheScreen();
    expect(screen.getByText('All matching variants are loaded.')).toBeOnTheScreen();
    for (const column of ['On hand', 'Reserved', 'Available'])
      expect(screen.getByText(column)).toBeOnTheScreen();
    expect(
      screen.getByRole('button', { name: /blue\. On hand 9, reserved 4, available 5/ })
    ).toBeOnTheScreen();
    expect(
      screen.getByRole('button', {
        name: 'TEST-ONLY Product, TEST-ONLY blue. On hand 9, reserved 4, available 5, SKU: SKU-blue',
      })
    ).toBeOnTheScreen();
    expect(screen.getByText('SKU: SKU-blue')).toBeOnTheScreen();
  });

  it('labels counts as loaded-only while more pages exist and never sums units', async () => {
    mockVariants.mockResolvedValue({ items: [blue, red], cursor: 'next-test' });
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await row('TEST-ONLY blue');
    expect(screen.getByLabelText('Variants loaded: 2')).toBeOnTheScreen();
    expect(
      screen.getByText('More variants are available. Counts cover loaded variants only.')
    ).toBeOnTheScreen();
    expect(screen.queryByLabelText(/Variants: /)).toBeNull();
    expect(screen.getByLabelText('Out of stock (loaded): 1')).toBeOnTheScreen();
    expect(screen.getByLabelText('Has reserved (loaded): 2')).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Out of stock: /)).toBeNull();
    expect(screen.queryByLabelText(/^Has reserved: /)).toBeNull();
    expect(screen.queryByText('12')).toBeNull();
    expect(screen.queryByText('7')).toBeNull();
  });

  it('shows default label and no SKU truthfully', async () => {
    mockVariants.mockResolvedValue({
      items: [makeVariant('plain', 0, 0, { label: null, sku: null })],
      cursor: null,
    });
    await render(<StockWorkspace />, { wrapper: Wrapper });
    expect(await screen.findByText('Default variant')).toBeOnTheScreen();
    expect(screen.getByText('No SKU')).toBeOnTheScreen();
    expect(
      screen.getByRole('button', {
        name: 'TEST-ONLY Product, Default variant. On hand 0, reserved 0, available 0, No SKU',
      })
    ).toBeOnTheScreen();
  });

  it('removes duplicate rows returned across pages', async () => {
    mockVariants
      .mockResolvedValueOnce({ items: [blue], cursor: 'page-2' })
      .mockResolvedValueOnce({ items: [blue, red], cursor: null });
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
    await row('TEST-ONLY red');
    expect(screen.getAllByRole('button', { name: /blue\. On hand/ })).toHaveLength(1);
    expect(mockVariants.mock.calls[1]?.[2]).toMatchObject({ cursor: 'page-2' });
  });
});

describe('selection', () => {
  it('opens a sheet with the selected variant on a narrow screen and closes it', async () => {
    await render(<StockWorkspace />, { wrapper: Wrapper });
    expect(screen.queryByLabelText('Selected variant stock details')).toBeNull();
    await fireEvent.press(await row('TEST-ONLY blue'));
    const detail = await screen.findByLabelText('Selected variant stock details');
    expect(within(detail).getByLabelText('On hand: 9')).toBeOnTheScreen();
    expect(within(detail).getByLabelText('Reserved: 4')).toBeOnTheScreen();
    expect(within(detail).getByLabelText('Available: 5')).toBeOnTheScreen();
    expect(within(detail).getByText('₹120.00')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() =>
      expect(screen.queryByLabelText('Selected variant stock details')).toBeNull()
    );
  });

  it('pads the narrow sheet by the bottom safe-area inset so the last action clears the home indicator', async () => {
    mockBottomInset = 34;
    await render(<StockWorkspace actions={{ onViewHistory: jest.fn() }} />, {
      wrapper: Wrapper,
    });
    await fireEvent.press(await row('TEST-ONLY blue'));
    const sheet = await screen.findByTestId('bottom-sheet-surface');
    expect(sheet).toHaveStyle({ paddingBottom: 34 });
    expect(within(sheet).getByRole('button', { name: 'View history' })).toBeOnTheScreen();
  });

  it('shows list and detail side by side on a wide screen with an empty prompt first', async () => {
    setWindowWidth(1280);
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await row('TEST-ONLY blue');
    expect(screen.getByText('Select a variant to see its stock details.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: /red\. On hand/ }));
    expect(screen.getByRole('button', { name: /red\. On hand/ })).toBeSelected();
    expect(screen.getByRole('button', { name: /blue\. On hand/ })).not.toBeSelected();
    const detail = screen.getByLabelText('Selected variant stock details');
    expect(within(detail).getByText('SKU: SKU-red')).toBeOnTheScreen();
    expect(screen.queryByText('Select a variant to see its stock details.')).toBeNull();
  });

  it('clears the selection on a new search and does not restore it', async () => {
    setWindowWidth(1280);
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await fireEvent.press(await row('TEST-ONLY blue'));
    expect(screen.getByLabelText('Selected variant stock details')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), ' blue ');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(mockVariants.mock.calls.at(-1)?.[2]).toMatchObject({ q: 'blue' }));
    await row('TEST-ONLY blue');
    expect(screen.queryByLabelText('Selected variant stock details')).toBeNull();
  });

  it('clears a selection when a refresh no longer returns the variant', async () => {
    setWindowWidth(1280);
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await fireEvent.press(await row('TEST-ONLY blue'));
    mockVariants.mockResolvedValue({ items: [red], cursor: null });
    await refreshList();
    await row('TEST-ONLY red');
    expect(screen.queryByText('TEST-ONLY blue')).toBeNull();
    expect(screen.queryByLabelText('Selected variant stock details')).toBeNull();
    expect(screen.getByText('Select a variant to see its stock details.')).toBeOnTheScreen();
  });

  it('shows the selection from the current response, not a stale copy', async () => {
    setWindowWidth(1280);
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await fireEvent.press(await row('TEST-ONLY blue'));
    mockVariants.mockResolvedValue({ items: [makeVariant('blue', 20, 5), red], cursor: null });
    await refreshList();
    const detail = await screen.findByLabelText('Selected variant stock details');
    await waitFor(() => expect(within(detail).getByLabelText('On hand: 20')).toBeOnTheScreen());
    expect(within(detail).getByLabelText('Available: 15')).toBeOnTheScreen();
  });
});

describe('search, filter and abort', () => {
  it('aborts the in-flight read when the search changes and ignores its late result', async () => {
    let firstSignal: AbortSignal | undefined;
    let resolveFirst: (value: unknown) => void = () => undefined;
    mockVariants
      .mockImplementationOnce(
        (_client, _workspace, _query, options: { signal: AbortSignal }) =>
          new Promise((resolve) => {
            firstSignal = options.signal;
            resolveFirst = resolve;
          })
      )
      .mockResolvedValue({ items: [green], cursor: null });
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await waitFor(() => expect(firstSignal).toBeDefined());
    await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), 'green');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await row('TEST-ONLY green');
    expect(firstSignal?.aborted).toBe(true);
    resolveFirst({ items: [blue], cursor: null });
    await waitFor(() => expect(screen.queryByText('TEST-ONLY blue')).toBeNull());
    expect(screen.getByText('TEST-ONLY green')).toBeOnTheScreen();
  });

  it('blocks NUL and over-long search before contacting the API', async () => {
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await row('TEST-ONLY blue');
    await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), 'a\0b');
    expect(screen.getByRole('alert')).toHaveTextContent('Remove unsupported characters.');
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getByLabelText('Search variants or SKU').props.maxLength).toBe(200);
    expect(mockVariants).toHaveBeenCalledTimes(1);
  });

  it('filters only loaded rows and says so when none match while more exist', async () => {
    mockVariants.mockResolvedValue({ items: [blue, green], cursor: 'next-test' });
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await row('TEST-ONLY blue');
    await fireEvent.press(screen.getByRole('tab', { name: 'Out of stock' }));
    expect(await screen.findByText('No loaded variants match this filter')).toBeOnTheScreen();
    expect(screen.getByText('Load more variants to check further.')).toBeOnTheScreen();
    expect(mockVariants).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('tab', { name: 'Has reserved' }));
    expect(await row('TEST-ONLY blue')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /green\. On hand/ })).toBeNull();
  });

  it('reports an empty filter result without a more-pages hint when everything is loaded', async () => {
    mockVariants.mockResolvedValue({ items: [blue, green], cursor: null });
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await row('TEST-ONLY blue');
    await fireEvent.press(screen.getByRole('tab', { name: 'Out of stock' }));
    expect(await screen.findByText('No variants match this filter')).toBeOnTheScreen();
    expect(screen.queryByText('Load more variants to check further.')).toBeNull();
  });

  it('says no matching variants for an empty search result', async () => {
    mockVariants.mockResolvedValueOnce({ items: [blue], cursor: null });
    mockVariants.mockResolvedValue({ items: [], cursor: null });
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await row('TEST-ONLY blue');
    await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), 'zzz');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('No matching variants')).toBeOnTheScreen();
  });
});

describe('failures', () => {
  it('retries a failed first load instead of reporting zero variants', async () => {
    mockVariants
      .mockRejectedValueOnce(new Error('TEST-ONLY failure'))
      .mockResolvedValue({ items: [blue], cursor: null });
    await render(<StockWorkspace />, { wrapper: Wrapper });
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load inventory.');
    expect(screen.queryByText('No active variants')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await row('TEST-ONLY blue');
  });

  it('requires a successful refresh before loading more or using retained stock actions', async () => {
    setWindowWidth(1280);
    mockVariants
      .mockResolvedValueOnce({ items: [blue], cursor: 'page-2' })
      .mockRejectedValueOnce(new Error('TEST-ONLY refresh failure'))
      .mockResolvedValueOnce({ items: [green], cursor: 'page-2' })
      .mockResolvedValue({ items: [red], cursor: null });
    await render(<StockWorkspace actions={{ onViewHistory: jest.fn() }} />, { wrapper: Wrapper });
    await fireEvent.press(await row('TEST-ONLY blue'));
    expect(screen.getByRole('button', { name: 'View history' })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh inventory' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not refresh inventory. Showing the last loaded stock.'
    );
    expect(screen.getByRole('button', { name: /blue\. On hand/ })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'View history' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await row('TEST-ONLY green');
    expect(mockVariants.mock.calls.at(-1)?.[2]).toMatchObject({ cursor: undefined });
    expect(screen.queryByRole('alert')).toBeNull();
    await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
    await row('TEST-ONLY red');
    expect(mockVariants.mock.calls.at(-1)?.[2]).toMatchObject({ cursor: 'page-2' });
  });

  it('keeps loaded rows when loading more fails and retries that page', async () => {
    mockVariants
      .mockResolvedValueOnce({ items: [blue], cursor: 'page-2' })
      .mockRejectedValueOnce(new Error('TEST-ONLY failure'))
      .mockResolvedValue({ items: [red], cursor: null });
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load more variants.');
    expect(screen.getByRole('button', { name: /blue\. On hand/ })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await row('TEST-ONLY red');
    expect(mockVariants.mock.calls.at(-1)?.[2]).toMatchObject({ cursor: 'page-2' });
  });
});

describe('downstream actions', () => {
  it('shows no stock action when none is wired', async () => {
    setWindowWidth(1280);
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await fireEvent.press(await row('TEST-ONLY blue'));
    expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'View history' })).toBeNull();
  });

  it('calls only the supplied callbacks with the selected variant', async () => {
    setWindowWidth(1280);
    mockWorkspace?.permissions.push('products.write');
    const onAdjustStock = jest.fn();
    const onViewHistory = jest.fn();
    await render(<StockWorkspace actions={{ onAdjustStock, onViewHistory }} />, {
      wrapper: Wrapper,
    });
    await fireEvent.press(await row('TEST-ONLY blue'));
    expect(onAdjustStock).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Adjust stock' }));
    expect(onAdjustStock).toHaveBeenCalledWith(expect.objectContaining({ id: 'blue' }));
    await fireEvent.press(screen.getByRole('button', { name: 'View history' }));
    expect(onViewHistory).toHaveBeenCalledWith(expect.objectContaining({ id: 'blue' }));
    expect(mockVariants).toHaveBeenCalledTimes(1);
  });

  it('renders only the action whose callback exists', async () => {
    setWindowWidth(1280);
    await render(<StockWorkspace actions={{ onViewHistory: jest.fn() }} />, { wrapper: Wrapper });
    await fireEvent.press(await row('TEST-ONLY blue'));
    expect(screen.getByRole('button', { name: 'View history' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
  });
});

describe('access refusal and callback freshness', () => {
  it.each([401, 403, 404])(
    'hides all stock and latches a %i refresh denial until scope changes',
    async (status) => {
      setWindowWidth(1280);
      const history = jest.fn();
      const view = await render(<StockWorkspace actions={{ onViewHistory: history }} />, {
        wrapper: Wrapper,
      });
      await fireEvent.press(await row('TEST-ONLY blue'));
      const priorDetail = mockDetailRender.mock.calls.at(-1)?.[0];
      mockVariants.mockRejectedValue(new ApiError(status, 'forbidden', 'TEST-ONLY denial'));
      await refreshList();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'You do not have access to inventory in this workspace.'
      );
      expect(screen.queryByText('TEST-ONLY blue')).toBeNull();
      expect(screen.queryByLabelText('Variants: 3')).toBeNull();
      expect(screen.queryByLabelText('Selected variant stock details')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      await act(() => priorDetail.actions.onViewHistory(blue));
      expect(history).not.toHaveBeenCalled();
      mockVariants.mockResolvedValue({ items: [green], cursor: null });
      await view.rerender(<StockWorkspace actions={{ onViewHistory: history }} />);
      expect(screen.getByRole('alert')).toBeOnTheScreen();
      expect(mockVariants).toHaveBeenCalledTimes(2);
      mockSessionId = 'fresh-session';
      await view.rerender(<StockWorkspace actions={{ onViewHistory: history }} />);
      await row('TEST-ONLY green');
    }
  );

  it('hides all stock on pagination denial', async () => {
    mockVariants
      .mockResolvedValueOnce({ items: [blue], cursor: 'next-test' })
      .mockRejectedValue(new ApiError(403, 'forbidden', 'TEST-ONLY denial'));
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have access to inventory in this workspace.'
    );
    expect(screen.queryByText('TEST-ONLY blue')).toBeNull();
    expect(screen.queryByLabelText('Variants loaded: 1')).toBeNull();
  });

  it('does not offer stock adjustment without products.write', async () => {
    const adjust = jest.fn();
    await render(<StockWorkspace actions={{ onAdjustStock: adjust }} />, { wrapper: Wrapper });
    await fireEvent.press(await row('TEST-ONLY blue'));
    expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
    expect(adjust).not.toHaveBeenCalled();
  });

  it('resets selection and draft on permission change even when read remains allowed', async () => {
    setWindowWidth(1280);
    mockWorkspace?.permissions.push('products.write');
    const adjust = jest.fn();
    const view = await render(<StockWorkspace actions={{ onAdjustStock: adjust }} />, {
      wrapper: Wrapper,
    });
    await fireEvent.press(await row('TEST-ONLY blue'));
    await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), 'private draft');
    mockWorkspace = { id: 'workspace-test-1', permissions: ['products.read'] };
    await view.rerender(<StockWorkspace actions={{ onAdjustStock: adjust }} />);
    await row('TEST-ONLY blue');
    expect(screen.getByLabelText('Search variants or SKU')).toHaveProp('value', '');
    expect(screen.queryByLabelText('Selected variant stock details')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
  });
});

it('rejects retained row and action callbacks after filter and scope A to B to A', async () => {
  setWindowWidth(1280);
  const history = jest.fn();
  const view = await render(<StockWorkspace actions={{ onViewHistory: history }} />, {
    wrapper: Wrapper,
  });
  await row('TEST-ONLY blue');
  const firstList = mockListRender.mock.calls.at(-1)?.[0];
  await fireEvent.press(await row('TEST-ONLY blue'));
  const firstDetail = mockDetailRender.mock.calls.at(-1)?.[0];
  await fireEvent.press(screen.getByRole('tab', { name: 'Out of stock' }));
  await act(() => {
    firstList.onSelect(blue);
    firstDetail.actions.onViewHistory(blue);
  });
  expect(history).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('Selected variant stock details')).toBeNull();
  mockWorkspace = { id: 'workspace-test-2', permissions: ['products.read'] };
  await view.rerender(<StockWorkspace actions={{ onViewHistory: history }} />);
  await row('TEST-ONLY blue');
  mockWorkspace = { id: 'workspace-test-1', permissions: ['products.read'] };
  await view.rerender(<StockWorkspace actions={{ onViewHistory: history }} />);
  await row('TEST-ONLY blue');
  await act(() => {
    firstList.onSelect(blue);
    firstDetail.actions.onViewHistory(blue);
  });
  expect(screen.queryByLabelText('Selected variant stock details')).toBeNull();
  expect(history).not.toHaveBeenCalled();
  await fireEvent.press(await row('TEST-ONLY blue'));
  await fireEvent.press(screen.getByRole('button', { name: 'View history' }));
  expect(history).toHaveBeenCalledTimes(1);
});

it('isolates a changed API client and rejects callbacks from the old client', async () => {
  setWindowWidth(1280);
  const history = jest.fn();
  const view = await render(<StockWorkspace actions={{ onViewHistory: history }} />, {
    wrapper: Wrapper,
  });
  await fireEvent.press(await row('TEST-ONLY blue'));
  const oldDetail = mockDetailRender.mock.calls.at(-1)?.[0];
  mockClient = {};
  mockVariants.mockResolvedValue({ items: [green], cursor: null });
  await view.rerender(<StockWorkspace actions={{ onViewHistory: history }} />);
  await row('TEST-ONLY green');
  await act(() => oldDetail.actions.onViewHistory(blue));
  expect(history).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('Selected variant stock details')).toBeNull();
});

it.each(['pending', 'error'])(
  'standalone stock hides retained data while session %s',
  async (kind) => {
    const view = await render(<StockWorkspace />, { wrapper: Wrapper });
    await row('TEST-ONLY blue');
    if (kind === 'pending') mockPending = true;
    else mockSessionError = new Error('temporary session error');
    await view.rerender(<StockWorkspace />);
    expect(screen.getByText('Loading inventory…')).toBeOnTheScreen();
    expect(screen.queryByText('TEST-ONLY blue')).toBeNull();
    expect(mockVariants).toHaveBeenCalledTimes(1);
    mockPending = false;
    mockSessionError = undefined;
    await view.rerender(<StockWorkspace />);
    expect(await row('TEST-ONLY blue')).toBeOnTheScreen();
  }
);

it('notifies standalone access loss once even when a retired search and the current search both refuse', async () => {
  let rejectFirst!: (error: Error) => void;
  let rejectSecond!: (error: Error) => void;
  mockVariants
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        })
    )
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSecond = reject;
        })
    );
  const onAccessLost = jest.fn();
  const view = await render(<StockWorkspace onAccessLost={onAccessLost} />, { wrapper: Wrapper });
  await waitFor(() => expect(mockVariants).toHaveBeenCalledTimes(1));
  await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), 'new');
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(mockVariants).toHaveBeenCalledTimes(2));
  await act(async () => {
    rejectFirst(new ApiError(403, 'forbidden', 'private'));
    rejectSecond(new ApiError(404, 'not-found', 'private'));
  });
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'You do not have access to inventory in this workspace.'
  );
  expect(onAccessLost).toHaveBeenCalledTimes(1);
  await view.rerender(<StockWorkspace onAccessLost={onAccessLost} />);
  expect(onAccessLost).toHaveBeenCalledTimes(1);
  expect(mockVariants).toHaveBeenCalledTimes(2);
});

it.each(['before', 'during'])(
  'keeps standalone refusal %s a retained-session readiness outage',
  async (when) => {
    let rejectRead!: (error: Error) => void;
    mockVariants.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectRead = reject;
        })
    );
    const onAccessLost = jest.fn();
    const view = await render(<StockWorkspace onAccessLost={onAccessLost} />, { wrapper: Wrapper });
    await waitFor(() => expect(mockVariants).toHaveBeenCalledTimes(1));
    if (when === 'before') {
      await act(async () => rejectRead(new ApiError(403, 'forbidden', 'private')));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'You do not have access to inventory in this workspace.'
      );
    }
    mockPending = true;
    await view.rerender(<StockWorkspace onAccessLost={onAccessLost} />);
    expect(screen.getByText('Loading inventory…')).toBeOnTheScreen();
    if (when === 'during') {
      expect(mockVariants.mock.calls[0][3].signal.aborted).toBe(true);
      await act(async () => rejectRead(new ApiError(403, 'forbidden', 'private')));
    }
    mockPending = false;
    mockSessionError = new Error('temporary refresh outage');
    await view.rerender(<StockWorkspace onAccessLost={onAccessLost} />);
    expect(screen.getByText('Loading inventory…')).toBeOnTheScreen();
    mockSessionError = undefined;
    await view.rerender(<StockWorkspace onAccessLost={onAccessLost} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have access to inventory in this workspace.'
    );
    expect(onAccessLost).toHaveBeenCalledTimes(1);
    expect(mockVariants).toHaveBeenCalledTimes(1);
    mockSessionId = 'fresh-session';
    await view.rerender(<StockWorkspace onAccessLost={onAccessLost} />);
    expect(await row('TEST-ONLY blue')).toBeOnTheScreen();
  }
);

describe('stock row responsive layout', () => {
  const longVariant = makeVariant('long', 123456, 23456, {
    productName: 'TEST-ONLY long product name for narrow inventory layout',
    label: 'TEST-ONLY long variant label',
    sku: 'SKU-WITH-A-LONG-VARIANT-IDENTIFIER',
  });

  it.each([320, 360])(
    'stacks variant identity above equal flexible quantity cells at %i px',
    async (width) => {
      setWindowWidth(width);
      mockVariants.mockResolvedValue({ items: [longVariant], cursor: null });
      await render(<StockWorkspace />, { wrapper: Wrapper });
      const button = await row('TEST-ONLY long variant label');
      expect(button.props.className).toContain('flex-col');
      expect(button.props.className).not.toContain('flex-row');
      const content = within(button);
      expect(content.getByText(longVariant.productName)).toHaveProp('numberOfLines', 2);
      expect(content.getByText(longVariant.label)).toHaveProp('numberOfLines', 2);
      expect(content.getByText(`SKU: ${longVariant.sku}`)).toHaveProp('numberOfLines', 2);
      for (const [label, value] of [
        ['On hand', '123456'],
        ['Reserved', '23456'],
        ['Available', '100000'],
      ]) {
        expect(content.getByText(label)).toBeOnTheScreen();
        const figure = content.getByText(value);
        const cell = figure.parent;
        expect(cell?.props.className).toContain('flex-1');
        expect(cell?.props.className).not.toMatch(/w-20|w-24/);
      }
      await fireEvent.press(button);
      expect(await screen.findByLabelText('Selected variant stock details')).toBeOnTheScreen();
    }
  );

  it('retains side-by-side labels and right-aligned fixed columns on wide screens', async () => {
    setWindowWidth(1280);
    mockVariants.mockResolvedValue({ items: [longVariant], cursor: null });
    await render(<StockWorkspace />, { wrapper: Wrapper });
    const button = await row('TEST-ONLY long variant label');
    expect(button.props.className).toContain('flex-row');
    expect(button.props.className).not.toContain('flex-col');
    const content = within(button);
    expect(content.getByText(longVariant.label)).toHaveProp('numberOfLines', 1);
    expect(content.getByText(`SKU: ${longVariant.sku}`)).toHaveProp('numberOfLines', 1);
    for (const label of ['On hand', 'Reserved', 'Available']) {
      expect(screen.getByText(label)).toBeOnTheScreen();
      expect(content.queryByText(label)).toBeNull();
    }
    for (const value of ['123456', '23456', '100000']) {
      const cell = content.getByText(value).parent;
      expect(cell?.props.className).toContain('w-24');
      expect(cell?.props.className).toContain('items-end');
    }
  });
});

describe('narrow scroll surface', () => {
  it.each([
    [320, 568],
    [667, 375],
  ])(
    'keeps controls, rows and pagination in one scroll surface at %i × %i',
    async (width, height) => {
      const dimensions = { width, height, scale: 1, fontScale: 1 };
      Dimensions.set({ window: dimensions, screen: dimensions });
      mockVariants
        .mockResolvedValueOnce({ items: [blue], cursor: 'next' })
        .mockResolvedValueOnce({ items: [red], cursor: null });
      await render(<StockWorkspace />, { wrapper: Wrapper });
      await row('TEST-ONLY blue');
      const list = screen.getByLabelText('Stock variants');
      const content = within(list);
      expect(content.getByRole('header', { name: 'Inventory' })).toBeOnTheScreen();
      expect(content.getByLabelText('Variants loaded: 1')).toBeOnTheScreen();
      expect(content.getByLabelText('Search variants or SKU')).toBeOnTheScreen();
      expect(content.getByLabelText('Filter loaded variants')).toBeOnTheScreen();
      expect(content.getByRole('button', { name: /blue\. On hand/ })).toBeOnTheScreen();
      await fireEvent.press(content.getByRole('button', { name: 'Load more' }));
      expect(await row('TEST-ONLY red')).toBeOnTheScreen();
      await fireEvent.press(await row('TEST-ONLY red'));
      expect(await screen.findByLabelText('Selected variant stock details')).toBeOnTheScreen();
    }
  );

  it('keeps the same search input and its unsubmitted draft through initial loading, refusal-free error and recovery', async () => {
    let rejectRead!: (error: Error) => void;
    mockVariants.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectRead = reject;
        })
    );
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await waitFor(() => expect(mockVariants).toHaveBeenCalledTimes(1));
    const input = screen.getByLabelText('Search variants or SKU');
    await fireEvent.changeText(input, 'unsubmitted draft');
    expect(input).toHaveProp('value', 'unsubmitted draft');
    await act(async () => rejectRead(new Error('temporary failure')));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load inventory.');
    expect(screen.getByLabelText('Search variants or SKU')).toBe(input);
    expect(input).toHaveProp('value', 'unsubmitted draft');
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await row('TEST-ONLY blue');
    expect(screen.getByLabelText('Search variants or SKU')).toBe(input);
    expect(input).toHaveProp('value', 'unsubmitted draft');
    expect(mockVariants.mock.calls[1]?.[2].q).toBeUndefined();
  });

  it('keeps the desktop controls outside its row scroll surface and preserves the details panel', async () => {
    setWindowWidth(1280);
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await row('TEST-ONLY blue');
    const content = within(screen.getByLabelText('Stock variants'));
    expect(content.queryByLabelText('Search variants or SKU')).toBeNull();
    expect(screen.getByLabelText('Search variants or SKU')).toBeOnTheScreen();
    expect(screen.getByLabelText('Variant details')).toBeOnTheScreen();
  });
});

it('preserves unsubmitted draft and committed filter across mobile–desktop–mobile without requesting or selecting again', async () => {
  setWindowWidth(320);
  const view = await render(<StockWorkspace />, { wrapper: Wrapper });
  await row('TEST-ONLY blue');
  await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), 'applied');
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(mockVariants.mock.calls.at(-1)?.[2].q).toBe('applied'));
  await fireEvent.press(await row('TEST-ONLY blue'));
  await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
  await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), 'unsubmitted');
  const calls = mockVariants.mock.calls.length;
  for (const width of [1280, 320]) {
    await act(() => setWindowWidth(width));
    await view.rerender(<StockWorkspace />);
    expect(screen.getByLabelText('Search variants or SKU')).toHaveProp('value', 'unsubmitted');
    expect(screen.queryByLabelText('Selected variant stock details')).toBeNull();
    expect(mockVariants).toHaveBeenCalledTimes(calls);
    expect(mockVariants.mock.calls.at(-1)?.[2].q).toBe('applied');
  }
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(mockVariants.mock.calls.at(-1)?.[2].q).toBe('unsubmitted'));
  expect(mockVariants).toHaveBeenCalledTimes(calls + 1);
});

describe('explicit web inventory refresh and accessible filters', () => {
  afterEach(() => jest.restoreAllMocks());

  it('refreshes the same applied query, keeps draft/filter/selection, and refuses an overlapping fetch', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    setWindowWidth(1280);
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await row('TEST-ONLY blue');
    await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), 'applied');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(mockVariants.mock.calls.at(-1)?.[2].q).toBe('applied'));
    await fireEvent.press(screen.getByRole('tab', { name: 'Has reserved' }));
    await fireEvent.press(await row('TEST-ONLY blue'));
    await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), 'not applied');
    const calls = mockVariants.mock.calls.length;
    let resolveRefresh!: (value: unknown) => void;
    mockVariants.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        })
    );
    const refresh = screen.getByRole('button', { name: 'Refresh inventory' });
    try {
      await fireEvent.press(refresh);
      // TanStack Query notifies React asynchronously after starting the request.
      await waitFor(() => {
        expect(mockVariants).toHaveBeenCalledTimes(calls + 1);
        expect(screen.getByRole('button', { name: 'Refresh inventory' })).toBeDisabled();
      });
      await fireEvent.press(screen.getByRole('button', { name: 'Refresh inventory' }));
      expect(mockVariants).toHaveBeenCalledTimes(calls + 1);
    } finally {
      await act(async () => resolveRefresh?.({ items: [blue, red], cursor: null }));
    }
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Refresh inventory' })).not.toBeDisabled()
    );
    expect(mockVariants.mock.calls.at(-1)?.[2].q).toBe('applied');
    expect(screen.getByLabelText('Search variants or SKU')).toHaveProp('value', 'not applied');
    expect(screen.getByRole('tab', { name: 'Has reserved' })).toBeSelected();
    expect(await row('TEST-ONLY blue')).toBeSelected();
    expect(screen.getByLabelText('Selected variant stock details')).toBeOnTheScreen();
  });

  it('exposes a keyboard-operable tablist and a refresh button on narrow web, and closes everything on real refusal', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    setWindowWidth(320);
    await render(<StockWorkspace />, { wrapper: Wrapper });
    await row('TEST-ONLY blue');
    const tablist = screen.getByLabelText('Filter loaded variants');
    expect(tablist.props.accessibilityRole).toBe('tablist');
    const tabs = within(tablist);
    const all = tabs.getByRole('tab', { name: 'All loaded' });
    expect(all.props.tabIndex).toBe(0);
    const preventDefault = jest.fn();
    await fireEvent(all, 'keyDown', { nativeEvent: { key: 'ArrowRight' }, preventDefault });
    const out = tabs.getByRole('tab', { name: 'Out of stock' });
    expect(out).toBeSelected();
    expect(out.props.tabIndex).toBe(0);
    expect(all.props.tabIndex).toBe(-1);
    expect(preventDefault).toHaveBeenCalled();
    await fireEvent(out, 'keyDown', { nativeEvent: { key: 'End' }, preventDefault });
    const reserved = tabs.getByRole('tab', { name: 'Has reserved' });
    expect(reserved).toBeSelected();
    await fireEvent(reserved, 'keyDown', { nativeEvent: { key: 'Home' }, preventDefault });
    expect(all).toBeSelected();
    expect(mockVariants).toHaveBeenCalledTimes(1);
    mockVariants.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'private'));
    const refresh = screen.getByRole('button', { name: 'Refresh inventory' });
    await fireEvent.press(refresh);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have access to inventory in this workspace.'
    );
    expect(screen.queryByRole('button', { name: 'Refresh inventory' })).toBeNull();
    expect(screen.queryByLabelText('Filter loaded variants')).toBeNull();
    expect(mockVariants).toHaveBeenCalledTimes(2);
  });
});
