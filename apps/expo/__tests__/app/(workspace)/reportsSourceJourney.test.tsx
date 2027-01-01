import { ApiClientProvider, createApiClient, type ApiAuthOptions } from '@repo/api-client';
import {
  permissionsForRole,
  WorkspaceRole,
  workspaceWriteCapabilitiesSchema,
  type WorkspaceListItem,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PropsWithChildren,
  type ReactElement,
} from 'react';
import { AccessibilityInfo, Dimensions, Platform } from 'react-native';

import ReportsRoute from '@/app/(workspace)/reports';
import { createRootSessionAuthority, type RootSessionProof } from '@/auth/rootSessionAuthority';
import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
import { REPORTS_COPY as COPY, ReportsUnavailable } from '@/reports/reportsScreen';
import { visibleReportSources } from '@/reports/sources';
import { createConnectivityMonitor } from '@/providers/connectivity';
import type { ConnectivityMonitor, ConnectivityReading } from '@/providers/types';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { WorkspaceShell } from '@/shell/workspaceShell';

import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { createTestQueryClient } from '../../utils/shellTestProviders';

const mockButtons: Record<string, (() => unknown)[]> = {};
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    Pressable: (props: { testID?: string; onPress: () => unknown }) => {
      if (props.testID?.startsWith('report-filter-'))
        (mockButtons[props.testID] ??= []).push(props.onPress);
      return createElement(actual.Pressable, props);
    },
    Button: (props: { testID?: string; label: string; onPress: () => unknown }) => {
      (mockButtons[props.testID ?? props.label] ??= []).push(props.onPress);
      return createElement(actual.Button, props);
    },
  };
});

const mockNavigate = jest.fn();
const mockReplace = jest.fn();
let mockPathname = '/reports';
const mockReportsRoute = { current: ReportsRoute };
const mockFocusListeners = new Set<() => void>();
let mockFocused = true;
jest.mock('expo-router', () => {
  const { cloneElement } = jest.requireActual<typeof import('react')>('react');
  function Stack({ children }: PropsWithChildren) {
    const Route = mockReportsRoute.current;
    return (
      <>
        {mockPathname === '/reports' ? <Route /> : null}
        {children}
      </>
    );
  }
  Stack.Screen = function Screen() {
    return null;
  };
  return {
    Stack,
    Link: ({ href, children }: { href: string; children: ReactElement<Record<string, unknown>> }) =>
      cloneElement(children, { href, role: 'link' }),
    usePathname: () => mockPathname,
    useRouter: () => ({ push: mockNavigate, replace: mockReplace }),
    useFocusEffect: (effect: () => void | (() => void)) => {
      jest.requireActual('react').useLayoutEffect(() => {
        let stop: void | (() => void);
        let wasFocused = false;
        const sync = () => {
          if (mockFocused === wasFocused) return;
          wasFocused = mockFocused;
          if (wasFocused) stop = effect();
          else {
            stop?.();
            stop = undefined;
          }
        };
        mockFocusListeners.add(sync);
        sync();
        return () => {
          mockFocusListeners.delete(sync);
          stop?.();
        };
      }, [effect]);
    },
  };
});

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = uuid(1);
const B = uuid(2);
function workspace(id = A): WorkspaceListItem {
  return {
    id,
    name: id === A ? 'Synthetic Business A' : 'Synthetic Business B',
    role: WorkspaceRole.AGENT,
    timezone: 'Asia/Kolkata',
    permissions: permissionsForRole(WorkspaceRole.AGENT),
  };
}
const session = () => ({
  data: {
    user: {
      id: 'synthetic-user',
      name: 'Synthetic user',
      email: 'seller@example.test',
      emailVerified: true,
    },
    session: { id: 'synthetic-session', userId: 'synthetic-user' },
  },
  isPending: false,
  isRefetching: false,
  error: null as unknown,
});
let mockSession = session();
const mockSessionListeners = new Set<() => void>();
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: {
      atoms: {
        session: {
          get: () => mockSession,
          listen: (listener: () => void) => {
            mockSessionListeners.add(listener);
            return () => mockSessionListeners.delete(listener);
          },
        },
      },
    },
  },
}));

let mockWorkspace: WorkspaceListItem | undefined = workspace();
let mockSelection = createWorkspaceSelectionProof();
let mockSelectionReady = true;
let mockHasSelectionProof = true;
let mockDelayedRoot = false;
let mockNativeMonitor: ConnectivityMonitor | undefined;
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockNativeMonitor?.proof ?? null,
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    workspaces: mockWorkspace ? [mockWorkspace] : [],
    selectWorkspace: jest.fn(),
    selectedWorkspace: mockWorkspace,
    isSelectionReady: mockSelectionReady,
    selectionProof: mockHasSelectionProof ? mockSelection.proof : undefined,
  }),
}));

let root = createRootSessionProofFixture(() => mockSession);
let query = createTestQueryClient();
let requests: { workspaceId: string; method: string; cache: RequestCache | undefined }[] = [];
let nextResponse: (() => Promise<Response> | Response) | undefined;

function capability(value = mockWorkspace!) {
  return Response.json(
    workspaceWriteCapabilitiesSchema.parse({
      workspaceId: value.id,
      memberId: uuid(value.id === A ? 41 : 42),
      currency: 'INR',
      permissions: value.permissions,
      canCreateOrder: false,
      canCreateProduct: false,
      canAdjustStock: false,
    })
  );
}
function refusal(status: number) {
  return Response.json(
    { error: { code: 'synthetic_refusal', message: 'Synthetic refusal' } },
    { status }
  );
}
let cookies: (string | null)[] = [];
function makeClient(auth?: ApiAuthOptions) {
  return createApiClient('http://synthetic.test', {
    ...(auth ? { auth } : {}),
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      const match = /^\/api\/workspaces\/([^/]+)\/write-capabilities$/.exec(path);
      if (!match || (init?.method ?? 'GET') !== 'GET') {
        throw new Error('Unexpected synthetic transport; Reports must not read/export records');
      }
      requests.push({ workspaceId: match[1]!, method: init?.method ?? 'GET', cache: init?.cache });
      cookies.push(new Headers(init?.headers).get('Cookie'));
      const scripted = nextResponse;
      nextResponse = undefined;
      return scripted ? scripted() : capability();
    },
  });
}
let client = makeClient();

function nativeConnection(
  os: 'ios' | 'android',
  initial: ConnectivityReading = { isConnected: true, isServiceReachable: true }
) {
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
  client = makeClient({ usesBrowserCookies: false, getCookie: () => 'synthetic=native' });
  const listeners = new Set<(reading: ConnectivityReading) => void>();
  const monitor = createConnectivityMonitor({
    fetch: async () => initial,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  mockNativeMonitor = monitor;
  monitor.start('active');
  return {
    publish(reading: ConnectivityReading) {
      for (const listener of listeners) listener(reading);
    },
  };
}
const online = { isConnected: true, isServiceReachable: true };
const offline = { isConnected: false, isServiceReachable: false };
function commit(value = mockWorkspace!) {
  mockSelection.commit(value.id, value.permissions.slice().sort().join(','), {
    userId: mockSession.data.user.id,
    sessionId: mockSession.data.session.id,
    client,
  });
}
function notifySession() {
  for (const listener of mockSessionListeners) listener();
  root.notify();
}
function focus(value: boolean) {
  mockFocused = value;
  for (const listener of mockFocusListeners) listener();
}
// Keep the parent's real registration order (child renders before parent layout commit).
function CommitDelayedRoot({ children }: PropsWithChildren) {
  const [store] = useState(() =>
    createRootSessionAuthority({
      get: () => mockSession,
      listen(listener) {
        mockSessionListeners.add(listener);
        return () => mockSessionListeners.delete(listener);
      },
    })
  );
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot
  );
  const active = snapshot.access ? snapshot : undefined;
  const committed = useRef<RootSessionProof | undefined>(undefined);
  useLayoutEffect(() => {
    committed.current = active;
    return () => {
      committed.current = undefined;
    };
  }, [active]);
  const isCurrent = useCallback(
    (opening: RootSessionProof | undefined) =>
      opening !== undefined && committed.current === opening && store.getSnapshot() === opening,
    [store]
  );
  return (
    <RootSessionDispatchProvider proof={active} isCurrent={isCurrent}>
      {children}
    </RootSessionDispatchProvider>
  );
}
const themeStorage = { read: () => 'light' as const, write: jest.fn() };
function Wrapper({ children }: PropsWithChildren) {
  const Root = mockDelayedRoot ? CommitDelayedRoot : root.Wrapper;
  return (
    <ThemeModeProvider storage={themeStorage}>
      <QueryClientProvider client={query}>
        <ApiClientProvider client={client}>
          <Root>{children}</Root>
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
}
function mount() {
  return render(<ReportsRoute />, { wrapper: Wrapper });
}
function setWidth(width: number) {
  Dimensions.set({
    window: { width, height: 820, scale: 1, fontScale: 1 },
    screen: { width, height: 820, scale: 1, fontScale: 1 },
  });
}
function row(key: string) {
  return screen.queryByTestId(`report-source-open-${key}`);
}
function retained(key: string) {
  return mockButtons[`report-source-open-${key}`]!.at(-1)!;
}
const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS');
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
let browserOnline = true;
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'error');
  Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      get onLine() {
        return browserOnline;
      },
    },
  });
  browserOnline = true;
  onlineManager.setOnline(true);
  mockSession = session();
  root = createRootSessionProofFixture(() => mockSession);
  mockWorkspace = workspace();
  mockSelection = createWorkspaceSelectionProof();
  mockSelectionReady = true;
  mockHasSelectionProof = true;
  mockDelayedRoot = false;
  mockFocused = true;
  mockPathname = '/reports';
  requests = [];
  cookies = [];
  client = makeClient();
  mockNativeMonitor = undefined;
  nextResponse = undefined;
  query = createTestQueryClient();
  setWidth(390);
  for (const key of Object.keys(mockButtons)) delete mockButtons[key];
});
afterEach(() => {
  expect(
    jest
      .mocked(console.error)
      .mock.calls.some(([message]) => String(message).includes('Cannot update a component'))
  ).toBe(false);
  jest.restoreAllMocks();
  mockNativeMonitor?.stop();
  mockNativeMonitor = undefined;
  query.clear();
  expect(
    requests.every((request) => request.method === 'GET' && request.cache === 'no-store')
  ).toBe(true);
  onlineManager.setOnline(true);
  if (originalPlatform) Object.defineProperty(Platform, 'OS', originalPlatform);
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  else Reflect.deleteProperty(globalThis, 'navigator');
});

describe('actual Reports notice accessibility', () => {
  it('uses one polite live region that changes from progress to alert on actual refusal', async () => {
    let finish!: (response: Response) => void;
    nextResponse = () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      });
    commit();
    await mount();
    const pending = await screen.findByRole('progressbar', { name: new RegExp(COPY.checking) });
    expect(pending).toHaveProp('accessibilityLiveRegion', 'polite');
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(finish).toBeDefined());
    await act(async () => finish(refusal(403)));
    const failed = await screen.findByRole('alert', { name: new RegExp(COPY.refused) });
    expect(failed).toHaveProp('accessibilityLiveRegion', 'polite');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByText(COPY.checking)).toBeNull();
    expect(row('orders')).toBeNull();
    expect(requests).toHaveLength(1);
  });

  it('announces the retry action when a pending membership check returns 503', async () => {
    let finish!: (response: Response) => void;
    nextResponse = () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      });
    commit();
    await mount();
    const pending = await screen.findByRole('progressbar', { name: new RegExp(COPY.checking) });
    expect(pending).toHaveProp('accessibilityLiveRegion', 'polite');
    await waitFor(() => expect(finish).toBeDefined());
    await act(async () => finish(refusal(503)));
    const failed = await screen.findByRole('alert', { name: new RegExp(COPY.accessRetry) });
    expect(failed).toHaveProp('accessibilityLiveRegion', 'polite');
    expect(screen.getByRole('button', { name: COPY.accessRetry })).toBeOnTheScreen();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(row('orders')).toBeNull();
    expect(requests).toHaveLength(1);
  });

  it('queues a changed iOS notice once, without duplicate announcements for identical renders', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
      .mockImplementation(() => undefined);
    const checking = { title: COPY.checking, description: 'Checking access.' };
    const failed = { title: COPY.refused, description: 'No source records shown.' };
    const mounted = await render(<ReportsUnavailable notice={checking} />, { wrapper: Wrapper });
    expect(announce).toHaveBeenCalledTimes(1);
    await mounted.rerender(<ReportsUnavailable notice={{ ...checking }} />);
    expect(announce).toHaveBeenCalledTimes(1);
    await mounted.rerender(<ReportsUnavailable notice={failed} />);
    expect(announce).toHaveBeenCalledTimes(2);
    expect(announce).toHaveBeenLastCalledWith(`${failed.title}. ${failed.description}`, {
      queue: true,
    });
    await mounted.rerender(<ReportsUnavailable notice={{ ...failed }} />);
    expect(announce).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert', { name: new RegExp(COPY.refused) })).toBeOnTheScreen();
  });
});

describe('actual Reports source-library route', () => {
  it('retires an uncommitted filter-change opening before same-tick prior source press', async () => {
    commit();
    await mount();
    await screen.findByTestId('report-source-open-orders');
    const old = retained('orders');
    const filter = mockButtons['report-filter-inventory']!.at(-1)!;
    await act(async () => {
      filter();
      old();
    });
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(row('orders')).toBeNull();
    expect(row('inventory')).toBeOnTheScreen();
    await fireEvent.press(row('inventory')!);
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith('/inventory');
    expect(requests).toHaveLength(1);
  });

  it('keeps current source actions valid when the selected category is pressed again', async () => {
    commit();
    await mount();
    await screen.findByTestId('report-source-open-orders');
    const old = retained('orders');
    const sameFilter = mockButtons['report-filter-all']!.at(-1)!;
    await act(async () => {
      sameFilter();
      old();
    });
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith('/orders');
    expect(requests).toHaveLength(1);
  });

  it('requires current selection and member proof, then opens an exact existing destination without report/export transport', async () => {
    await mount();
    await screen.findByText(COPY.checking);
    expect(row('orders')).toBeNull();
    expect(requests).toEqual([]);
    await act(async () => commit());
    await screen.findByTestId('report-source-open-orders');
    expect(requests).toEqual([{ workspaceId: A, method: 'GET', cache: 'no-store' }]);
    expect(screen.getByText(COPY.unavailableTitle)).toBeOnTheScreen();
    expect(screen.getByText(COPY.exportTitle)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /export|download|generate report/i })).toBeNull();
    expect(row('products')).toBeOnTheScreen();
    expect(row('inventory')).toBeOnTheScreen();
    expect(row('customers')).toBeOnTheScreen();
    expect(screen.getByTestId('reports-layout-narrow')).toBeOnTheScreen();
    const press = retained('orders');
    await act(async () => {
      press();
      press();
    });
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith('/orders');
    expect(requests).toHaveLength(1);
  });

  it('supports wide layout, filters source categories instead of pretending to filter date-based reports, and retires old actions', async () => {
    setWidth(1280);
    commit();
    await mount();
    await screen.findByTestId('reports-layout-wide');
    const prior = retained('orders');
    await fireEvent.press(screen.getByTestId('report-filter-inventory'));
    expect(
      screen.getByRole('button', { name: 'Catalog & stock', selected: true })
    ).toBeOnTheScreen();
    expect(row('orders')).toBeNull();
    expect(row('customers')).toBeNull();
    expect(row('inventory')).toBeOnTheScreen();
    prior();
    expect(mockNavigate).not.toHaveBeenCalled();
    await fireEvent.press(row('inventory')!);
    expect(mockNavigate).toHaveBeenCalledWith('/inventory');
    expect(requests).toHaveLength(1);
  });

  it('restricts source links to the exact existing read permissions and exposes an honest empty filter state', async () => {
    mockWorkspace = { ...workspace(), permissions: ['products.read'] };
    commit();
    await mount();
    await screen.findByTestId('report-source-open-inventory');
    expect(row('orders')).toBeNull();
    expect(row('customers')).toBeNull();
    await fireEvent.press(screen.getByTestId('report-filter-orders'));
    expect(screen.getByText(COPY.noSources)).toBeOnTheScreen();
    expect(row('inventory')).toBeNull();
    await fireEvent.press(screen.getByTestId('report-filter-all'));
    expect(row('products')).toBeOnTheScreen();
    await fireEvent.press(row('products')!);
    expect(mockNavigate).toHaveBeenCalledWith('/products');
    expect(requests).toHaveLength(1);
  });

  it('offers only exact customer destination for a customer-read capability', async () => {
    mockWorkspace = { ...workspace(), permissions: ['inbox.read'] };
    commit();
    await mount();
    await screen.findByTestId('report-source-open-customers');
    expect(row('orders')).toBeNull();
    expect(row('products')).toBeNull();
    await fireEvent.press(row('customers')!);
    expect(mockNavigate).toHaveBeenCalledWith('/customers');
  });

  it('does not fall back to a rendered workspace if its selection proof is absent', async () => {
    mockHasSelectionProof = false;
    commit();
    await mount();
    await screen.findByText(COPY.checking);
    expect(row('orders')).toBeNull();
    expect(requests).toEqual([]);
    expect(visibleReportSources(['orders.read']).map(({ key }) => key)).toEqual(['orders']);
  });

  it('shows no sources and makes no read when business selection is empty', async () => {
    mockWorkspace = undefined;
    await mount();
    await screen.findByText(COPY.noBusiness);
    expect(requests).toEqual([]);
    expect(row('orders')).toBeNull();
  });

  it('waits for the actual parent registration commit, and never treats an unsettled or failed session as access', async () => {
    mockDelayedRoot = true;
    commit();
    const app = await mount();
    await screen.findByTestId('report-source-open-orders');
    const prior = retained('orders');
    await act(async () => {
      mockSession = { ...session(), isRefetching: true };
      notifySession();
      prior();
    });
    expect(row('orders')).toBeNull();
    expect(mockNavigate).not.toHaveBeenCalled();
    await act(async () => {
      mockSession = { ...session(), error: new Error('Synthetic session failure') };
      notifySession();
    });
    // The synthetic hook returns the current object; model the SDK hook's own reactive render.
    // The previous held callback check above still runs before a render.
    await app.rerender(<ReportsRoute />);
    await screen.findByText(COPY.sessionProblem);
    expect(row('orders')).toBeNull();
    await act(async () => {
      mockSession = session();
      notifySession();
    });
    await screen.findByTestId('report-source-open-orders');
    prior();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('never reads private business data on an unproven native connection', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
    commit();
    await mount();
    await screen.findByText(COPY.device);
    expect(requests).toEqual([]);
    expect(row('orders')).toBeNull();
  });

  it.each(['ios', 'android'] as const)(
    'uses actual native connection proof on %s and retires old source links across focus/network ABA',
    async (os) => {
      const connection = nativeConnection(os);
      commit();
      await mount();
      await screen.findByTestId('report-source-open-orders');
      expect(requests).toEqual([{ workspaceId: A, method: 'GET', cache: 'no-store' }]);
      expect(cookies).toEqual(['synthetic=native']);
      const first = retained('orders');
      await act(async () => {
        focus(false);
        focus(true);
        first();
      });
      expect(mockNavigate).not.toHaveBeenCalled();
      await screen.findByTestId('report-source-open-orders');
      expect(requests).toHaveLength(2);
      const second = retained('orders');
      await act(async () => {
        connection.publish(offline);
        second();
      });
      await screen.findByText(COPY.offline);
      expect(row('orders')).toBeNull();
      expect(mockNavigate).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(
          query
            .getQueryCache()
            .getAll()
            .every((entry) => entry.state.data === undefined)
        ).toBe(true);
      });
      await act(async () => {
        connection.publish(online);
        second();
      });
      await screen.findByTestId('report-source-open-orders');
      expect(requests).toHaveLength(3);
      expect(mockNavigate).not.toHaveBeenCalled();
      const third = retained('orders');
      await act(async () => {
        connection.publish(offline);
        connection.publish(online);
        third();
      });
      expect(mockNavigate).not.toHaveBeenCalled();
      await screen.findByTestId('report-source-open-orders');
      expect(requests).toHaveLength(4);
      expect(screen.getByText(COPY.unavailableTitle)).toBeOnTheScreen();
      expect(screen.getByText(COPY.exportTitle)).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: /export|download|generate report/i })).toBeNull();
      await fireEvent.press(row('orders')!);
      expect(mockNavigate).toHaveBeenCalledWith('/orders');
      expect(requests).toHaveLength(4);
    }
  );

  it('requires verified native service reachability before any membership read', async () => {
    const connection = nativeConnection('ios', { isConnected: true, isServiceReachable: null });
    commit();
    await mount();
    await screen.findByText(COPY.offline);
    expect(row('orders')).toBeNull();
    expect(requests).toEqual([]);
    await act(async () => connection.publish(online));
    await screen.findByTestId('report-source-open-orders');
    expect(requests).toEqual([{ workspaceId: A, method: 'GET', cache: 'no-store' }]);
  });

  it('retires a held native cookie before dispatch and admits only the fresh focused read', async () => {
    nativeConnection('android');
    let releaseOld!: (cookie: string) => void;
    let releaseNew!: (cookie: string) => void;
    const getCookie = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            releaseOld = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            releaseNew = resolve;
          })
      );
    client = makeClient({ usesBrowserCookies: false, getCookie });
    commit();
    await mount();
    await waitFor(() => expect(releaseOld).toBeDefined());
    expect(requests).toEqual([]);
    await act(async () => {
      focus(false);
      focus(true);
    });
    await waitFor(() => expect(releaseNew).toBeDefined());
    await act(async () => releaseOld('synthetic=retired'));
    expect(requests).toEqual([]);
    await act(async () => releaseNew('synthetic=current'));
    await screen.findByTestId('report-source-open-orders');
    expect(requests).toEqual([{ workspaceId: A, method: 'GET', cache: 'no-store' }]);
    expect(cookies).toEqual(['synthetic=current']);
  });

  it('does not decode a retired native capability response or expose stale source permissions', async () => {
    const connection = nativeConnection('android');
    let held!: (res: Response) => void;
    nextResponse = () =>
      new Promise<Response>((resolve) => {
        held = resolve;
      });
    commit();
    await mount();
    await waitFor(() => expect(held).toBeDefined());
    await act(async () => {
      connection.publish(offline);
      connection.publish(online);
    });
    const oldResponse = capability();
    const decode = jest.spyOn(oldResponse, 'json');
    await act(async () => held(oldResponse));
    expect(decode).not.toHaveBeenCalled();
    await screen.findByTestId('report-source-open-orders');
    expect(requests).toEqual([
      { workspaceId: A, method: 'GET', cache: 'no-store' },
      { workspaceId: A, method: 'GET', cache: 'no-store' },
    ]);
  });

  it('latches a real late native refusal across recovery and never offers a stale source', async () => {
    const connection = nativeConnection('ios');
    let held!: (res: Response) => void;
    nextResponse = () =>
      new Promise<Response>((resolve) => {
        held = resolve;
      });
    commit();
    await mount();
    await waitFor(() => expect(held).toBeDefined());
    await act(async () => {
      connection.publish(offline);
      connection.publish(online);
      held(refusal(403));
    });
    await screen.findByText(COPY.refused);
    const count = requests.length;
    await act(async () => {
      connection.publish(offline);
      connection.publish(online);
    });
    expect(requests).toHaveLength(count);
    expect(row('orders')).toBeNull();
    expect(screen.queryByRole('button', { name: COPY.accessRetry })).toBeNull();
  });

  it('fails closed offline before first read, then opens only after new proof', async () => {
    browserOnline = false;
    onlineManager.setOnline(false);
    commit();
    await mount();
    await screen.findByText(COPY.offline);
    expect(requests).toEqual([]);
    await act(async () => {
      browserOnline = true;
      onlineManager.setOnline(true);
    });
    await screen.findByTestId('report-source-open-orders');
    expect(requests).toHaveLength(1);
  });

  it('does not use a stale link through rapid focus, workspace, session and connection retire/recover cycles', async () => {
    commit();
    await mount();
    await screen.findByTestId('report-source-open-orders');
    for (const cycle of [
      () => {
        focus(false);
        focus(true);
      },
      () => {
        mockSelection.retire();
        commit();
      },
      () => {
        mockSession = { ...session(), isRefetching: true };
        notifySession();
        mockSession = session();
        notifySession();
      },
      () => {
        browserOnline = false;
        onlineManager.setOnline(false);
        browserOnline = true;
        onlineManager.setOnline(true);
      },
    ]) {
      const old = retained('orders');
      const count = requests.length;
      await act(async () => {
        cycle();
        old();
      });
      expect(mockNavigate).not.toHaveBeenCalled();
      await waitFor(() => expect(requests.length).toBeGreaterThan(count));
      await screen.findByTestId('report-source-open-orders');
      old();
      expect(mockNavigate).not.toHaveBeenCalled();
    }
    await fireEvent.press(row('orders')!);
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  it('resets category and permission scope on workspace change without using retained navigation', async () => {
    commit();
    const app = await mount();
    await screen.findByTestId('report-source-open-orders');
    const old = retained('orders');
    await fireEvent.press(screen.getByTestId('report-filter-orders'));
    await act(async () => {
      mockSelection.retire();
      mockWorkspace = { ...workspace(B), permissions: ['products.read'] };
      commit();
      old();
    });
    await app.rerender(<ReportsRoute />);
    await screen.findByTestId('report-source-open-inventory');
    expect(screen.getByRole('button', { name: 'All sources', selected: true })).toBeOnTheScreen();
    expect(row('orders')).toBeNull();
    expect(requests.at(-1)?.workspaceId).toBe(B);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('offers a guarded explicit retry only for transient service failure', async () => {
    nextResponse = () => refusal(503);
    commit();
    await mount();
    const retry = await screen.findByRole('button', { name: COPY.accessRetry });
    expect(row('orders')).toBeNull();
    await fireEvent.press(retry);
    await screen.findByTestId('report-source-open-orders');
    expect(requests).toHaveLength(2);
    expect(screen.queryByRole('button', { name: COPY.accessRetry })).toBeNull();
  });

  it('can retry a network failure without manufacturing a report result', async () => {
    nextResponse = () => {
      throw new TypeError('Synthetic network error');
    };
    commit();
    await mount();
    const retry = await screen.findByRole('button', { name: COPY.accessRetry });
    expect(row('orders')).toBeNull();
    await fireEvent.press(retry);
    await screen.findByTestId('report-source-open-orders');
    expect(requests).toHaveLength(2);
  });

  it.each([401, 403, 404])(
    'latches actual late %s refusal across offline recovery',
    async (status) => {
      let held: ((res: Response) => void) | undefined;
      nextResponse = () =>
        new Promise<Response>((resolve) => {
          held = resolve;
        });
      commit();
      await mount();
      await waitFor(() => expect(held).toBeDefined());
      await act(async () => {
        browserOnline = false;
        onlineManager.setOnline(false);
        browserOnline = true;
        onlineManager.setOnline(true);
        held!(refusal(status));
      });
      await screen.findByText(COPY.refused);
      const count = requests.length;
      expect(screen.queryByRole('button', { name: COPY.accessRetry })).toBeNull();
      await act(async () => {
        browserOnline = false;
        onlineManager.setOnline(false);
        browserOnline = true;
        onlineManager.setOnline(true);
      });
      expect(requests).toHaveLength(count);
      expect(row('orders')).toBeNull();
    }
  );

  it('never grants records after a malformed or wrong-workspace capability response', async () => {
    nextResponse = () => capability(workspace(B));
    commit();
    await mount();
    await screen.findByText(COPY.refused);
    expect(row('orders')).toBeNull();
    expect(screen.queryByRole('button', { name: COPY.accessRetry })).toBeNull();
    expect(requests).toHaveLength(1);
  });

  it('keeps a transient retry from a replaced connection from making another request', async () => {
    nextResponse = () => refusal(429);
    commit();
    await mount();
    await screen.findByRole('button', { name: COPY.accessRetry });
    const retry = mockButtons[COPY.accessRetry]!.at(-1)!;
    await act(async () => {
      browserOnline = false;
      onlineManager.setOnline(false);
      retry();
      expect(requests).toHaveLength(1);
      browserOnline = true;
      onlineManager.setOnline(true);
    });
    await screen.findByTestId('report-source-open-orders');
    expect(requests).toHaveLength(2);
    retry();
    expect(requests).toHaveLength(2);
  });

  it('rejects a valid response whose permission set differs from the current selection', async () => {
    nextResponse = () => capability({ ...workspace(), permissions: ['products.read'] });
    commit();
    await mount();
    await screen.findByText(COPY.refused);
    expect(row('orders')).toBeNull();
    expect(row('products')).toBeNull();
    expect(requests).toHaveLength(1);
  });
});

describe('actual WorkspaceShell and Reports route composition', () => {
  it('marks the wide reports deep link active, showing only verified authorized source links', async () => {
    setWidth(1280);
    mockWorkspace = { ...workspace(), permissions: ['products.read'] };
    commit();
    await render(<WorkspaceShell />, { wrapper: Wrapper });
    const link = await screen.findByRole('link', { name: 'Reports & Analytics' });
    expect(link).toHaveProp('href', '/reports');
    expect(link).toBeSelected();
    await screen.findByTestId('report-source-open-inventory');
    expect(row('orders')).toBeNull();
    expect(row('customers')).toBeNull();
    expect(screen.getByText(COPY.exportTitle)).toBeOnTheScreen();
    await fireEvent.press(row('inventory')!);
    expect(mockNavigate).toHaveBeenCalledWith('/inventory');
    expect(requests).toEqual([{ workspaceId: A, method: 'GET', cache: 'no-store' }]);
  });

  it('opens the actual Reports library from the native More menu with the canonical connection proof', async () => {
    nativeConnection('android');
    mockPathname = '/orders';
    commit();
    const mounted = await render(<WorkspaceShell />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: 'More' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Reports & Analytics' }));
    expect(mockReplace).toHaveBeenCalledWith('/reports');
    expect(requests).toEqual([]);
    mockPathname = '/reports';
    await mounted.rerender(<WorkspaceShell />);
    await screen.findByTestId('report-source-open-orders');
    expect(requests).toEqual([{ workspaceId: A, method: 'GET', cache: 'no-store' }]);
    expect(screen.getByText(COPY.exportTitle)).toBeOnTheScreen();
    await fireEvent.press(row('orders')!);
    expect(mockNavigate).toHaveBeenCalledWith('/orders');
    expect(requests).toHaveLength(1);
  });

  it('opens /reports from the native More menu, then fails closed without a proven connection', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    mockPathname = '/orders';
    commit();
    const mounted = await render(<WorkspaceShell />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: 'More' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Reports & Analytics' }));
    expect(mockReplace).toHaveBeenCalledWith('/reports');
    expect(requests).toEqual([]);
    mockPathname = '/reports';
    await mounted.rerender(<WorkspaceShell />);
    await screen.findByText(COPY.device);
    expect(row('orders')).toBeNull();
    expect(requests).toEqual([]);
  });
});
