import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { ThemeModeProvider } from '@repo/ui';
import { useEffect, useState, type PropsWithChildren } from 'react';

import CatalogRoute from '@/app/(workspace)/products';

const mockProducts = jest.fn();
const mockVariants = jest.fn();
let mockWorkspace: { id: string; permissions: string[] } | undefined = {
  id: 'workspace-test-1',
  permissions: ['products.read'],
};
let mockSelectionReady = true;
let mockUserId: string | undefined = 'test-user';
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: mockSelectionReady,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({ data: mockUserId ? { user: { id: mockUserId } } : undefined }),
  },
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
    () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  );
  useEffect(() => () => client.clear(), [client]);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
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
  await render(<CatalogRoute />, { wrapper: Wrapper });
  await fireEvent.press(screen.getByRole('tab', { name: 'Inventory' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load inventory.');
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Default variant')).toBeOnTheScreen();
  expect(screen.getByText('No SKU')).toBeOnTheScreen();
  expect(screen.getAllByText('0')).toHaveLength(3);
});
