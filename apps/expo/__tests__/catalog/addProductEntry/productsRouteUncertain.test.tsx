import { Platform } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import ProductsRoute from '@/app/(workspace)/products';
import {
  catalogFixtureNavigation as mockFixtureNavigation,
  installCatalogBrowserProof,
} from '../../utils/catalogReadAuthorityFixture';
import {
  createRecoverableProductSubmission,
  type RecoverableProductOwner,
} from '@/catalog/createProductRecovery/createRecoverableProductSubmission';

import {
  createMemoryBackend,
  createProductRecoveryDouble,
} from '../../utils/productRecoveryDouble';
import {
  PERMISSIONS,
  WORKSPACE_ID,
  capabilityFor,
  catalogRow,
  createTransport,
  createProductRouteAuthorityFixture,
  createWrapper,
  fillReviewAndCreate,
} from '../../utils/productsRouteHarness';

const mockWorkspace = { id: WORKSPACE_ID, permissions: [...PERMISSIONS] };
const mockSession = 'session-1';
let mockOwner: RecoverableProductOwner;
// Exercise the staged flow without changing the production rollout constant.
jest.mock('@/catalog/addProductEntry/constants', () => ({
  ...jest.requireActual('@/catalog/addProductEntry/constants'),
  ADD_PRODUCT_MOUNT_ENABLED: true,
}));
jest.mock('@/catalog/addProductEntry/utils', () => ({
  ...jest.requireActual('@/catalog/addProductEntry/utils'),
  getAddProductOwner: () => mockOwner,
}));
const mockReadSession = () => ({
  isPending: false,
  isRefetching: false,
  error: undefined,
  data: {
    user: { id: 'test-user', emailVerified: true },
    session: { id: mockSession, userId: 'test-user' },
  },
});
const mockAuthority = createProductRouteAuthorityFixture(mockReadSession, () => mockWorkspace);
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
    $store: { atoms: { session: { get: () => mockReadSession(), listen: () => () => undefined } } },
  },
}));
jest.mock('expo-router', () => ({
  useNavigation: () => mockFixtureNavigation,
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual('react').useLayoutEffect(effect, [effect]),
}));
let mockPlatform: { restore: () => void };
let restoreBrowser: () => void;
beforeEach(() => {
  mockPlatform = jest.replaceProperty(Platform, 'OS', 'web');
  restoreBrowser = installCatalogBrowserProof();
});
afterEach(() => {
  restoreBrowser();
  mockPlatform.restore();
});

const double = createProductRecoveryDouble();
const backend = createMemoryBackend();

/** One coordinator over the shared device slot; a fresh one simulates an app restart. */
function newOwner() {
  return createRecoverableProductSubmission({
    isRegisteredDispatchCurrent: () => true,
    createStore: double.storeOver(backend),
    createPort: double.createPort,
  });
}

/** Mounts the actual Products route over the synthetic transport. */
function mountRoute() {
  const transport = createTransport({
    capability: () => capabilityFor({ canCreateProduct: true }),
    list: () => [catalogRow('11111111-1111-4111-8111-111111111111', 'TEST-ONLY Existing')],
    create: () => Promise.reject(new Error('The legacy writer must not be reached')),
  });
  return render(<ProductsRoute />, { wrapper: createWrapper(transport.fetchMock, mockAuthority) });
}

it('never creates twice after a lost response, a reopen, a route remount or an app restart', async () => {
  mockOwner = newOwner();
  double.state.mode = 'commitThenLose';
  const view = await mountRoute();
  await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
  await fillReviewAndCreate();
  expect(await screen.findByText(/couldn't confirm this product/)).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Check status' })).toBeOnTheScreen();
  expect(screen.queryByLabelText('Product name')).toBeNull();
  expect(double.calls.create).toBe(1);

  // Closing and reopening the form lands on the recovery gate, not a blank form.
  await fireEvent.press(screen.getByRole('button', { name: 'Back to products' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
  expect(await screen.findByText(/couldn't confirm this product/)).toBeOnTheScreen();

  // A route remount and an app restart (new owner, same encrypted slot) cannot bypass it either.
  await view.unmount();
  mockOwner = newOwner();
  await mountRoute();
  await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
  expect(await screen.findByRole('button', { name: 'Check status' })).toBeOnTheScreen();
  await waitFor(() => expect(screen.queryByLabelText('Product name')).toBeNull());
  expect(double.calls.create).toBe(1);

  // The authoritative committed answer releases the slot; only then can a new product be made.
  await fireEvent.press(screen.getByRole('button', { name: 'Check status' }));
  expect(
    await screen.findByText(
      'The previous product was saved. Check the catalog before creating another.'
    )
  ).toBeOnTheScreen();
  expect(backend.raw()).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByLabelText('Product name')).toBeOnTheScreen();
  expect(double.created).toHaveLength(1);
});

it('keeps an unconfirmed request pending until the server fences it, after a confirmation step', async () => {
  const fresh = createProductRecoveryDouble();
  const slot = createMemoryBackend();
  mockOwner = createRecoverableProductSubmission({
    isRegisteredDispatchCurrent: () => true,
    createStore: fresh.storeOver(slot),
    createPort: fresh.createPort,
  });
  fresh.state.mode = 'loseBeforeCommit';
  await mountRoute();
  await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
  await fillReviewAndCreate();
  await fireEvent.press(await screen.findByRole('button', { name: 'Check status' }));
  expect(await screen.findByText(/still waiting for confirmation/)).toBeOnTheScreen();
  expect(slot.raw()).not.toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel unconfirmed request' }));
  expect(screen.getByText(/If the product was already saved, it stays saved/)).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Keep waiting' }));
  expect(slot.raw()).not.toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel unconfirmed request' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Confirm cancel' }));
  expect(
    await screen.findByText('The previous request was cancelled and nothing was created.')
  ).toBeOnTheScreen();
  expect(slot.raw()).toBeNull();
  expect(fresh.created).toEqual([]);
});

it('stays unavailable, and reserves nothing, while no typed recovery transport is wired', async () => {
  const unwired = createProductRecoveryDouble();
  const slot = createMemoryBackend();
  mockOwner = createRecoverableProductSubmission({
    isRegisteredDispatchCurrent: () => true,
    createStore: unwired.storeOver(slot),
    createPort: () => null,
  });
  await mountRoute();
  await fireEvent.press(await screen.findByRole('button', { name: 'Add product' }));
  expect(await screen.findByText(/unavailable for this workspace/)).toBeOnTheScreen();
  expect(screen.queryByLabelText('Product name')).toBeNull();
  expect(slot.raw()).toBeNull();
  expect(unwired.calls).toMatchObject({ prepare: 0, create: 0 });
});
