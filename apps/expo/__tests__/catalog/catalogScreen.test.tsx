import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { ThemeModeProvider } from '@repo/ui';
import { useState, type PropsWithChildren } from 'react';

import CatalogRoute from '@/app/(workspace)/products';

const mockProducts = jest.fn();
const mockVariants = jest.fn();
let mockWorkspace = { id: 'workspace-test-1', permissions: ['products.read'] };
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({ selectedWorkspace: mockWorkspace, isSelectionReady: true }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: { useSession: () => ({ data: { user: { id: 'test-user' } } }) },
}));
jest.mock('@repo/api-client', () => ({
  useApiClient: () => ({}),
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
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
  );
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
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

it('pages and searches the all-variant inventory using exact literal filters', async () => {
  mockVariants
    .mockResolvedValueOnce({ items: [variant], cursor: 'next-test' })
    .mockResolvedValue({ items: [], cursor: null });
  await render(<CatalogRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByRole('tab', { name: 'Inventory' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Load more' }));
  await waitFor(() =>
    expect(mockVariants.mock.calls.at(-1)?.[2]).toMatchObject({ cursor: 'next-test' })
  );
  await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), ' TEST%_ ');
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() =>
    expect(mockVariants.mock.calls.at(-1)?.[2]).toMatchObject({ q: 'TEST%_', productId: undefined })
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
