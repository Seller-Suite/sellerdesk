import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import ProductsRoute from '@/app/(workspace)/products';

import {
  PERMISSIONS,
  WORKSPACE_ID,
  capabilityFor,
  catalogRow,
  createTransport,
  createWrapper,
  fillAndCreate,
} from '../../utils/productsRouteHarness';

const mockWorkspace = { id: WORKSPACE_ID, permissions: [...PERMISSIONS] };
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
      data: { user: { id: 'test-user' }, session: { id: 'session-1', userId: 'test-user' } },
    }),
  },
}));

// This file leaves the app-session coordinator uncertain on purpose, so it owns its own module registry.
it('keeps an unconfirmed write blocked across close, reopen and a route remount', async () => {
  const transport = createTransport({
    capability: () => capabilityFor({ canCreateProduct: true }),
    list: () => [catalogRow('11111111-1111-4111-8111-111111111111', 'TEST-ONLY Existing')],
    create: () => Promise.reject(new Error('lost')),
  });
  const wrapper = createWrapper(transport.fetchMock);
  const view = await render(<ProductsRoute />, { wrapper });
  await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
  await fillAndCreate();
  expect(await screen.findByRole('button', { name: 'Retry same request' })).toBeOnTheScreen();
  expect(transport.count('POST', '/products')).toBe(1);

  // Leaving the form with an unresolved attempt blocks every fresh write.
  await fireEvent.press(screen.getByRole('button', { name: 'Back to products' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
  expect(
    await screen.findByText(/Check the catalog before creating another product/)
  ).toBeOnTheScreen();
  expect(screen.queryByLabelText('Product name')).toBeNull();

  // A new route mount reuses the same app-session coordinator, so it cannot bypass the block.
  await view.unmount();
  await render(<ProductsRoute />, { wrapper });
  await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
  expect(
    await screen.findByText(/Check the catalog before creating another product/)
  ).toBeOnTheScreen();
  await waitFor(() => expect(screen.queryByLabelText('Product name')).toBeNull());
  expect(transport.count('POST', '/products')).toBe(1);
});
