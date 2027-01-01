import { ApiClientProvider, createApiClient } from '@repo/api-client';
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
} from 'react';
import { AppState, Platform } from 'react-native';

import SettingsRoute from '@/app/(workspace)/settings';
import {
  createRootProofCommitGate,
  createRootSessionAuthority,
  type RootSessionProof,
} from '@/auth/rootSessionAuthority';
import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
import { SETTINGS_LANDING_STRINGS as COPY } from '@/settings/settingsLanding/constants';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';

import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { createTestQueryClient } from '../../utils/shellTestProviders';

const mockHandlers: Record<string, (() => unknown)[]> = {};
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    ListRow: (props: { testID: string; onPress: () => unknown }) => {
      (mockHandlers[props.testID] ??= []).push(props.onPress);
      return createElement(actual.ListRow, props);
    },
  };
});

const mockNavigate = jest.fn();
const mockFocusListeners = new Set<() => void>();
let mockFocused = true;
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockNavigate }),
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
}));

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const A = uuid(1);
const B = uuid(2);
function workspace(id = A, role = WorkspaceRole.OWNER): WorkspaceListItem {
  return {
    id,
    role,
    name: id === A ? 'Synthetic A' : 'Synthetic B',
    timezone: 'Asia/Kolkata',
    permissions: permissionsForRole(role),
  };
}
const session = () => ({
  data: {
    user: {
      id: 'synthetic-user',
      name: 'Synthetic user',
      email: 'user@example.test',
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

let mockWorkspace = workspace();
let mockSelection = createWorkspaceSelectionProof();
let mockReady = true;
let mockHasWorkspace = true;
let mockDelayedRoot = false;
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockHasWorkspace ? mockWorkspace : undefined,
    isSelectionReady: mockReady,
    selectionProof: mockSelection.proof,
  }),
}));

let root = createRootSessionProofFixture(() => mockSession);
let query = createTestQueryClient();
let requests: { workspaceId: string; method: string; cache: RequestCache | undefined }[] = [];
let nextResponse: (() => Promise<Response> | Response) | undefined;
let held: ((response: Response) => void) | undefined;
function capability(value = mockWorkspace) {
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
const client = createApiClient('http://synthetic.test', {
  fetch: async (input, init) => {
    const path = new URL(String(input)).pathname;
    const matched = /^\/api\/workspaces\/([^/]+)\/write-capabilities$/.exec(path);
    if (!matched || (init?.method ?? 'GET') !== 'GET')
      throw new Error('Unexpected synthetic transport request');
    requests.push({ workspaceId: matched[1]!, method: init?.method ?? 'GET', cache: init?.cache });
    const scripted = nextResponse;
    nextResponse = undefined;
    return scripted ? scripted() : capability();
  },
});

function commit(value = mockWorkspace) {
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
/** The real root's commit gate publishes first; the request binding is committed in a parent
 * layout effect after the child rendered. This fixture intentionally preserves that ordering. */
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
  const rendered = snapshot.access ? snapshot : undefined;
  const [gate] = useState(() => createRootProofCommitGate(rendered));
  const committed = useSyncExternalStore(gate.subscribe, gate.getSnapshot, gate.getServerSnapshot);
  const active = rendered === committed ? rendered : undefined;
  const current = useRef(active);
  useLayoutEffect(() => gate.publish(rendered), [gate, rendered]);
  useLayoutEffect(() => {
    current.current = active;
    return () => {
      current.current = undefined;
    };
  }, [active]);
  const isCurrent = useCallback(
    (opening: RootSessionProof | undefined) =>
      opening !== undefined && current.current === opening && store.getSnapshot() === opening,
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
  return render(<SettingsRoute />, { wrapper: Wrapper });
}
const row = (title: string) => screen.queryByRole('button', { name: new RegExp(`^${title},`) });
const lastHandler = (entry: string) => mockHandlers[`settings-entry-${entry}`]!.at(-1)!;
async function expectMembership(value = mockWorkspace) {
  await screen.findByText(COPY.subtitleFor(value.name));
  expect(row('Account')).toBeOnTheScreen();
}
const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS');
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalAppState = AppState.currentState;
const browserEvents = new Map<string, Set<() => void>>();
let browserVisible = true;
let browserOnline = true;
const browserTarget = {
  addEventListener(type: string, listener: () => void) {
    const listeners = browserEvents.get(type) ?? new Set();
    browserEvents.set(type, listeners);
    listeners.add(listener);
  },
  removeEventListener(type: string, listener: () => void) {
    browserEvents.get(type)?.delete(listener);
  },
};
function setBrowserVisible(visible: boolean) {
  browserVisible = visible;
  for (const listener of browserEvents.get('visibilitychange') ?? []) listener();
}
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
  // Positive route visibility is part of the real Settings/Team reader authority.
  // A synthetic online navigator alone is deliberately insufficient.
  browserVisible = true;
  browserEvents.clear();
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      ...browserTarget,
      get visibilityState() {
        return browserVisible ? 'visible' : 'hidden';
      },
      hasFocus: () => browserVisible,
    },
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browserTarget });
  AppState.currentState = 'active';
  browserOnline = true;
  onlineManager.setOnline(true);
  mockSession = session();
  root = createRootSessionProofFixture(() => mockSession);
  mockWorkspace = workspace();
  mockSelection = createWorkspaceSelectionProof();
  mockReady = true;
  mockHasWorkspace = true;
  mockDelayedRoot = false;
  mockFocused = true;
  requests = [];
  held = undefined;
  nextResponse = undefined;
  query = createTestQueryClient();
  for (const key of Object.keys(mockHandlers)) delete mockHandlers[key];
});
afterEach(() => {
  expect(
    jest
      .mocked(console.error)
      .mock.calls.some(([message]) => String(message).includes('Cannot update a component'))
  ).toBe(false);
  jest.restoreAllMocks();
  query.clear();
  expect(requests.every(({ method, cache }) => method === 'GET' && cache === 'no-store')).toBe(
    true
  );
  onlineManager.setOnline(true);
  if (originalPlatform) Object.defineProperty(Platform, 'OS', originalPlatform);
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  else Reflect.deleteProperty(globalThis, 'navigator');
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else Reflect.deleteProperty(globalThis, 'document');
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  AppState.currentState = originalAppState;
  browserEvents.clear();
});

describe('actual Settings route canonical membership integration', () => {
  it('does not infer membership from the list, then exposes only mounted authorized destinations', async () => {
    await mount();
    await screen.findByText(COPY.workspaceUnconfirmedTitle);
    expect(row('Account')).toBeOnTheScreen();
    expect(row('Business settings')).toBeNull();
    expect(row('Team')).toBeNull();
    expect(screen.queryByTestId('plan-comparison')).toBeNull();
    expect(requests).toEqual([]);
    await act(async () => commit());
    await expectMembership();
    expect(row('Business settings')).toBeOnTheScreen();
    expect(row('Team')).toBeOnTheScreen();
    expect(screen.getByTestId('plan-comparison')).toBeOnTheScreen();
    expect(requests).toHaveLength(1);
    await fireEvent.press(row('Business settings')!);
    expect(mockNavigate).toHaveBeenCalledWith('/business-settings');
    expect(requests).toHaveLength(1);
  });

  it('shows only the granted read-only Team and account links for an agent, with no plan purchase', async () => {
    mockWorkspace = workspace(A, WorkspaceRole.AGENT);
    commit();
    await mount();
    await expectMembership();
    expect(row('Business settings')).toBeNull();
    expect(row('Team')).toBeOnTheScreen();
    expect(screen.getByText(COPY.planInfoOnly)).toBeOnTheScreen();
    await fireEvent.press(row('Team')!);
    expect(mockNavigate).toHaveBeenCalledWith('/members');
  });

  it('has no membership transport or workspace detail on native without proof, but preserves current Account', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
    commit();
    await mount();
    await screen.findByText(COPY.membershipNotice.unsupported);
    expect(row('Business settings')).toBeNull();
    expect(row('Team')).toBeNull();
    expect(requests).toEqual([]);
    await fireEvent.press(row('Account')!);
    expect(mockNavigate).toHaveBeenCalledWith('/account-settings');
  });

  it.each(['ios', 'web'] as const)(
    'restores Account after a delayed committed root proof on %s without a workspace or connection proof',
    async (platform) => {
      Object.defineProperty(Platform, 'OS', { value: platform, configurable: true });
      browserOnline = false;
      onlineManager.setOnline(false);
      mockHasWorkspace = false;
      mockDelayedRoot = true;
      await mount();
      await screen.findByText(COPY.noBusinessTitle);
      const staleAccount = lastHandler('account');
      await act(async () => {
        mockSession = { ...session(), isRefetching: true };
        notifySession();
      });
      expect(row('Account')).toBeNull();
      await act(async () => {
        mockSession = session();
        notifySession();
      });
      await screen.findByText(COPY.noBusinessTitle);
      staleAccount();
      expect(mockNavigate).not.toHaveBeenCalled();
      await fireEvent.press(row('Account')!);
      expect(mockNavigate).toHaveBeenCalledWith('/account-settings');
      expect(requests).toEqual([]);
    }
  );

  it('invalidates retained navigation across same-tick focus, selection, root and network ABA', async () => {
    commit();
    await mount();
    await expectMembership();
    for (const cycle of [
      () => {
        focus(false);
        focus(true);
      },
      () => {
        setBrowserVisible(false);
        setBrowserVisible(true);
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
      const stale = lastHandler('business');
      const count = requests.length;
      await act(async () => {
        cycle();
        stale();
        expect(mockNavigate).not.toHaveBeenCalled();
      });
      await waitFor(() => expect(requests.length).toBeGreaterThan(count));
      await expectMembership();
      stale();
      expect(mockNavigate).not.toHaveBeenCalled();
    }
    await fireEvent.press(row('Business settings')!);
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  it('hides previous workspace while selection changes and rejects older retained account/business links', async () => {
    commit();
    const app = await mount();
    await expectMembership();
    const account = lastHandler('account');
    const business = lastHandler('business');
    await act(async () => {
      mockSelection.retire();
      mockWorkspace = workspace(B, WorkspaceRole.AGENT);
      commit();
      account();
      business();
    });
    await app.rerender(<SettingsRoute />);
    await expectMembership(mockWorkspace);
    expect(screen.queryByText(COPY.subtitleFor('Synthetic A'))).toBeNull();
    expect(row('Business settings')).toBeNull();
    expect(requests.at(-1)?.workspaceId).toBe(B);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('offers an explicit guarded retry after a transient failure only', async () => {
    nextResponse = () => refusal(503);
    commit();
    await mount();
    const retry = await screen.findByRole('button', { name: 'Check membership again' });
    expect(row('Business settings')).toBeNull();
    await fireEvent.press(retry);
    await expectMembership();
    expect(requests).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Check membership again' })).toBeNull();
  });

  it.each([401, 403, 404])(
    'latches a held actual %s after offline ABA without reopening proof',
    async (status) => {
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
      await screen.findByText(COPY.workspaceUnconfirmedTitle);
      const count = requests.length;
      expect(row('Business settings')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Check membership again' })).toBeNull();
      await act(async () => {
        browserOnline = false;
        onlineManager.setOnline(false);
        browserOnline = true;
        onlineManager.setOnline(true);
      });
      expect(requests).toHaveLength(count);
      expect(row('Business settings')).toBeNull();
    }
  );

  it('does not offer member links when the server returns a different permission set', async () => {
    nextResponse = () => capability(workspace(A, WorkspaceRole.AGENT));
    commit();
    await mount();
    await waitFor(() => expect(requests).toHaveLength(1));
    await screen.findByText(COPY.workspaceUnconfirmedTitle);
    expect(row('Business settings')).toBeNull();
    expect(screen.queryByTestId('plan-comparison')).toBeNull();
  });
});
