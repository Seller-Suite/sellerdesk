import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent } from '@testing-library/react-native';
import { ThemeModeProvider } from '@repo/ui';
import { useEffect, useState, type PropsWithChildren } from 'react';

import { StockWorkspace } from '@/inventory/stockWorkspace';

const mockVariants = jest.fn();

// The package's own jest mock supplies zero insets without a provider and honours an explicit one.
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);
const mockClient = {};
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: { id: 'workspace-test-1', permissions: ['products.read'] },
    isSelectionReady: true,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      data: { user: { id: 'test-user' }, session: { id: 'test-session', userId: 'test-user' } },
    }),
  },
}));
jest.mock('@repo/api-client', () => ({
  ApiError: jest.requireActual('@repo/api-client').ApiError,
  useApiClient: () => mockClient,
  listCatalogVariants: (...args: unknown[]) => mockVariants(...args),
}));
// A tiny cap makes the bounded-list behaviour testable without loading hundreds of rows.
jest.mock('@/inventory/stockWorkspace/constants', () => ({
  ...jest.requireActual('@/inventory/stockWorkspace/constants'),
  MAX_LOADED_STOCK_VARIANTS: 2,
}));

/** Builds a synthetic variant whose figures obey available = onHand - reserved. */
function makeVariant(id: string) {
  return {
    id,
    productId: 'test-product',
    productName: 'TEST-ONLY Product',
    sku: null,
    label: `TEST-ONLY ${id}`,
    currency: 'INR',
    salePriceMinor: 1000,
    taxBasisPoints: 0,
    onHand: 1,
    reserved: 0,
    available: 1,
    version: 1,
  };
}

/** Provides an isolated QueryClient and the theme the shared UI reads. */
function Wrapper({ children }: PropsWithChildren) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  );
  useEffect(() => () => client.clear(), [client]);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

it('stops offering more pages at the loaded-row cap and asks the seller to narrow the search', async () => {
  mockVariants
    .mockResolvedValueOnce({ items: [makeVariant('a')], cursor: 'page-2' })
    .mockResolvedValueOnce({ items: [makeVariant('b')], cursor: 'page-3' });
  await render(<StockWorkspace />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
  expect(
    await screen.findByText(
      'Showing the first variants only. Search by name or SKU to narrow the results.'
    )
  ).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  expect(screen.getByLabelText('Variants loaded: 2')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('tab', { name: 'Out of stock' }));
  expect(screen.getByText('Search by name or SKU to narrow the results.')).toBeOnTheScreen();
  expect(screen.queryByText('Load more variants to check further.')).toBeNull();
  expect(mockVariants).toHaveBeenCalledTimes(2);
});
