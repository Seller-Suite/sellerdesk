import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  permissionsForRole,
  WorkspaceRole,
  type WorkspaceListItem,
  type WorkspaceWriteCapabilities,
  type ProductMetadataReadiness,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { StrictMode, useState, type PropsWithChildren } from 'react';
import { AppState, Platform } from 'react-native';

import ProductsRoute from '@/app/(workspace)/products';
import { SelectedProductMetadataDetails } from '@/catalog/productMetadataEdit/selectedProductMetadataDetails';
import {
  ProductMetadataVisitOwner,
  StagedProductMetadataEntry,
} from '@/catalog/productMetadataEdit/stagedProductMetadataEntry';
import { useInboxActionOpening } from '@/inbox/received/actionOpening';
import { usePrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { QueryProvider } from '@/providers/queryProvider';
import type { ConnectivityReading } from '@/providers/types';
import { WorkspaceProvider, useWorkspaceContext } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';

import { createRootSessionProofFixture } from '../utils/rootSessionProofFixture';
import { uuid } from '../utils/fakeInboxServer';

const USER = uuid(401);
const SESSION = 'synthetic-catalog-session';
const A = uuid(402);
const B = uuid(403);
const PRODUCT = uuid(404);
const VARIANT = uuid(405);
const MEMBER = uuid(406);
const OTHER = uuid(407);
const BASE = 'https://synthetic-catalog.invalid';
const permissions = permissionsForRole(WorkspaceRole.ADMIN);
const firstProduct = {
  id: PRODUCT,
  name: 'TEST-ONLY private product',
  description: null,
  category: 'Synthetic',
  version: 1,
};
const secondProduct = { ...firstProduct, id: OTHER, name: 'TEST-ONLY second product', version: 2 };
const detail = {
  ...firstProduct,
  name: 'TEST-ONLY current name',
  description: 'TEST-ONLY private description',
  category: 'TEST-ONLY current category',
};
const otherDetail = {
  ...secondProduct,
  description: 'TEST-ONLY other description',
  category: 'TEST-ONLY other category',
};
const actor = { workspaceId: A, memberId: MEMBER, userId: USER };
const variant = {
  id: VARIANT,
  productId: PRODUCT,
  productName: firstProduct.name,
  sku: 'TEST-ONLY SKU',
  label: 'TEST-ONLY variant',
  currency: 'INR',
  salePriceMinor: 100,
  taxBasisPoints: 0,
  onHand: 3,
  reserved: 1,
  available: 2,
  version: 1,
};
const workspaces: WorkspaceListItem[] = [A, B].map((id) => ({
  id,
  name: 'Synthetic business',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.ADMIN,
  permissions,
}));
let mockFocused = true;
const mockFocusListeners = new Map<string, Set<() => void>>();
const mockNavigation = {
  isFocused: () => mockFocused,
  addListener(type: string, fn: () => void) {
    const listeners = mockFocusListeners.get(type) ?? new Set();
    mockFocusListeners.set(type, listeners);
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
jest.mock('expo-router', () => ({ useNavigation: () => mockNavigation }));
const mockButtons = new Map<string, () => unknown>();
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    Button: (props: { label: string; onPress?: () => unknown }) => {
      if (props.onPress) mockButtons.set(props.label, props.onPress);
      return createElement(actual.Button, props);
    },
  };
});
let mockSession = {
  data: {
    user: { id: USER, emailVerified: true, role: 'user' },
    session: { id: SESSION, userId: USER },
  },
  isPending: false,
  isRefetching: false,
  error: null,
};
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: { atoms: { session: { get: () => mockSession, listen: () => () => undefined } } },
  },
}));

const focus = (value: boolean) => {
  mockFocused = value;
  for (const listener of mockFocusListeners.get(value ? 'focus' : 'blur') ?? []) listener();
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function browserProof() {
  const descriptors = new Map(
    ['document', 'navigator', 'window'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ])
  );
  const platform = jest.replaceProperty(Platform, 'OS', 'web');
  const target = { addEventListener: jest.fn(), removeEventListener: jest.fn() };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { ...target, visibilityState: 'visible', hasFocus: () => true },
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: target });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  return () => {
    platform.restore();
    for (const [key, descriptor] of descriptors)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
  };
}
const originalAppState = AppState.currentState;
beforeEach(() => {
  jest.clearAllMocks();
  mockButtons.clear();
  mockFocused = true;
  mockFocusListeners.clear();
  mockSession = {
    data: {
      user: { id: USER, emailVerified: true, role: 'user' },
      session: { id: SESSION, userId: USER },
    },
    isPending: false,
    isRefetching: false,
    error: null,
  };
  AppState.currentState = 'active';
  onlineManager.setOnline(true);
});
afterEach(() => {
  AppState.currentState = originalAppState;
  onlineManager.setOnline(true);
});

async function setup({
  nativePort = true,
  strict = false,
  holdCookie = false,
  heldRead,
  stage = false,
  missingWriter = false,
  readOnly = false,
}: {
  nativePort?: boolean;
  strict?: boolean;
  holdCookie?: boolean;
  heldRead?: ReturnType<typeof deferred<Response>>;
  stage?: boolean;
  missingWriter?: boolean;
  readOnly?: boolean;
} = {}) {
  const granted = readOnly ? (['products.read'] as WorkspaceListItem['permissions']) : permissions;
  const fingerprint = [...granted].sort().join(',');
  const spaces = workspaces.map((w) => ({ ...w, permissions: granted }));
  const root = createRootSessionProofFixture(() => mockSession);
  const cookie = deferred<string>();
  const getCookie = jest.fn(async () => 'TEST=fresh');
  if (holdCookie) getCookie.mockImplementationOnce(() => cookie.promise);
  let selected: ((workspaceId: string) => void) | undefined;
  const listeners = new Set<(reading: ConnectivityReading) => void>();
  const connectivity = {
    fetch: async () => ({ isConnected: true, isServiceReachable: true }),
    subscribe: (fn: (r: ConnectivityReading) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  let first = heldRead;
  let heldMetadata: ReturnType<typeof deferred<Response>> | undefined;
  let currentDetail: ProductMetadataReadiness['product'] = detail;
  let wrongMember = false;
  const cookieStarted = deferred<void>();
  const transport = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe(BASE);
      expect(init?.method).toBe('GET');
      expect(init?.cache).toBe('no-store');
      if (url.pathname.endsWith('/write-capabilities')) {
        const proof: WorkspaceWriteCapabilities = {
          workspaceId: A,
          memberId: MEMBER,
          currency: 'INR',
          permissions: granted,
          canCreateOrder: false,
          canCreateProduct: !readOnly,
          canAdjustStock: !readOnly,
        };
        return Response.json(proof);
      }
      if (url.pathname.endsWith('/metadata/edit-readiness')) {
        const held = heldMetadata;
        heldMetadata = undefined;
        if (held) return held.promise;
        return Response.json(
          {
            actor: { ...actor, memberId: wrongMember ? VARIANT : MEMBER },
            product: url.pathname.includes(OTHER) ? otherDetail : currentDetail,
            canEditMetadata: !readOnly,
          },
          { headers: { 'Cache-Control': 'private, no-store' } }
        );
      }
      const match = /^\/api\/workspaces\/([^/]+)\/products(\/variants)?\/?$/.exec(url.pathname);
      if (!match || ![A, B].includes(match[1]!))
        throw new Error('Unexpected synthetic catalog endpoint');
      if (match[2]) {
        const p = url.searchParams.get('productId') === OTHER ? secondProduct : firstProduct;
        return Response.json({
          items: [{ ...variant, productId: p.id, productName: p.name }],
          cursor: null,
        });
      }
      const pending = first;
      first = undefined;
      if (pending) return pending.promise;
      return Response.json({
        items: match[1] === A ? [firstProduct, secondProduct] : [],
        cursor: null,
      });
    }
  );
  const client = createApiClient(BASE, {
    fetch: transport,
    auth: { usesBrowserCookies: Platform.OS === 'web', getCookie },
  });
  const storage = { read: async () => A, write: async () => undefined };
  function SelectionProbe() {
    const { selectWorkspace } = useWorkspaceContext();
    selected = selectWorkspace;
    return null;
  }
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
        <root.Wrapper>
          <ApiClientProvider client={client}>
            <QueryProvider
              userId={USER}
              connectivity={nativePort ? connectivity : undefined}
              connectivityFallback={null}
            >
              <WorkspaceSelectionHostProvider sessionId={SESSION} client={client}>
                <WorkspaceProvider userId={USER} workspaces={spaces} storage={storage}>
                  <SelectionProbe />
                  {children}
                </WorkspaceProvider>
              </WorkspaceSelectionHostProvider>
            </QueryProvider>
          </ApiClientProvider>
        </root.Wrapper>
      </ThemeModeProvider>
    );
  }
  const stagedWriter = jest.fn(
    async (
      _client: typeof client,
      _scope: typeof actor & { productId: string },
      input: {
        expectedVersion: number;
        name: string;
        description: string | null;
        category: string | null;
      }
    ) => {
      currentDetail = {
        id: PRODUCT,
        name: input.name,
        description: input.description,
        category: input.category,
        version: input.expectedVersion + 1,
      };
      return { actor, product: currentDetail };
    }
  );
  const injected = { writer: stagedWriter, isCurrent: () => true };
  function StageHost() {
    const { opening } = useInboxActionOpening(client, {
      userId: USER,
      sessionId: SESSION,
      workspaceId: A,
      permissionFingerprint: fingerprint,
    });
    const visit = usePrivateReadVisit();
    const [owner] = useState(() => new ProductMetadataVisitOwner());
    const selection = {
      scope: { ...actor, productId: PRODUCT },
      sessionId: SESSION,
      permissionFingerprint: fingerprint,
      productVersion: 1,
      signal: opening.signal,
      isCurrent: opening.isCurrent,
    };
    if (missingWriter)
      return (
        <StagedProductMetadataEntry
          enabled
          requireInjectedWriter
          selection={selection}
          owner={owner}
          onClose={() => {}}
          onRefusal={visit.refuse}
        />
      );
    return (
      <SelectedProductMetadataDetails
        product={firstProduct}
        actor={{
          workspaceId: A,
          userId: USER,
          sessionId: SESSION,
          permissionFingerprint: fingerprint,
        }}
        opening={opening}
        isSelectedCurrent={opening.isCurrent}
        visit={visit}
        owner={owner}
        stagedEdit={injected}
      />
    );
  }
  const view = await render(
    stage || missingWriter ? (
      <StageHost />
    ) : strict ? (
      <StrictMode>
        <ProductsRoute />
      </StrictMode>
    ) : (
      <ProductsRoute />
    ),
    { wrapper: Wrapper }
  );
  return {
    view,
    transport,
    getCookie,
    cookie,
    select: (id: string) => selected?.(id),
    network: (connected: boolean | null) =>
      listeners.forEach((fn) => fn({ isConnected: connected, isServiceReachable: connected })),
    root,
    metadataCalls: () =>
      transport.mock.calls.filter(([url]) => String(url).includes('/metadata/edit-readiness')),
    capabilityCalls: () =>
      transport.mock.calls.filter(([url]) => String(url).includes('/write-capabilities')),
    holdMetadata: () => {
      heldMetadata = deferred<Response>();
      return heldMetadata;
    },
    holdMetadataCookie: () => {
      getCookie.mockImplementationOnce(async () => 'TEST=fresh');
      getCookie.mockImplementationOnce(() => {
        cookieStarted.resolve(undefined);
        return cookie.promise;
      });
    },
    cookieStarted,
    stagedWriter,
    wrongMember: () => {
      wrongMember = true;
    },
    updateMetadata: () => {
      currentDetail = { ...detail, version: 2 };
    },
    replaceDetails: () => {
      currentDetail = { ...detail, description: 'TEST-ONLY successor description', version: 2 };
    },
  };
}

const press = (label: string) => fireEvent.press(screen.getByRole('button', { name: label }));
async function selectProduct(product = firstProduct) {
  await screen.findByLabelText('View variants for ' + product.name);
  await press('View variants for ' + product.name);
  await screen.findByRole('button', { name: 'View product details' });
}
const openDetails = () => press('View product details');
async function flush(callback: () => void) {
  await act(async () => {
    callback();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it.each(['native', 'browser'] as const)(
  'actual selected product details uses exact member/actor readiness with no production edit on %s',
  async (platform) => {
    const restore = platform === 'browser' ? browserProof() : () => undefined;
    try {
      const f = await setup();
      await selectProduct();
      expect(f.metadataCalls()).toHaveLength(0);
      expect(f.capabilityCalls()).toHaveLength(0);
      await openDetails();
      await screen.findByText(detail.description);
      expect(screen.getByText(detail.name)).toBeOnTheScreen();
      expect(screen.getByText(detail.category)).toBeOnTheScreen();
      expect(f.capabilityCalls()).toHaveLength(1);
      const calls = f.metadataCalls();
      expect(calls).toHaveLength(1);
      const url = new URL(String(calls[0]![0]));
      expect(url.pathname).toBe(
        '/api/workspaces/' + A + '/products/' + PRODUCT + '/metadata/edit-readiness'
      );
      expect(Object.fromEntries(url.searchParams)).toEqual({
        expectedMemberId: MEMBER,
        expectedUserId: USER,
      });
      expect(calls[0]?.[1]?.method).toBe('GET');
      expect(calls[0]?.[1]?.cache).toBe('no-store');
      expect(screen.queryByRole('button', { name: 'Edit product details' })).toBeNull();
      await press('Close product details');
      expect(screen.queryByText(detail.description)).toBeNull();
      await f.view.unmount();
    } finally {
      restore();
    }
  }
);

it('reader without products.write still sees bounded current details, no edit', async () => {
  const f = await setup({ readOnly: true });
  await selectProduct();
  await openDetails();
  await screen.findByText(detail.description);
  expect(screen.queryByRole('button', { name: 'Edit product details' })).toBeNull();
  expect(f.metadataCalls()).toHaveLength(1);
  await f.view.unmount();
});

it('wrong member attestation is neutral unavailable without fallback or metadata leak', async () => {
  const f = await setup();
  f.wrongMember();
  await selectProduct();
  await openDetails();
  await screen.findByText('Could not verify current product details.');
  expect(screen.queryByText(detail.description)).toBeNull();
  expect(f.metadataCalls()).toHaveLength(1);
  expect(f.transport.mock.calls.some(([url]) => String(url).endsWith('/metadata'))).toBe(false);
  await f.view.unmount();
});

it('current read may show changed metadata but cannot admit stale selected-version editor', async () => {
  const f = await setup({ stage: true });
  f.updateMetadata();
  await screen.findByRole('button', { name: 'View product details' });
  await openDetails();
  await screen.findByText(detail.description);
  expect(screen.getByText(/Details changed since the catalog was loaded/)).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Edit product details' })).toBeNull();
  expect(f.stagedWriter).not.toHaveBeenCalled();
  await f.view.unmount();
});

it('explicit staged injected writer reuses editor and never dispatches implicit PATCH', async () => {
  const f = await setup({ stage: true });
  await screen.findByRole('button', { name: 'View product details' });
  await openDetails();
  await screen.findByRole('button', { name: 'Edit product details' });
  await press('Edit product details');
  await screen.findByLabelText('Product name');
  await fireEvent.changeText(screen.getByLabelText('Product name'), 'TEST-ONLY staged name');
  await press('Review changes');
  await press('Save details');
  await screen.findByText('Product details saved.');
  expect(f.stagedWriter).toHaveBeenCalledTimes(1);
  expect(f.stagedWriter.mock.calls[0]?.[1]).toEqual({ ...actor, productId: PRODUCT });
  const oldClose = mockButtons.get('Close')!;
  const held = f.holdMetadata();
  const reads = f.metadataCalls().length;
  await press('Close');
  await waitFor(() => expect(f.metadataCalls()).toHaveLength(reads + 1));
  expect(screen.queryByText(detail.name)).toBeNull();
  expect(screen.queryByText('TEST-ONLY staged name')).toBeNull();
  await flush(() =>
    held.resolve(
      Response.json({
        actor,
        product: { ...detail, name: 'TEST-ONLY staged name', version: 2 },
        canEditMetadata: true,
      })
    )
  );
  expect(await screen.findByText('TEST-ONLY staged name')).toBeOnTheScreen();
  expect(screen.queryByText(detail.name)).toBeNull();
  expect(screen.getByText(/Details changed since the catalog was loaded/)).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Edit product details' })).toBeNull();
  await flush(() => oldClose());
  expect(screen.getByText('TEST-ONLY staged name')).toBeOnTheScreen();
  expect(f.metadataCalls()).toHaveLength(reads + 1);
  expect(f.transport.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  await f.view.unmount();
});

it('explicit staged mode without an injected writer admits no read or PATCH', async () => {
  const f = await setup({ missingWriter: true });
  expect(f.transport.mock.calls).toEqual([]);
  expect(screen.queryByLabelText('Product name')).toBeNull();
  await f.view.unmount();
});

it('late old selected-product success after Back cannot expose old details or change new product', async () => {
  const f = await setup();
  const held = f.holdMetadata();
  await selectProduct();
  await openDetails();
  await waitFor(() => expect(f.metadataCalls()).toHaveLength(1));
  await press('Back to products');
  await selectProduct(secondProduct);
  await openDetails();
  await screen.findByText(otherDetail.description);
  await flush(() => held.resolve(Response.json({ actor, product: detail, canEditMetadata: true })));
  expect(screen.queryByText(detail.description)).toBeNull();
  expect(screen.getByText(otherDetail.description)).toBeOnTheScreen();
  await f.view.unmount();
});

it.each([false, true])(
  'late refusal from retired detail affects original visit only, replacement=%s',
  async (replacement) => {
    const f = await setup();
    const held = f.holdMetadata();
    await selectProduct();
    await openDetails();
    await waitFor(() => expect(f.metadataCalls()).toHaveLength(1));
    if (replacement) {
      await flush(() => f.select(B));
      await screen.findByText('No products yet');
    } else {
      await press('Back to products');
      await selectProduct(secondProduct);
    }
    await flush(() => held.resolve(new Response(null, { status: 403 })));
    if (replacement)
      expect(
        screen.queryByText('You do not have access to products in this workspace.')
      ).toBeNull();
    else await screen.findByText('You do not have access to products in this workspace.');
    await f.view.unmount();
  }
);

it('held native metadata cookie cannot dispatch after focus ABA', async () => {
  const f = await setup();
  await selectProduct();
  f.holdMetadataCookie();
  await openDetails();
  await f.cookieStarted.promise;
  await flush(() => {
    focus(false);
    focus(true);
    f.cookie.resolve('synthetic=late');
  });
  expect(f.metadataCalls()).toHaveLength(0);
  expect(screen.queryByText(detail.description)).toBeNull();
  await f.view.unmount();
});

it('same selected product Close/reopen retires the old exact read attempt', async () => {
  const f = await setup();
  const held = f.holdMetadata();
  await selectProduct();
  await openDetails();
  await waitFor(() => expect(f.metadataCalls()).toHaveLength(1));
  await press('Close product details');
  f.replaceDetails();
  await openDetails();
  await screen.findByText('TEST-ONLY successor description');
  await flush(() => held.resolve(Response.json({ actor, product: detail, canEditMetadata: true })));
  expect(screen.queryByText(detail.description)).toBeNull();
  expect(screen.getByText('TEST-ONLY successor description')).toBeOnTheScreen();
  await f.view.unmount();
});
it('unknown native connectivity never exposes selected details admission', async () => {
  const f = await setup({ nativePort: false });
  await act(async () => {});
  expect(f.transport).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'View product details' })).toBeNull();
  await f.view.unmount();
});
it('injected writer mismatched acknowledgement remains uncertain, never claims success', async () => {
  const f = await setup({ stage: true });
  f.stagedWriter.mockResolvedValueOnce({
    actor: { ...actor, memberId: VARIANT },
    product: { ...detail, name: 'TEST-ONLY staged name', version: 2 },
  });
  await screen.findByRole('button', { name: 'View product details' });
  await openDetails();
  await screen.findByRole('button', { name: 'Edit product details' });
  await press('Edit product details');
  await screen.findByLabelText('Product name');
  await fireEvent.changeText(screen.getByLabelText('Product name'), 'TEST-ONLY staged name');
  await press('Review changes');
  await press('Save details');
  await screen.findByText(/outcome could not be verified/i);
  expect(screen.queryByText('Product details saved.')).toBeNull();
  expect(f.stagedWriter).toHaveBeenCalledTimes(1);
  expect(f.transport.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  await f.view.unmount();
});
