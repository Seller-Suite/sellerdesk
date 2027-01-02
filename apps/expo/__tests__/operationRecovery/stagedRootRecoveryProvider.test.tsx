import { ApiClientProvider, createApiClient, type ApiClientOptions } from '@repo/api-client';
import {
  WorkspaceRole,
  type OperationRecoveryKind,
  type OperationRecoveryResponse,
  type WorkspaceListItem,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useSyncExternalStore, type PropsWithChildren } from 'react';
import { AppState, Platform } from 'react-native';

import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
import {
  StagedRootRecoveryProvider,
  useStagedRootRecovery,
  type StagedRecoveryAdmissionSnapshot,
} from '@/operationRecovery/stagedRootRecoveryProvider';
import { useFreshRecoveryAction } from '@/operationRecovery/useFreshRecoveryAction';
import { useRootRecoveryCapture } from '@/operationRecovery/useRootRecoveryCapture';
import { QueryProvider } from '@/providers/queryProvider';
import type { ConnectivityReading } from '@/providers/types';
import { WorkspaceProvider } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';
import { installCatalogBrowserProof } from '../utils/catalogReadAuthorityFixture';
import { createMemoryStorage } from '../utils/shellTestProviders';

const userId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const sessionId = 'TEST ONLY session';
const workspaceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const memberId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const token = { operationId: '11111111-1111-4111-8111-111111111111', fingerprint: 'a'.repeat(64) };
const kinds: OperationRecoveryKind[] = [
  'manual_order_create',
  'product_create',
  'stock_adjustment',
  'payment_record',
  'refund_record',
];
const capability: WorkspaceWriteCapabilities = {
  workspaceId,
  memberId,
  permissions: ['orders.create', 'products.write', 'orders.recordPayment', 'orders.recordRefund'],
  currency: 'INR',
  canCreateOrder: true,
  canCreateProduct: true,
  canAdjustStock: true,
};
const workspace: WorkspaceListItem = {
  id: workspaceId,
  name: 'TEST ONLY',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: capability.permissions,
};
const settled = {
  data: { user: { id: userId, emailVerified: true }, session: { id: sessionId, userId } },
  isPending: false,
  isRefetching: false,
};
let mockSession = settled;
const mockListeners = new Set<() => void>();
let mockRaw: string | null = null;
const mockRead = jest.fn(async () => mockRaw);
const mockSave = jest.fn(async (_key: string, value: string) => {
  mockRaw = value;
});
const mockDelete = jest.fn(async () => {
  mockRaw = null;
});
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'TEST ONLY device',
  isAvailableAsync: async () => true,
  getItemAsync: (...args: []) => mockRead(...args),
  setItemAsync: (key: string, value: string) => mockSave(key, value),
  deleteItemAsync: (...args: []) => mockDelete(...args),
}));
jest.mock('@/operationRecovery/storageBackend', () =>
  jest.requireActual('@/operationRecovery/storageBackend.native')
);
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: {
      atoms: {
        session: {
          get: () => mockSession,
          listen: (listener: () => void) => {
            mockListeners.add(listener);
            return () => mockListeners.delete(listener);
          },
        },
      },
    },
  },
}));
jest.mock('expo-router', () => ({
  useFocusEffect: jest.fn(),
}));

const initialAppState = AppState.currentState;
let platform: { restore: () => void };
beforeEach(() => {
  platform = jest.replaceProperty(Platform, 'OS', 'ios');
  AppState.currentState = 'active';
  mockSession = settled;
  mockRaw = null;
  mockRead.mockClear();
  mockSave.mockClear();
  mockDelete.mockClear();
});
afterEach(() => {
  platform.restore();
  AppState.currentState = initialAppState;
  mockListeners.clear();
});
const initialMode: StagedRecoveryAdmissionSnapshot = Object.freeze({
  phase: 'registered-writes',
  dispatchKinds: Object.freeze([...kinds]),
});
const resolutionMode: StagedRecoveryAdmissionSnapshot = Object.freeze({
  phase: 'resolution-only',
  dispatchKinds: Object.freeze([]),
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function setup({
  enabled = true,
  mismatched = false,
  withoutTransport = false,
  browser = false,
} = {}) {
  const restoreBrowser = browser ? installCatalogBrowserProof() : () => undefined;
  const browserPlatform = browser ? jest.replaceProperty(Platform, 'OS', 'web') : null;
  const root = createRootSessionAuthority({
    get: () => mockSession,
    listen: (listener) => {
      mockListeners.add(listener);
      return () => mockListeners.delete(listener);
    },
  });
  const current = (proof: ReturnType<typeof root.getSnapshot> | undefined) =>
    root.getSnapshot() === proof;
  const { storage } = createMemoryStorage();
  const workspaces = [workspace];
  let mode: StagedRecoveryAdmissionSnapshot | null = initialMode;
  const listeners = new Set<() => void>();
  const admission = {
    getSnapshot: () => mode,
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
  };
  const setMode = (next: typeof mode) => {
    mode = next;
    listeners.forEach((listener) => listener());
  };
  let reading: ConnectivityReading = { isConnected: true, isServiceReachable: true };
  const networkListeners = new Set<(value: ConnectivityReading) => void>();
  const connectivity = {
    fetch: async () => reading,
    subscribe: (notify: (value: ConnectivityReading) => void) => {
      networkListeners.add(notify);
      return () => networkListeners.delete(notify);
    },
  };
  const setNetwork = (next: ConnectivityReading) => {
    reading = next;
    networkListeners.forEach((listener) => listener(next));
  };
  let held:
    | { started: ReturnType<typeof deferred<void>>; cookie: ReturnType<typeof deferred<string>> }
    | undefined;
  const getCookie = jest.fn(async () => {
    if (!held) return 'TEST-ONLY=cookie';
    const h = held;
    held = undefined;
    h.started.resolve(undefined);
    return h.cookie.promise;
  });
  let receipt: OperationRecoveryResponse | undefined;
  const requests: { route: string; body?: unknown }[] = [];
  const fetcher = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const route = new URL(req.url).pathname.split('/').at(-1)!;
    if (browser) {
      expect(req.headers.has('cookie')).toBe(false);
      expect(init?.credentials).toBe('include');
    } else expect(req.headers.get('cookie')).toBe('TEST-ONLY=cookie');
    if (route === 'write-capabilities') {
      requests.push({ route });
      return Response.json(capability);
    }
    if (route !== 'prepare' && route !== 'status' && route !== 'fence')
      throw new Error('Unmapped synthetic request (no network)');
    const body = await req.json();
    requests.push({ route, body });
    if (route === 'prepare')
      receipt = { ...token, kind: 'stock_adjustment', workspaceId, memberId, status: 'pending' };
    if (route === 'fence' && receipt?.status === 'pending')
      receipt = { ...receipt, status: 'definitive_not_committed' };
    return Response.json(receipt ?? { ...token, status: 'unknown' }, {
      headers: { 'cache-control': 'private, no-store' },
    });
  });
  const options: ApiClientOptions = {
    fetch: fetcher,
    auth: {
      usesBrowserCookies: browser,
      getCookie,
      captureRequestCurrent: () => {
        const proof = root.getSnapshot();
        return () => current(proof);
      },
    },
  };
  const client = createApiClient('https://synthetic.invalid', options);
  const transport = {
    client: mismatched ? createApiClient('https://synthetic.invalid', options) : client,
    baseUrl: 'https://synthetic.invalid',
    options,
  };
  function Wrapper({ children }: PropsWithChildren) {
    const proof = useSyncExternalStore(root.subscribe, root.getSnapshot, root.getSnapshot);
    return (
      <QueryProvider userId={userId} connectivity={connectivity} connectivityFallback={<></>}>
        <ApiClientProvider client={client}>
          <RootSessionDispatchProvider
            proof={proof}
            isCurrent={current}
            transport={withoutTransport ? undefined : transport}
          >
            <WorkspaceSelectionHostProvider client={client} sessionId={sessionId} isSettled>
              <WorkspaceProvider userId={userId} workspaces={workspaces} storage={storage}>
                <StagedRootRecoveryProvider admission={enabled ? admission : undefined}>
                  {children}
                </StagedRootRecoveryProvider>
              </WorkspaceProvider>
            </WorkspaceSelectionHostProvider>
          </RootSessionDispatchProvider>
        </ApiClientProvider>
      </QueryProvider>
    );
  }
  const rendered = await renderHook(
    () => {
      const access = useStagedRootRecovery();
      const capture = useRootRecoveryCapture();
      const begin = useFreshRecoveryAction();
      const controller = useWorkspaceWriteCapabilities({
        enabled: !!access,
        visitId: 'TEST ONLY visit',
        connection: access?.connection ?? disconnected,
      });
      return { access, capture, begin, controller };
    },
    { wrapper: Wrapper }
  );
  if (enabled && !mismatched && !withoutTransport)
    await waitFor(() => expect(rendered.result.current.controller.capability).not.toBeNull());
  function captureInput(kind?: OperationRecoveryKind) {
    const { access, controller } = rendered.result.current;
    if (!access || !controller.capability) throw new Error('Staged authority unavailable');
    return {
      capability: controller.capability,
      isCapabilityCurrent: controller.isCurrent,
      refreshCapability: controller.refresh,
      connection: access.connection,
      isOpeningCurrent: () => true,
      isStagedCurrent: access.isStagedCurrent,
      isDispatchCurrent: () => kind !== undefined && access.isDispatchCurrent(kind),
      kind,
    };
  }
  return {
    ...rendered,
    requests,
    getCookie,
    async cleanup() {
      await rendered.unmount();
      browserPlatform?.restore();
      restoreBrowser();
    },
    setMode,
    setNetwork,
    captureInput,
    holdCookie() {
      const h = { started: deferred<void>(), cookie: deferred<string>() };
      held = h;
      return { started: h.started.promise, release: () => h.cookie.resolve('TEST-ONLY=cookie') };
    },
    rootFlap() {
      mockSession = { ...settled, isRefetching: true };
      mockListeners.forEach((listener) => listener());
      mockSession = settled;
      mockListeners.forEach((listener) => listener());
    },
  };
}

const disconnected = { getSnapshot: () => null, subscribe: () => () => undefined };

it.each([{ enabled: false }, { mismatched: true }, { withoutTransport: true }])(
  'does not expose recovery or touch storage/transport from unavailable root registration %j',
  async (args) => {
    const f = await setup(args);
    try {
      expect(f.result.current.access).toBeNull();
      expect(mockRead).not.toHaveBeenCalled();
      expect(mockSave).not.toHaveBeenCalled();
      expect(f.requests).toEqual([]);
    } finally {
      await f.unmount();
    }
  }
);

it('browser root retains the actual browser-cookie authenticated transport without native proof or cookie lookup', async () => {
  const f = await setup({ browser: true });
  try {
    const access = f.result.current.access!;
    expect(access.isStagedCurrent()).toBe(true);
    expect(access.isDispatchCurrent('product_create')).toBe(true);
    expect(f.requests.some((request) => request.route === 'write-capabilities')).toBe(true);
    expect(f.getCookie).not.toHaveBeenCalled();
    expect(mockRead).not.toHaveBeenCalled();
    expect(mockSave).not.toHaveBeenCalled();
  } finally {
    await f.cleanup();
  }
});

it('one mounted root admission gates all five kinds and retires captured access across same-object mode, root and native connection ABA', async () => {
  const f = await setup();
  try {
    const initial = f.result.current.access!;
    for (const kind of kinds) {
      expect(initial.isDispatchCurrent(kind)).toBe(true);
      const opening = f.result.current.capture(f.captureInput(kind))!;
      expect(initial.shared.open(opening)).not.toBeNull();
    }
    expect(mockRead).not.toHaveBeenCalled();
    await act(async () => {
      f.setMode(null);
      f.setMode(initialMode);
    });
    expect(initial.isStagedCurrent()).toBe(false);
    await waitFor(() => expect(f.result.current.access?.isStagedCurrent()).toBe(true));
    const second = f.result.current.access!;
    await act(async () => {
      f.rootFlap();
    });
    expect(second.isStagedCurrent()).toBe(false);
    await waitFor(() => expect(f.result.current.access?.isStagedCurrent()).toBe(true));
    const third = f.result.current.access!;
    await act(async () => {
      f.setNetwork({ isConnected: false, isServiceReachable: false });
      f.setNetwork({ isConnected: true, isServiceReachable: true });
    });
    expect(third.isStagedCurrent()).toBe(false);
    await waitFor(() => expect(f.result.current.access?.isStagedCurrent()).toBe(true));
    const last = f.result.current.access!;
    await f.unmount();
    expect(last.isStagedCurrent()).toBe(false);
  } finally {
    await f.unmount();
  }
});

it('actual canonical fresh action uses shared root native auth, blocks held status on mode retirement and resolves a known pair only via explicit rollback fence', async () => {
  const f = await setup();
  try {
    const access = f.result.current.access!;
    const action = f.result.current.begin({
      ...f.captureInput('stock_adjustment'),
      kind: 'stock_adjustment',
    })!;
    let opening!: Awaited<ReturnType<typeof action.refresh>>;
    await act(async () => {
      opening = await action.refresh();
    });
    expect(opening?.canPrepare()).toBe(true);
    const bound = access.shared.open(opening!)!;
    expect(await bound.store.reserve(opening!, token)).toEqual({ status: 'reserved' });
    expect(JSON.parse(mockRaw!)).toEqual(token);
    expect(await bound.prepare(token)).toMatchObject({ status: 'pending' });
    const h = f.holdCookie();
    const status = bound.status(token);
    const rejected = expect(status).rejects.toThrow();
    await h.started;
    await act(async () => f.setMode(resolutionMode));
    h.release();
    await rejected;
    expect(f.requests.filter((r) => r.route === 'prepare')).toHaveLength(1);
    expect(f.requests.filter((r) => r.route === 'status')).toEqual([]);
    expect(JSON.parse(mockRaw!)).toEqual(token);
    await waitFor(() => {
      expect(f.result.current.access?.isStagedCurrent()).toBe(true);
      expect(f.result.current.controller.capability).not.toBeNull();
    });
    const rollback = f.result.current.access!;
    for (const kind of kinds) expect(rollback.isDispatchCurrent(kind)).toBe(false);
    const restored = f.result.current.capture(f.captureInput())!;
    const statusOnly = rollback.shared.open(restored)!;
    expect(statusOnly).not.toBeNull();
    expect(await statusOnly.store.readPending(restored)).toEqual({ status: 'pending', token });
    await expect(statusOnly.prepare(token)).rejects.toThrow();
    expect(await statusOnly.store.reconcileAndClear(restored, token)).toEqual({
      status: 'pending',
    });
    expect(JSON.parse(mockRaw!)).toEqual(token);
    expect(await statusOnly.fence(token)).toMatchObject({ status: 'definitive_not_committed' });
    expect(await statusOnly.store.reconcileAndClear(restored, token)).toMatchObject({
      status: 'resolved',
    });
    expect(f.requests.filter((r) => r.route === 'fence')).toEqual([
      { route: 'fence', body: { ...token, expectedMemberId: memberId } },
    ]);
    expect(f.requests.filter((r) => r.route === 'status').length).toBeGreaterThan(1);
    for (const request of f.requests.filter((r) => r.route === 'status'))
      expect(request.body).toEqual({ ...token, expectedMemberId: memberId });
    expect(mockRaw).toBeNull();
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockDelete).toHaveBeenCalledTimes(1);
  } finally {
    await f.unmount();
  }
});

it('held prepare cannot dispatch after gate rollback; an unknown exact pair never clears or admits another write', async () => {
  const f = await setup();
  try {
    const access = f.result.current.access!;
    const opening = f.result.current.capture(f.captureInput('stock_adjustment'))!;
    const bound = access.shared.open(opening)!;
    expect(await bound.store.reserve(opening, token)).toEqual({ status: 'reserved' });
    const h = f.holdCookie();
    const prepare = bound.prepare(token);
    const rejected = expect(prepare).rejects.toThrow();
    await h.started;
    await act(async () => f.setMode(resolutionMode));
    h.release();
    await rejected;
    expect(f.requests.filter((r) => r.route === 'prepare')).toEqual([]);
    await waitFor(() => {
      expect(f.result.current.access?.isStagedCurrent()).toBe(true);
      expect(f.result.current.controller.capability).not.toBeNull();
    });
    const rollback = f.result.current.access!;
    const restored = f.result.current.capture(f.captureInput())!;
    const statusOnly = rollback.shared.open(restored)!;
    expect(await statusOnly.store.reconcileAndClear(restored, token)).toEqual({
      status: 'unknown',
    });
    expect(JSON.parse(mockRaw!)).toEqual(token);
    expect(mockDelete).not.toHaveBeenCalled();
    await expect(statusOnly.prepare(token)).rejects.toThrow();
    expect(await statusOnly.fence(token)).toEqual({ ...token, status: 'unknown' });
    expect(f.requests.filter((r) => r.route === 'fence')).toEqual([]);
  } finally {
    await f.unmount();
  }
});
