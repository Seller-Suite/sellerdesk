import { ApiClientProvider, createApiClient, useApiClient } from '@repo/api-client';
import type { Permission, StockHistoryItem, StockHistoryResponse } from '@repo/contracts';
import { Button, ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { Dimensions, Platform, Text } from 'react-native';

import {
  catalogReadScope,
  LinkedProductVariants,
  StagedVariantStockEntry,
} from '@/catalog/variantStockLink';
import { useCatalogClientId } from '@/catalog/hooks';
import { CatalogSearch } from '@/catalog/catalogResults';
import { VariantStockLinkedRow } from '@/catalog/variantStockLink/variantStockLinkedRow';
import { usePrivateReadVisit, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const OTHER_WORKSPACE = '22222222-2222-4222-8222-222222222222';
const PRODUCT = '33333333-3333-4333-8333-333333333333';
const VARIANT = '44444444-4444-4444-8444-444444444444';
const OTHER_VARIANT = '55555555-5555-4555-8555-555555555555';
const MOVEMENT = '66666666-6666-4666-8666-666666666666';
const READ: Permission[] = ['products.read'];
const MEMBER = '88888888-8888-4888-8888-888888888888';

let mockWorkspace: { id: string; permissions: Permission[] } | undefined;
let mockUser: string | undefined;
let mockSession: string | undefined;
let mockReady: boolean;
let mockPending = false;
let mockRefetching = false;
let mockSessionOwner: string | undefined;
let mockSessionError: Error | undefined;
let mockFeatureEnabled = true;
let mockPresenterOnline = true;
let mockProofCurrent = true;
let mockMember = MEMBER;
let mockSelection = createWorkspaceSelectionProof();
const mockConnectionSource = {
  getSnapshot: () => (mockPresenterOnline ? 1 : null),
  subscribe: () => () => undefined,
};

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: mockReady,
    selectionProof: mockSelection.proof,
  }),
}));
function mockSnapshot() {
  return {
    isPending: mockPending,
    isRefetching: mockRefetching,
    error: mockSessionError,
    data: mockUser
      ? {
          user: { id: mockUser },
          session: mockSession
            ? { id: mockSession, userId: mockSessionOwner ?? mockUser }
            : undefined,
        }
      : undefined,
  };
}
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSnapshot(),
    $store: { atoms: { session: { get: () => mockSnapshot(), listen: () => () => undefined } } },
  },
}));
// Record the real button props so a retry handler retained from an earlier commit can be replayed.
jest.mock('@repo/ui', () => {
  const ui = jest.requireActual('@repo/ui');
  return { ...ui, Button: jest.fn(ui.Button) };
});
// Record the real search props so a handler retained from an earlier commit can be replayed.
jest.mock('@/catalog/catalogResults', () => {
  const results = jest.requireActual('@/catalog/catalogResults');
  return { ...results, CatalogSearch: jest.fn(results.CatalogSearch) };
});
// Record the real row props so a handler retained from an earlier commit can be replayed.
jest.mock('@/catalog/variantStockLink/variantStockLinkedRow', () => {
  const row = jest.requireActual('@/catalog/variantStockLink/variantStockLinkedRow');
  return { ...row, VariantStockLinkedRow: jest.fn(row.VariantStockLinkedRow) };
});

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
  productName: 'TEST-ONLY shirt',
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
const otherVariant = { ...variant, id: OTHER_VARIANT, label: 'TEST-ONLY Red', sku: 'TEST-SKU-2' };
const movement: StockHistoryItem = {
  id: MOVEMENT,
  kind: 'deduct',
  source: 'order',
  occurredAt: '2026-12-30T10:00:00.000Z',
  variant: {
    id: VARIANT,
    productId: PRODUCT,
    productName: variant.productName,
    variantLabel: variant.label,
    sku: variant.sku,
  },
  onHandDelta: -2,
  reservedDelta: -2,
  availableDelta: 0,
  availableBefore: null,
  availableAfter: null,
  order: { id: '77777777-7777-4777-8777-777777777777', orderNumber: 'ORD-000001' },
  actor: null,
  note: null,
};
const historyPage: StockHistoryResponse = {
  items: [movement],
  access: { order: true, actor: true, note: true },
  nextCursor: null,
};

const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
let transport: ReturnType<typeof createApiClient>;
let serveVariants: (url: URL) => Promise<Response>;
let serveHistory: (url: URL) => Promise<Response>;
let serveCapability: () => Promise<Response>;
let visitRef: PrivateReadVisit | undefined;
const callsTo = (suffix: string) =>
  fetchMock.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith(suffix));
const variantCalls = () => callsTo('/products/variants');
const historyCalls = () => callsTo('/inventory/stock-movements');
const capabilityCalls = () => callsTo('/write-capabilities');
const rowCalls = () => jest.mocked(VariantStockLinkedRow).mock.calls;

type HostProps = { workspaceId?: string; scopeOverride?: string; selectedProduct?: typeof product };

/** A test-only host of the real staged feature; authoritative member/connection ports are synthetic. */
function Host({ workspaceId = WORKSPACE, scopeOverride, selectedProduct = product }: HostProps) {
  const clientId = useCatalogClientId()!;
  const scope = catalogReadScope(
    mockSession ?? '',
    mockUser ?? '',
    workspaceId,
    mockWorkspace?.permissions ?? [],
    clientId
  );
  return (
    <ActorHost
      key={scope}
      workspaceId={workspaceId}
      scope={scopeOverride ?? scope}
      selectedProduct={selectedProduct}
    />
  );
}

/** Mimics the catalog parent's authorization visit; identity replacement remounts the visit. */
function ActorHost({
  workspaceId,
  scope,
  selectedProduct,
}: {
  workspaceId: string;
  scope: string;
  selectedProduct: typeof product;
}) {
  const visit = usePrivateReadVisit();
  useEffect(() => {
    visitRef = visit;
  }, [visit]);
  const client = useApiClient();
  const userId = mockUser ?? '';
  const sessionId = mockSession ?? '';
  const memberId = mockMember;
  const permissions = [...(mockWorkspace?.permissions ?? [])];
  if (visit.refused) return <Text>Catalog access denied</Text>;
  return (
    <LinkedProductVariants
      enabled={mockFeatureEnabled}
      scope={scope}
      workspaceId={workspaceId}
      product={selectedProduct}
      visit={visit}
      connection={{ ready: mockPresenterOnline, isCurrent: () => mockPresenterOnline }}
      authorization={{
        client,
        userId,
        sessionId,
        workspaceId,
        memberId,
        permissions,
        isCurrent: () =>
          mockProofCurrent &&
          client === transport &&
          userId === mockUser &&
          sessionId === mockSession &&
          memberId === mockMember &&
          mockWorkspace?.id === workspaceId &&
          mockReady &&
          !mockPending &&
          !mockRefetching &&
          !mockSessionError &&
          (!mockSessionOwner || mockSessionOwner === mockUser) &&
          JSON.stringify([...mockWorkspace.permissions].sort()) ===
            JSON.stringify([...permissions].sort()),
      }}
    />
  );
}

function Wrapper({ children }: PropsWithChildren) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  );
  useEffect(() => () => queryClient.clear(), [queryClient]);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={transport}>{children}</ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
}

const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');
/** Sets the window size the responsive hooks read. */
function setWidth(width: number) {
  const size = { width, height: 900, scale: 1, fontScale: 1 };
  Dimensions.set({ window: size, screen: size });
}
beforeEach(() => {
  jest.clearAllMocks();
  setWidth(1280);
  mockWorkspace = { id: WORKSPACE, permissions: READ };
  mockUser = 'TEST-ONLY user';
  mockSession = 'TEST-ONLY session';
  mockReady = true;
  mockPending = false;
  mockRefetching = false;
  mockSessionOwner = undefined;
  mockSessionError = undefined;
  mockFeatureEnabled = true;
  mockPresenterOnline = true;
  mockProofCurrent = true;
  mockMember = MEMBER;
  visitRef = undefined;
  serveVariants = async () => Response.json({ items: [variant, otherVariant], cursor: null });
  serveHistory = async () => Response.json(historyPage);
  serveCapability = async () =>
    Response.json({
      workspaceId: WORKSPACE,
      memberId: MEMBER,
      currency: 'INR',
      permissions: READ,
      canCreateOrder: false,
      canCreateProduct: false,
      canAdjustStock: false,
    });
  fetchMock.mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/write-capabilities')) return serveCapability();
    if (url.pathname.endsWith('/products/variants')) return serveVariants(url);
    if (url.pathname.endsWith('/inventory/stock-movements')) return serveHistory(url);
    throw new Error('Unexpected test request');
  });
  transport = createApiClient('http://api.test', { fetch: fetchMock });
  mockSelection = createWorkspaceSelectionProof();
  mockSelection.commit(WORKSPACE, READ.join(','), {
    userId: mockUser!,
    sessionId: mockSession!,
    client: transport,
  });
});
afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

/** Exercises the real staged adapter and capability hook over the same typed transport. */
function StagedHost({
  enabled = true,
  useDefaultConnection = false,
}: {
  enabled?: boolean;
  useDefaultConnection?: boolean;
}) {
  const clientId = useCatalogClientId()!;
  const visit = usePrivateReadVisit();
  useEffect(() => {
    visitRef = visit;
  }, [visit]);
  if (visit.refused) return <Text>Catalog access denied</Text>;
  return (
    <StagedVariantStockEntry
      enabled={enabled}
      scope={catalogReadScope(
        mockSession ?? '',
        mockUser ?? '',
        WORKSPACE,
        mockWorkspace?.permissions ?? [],
        clientId
      )}
      workspaceId={WORKSPACE}
      product={product}
      visit={visit}
      opening="synthetic-opening"
      selectionCurrent={() => mockReady && mockProofCurrent}
      connectionOverride={
        useDefaultConnection
          ? undefined
          : {
              ready: mockPresenterOnline,
              isCurrent: () => mockPresenterOnline,
              source: mockConnectionSource,
              generation: mockConnectionSource.getSnapshot(),
            }
      }
    />
  );
}

const MOVEMENT_TEXT = 'On hand change: -2';
const linkName = (label: string) => `View stock history: TEST-ONLY shirt, ${label}`;

it('waits for real typed capability proof before variant and history reads, even when all write gates are false', async () => {
  let settle: () => void = () => undefined;
  const original = serveCapability;
  serveCapability = () =>
    new Promise((resolve) => {
      settle = () => void original().then(resolve);
    });
  await render(<StagedHost />, { wrapper: Wrapper });
  await waitFor(() => expect(capabilityCalls()).toHaveLength(1));
  expect(variantCalls()).toHaveLength(0);
  expect(historyCalls()).toHaveLength(0);
  expect(screen.queryByText('TEST-ONLY Blue')).toBeNull();
  await act(async () => settle());
  await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
  expect(await screen.findByText(MOVEMENT_TEXT)).toBeOnTheScreen();
  expect(variantCalls()).toHaveLength(1);
  expect(historyCalls()).toHaveLength(1);
  expect(fetchMock.mock.calls.every(([, request]) => request?.method === 'GET')).toBe(true);
});

it('does not even request a capability when the staged route is off or selection/connection is unsettled', async () => {
  const view = await render(<StagedHost enabled={false} />, { wrapper: Wrapper });
  expect(fetchMock).not.toHaveBeenCalled();
  mockProofCurrent = false;
  await view.rerender(<StagedHost />);
  expect(fetchMock).not.toHaveBeenCalled();
  mockProofCurrent = true;
  mockPresenterOnline = false;
  await view.rerender(<StagedHost />);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('suppresses the native staged capability and private reads until real native connectivity exists', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'ios');
  try {
    await render(<StagedHost useDefaultConnection />, { wrapper: Wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText('TEST-ONLY Blue')).toBeNull();
  } finally {
    platform.restore();
  }
});

it('does not expose any private catalog rows when authoritative membership is refused', async () => {
  serveCapability = async () =>
    Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status: 403 });
  await render(<StagedHost />, { wrapper: Wrapper });
  expect(await screen.findByText('Catalog access denied')).toBeOnTheScreen();
  expect(variantCalls()).toHaveLength(0);
  expect(historyCalls()).toHaveLength(0);
});

const CAPABILITY_ERROR_TEXT = 'Could not verify access to stock history.';
const serverFailure = () =>
  Response.json({ error: { code: 'internal', message: 'Boom' } }, { status: 500 });

describe('settled capability server failure', () => {
  it('shows an honest error, keeps a retry pending, and recovers in place to variants and history', async () => {
    serveCapability = async () => serverFailure();
    await render(<StagedHost />, { wrapper: Wrapper });
    expect(await screen.findByText(CAPABILITY_ERROR_TEXT)).toBeOnTheScreen();
    expect(screen.queryByText('Loading catalog…')).toBeNull();
    expect(capabilityCalls()).toHaveLength(1);
    expect(variantCalls()).toHaveLength(0);

    let settle: () => void = () => undefined;
    serveCapability = () =>
      new Promise((resolve) => {
        settle = () =>
          resolve(
            Response.json({
              workspaceId: WORKSPACE,
              memberId: MEMBER,
              currency: 'INR',
              permissions: READ,
              canCreateOrder: false,
              canCreateProduct: false,
              canAdjustStock: false,
            })
          );
      });
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Loading catalog…')).toBeOnTheScreen();
    expect(screen.queryByText(CAPABILITY_ERROR_TEXT)).toBeNull();
    expect(variantCalls()).toHaveLength(0);
    await act(async () => settle());
    await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
    expect(await screen.findByText(MOVEMENT_TEXT)).toBeOnTheScreen();
    expect(screen.queryByText(CAPABILITY_ERROR_TEXT)).toBeNull();
    expect(capabilityCalls()).toHaveLength(2);
    expect(fetchMock.mock.calls.every(([, request]) => request?.method === 'GET')).toBe(true);
  });

  it('returns to the error when the explicit retry fails again, without reading private rows', async () => {
    serveCapability = async () => serverFailure();
    await render(<StagedHost />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(capabilityCalls()).toHaveLength(2));
    expect(await screen.findByText(CAPABILITY_ERROR_TEXT)).toBeOnTheScreen();
    expect(variantCalls()).toHaveLength(0);
    expect(historyCalls()).toHaveLength(0);
  });

  it('latches a refusal returned by the retry and reads nothing further', async () => {
    serveCapability = async () => serverFailure();
    await render(<StagedHost />, { wrapper: Wrapper });
    const retry = await screen.findByRole('button', { name: 'Try again' });
    serveCapability = async () =>
      Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status: 403 });
    await fireEvent.press(retry);
    expect(await screen.findByText('Catalog access denied')).toBeOnTheScreen();
    expect(screen.queryByText(CAPABILITY_ERROR_TEXT)).toBeNull();
    expect(capabilityCalls()).toHaveLength(2);
    expect(variantCalls()).toHaveLength(0);
    expect(historyCalls()).toHaveLength(0);
  });

  it('shows the error without a retry when the server capability contradicts the selection, and reads nothing', async () => {
    serveCapability = async () =>
      Response.json({
        workspaceId: WORKSPACE,
        memberId: MEMBER,
        currency: 'INR',
        permissions: [],
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      });
    await render(<StagedHost />, { wrapper: Wrapper });
    expect(await screen.findByText(CAPABILITY_ERROR_TEXT)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByText('Loading catalog…')).toBeNull();
    expect(capabilityCalls()).toHaveLength(1);
    expect(variantCalls()).toHaveLength(0);
    expect(historyCalls()).toHaveLength(0);
  });

  it('ignores a retained retry after the outer visit latches a late refusal in the same act', async () => {
    serveCapability = async () => serverFailure();
    await render(<StagedHost />, { wrapper: Wrapper });
    await screen.findByRole('button', { name: 'Try again' });
    const retained = jest
      .mocked(Button)
      .mock.calls.map(([props]) => props)
      .findLast((props) => props.label === 'Try again')!.onPress!;
    await act(async () => {
      // A late real denial from another reader latches the outer visit before any render shows it.
      visitRef!.refuse();
      retained({} as never);
    });
    expect(capabilityCalls()).toHaveLength(1);
    expect(await screen.findByText('Catalog access denied')).toBeOnTheScreen();
    expect(variantCalls()).toHaveLength(0);
    expect(historyCalls()).toHaveLength(0);
    await act(async () => retained({} as never));
    expect(capabilityCalls()).toHaveLength(1);
  });

  it.each([
    [400, false],
    [422, false],
    [429, true],
    [503, true],
  ])('offers retry for a %i capability failure only when transient (%s)', async (status, retry) => {
    serveCapability = async () =>
      Response.json({ error: { code: 'failure', message: 'Failure' } }, { status });
    await render(<StagedHost />, { wrapper: Wrapper });
    expect(await screen.findByText(CAPABILITY_ERROR_TEXT)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Try again' }) !== null).toBe(retry);
    expect(variantCalls()).toHaveLength(0);
  });

  it('ignores a retry pressed after the selection proof went stale, and does not show the error while unready', async () => {
    serveCapability = async () => serverFailure();
    const view = await render(<StagedHost />, { wrapper: Wrapper });
    const retry = await screen.findByRole('button', { name: 'Try again' });
    mockProofCurrent = false;
    await fireEvent.press(retry);
    expect(capabilityCalls()).toHaveLength(1);
    await view.rerender(<StagedHost />);
    expect(screen.queryByText(CAPABILITY_ERROR_TEXT)).toBeNull();
    expect(screen.getByText('Loading catalog…')).toBeOnTheScreen();
    expect(capabilityCalls()).toHaveLength(1);
    expect(variantCalls()).toHaveLength(0);
  });
});

describe.each([
  ['narrow', 390],
  ['desktop', 1280],
])('%s layout', (_name, width) => {
  it('opens read-only history for the loaded variant id, then returns to a fresh variant list', async () => {
    setWidth(width);
    await render(<Host />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
    expect(await screen.findByText(MOVEMENT_TEXT)).toBeOnTheScreen();
    expect(screen.getByText('Stock history for TEST-ONLY shirt, TEST-ONLY Blue')).toBeOnTheScreen();
    expect(screen.queryByLabelText(linkName('TEST-ONLY Red'))).toBeNull();

    const [url, init] = historyCalls()[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${WORKSPACE}/inventory/stock-movements`
    );
    // Only the real variant id and paging go on the wire: no search text, name, SKU or other filter.
    expect(Object.fromEntries(new URL(String(url)).searchParams)).toEqual({
      limit: '25',
      variantId: VARIANT,
    });
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });

    const listReads = variantCalls().length;
    await fireEvent.press(screen.getByRole('button', { name: 'Back to inventory' }));
    expect(await screen.findByLabelText(linkName('TEST-ONLY Red'))).toBeOnTheScreen();
    expect(variantCalls().length).toBeGreaterThan(listReads);
    expect(screen.queryByText(MOVEMENT_TEXT)).toBeNull();
    expect(fetchMock.mock.calls.every(([, request]) => request?.method === 'GET')).toBe(true);
  });
});

it('reads the variant list for the selected product and never writes', async () => {
  await render(<Host />, { wrapper: Wrapper });
  await screen.findByLabelText(linkName('TEST-ONLY Blue'));
  const [url] = variantCalls()[0]!;
  expect(Object.fromEntries(new URL(String(url)).searchParams)).toEqual({
    limit: '25',
    productId: PRODUCT,
  });
  expect(historyCalls()).toHaveLength(0);
});

it.each([
  ['has no session id', () => (mockSession = undefined)],
  ['belongs to another user', () => (mockSessionOwner = 'TEST-ONLY other user')],
  ['is refreshing', () => (mockRefetching = true)],
  ['is pending', () => (mockPending = true)],
  ['has a session error', () => (mockSessionError = new Error('TEST-ONLY'))],
  ['has unknown connectivity', () => (mockPresenterOnline = false)],
  ['has unverified member', () => (mockProofCurrent = false)],
  ['has no selected workspace', () => (mockWorkspace = undefined)],
  ['is not ready', () => (mockReady = false)],
  [
    'selected another workspace',
    () => (mockWorkspace = { id: OTHER_WORKSPACE, permissions: READ }),
  ],
  ['lost products.read', () => (mockWorkspace = { id: WORKSPACE, permissions: ['orders.read'] })],
])('renders no rows and starts no read while the session %s', async (_name, breakGate) => {
  breakGate();
  await render(<Host />, { wrapper: Wrapper });
  expect(await screen.findByText('Loading catalog…')).toBeOnTheScreen();
  expect(screen.queryByText('TEST-ONLY Blue')).toBeNull();
  expect(screen.queryByText('View stock history')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('renders nothing and sends zero requests when the route gate is off', async () => {
  mockFeatureEnabled = false;
  await render(<Host />, { wrapper: Wrapper });
  expect(screen.queryByText('TEST-ONLY Blue')).toBeNull();
  expect(screen.queryByText('View stock history')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('does not read a catalog product from an earlier session scope', async () => {
  await render(<Host scopeOverride="retired-scope" />, { wrapper: Wrapper });
  expect(screen.queryByText('TEST-ONLY Blue')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('retires the linked ledger even when a different product arrives under the same authorization scope', async () => {
  const view = await render(<Host />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
  await screen.findByText(MOVEMENT_TEXT);
  const historyReads = historyCalls().length;
  const nextProduct = {
    ...product,
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    name: 'Next product',
  };
  serveVariants = async () =>
    Response.json({
      items: [{ ...variant, productId: nextProduct.id, productName: nextProduct.name }],
      cursor: null,
    });
  await view.rerender(<Host selectedProduct={nextProduct} />);
  expect(screen.queryByText(MOVEMENT_TEXT)).toBeNull();
  expect(
    await screen.findByLabelText('View stock history: Next product, TEST-ONLY Blue')
  ).toBeOnTheScreen();
  expect(historyCalls()).toHaveLength(historyReads);
});

it('retires the displayed variant and ledger when the current membership proof changes', async () => {
  const view = await render(<Host />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
  await screen.findByText(MOVEMENT_TEXT);
  const seen = historyCalls().length;
  mockMember = '99999999-9999-4999-8999-999999999999';
  await view.rerender(<Host />);
  expect(screen.queryByText(MOVEMENT_TEXT)).toBeNull();
  expect(await screen.findByLabelText(linkName('TEST-ONLY Blue'))).toBeOnTheScreen();
  expect(historyCalls()).toHaveLength(seen);
});

it('blocks a retained row synchronously while the current proof or connectivity is lost before a render', async () => {
  await render(<Host />, { wrapper: Wrapper });
  await screen.findByLabelText(linkName('TEST-ONLY Blue'));
  const stale = rowCalls().findLast(([props]) => props.variant.id === VARIANT)![0].onOpen!;
  mockProofCurrent = false;
  await act(async () => stale());
  expect(historyCalls()).toHaveLength(0);
  mockProofCurrent = true;
  mockPresenterOnline = false;
  await act(async () => stale());
  expect(historyCalls()).toHaveLength(0);
});

it('round-trips opaque history cursor unchanged, redacts duplicate page state and stops a repeated cursor', async () => {
  const cursor = 'opaque-fixture_cursor';
  serveHistory = async () => Response.json({ ...historyPage, nextCursor: cursor });
  await render(<Host />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
  await screen.findByText(MOVEMENT_TEXT);
  await fireEvent.press(screen.getByRole('button', { name: 'Load more movements' }));
  await waitFor(() => expect(historyCalls()).toHaveLength(2));
  const second = new URL(String(historyCalls()[1]![0]));
  expect(second.searchParams.get('cursor')).toBe(cursor);
  expect(second.searchParams.get('variantId')).toBe(VARIANT);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Load more movements' })).toBeNull()
  );
  expect(screen.getAllByText(MOVEMENT_TEXT)).toHaveLength(1);
});

it('discards a history response when the member proof silently retires before settlement', async () => {
  let land: () => void = () => undefined;
  serveHistory = () =>
    new Promise((resolve) => {
      land = () => resolve(Response.json(historyPage));
    });
  await render(<Host />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
  await waitFor(() => expect(historyCalls()).toHaveLength(1));
  mockProofCurrent = false;
  await act(async () => {
    land();
  });
  expect(screen.queryByText(MOVEMENT_TEXT)).toBeNull();
  expect(historyCalls()).toHaveLength(1);
});

it('forgets an open ledger on offline and refuses a retained refresh callback before rerender', async () => {
  const view = await render(<Host />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
  await screen.findByText(MOVEMENT_TEXT);
  const refresh = screen.getByRole('button', { name: 'Refresh history' });
  const count = historyCalls().length;
  mockPresenterOnline = false;
  await fireEvent.press(refresh);
  expect(historyCalls()).toHaveLength(count);
  await view.rerender(<Host />);
  expect(screen.queryByText(MOVEMENT_TEXT)).toBeNull();
  const reads = fetchMock.mock.calls.length;
  mockPresenterOnline = true;
  await view.rerender(<Host />);
  expect(await screen.findByLabelText(linkName('TEST-ONLY Blue'))).toBeOnTheScreen();
  expect(historyCalls()).toHaveLength(count);
  expect(fetchMock.mock.calls.length).toBe(reads + 1);
});

it('hides already-loaded private rows and reads nothing while the session contradicts itself, then reads fresh', async () => {
  const view = await render(<Host />, { wrapper: Wrapper });
  await screen.findByLabelText(linkName('TEST-ONLY Blue'));
  expect(variantCalls()).toHaveLength(1);

  for (const contradict of [
    () => (mockRefetching = true),
    () => (mockSessionOwner = 'TEST-ONLY other user'),
    () => (mockPending = true),
  ]) {
    mockRefetching = false;
    mockSessionOwner = undefined;
    mockPending = false;
    contradict();
    await view.rerender(<Host />);
    expect(screen.queryByText('TEST-ONLY Blue')).toBeNull();
    expect(screen.queryByText('View stock history')).toBeNull();
    expect(screen.getByText('Loading catalog…')).toBeOnTheScreen();
  }
  // Every hidden phase added no request.
  expect(variantCalls()).toHaveLength(1);

  mockRefetching = false;
  mockSessionOwner = undefined;
  mockPending = false;
  await view.rerender(<Host />);
  expect(await screen.findByLabelText(linkName('TEST-ONLY Blue'))).toBeOnTheScreen();
  expect(variantCalls()).toHaveLength(2);
});

it('drops a response that lands after the session stops being coherent and reads nothing more', async () => {
  let land: () => void = () => undefined;
  serveVariants = () =>
    new Promise((resolve) => {
      land = () => resolve(Response.json({ items: [variant, otherVariant], cursor: null }));
    });
  const view = await render(<Host />, { wrapper: Wrapper });
  await waitFor(() => expect(variantCalls()).toHaveLength(1));
  mockRefetching = true;
  await view.rerender(<Host />);
  await act(async () => {
    land();
    await Promise.resolve();
  });
  expect(screen.queryByText('TEST-ONLY Blue')).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('keeps typed search only while the authorization identity is unchanged', async () => {
  const view = await render(<Host />, { wrapper: Wrapper });
  await screen.findByLabelText(linkName('TEST-ONLY Blue'));
  const applySearch = jest.mocked(CatalogSearch).mock.calls.at(-1)![0].onSearch;
  await act(async () => {
    applySearch('blue');
  });
  await waitFor(() =>
    expect(new URL(String(variantCalls().at(-1)![0])).searchParams.get('q')).toBe('blue')
  );
  await view.rerender(<Host />);
  expect(new URL(String(variantCalls().at(-1)![0])).searchParams.get('q')).toBe('blue');

  mockSession = 'TEST-ONLY next session';
  await view.rerender(<Host />);
  await waitFor(() =>
    expect(new URL(String(variantCalls().at(-1)![0])).searchParams.has('q')).toBe(false)
  );
  expect(screen.getByDisplayValue('')).toBeOnTheScreen();
});

it('retires open history, search and queries when the transport is replaced', async () => {
  const view = await render(<Host />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
  await screen.findByText(MOVEMENT_TEXT);
  const before = fetchMock.mock.calls.length;

  const replacement = jest.fn(fetchMock.getMockImplementation()!);
  transport = createApiClient('http://api.test', { fetch: replacement });
  await view.rerender(<Host />);
  expect(screen.queryByText(MOVEMENT_TEXT)).toBeNull();
  expect(await screen.findByLabelText(linkName('TEST-ONLY Blue'))).toBeOnTheScreen();
  // The old transport made no further call; the list was read afresh through the new one.
  expect(fetchMock.mock.calls).toHaveLength(before);
  expect(replacement).toHaveBeenCalledTimes(1);
});

it('removes the view on a late variant-read denial and ignores every retained callback', async () => {
  let deny: () => void = () => undefined;
  const view = await render(<Host />, { wrapper: Wrapper });
  await screen.findByLabelText(linkName('TEST-ONLY Blue'));
  const open = rowCalls().findLast(([props]) => props.variant.id === VARIANT)![0].onOpen!;
  const applySearch = jest.mocked(CatalogSearch).mock.calls.at(-1)![0].onSearch;
  serveVariants = () =>
    new Promise((resolve) => {
      deny = () =>
        resolve(
          Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status: 403 })
        );
    });
  // A refresh in flight when access is withdrawn.
  await act(async () => {
    applySearch('red');
  });
  await waitFor(() => expect(variantCalls()).toHaveLength(2));
  await act(async () => {
    deny();
    await Promise.resolve();
  });
  await waitFor(() => expect(visitRef?.refused).toBe(true));
  expect(await screen.findByText('Catalog access denied')).toBeOnTheScreen();
  const reads = fetchMock.mock.calls.length;

  await act(async () => {
    open();
    applySearch('green');
  });
  await view.rerender(<Host />);
  expect(fetchMock.mock.calls).toHaveLength(reads);
  expect(screen.queryByText('TEST-ONLY Blue')).toBeNull();
  expect(historyCalls()).toHaveLength(0);
});

it('closes open history for good when the session stops being coherent, and does not resurrect it', async () => {
  const view = await render(<Host />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
  await screen.findByText(MOVEMENT_TEXT);
  const historyReads = historyCalls().length;

  mockRefetching = true;
  await view.rerender(<Host />);
  expect(screen.queryByText(MOVEMENT_TEXT)).toBeNull();
  expect(screen.queryByText('View stock history')).toBeNull();

  mockRefetching = false;
  await view.rerender(<Host />);
  expect(await screen.findByLabelText(linkName('TEST-ONLY Blue'))).toBeOnTheScreen();
  expect(screen.queryByText(MOVEMENT_TEXT)).toBeNull();
  expect(historyCalls()).toHaveLength(historyReads);
});

it('closes open history when the permission set loses products.read', async () => {
  const view = await render(<Host />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
  await screen.findByText(MOVEMENT_TEXT);
  mockWorkspace = { id: WORKSPACE, permissions: ['orders.read'] };
  await view.rerender(<Host />);
  expect(screen.queryByText(MOVEMENT_TEXT)).toBeNull();
  expect(screen.queryByText('View stock history')).toBeNull();
});

it('latches a refused history read for the whole visit and stops reading', async () => {
  serveHistory = async () =>
    Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status: 403 });
  await render(<Host />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
  expect(await screen.findByText('Catalog access denied')).toBeOnTheScreen();
  expect(visitRef?.refused).toBe(true);
  const reads = fetchMock.mock.calls.length;
  await act(async () => {
    await Promise.resolve();
  });
  expect(fetchMock.mock.calls).toHaveLength(reads);
  expect(screen.queryByText('View stock history')).toBeNull();
});

it('refuses history rows that belong to another variant', async () => {
  serveHistory = async () =>
    Response.json({
      ...historyPage,
      items: [{ ...movement, variant: { ...movement.variant, id: OTHER_VARIANT } }],
    });
  await render(<Host />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
  await waitFor(() => expect(historyCalls().length).toBeGreaterThan(0));
  await waitFor(() => expect(screen.queryByText('Loading stock history…')).toBeNull());
  expect(screen.queryByText(MOVEMENT_TEXT)).toBeNull();
});

it('ignores a press handler retained from an earlier commit', async () => {
  const view = await render(<Host />, { wrapper: Wrapper });
  await screen.findByLabelText(linkName('TEST-ONLY Blue'));
  const stale = rowCalls().findLast(([props]) => props.variant.id === VARIANT)![0].onOpen!;
  // Any later commit retires every earlier callback, even with identical data.
  await view.rerender(<Host />);
  await act(async () => {
    stale();
  });
  expect(historyCalls()).toHaveLength(0);
  expect(screen.queryByText(MOVEMENT_TEXT)).toBeNull();
  // The newest committed callback still works.
  const fresh = rowCalls().findLast(([props]) => props.variant.id === VARIANT)![0].onOpen!;
  await act(async () => {
    fresh();
  });
  expect(await screen.findByText(MOVEMENT_TEXT)).toBeOnTheScreen();
});

it('ignores a retained handler after the workspace changes', async () => {
  const view = await render(<Host />, { wrapper: Wrapper });
  await screen.findByLabelText(linkName('TEST-ONLY Blue'));
  const stale = rowCalls().findLast(([props]) => props.variant.id === VARIANT)![0].onOpen!;
  mockWorkspace = { id: OTHER_WORKSPACE, permissions: READ };
  await view.rerender(<Host />);
  await act(async () => {
    stale();
  });
  expect(historyCalls()).toHaveLength(0);
  expect(screen.queryByText(MOVEMENT_TEXT)).toBeNull();
});

it('ignores a retained handler once the visit is refused', async () => {
  await render(<Host />, { wrapper: Wrapper });
  await screen.findByLabelText(linkName('TEST-ONLY Blue'));
  const stale = rowCalls().findLast(([props]) => props.variant.id === VARIANT)![0].onOpen!;
  await act(async () => {
    visitRef?.refuse();
  });
  await act(async () => {
    stale();
  });
  expect(historyCalls()).toHaveLength(0);
});

it("shows the order and actor on a movement only when the member's own permissions allow them", async () => {
  serveHistory = async () =>
    Response.json({
      ...historyPage,
      items: [
        { ...movement, actor: { memberId: OTHER_WORKSPACE, displayName: 'TEST-ONLY actor' } },
      ],
    });
  const view = await render(<Host />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
  expect(await screen.findByText(MOVEMENT_TEXT)).toBeOnTheScreen();
  // The server may send these, but the read-only member never sees them.
  expect(screen.queryByText('Order: ORD-000001')).toBeNull();
  expect(screen.queryByText('Recorded by: TEST-ONLY actor')).toBeNull();
  await view.unmount();

  mockWorkspace = { id: WORKSPACE, permissions: ['products.read', 'orders.read', 'members.view'] };
  await render(<Host />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByLabelText(linkName('TEST-ONLY Blue')));
  expect(await screen.findByText('Order: ORD-000001')).toBeOnTheScreen();
  expect(screen.getByText('Recorded by: TEST-ONLY actor')).toBeOnTheScreen();
});
