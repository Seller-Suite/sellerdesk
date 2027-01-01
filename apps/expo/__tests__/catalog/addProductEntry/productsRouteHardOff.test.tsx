import { render, screen } from '@testing-library/react-native';

import ProductsRoute from '@/app/(workspace)/products';
import { ADD_PRODUCT_MOUNT_ENABLED } from '@/catalog/addProductEntry/constants';

import {
  PERMISSIONS,
  WORKSPACE_ID,
  capabilityFor,
  catalogRow,
  createTransport,
  createWrapper,
} from '../../utils/productsRouteHarness';

const mockWorkspace = { id: WORKSPACE_ID, permissions: [...PERMISSIONS] };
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

it('keeps the actual Products route read-only even when the server would report create enabled', async () => {
  expect(ADD_PRODUCT_MOUNT_ENABLED).toBe(false);
  const capability = jest.fn(() => capabilityFor({ canCreateProduct: true }));
  const transport = createTransport({
    capability,
    list: () => [catalogRow('11111111-1111-4111-8111-111111111111', 'TEST-ONLY Existing')],
    create: () => Promise.reject(new Error('Product create must not be reached')),
  });
  const wrapper = createWrapper(transport.fetchMock);
  const first = await render(<ProductsRoute />, { wrapper });
  expect(await screen.findByLabelText('View variants for TEST-ONLY Existing')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Add product' })).toBeNull();
  expect(screen.queryByLabelText('Product name')).toBeNull();
  expect(capability).not.toHaveBeenCalled();
  expect(transport.count('GET', '/write-capabilities')).toBe(0);
  expect(transport.count('POST', '/products')).toBe(0);

  await first.unmount();
  await render(<ProductsRoute />, { wrapper });
  expect(await screen.findByLabelText('View variants for TEST-ONLY Existing')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Add product' })).toBeNull();
  expect(transport.count('GET', '/write-capabilities')).toBe(0);
  expect(transport.count('POST', '/products')).toBe(0);
});
