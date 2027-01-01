import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { permissionsForRole, WorkspaceRole, type WorkspaceListItem } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { StrictMode, type PropsWithChildren } from 'react';
import { AppState, Dimensions, Platform } from 'react-native';

import ProductsRoute from '@/app/(workspace)/products';
import { CatalogProductRow } from '@/catalog/catalogRows';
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
const BASE = 'https://synthetic-catalog.invalid';
const permissions = permissionsForRole(WorkspaceRole.ADMIN);
const firstProduct = {
  id: PRODUCT,
  name: 'TEST-ONLY private product',
  description: null,
  category: 'Synthetic',
  version: 1,
};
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
jest.mock('@/catalog/catalogRows', () => {
  const actual = jest.requireActual('@/catalog/catalogRows');
  return { ...actual, CatalogProductRow: jest.fn(actual.CatalogProductRow) };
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
jest.mock('@/lib/authClient', () => ({ authClient: { useSession: () => mockSession } }));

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
}: {
  nativePort?: boolean;
  strict?: boolean;
  holdCookie?: boolean;
  heldRead?: ReturnType<typeof deferred<Response>>;
} = {}) {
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
  const transport = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe(BASE);
      expect(init?.method).toBe('GET');
      expect(init?.cache).toBe('no-store');
      const match = /^\/api\/workspaces\/([^/]+)\/products(\/variants)?\/?$/.exec(url.pathname);
      if (!match || ![A, B].includes(match[1]!))
        throw new Error('Unexpected synthetic catalog endpoint');
      if (match[2]) {
        expect(url.searchParams.get('productId')).toBe(PRODUCT);
        return Response.json({ items: [variant], cursor: null });
      }
      const pending = first;
      first = undefined;
      if (pending) return pending.promise;
      return Response.json({ items: match[1] === A ? [firstProduct] : [], cursor: null });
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
                <WorkspaceProvider userId={USER} workspaces={workspaces} storage={storage}>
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
  const view = await render(
    strict ? (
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
    variantCalls: () => transport.mock.calls.filter(([url]) => String(url).includes('/variants')),
  };
}

it('does not admit a private native GET without actual connectivity proof', async () => {
  const { view, transport } = await setup({ nativePort: false });
  await act(async () => {});
  expect(transport).not.toHaveBeenCalled();
  expect(screen.queryByText(firstProduct.name)).toBeNull();
  await view.unmount();
});

it.each(['native', 'browser'])(
  'mounts the actual read-only Product list/detail on %s and keeps the approved compact row',
  async (platform) => {
    const restore = platform === 'browser' ? browserProof() : () => undefined;
    const window = Dimensions.get('window');
    Dimensions.set({ window: { width: 393, height: 800, scale: 1, fontScale: 1 } });
    try {
      const { view, variantCalls } = await setup({ strict: true });
      await fireEvent.press(await screen.findByLabelText('View variants for ' + firstProduct.name));
      await screen.findByText(variant.label);
      expect(screen.queryByText('SKU: ' + variant.sku)).toBeNull();
      expect(variantCalls()).toHaveLength(1);
      await view.unmount();
    } finally {
      Dimensions.set({ window });
      restore();
    }
  }
);

it('held native credentials cannot dispatch a retired route opening after focus ABA', async () => {
  const { view, transport, getCookie, cookie } = await setup({ holdCookie: true });
  await waitFor(() => expect(getCookie).toHaveBeenCalledTimes(1));
  await act(async () => {
    focus(false);
    focus(true);
    cookie.resolve('TEST=retired');
  });
  await screen.findByLabelText('View variants for ' + firstProduct.name);
  expect(getCookie.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(
    transport.mock.calls.every(
      ([, init]) => new Headers(init?.headers).get('Cookie') === 'TEST=fresh'
    )
  ).toBe(true);
  await view.unmount();
});

it('retires a retained product row synchronously when a different filter is applied', async () => {
  const { view, variantCalls } = await setup();
  await screen.findByLabelText('View variants for ' + firstProduct.name);
  const previous = jest.mocked(CatalogProductRow).mock.calls.at(-1)![0].onOpen;
  await fireEvent.changeText(screen.getByLabelText('Search products or SKU'), 'different');
  await act(async () => {
    mockButtons.get('Search')!();
    previous();
  });
  expect(variantCalls()).toHaveLength(0);
  expect(screen.queryByRole('button', { name: 'Back to products' })).toBeNull();
  await view.unmount();
});

it('same-auth late 403 survives native offline ABA, clears successor rows, and does not refetch', async () => {
  const held = deferred<Response>();
  const { view, transport, network } = await setup({ heldRead: held });
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
  await act(async () => {
    network(false);
    network(true);
  });
  await screen.findByLabelText('View variants for ' + firstProduct.name);
  await act(async () =>
    held.resolve(
      Response.json({ error: { code: 'forbidden', message: 'TEST-ONLY' } }, { status: 403 })
    )
  );
  await screen.findByText('You do not have access to products in this workspace.');
  expect(screen.queryByText(firstProduct.name)).toBeNull();
  const before = transport.mock.calls.length;
  await act(async () => {
    network(false);
    network(true);
  });
  expect(transport).toHaveBeenCalledTimes(before);
  await view.unmount();
});
