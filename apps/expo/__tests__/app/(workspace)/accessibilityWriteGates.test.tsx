// Responsive accessibility acceptance for what a write-permitted member does and does not see on the mounted Products and Inventory
// routes, at wide, tablet, narrow and smallest widths: the server-gated Add Product entry, the hard-off Adjust stock action, the
// ledger's masked optional fields, and the actor, tenant and readiness checks that keep a write capability from being read or shown.
// It extends accessibilityCatalogInventory (read-only member) and does not repeat the owners' gate tests. React Native Testing
// Library reads the accessibility props the components declare; it is not a screen reader, a browser or a device, and the pixel
// widths only drive the same breakpoint hook the app uses. Every request is synthetic and read-only.
import { stockHistoryResponseSchema, workspaceWriteCapabilitiesSchema } from '@repo/contracts';
import type { Permission } from '@repo/contracts';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { PropsWithChildren, ReactElement } from 'react';
import { AppState, Dimensions, Platform } from 'react-native';

import InventoryRoute from '@/app/(workspace)/inventory';
import ProductsRoute from '@/app/(workspace)/products';
import type { NativeConnectionProof } from '@/providers/types';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';

import {
  ACME,
  READ_ONLY_PERMISSIONS,
  uuid,
  createAccessibilityNativeConnection,
  createSessionHarness,
  createSyntheticApi,
  failure,
  hasAccessibleName,
  neverResolves,
  type SyntheticApi,
} from '../../utils/accessibilityRoutes';
import { buildWindow } from '../../utils/quickEditFixtures';

// Exercise the staged Product capability path; the actual hard-off is covered separately.
jest.mock('@/catalog/addProductEntry/constants', () => ({
  ...jest.requireActual('@/catalog/addProductEntry/constants'),
  ADD_PRODUCT_MOUNT_ENABLED: true,
}));

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

type MockSession = {
  isPending: boolean;
  isRefetching: boolean;
  error: Error | undefined;
  data: { user: { id: string; emailVerified: boolean }; session: { id: string; userId: string } };
};
let mockSession: MockSession;
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: { atoms: { session: { get: () => mockSession, listen: () => () => undefined } } },
  },
}));

// Native Inventory gets an explicit physical proof from the real connectivity monitor.
let mockNativeConnection: NativeConnectionProof | null = null;
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockNativeConnection,
}));

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual('react').useLayoutEffect(effect, [effect]),
}));

/** A coherent signed-in session: the session names the same user the guards compare it with. */
function buildCoherentSession(): MockSession {
  return {
    isPending: false,
    isRefetching: false,
    error: undefined,
    data: {
      user: { id: 'TEST-ONLY user', emailVerified: true },
      session: { id: 'TEST-ONLY session', userId: 'TEST-ONLY user' },
    },
  };
}

const WRITE_PERMISSIONS: Permission[] = [...READ_ONLY_PERMISSIONS, 'products.write'];
const PRODUCT_ROW = 'View variants for TEST-ONLY Linen shirt';
const IN_STOCK_ROW =
  'TEST-ONLY Linen shirt, Blue / M. On hand 9, reserved 4, available 5, SKU: LIN-BLU-M';
const WIDTHS = [
  ['wide', 1280],
  ['tablet', 768],
  ['narrow', 390],
  ['smallest', 320],
] as const;

let api: SyntheticApi;
let SessionWrapper: ReturnType<typeof createSessionHarness>['SessionWrapper'];
let queryClient: ReturnType<typeof createSessionHarness>['queryClient'];
let nativeConnection: ReturnType<typeof createAccessibilityNativeConnection> | undefined;

/** Builds a contract-valid synthetic write-capability answer for the member, with any field overridden. */
function buildCapability(overrides: Record<string, unknown> = {}) {
  return workspaceWriteCapabilitiesSchema.parse({
    workspaceId: ACME,
    memberId: uuid(41),
    currency: 'INR',
    permissions: WRITE_PERMISSIONS,
    canCreateOrder: false,
    canCreateProduct: true,
    canAdjustStock: true,
    ...overrides,
  });
}

/** Makes the synthetic server answer the capability read with the given body or response. */
function serveCapability(answer: Response | Promise<Response>) {
  api.state.override = ({ route }) => (route === 'write-capabilities' ? answer : undefined);
}

/** Lets any capability read the route is going to make begin and settle. */
async function settleCapabilityRead() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
}

/** Mounts a route for a member holding the given permissions and waits for its first synthetic read. */
async function renderRoute(route: ReactElement, permissions: Permission[], waitForName: string) {
  if (route.type === InventoryRoute) {
    nativeConnection = createAccessibilityNativeConnection();
    mockNativeConnection = nativeConnection.proof;
    nativeConnection.start('active');
    ({ SessionWrapper, queryClient } = createSessionHarness(api, permissions, {
      read: () => mockSession,
      sessionId: () => mockSession.data.session.id,
    }));
  } else ({ SessionWrapper, queryClient } = createSessionHarness(api, permissions));
  if (route.type === ProductsRoute) {
    const Root = createRootSessionProofFixture(() => mockSession).Wrapper;
    const Wrapper = ({ children }: PropsWithChildren) => (
      <Root>
        <WorkspaceSelectionHostProvider
          sessionId={mockSession.data.session.id}
          client={api.transport}
        >
          <SessionWrapper>{children}</SessionWrapper>
        </WorkspaceSelectionHostProvider>
      </Root>
    );
    await render(route, { wrapper: Wrapper });
  } else await render(route, { wrapper: SessionWrapper });
  return screen.findByRole('button', { name: waitForName });
}

const appStateBefore = AppState.currentState;
const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');
beforeEach(() => {
  AppState.currentState = 'active';
  jest.clearAllMocks();
  mockSession = buildCoherentSession();
  api = createSyntheticApi();
});
afterEach(() => {
  AppState.currentState = appStateBefore;
  // Every journey is read-only and every request was one a typed fixture serves.
  expect(api.requests().filter(({ method }) => method !== 'GET')).toEqual([]);
  expect(api.state.unexpected).toEqual([]);
  queryClient.clear();
  nativeConnection?.stop();
  nativeConnection = undefined;
  mockNativeConnection = null;
});
afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

describe.each(WIDTHS)('Products route write gate, %s layout (%ipx)', (_layout, width) => {
  let platform: { restore: () => void };
  let originalOnline: PropertyDescriptor | undefined;
  beforeEach(() => {
    Dimensions.set(buildWindow(width));
    platform = jest.replaceProperty(Platform, 'OS', 'web');
    originalOnline = Object.getOwnPropertyDescriptor(globalThis.navigator, 'onLine');
    Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, value: true });
  });
  afterEach(() => {
    platform.restore();
    if (originalOnline) Object.defineProperty(globalThis.navigator, 'onLine', originalOnline);
    else Reflect.deleteProperty(globalThis.navigator, 'onLine');
  });

  it('offers a named Add product entry only while the server reports the capability for this member and workspace', async () => {
    serveCapability(Response.json(buildCapability()));
    await renderRoute(<ProductsRoute />, WRITE_PERMISSIONS, PRODUCT_ROW);

    const addProduct = await screen.findByRole('button', { name: 'Add product' });
    expect(addProduct).toBeOnTheScreen();
    expect(hasAccessibleName(addProduct)).toBe(true);
    for (const button of screen.getAllByRole('button')) {
      expect(hasAccessibleName(button)).toBe(true);
    }
    expect(screen.getByRole('header', { name: 'Products' })).toBeOnTheScreen();
  });

  it.each([
    [
      'the gate is off',
      () => Response.json(buildCapability({ canCreateProduct: false, canAdjustStock: false })),
    ],
    ['it is for another workspace', () => Response.json(buildCapability({ workspaceId: uuid(2) }))],
    [
      'it lists different permissions than the member holds',
      () =>
        Response.json(buildCapability({ permissions: [...WRITE_PERMISSIONS, 'orders.create'] })),
    ],
    ['the server refuses the read', () => failure(403, 'forbidden')],
    ['the read fails', () => failure(500)],
  ])('shows no Add product entry and a usable catalog when %s', async (_name, answer) => {
    serveCapability(answer());
    await renderRoute(<ProductsRoute />, WRITE_PERMISSIONS, PRODUCT_ROW);
    await waitFor(() => expect(api.requestsTo('write-capabilities').length).toBeGreaterThan(0));
    await settleCapabilityRead();

    expect(screen.queryByRole('button', { name: 'Add product' })).toBeNull();
    expect(screen.getByRole('button', { name: PRODUCT_ROW })).toBeOnTheScreen();
    expect(screen.getByLabelText('Search products or SKU')).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows no Add product entry while the capability is still being checked, and keeps the catalog usable', async () => {
    serveCapability(neverResolves());
    await renderRoute(<ProductsRoute />, WRITE_PERMISSIONS, PRODUCT_ROW);
    await waitFor(() => expect(api.requestsTo('write-capabilities').length).toBeGreaterThan(0));
    await settleCapabilityRead();

    expect(screen.queryByRole('button', { name: 'Add product' })).toBeNull();
    expect(screen.getByRole('button', { name: PRODUCT_ROW })).toBeOnTheScreen();
  });

  it('never reads a write capability for a read-only member', async () => {
    serveCapability(Response.json(buildCapability()));
    await renderRoute(<ProductsRoute />, READ_ONLY_PERMISSIONS, PRODUCT_ROW);
    await settleCapabilityRead();

    expect(api.requestsTo('write-capabilities')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Add product' })).toBeNull();
  });
});

describe.each(WIDTHS)(
  'Inventory route with the adjustment mount off, %s layout (%ipx)',
  (layout, width) => {
    const isWide = layout === 'wide';
    beforeEach(() => Dimensions.set(buildWindow(width)));

    it('offers a write-permitted member no Adjust stock action and reads no capability, even if the server would allow it', async () => {
      serveCapability(Response.json(buildCapability()));
      await fireEvent.press(await renderRoute(<InventoryRoute />, WRITE_PERMISSIONS, IN_STOCK_ROW));

      expect(await screen.findByLabelText('Selected variant stock details')).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'View history' })).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
      expect(screen.queryByRole('button', { name: /adjust/i })).toBeNull();
      for (const button of screen.getAllByRole('button')) {
        expect(hasAccessibleName(button)).toBe(true);
      }

      // The detail lives in a standing region on wide screens and in a modal sheet everywhere narrower.
      if (isWide) {
        expect(screen.getByLabelText('Variant details')).toBeOnTheScreen();
        expect(screen.queryByLabelText('Variant stock details')).toBeNull();
      } else {
        const sheet = screen.getByLabelText('Variant stock details');
        expect(sheet).toHaveProp('accessibilityViewIsModal', true);
        expect(within(sheet).getByRole('button', { name: 'Close' })).toBeOnTheScreen();
        expect(within(sheet).queryByRole('button', { name: /adjust/i })).toBeNull();
      }
      await settleCapabilityRead();
      expect(api.requestsTo('write-capabilities')).toHaveLength(0);
    });

    /** Serves the ledger with one movement carrying an order, actor and note, or with those fields withheld and flagged off. */
    function serveLedger(masked: boolean) {
      const [movement] = api.state.movements;
      const body = masked
        ? {
            items: [{ ...movement, order: null, actor: null, note: null }],
            access: { order: false, actor: false, note: false },
          }
        : {
            items: [{ ...movement, note: 'TEST-ONLY note' }],
            access: { order: true, actor: true, note: true },
          };
      api.state.override = ({ route }) =>
        route === 'inventory/stock-movements'
          ? Response.json(stockHistoryResponseSchema.parse({ ...body, nextCursor: null }))
          : undefined;
    }

    /** Opens the all-variants history for a member and waits for the movement row. */
    async function openHistoryAs(permissions: Permission[]) {
      await renderRoute(<InventoryRoute />, permissions, IN_STOCK_ROW);
      await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
      expect(await screen.findByText('On hand change: -2')).toBeOnTheScreen();
      expect(screen.getByRole('header', { name: 'Stock history' })).toBeOnTheScreen();
      expect(screen.getByLabelText('Stock movements')).toBeOnTheScreen();
      expect(screen.queryByRole('alert')).toBeNull();
    }

    it('speaks the order, actor and note of a movement only when the server sends them and the member may see each', async () => {
      serveLedger(false);
      await openHistoryAs([...WRITE_PERMISSIONS, 'members.view']);

      expect(screen.getByText('Order: ORD-000101')).toBeOnTheScreen();
      expect(screen.getByText('Recorded by: TEST-ONLY actor')).toBeOnTheScreen();
      expect(screen.getByText('Note: TEST-ONLY note')).toBeOnTheScreen();
    });

    it('hides the actor from a member without the team view permission even though the server sent it', async () => {
      serveLedger(false);
      await openHistoryAs(WRITE_PERMISSIONS);

      expect(screen.getByText('Order: ORD-000101')).toBeOnTheScreen();
      expect(screen.getByText('Note: TEST-ONLY note')).toBeOnTheScreen();
      expect(screen.queryByText(/^Recorded by:/)).toBeNull();
    });

    it('keeps each row readable and shows no actor, order or note text when the server withholds them', async () => {
      serveLedger(true);
      await openHistoryAs([...WRITE_PERMISSIONS, 'members.view']);

      expect(screen.queryByText(/^Recorded by:/)).toBeNull();
      expect(screen.queryByText(/^Order:/)).toBeNull();
      expect(screen.queryByText(/^Note:/)).toBeNull();
      expect(screen.getByText('Deducted', { exact: false })).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'Back to inventory' })).toBeOnTheScreen();
    });
  }
);

describe('Write capability readiness and actor checks (narrow, 390px)', () => {
  beforeEach(() => Dimensions.set(buildWindow(390)));

  it.each<[string, () => void]>([
    [
      'the session names a different user than the signed-in one',
      () => {
        mockSession.data.session.userId = 'TEST-ONLY other user';
      },
    ],
    [
      'the session is still loading',
      () => {
        mockSession.isPending = true;
      },
    ],
    [
      'the session is refreshing',
      () => {
        mockSession.isRefetching = true;
      },
    ],
    [
      'the session check failed',
      () => {
        mockSession.error = new Error('TEST-ONLY session error');
      },
    ],
    [
      'the session has no id',
      () => {
        mockSession.data.session.id = '';
      },
    ],
  ])(
    'reads no write capability and shows no Add product entry when %s',
    async (_name, breakSession) => {
      breakSession();
      serveCapability(Response.json(buildCapability()));
      ({ SessionWrapper, queryClient } = createSessionHarness(api, WRITE_PERMISSIONS));
      await render(<ProductsRoute />, { wrapper: SessionWrapper });
      await settleCapabilityRead();

      expect(api.requestsTo('write-capabilities')).toHaveLength(0);
      expect(screen.queryByRole('button', { name: 'Add product' })).toBeNull();
    }
  );
});
