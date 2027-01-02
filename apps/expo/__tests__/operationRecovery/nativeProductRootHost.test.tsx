import { useApiClient } from '@repo/api-client';
import type {
  OperationRecoveryResponse,
  OperationRecoveryToken,
  WorkspaceWriteCapabilities,
} from '@repo/contracts';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';

import { hashProductCreateRequest } from '@/catalog/createProductRecovery/productRequestHash';
import { StagedNativeProductRootHost } from '@/catalog/createProductScreen/stagedNativeProductRootHost';
import { createSecureRecoveryToken } from '@/operationRecovery/crypto';
import { createStagedProductRootBridge } from '@/operationRecovery/manualProductRecoveryBridge';
import { createRecoveryKnownPairGuard } from '@/operationRecovery/rootRecoveryBinding';
import { createSharedRootRecoveryAdapter } from '@/operationRecovery/sharedRootRecoveryAdapter';
import { createDeviceRecoveryStore } from '@/operationRecovery/storage';
import { useFreshRecoveryAction } from '@/operationRecovery/useFreshRecoveryAction';
import { useRootRecoveryCapture } from '@/operationRecovery/useRootRecoveryCapture';
import { createConnectivityMonitor } from '@/providers/connectivity';
import type { ConnectivityReading, NativeConnectionProof } from '@/providers/types';

import { createMemoryBackend } from '../utils/productRecoveryDouble';
import {
  capabilityFor,
  createProductRouteAuthorityFixture,
  createWrapper,
  fillAndReview,
  WORKSPACE_ID as mockWorkspaceId,
} from '../utils/productsRouteHarness';

const crypto = jest.requireActual<{ webcrypto: Crypto }>('node:crypto').webcrypto;
const userId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const sessionId = 'staged-native-session';
const mockPermissions: WorkspaceWriteCapabilities['permissions'] = [
  'products.read',
  'products.write',
];
const mockCapability = capabilityFor({ permissions: mockPermissions, canCreateProduct: true });
const mockReadSession = () => ({
  data: { user: { id: userId, emailVerified: true }, session: { id: sessionId, userId } },
  isPending: false,
  isRefetching: false,
});
const mockAuthority = createProductRouteAuthorityFixture(mockReadSession, () => ({
  id: mockWorkspaceId,
  permissions: [...mockPermissions],
}));
let mockNativeProof: NativeConnectionProof | null = null;
let mockFocused = true;
const mockFocusListeners = new Set<() => void>();
const mockButtons: Record<string, (() => unknown)[]> = {};
const appStateListeners = new Set<(state: AppStateStatus) => void>();
const online = { isConnected: true, isServiceReachable: true } as const;
const offline = { isConnected: false, isServiceReachable: false } as const;
const unknown = { isConnected: true, isServiceReachable: null } as const;
const noSubscribe = () => () => undefined;
const noSnapshot = () => null;

jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockNativeProof,
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: { id: mockWorkspaceId, permissions: mockPermissions },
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
jest.mock('@repo/ui', () => {
  const real = jest.requireActual('@repo/ui');
  return {
    ...real,
    Button: (props: { label: string; onPress: () => unknown }) => {
      (mockButtons[props.label] ??= []).push(props.onPress);
      return jest.requireActual('react').createElement(real.Button, props);
    },
  };
});
jest.mock('expo-router', () => ({
  useNavigation: () => ({ isFocused: () => mockFocused, addListener: () => () => undefined }),
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual('react').useLayoutEffect(() => {
      let cleanup: void | (() => void);
      let active = false;
      function update() {
        if (mockFocused && !active) {
          active = true;
          cleanup = effect();
        } else if (!mockFocused && active) {
          active = false;
          cleanup?.();
          cleanup = undefined;
        }
      }
      mockFocusListeners.add(update);
      update();
      return () => {
        mockFocusListeners.delete(update);
        cleanup?.();
      };
    }, [effect]),
}));
let platform: { restore: () => void };
const previousAppState = AppState.currentState;
beforeEach(() => {
  platform = jest.replaceProperty(Platform, 'OS', 'ios');
  AppState.currentState = 'active';
  mockFocused = true;
  mockNativeProof = null;
  for (const k of Object.keys(mockButtons)) delete mockButtons[k];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_name, listener) => {
    appStateListeners.add(listener);
    return { remove: () => appStateListeners.delete(listener) };
  });
});
afterEach(() => {
  mockNativeProof = null;
  jest.restoreAllMocks();
  AppState.currentState = previousAppState;
  platform.restore();
  appStateListeners.clear();
  mockFocusListeners.clear();
});
function focus(value: boolean) {
  mockFocused = value;
  for (const listener of [...mockFocusListeners]) listener();
}

/** Actual root capture/fresh-action bridge, actual typed registered native-cookie transport and real
 * connection monitor driven only by controlled synthetic link/service observations. No device/network. */
function fixture(
  initial: ConnectivityReading = online,
  provideNativeProof = true,
  provideBridge = true
) {
  let reading = initial;
  const listeners = new Set<(value: ConnectivityReading) => void>();
  const monitor = createConnectivityMonitor({
    fetch: async () => reading,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  mockNativeProof = provideNativeProof ? monitor.proof : null;
  monitor.start(AppState.currentState);
  const backend = createMemoryBackend();
  let receipt: OperationRecoveryResponse | undefined;
  let lose = false;
  let holdCookie = false;
  let cookieEntered!: () => void;
  let cookieRelease!: (value: string) => void;
  let cookieStarted = new Promise<void>((resolve) => {
    cookieEntered = resolve;
  });
  let cookie = new Promise<string>((resolve) => {
    cookieRelease = resolve;
  });
  const routes: string[] = [];
  const pairs: OperationRecoveryToken[] = [];
  const reply = (pair: OperationRecoveryToken): OperationRecoveryResponse =>
    receipt && receipt.operationId === pair.operationId && receipt.fingerprint === pair.fingerprint
      ? receipt
      : { ...pair, status: 'unknown' };
  const fetcher = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const route = path.split('/').at(-1)!;
    routes.push(route);
    if (route === 'write-capabilities') return Response.json(mockCapability);
    if (!path.includes('/operation-recovery/')) throw new Error('Unexpected or legacy writer');
    expect(init?.cache).toBe('no-store');
    expect(new Headers(init?.headers).get('cookie')).toBe('synthetic=native');
    const body = JSON.parse(String(init?.body));
    expect(body.expectedMemberId).toBe(mockCapability.memberId);
    const pair = { operationId: body.operationId, fingerprint: body.fingerprint };
    pairs.push(pair);
    const scope = {
      ...pair,
      kind: 'product_create' as const,
      workspaceId: mockWorkspaceId,
      memberId: mockCapability.memberId,
    };
    const headers = { 'Cache-Control': 'private, no-store' };
    if (route === 'prepare') {
      receipt = { ...scope, status: 'pending' };
      return Response.json(receipt, { headers });
    }
    if (route === 'dispatch') {
      expect(reply(pair).status).toBe('pending');
      expect(body.kind).toBe('product_create');
      receipt = { ...scope, status: 'committed' };
      if (lose) {
        lose = false;
        throw new Error('TEST ONLY lost native response');
      }
      return Response.json({ ...scope, ack: 'dispatched' }, { headers });
    }
    if (route === 'status') return Response.json(reply(pair), { headers });
    throw new Error('Unexpected recovery endpoint');
  });
  const shared = createSharedRootRecoveryAdapter({
    baseUrl: 'https://synthetic.invalid',
    options: {
      fetch: fetcher,
      auth: {
        usesBrowserCookies: false,
        getCookie: () => {
          if (holdCookie) {
            cookieEntered();
            return cookie;
          }
          return 'synthetic=native';
        },
        captureRequestCurrent: () => () => true,
      },
    },
    createStore: (reader) => createDeviceRecoveryStore(backend, reader),
    pairGuard: createRecoveryKnownPairGuard(),
  })!;
  const live = () => true;
  function Harness() {
    const capture = useRootRecoveryCapture();
    const begin = useFreshRecoveryAction();
    const client = useApiClient();
    const generation = useSyncExternalStore(
      monitor.proof.subscribe,
      monitor.proof.getSnapshot,
      noSnapshot
    );
    const [bridge, setBridge] = useState<ReturnType<typeof createStagedProductRootBridge>>(null);
    useEffect(() => {
      if (generation === null || !provideBridge) {
        setBridge(null);
        return;
      }
      const next = createStagedProductRootBridge({
        shared,
        capture,
        begin,
        client,
        input: {
          capability: mockCapability,
          isCapabilityCurrent: (proof) => proof === mockCapability,
          connection: monitor.proof,
          isOpeningCurrent: live,
          isStagedCurrent: live,
          isDispatchCurrent: live,
        },
        hashRequest: (w, m, body) => hashProductCreateRequest(w, m, body, crypto.subtle),
        createToken: (kind, hash) => createSecureRecoveryToken(kind, hash, crypto),
      });
      setBridge(next);
      return () => next?.retire();
    }, [capture, begin, client, generation]);
    return (
      <StagedNativeProductRootHost
        bridge={bridge}
        openId="native-product"
        isOpeningCurrent={live}
        subscribeOpening={noSubscribe}
      />
    );
  }
  function publish(next: ConnectivityReading) {
    reading = next;
    for (const listener of [...listeners]) listener(next);
  }
  function foreground(state: AppStateStatus) {
    AppState.currentState = state;
    monitor.handleAppState(state);
    for (const listener of [...appStateListeners]) listener(state);
  }
  return {
    mount: () => render(<Harness />, { wrapper: createWrapper(fetcher, mockAuthority) }),
    monitor,
    routes,
    pairs,
    backend,
    publish,
    foreground,
    lose: () => {
      lose = true;
    },
    hold: () => {
      holdCookie = true;
      cookieStarted = new Promise((resolve) => {
        cookieEntered = resolve;
      });
      cookie = new Promise((resolve) => {
        cookieRelease = resolve;
      });
    },
    waitCookie: () => cookieStarted,
    releaseCookie: () => {
      holdCookie = false;
      cookieRelease('synthetic=native');
    },
    stop: () => monitor.stop(),
  };
}

it.each(['ios', 'android'] as const)(
  'mounts actual staged %s product editor only on positive native service proof and resolves lost response without replay',
  async (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    const f = fixture();
    try {
      f.lose();
      await f.mount();
      await fillAndReview('TEST ONLY native');
      await fireEvent.press(await screen.findByRole('button', { name: 'Create product' }));
      await fireEvent.press(await screen.findByRole('button', { name: 'Check status' }));
      await screen.findByText(
        'The previous product was saved. Check the catalog before creating another.'
      );
      expect(f.routes.filter((r) => r === 'prepare')).toHaveLength(1);
      expect(f.routes.filter((r) => r === 'dispatch')).toHaveLength(1);
      expect(f.routes.filter((r) => r === 'status')).toHaveLength(1);
      expect(f.routes).not.toContain('products');
      expect(
        f.pairs.every(
          (p) =>
            p.operationId === f.pairs[0]?.operationId && p.fingerprint === f.pairs[0]?.fingerprint
        )
      ).toBe(true);
      expect(f.backend.raw()).toBeNull();
    } finally {
      await act(async () => f.stop());
    }
  }
);

it('unknown native service proof admits no capability or form; only a fresh positive generation opens it', async () => {
  const f = fixture(unknown);
  try {
    await f.mount();
    expect(f.routes).toEqual([]);
    expect(screen.queryByLabelText('Product name')).toBeNull();
    await act(async () => {
      f.publish(online);
    });
    await screen.findByLabelText('Product name');
    expect(f.routes).toEqual(['write-capabilities']);
  } finally {
    await act(async () => f.stop());
  }
});

it.each([
  [false, true],
  [true, false],
] as const)(
  'missing native provider proof or root bridge fails closed: provider=%s bridge=%s',
  async (hasProof, hasBridge) => {
    const f = fixture(online, hasProof, hasBridge);
    try {
      await f.mount();
      await waitFor(() => expect(f.monitor.proof.getSnapshot()).not.toBeNull());
      expect(screen.queryByLabelText('Product name')).toBeNull();
      expect(f.routes).toEqual([]);
    } finally {
      await act(async () => f.stop());
    }
  }
);

it('same-turn route focus ABA retires a retained product confirmation before native transport', async () => {
  const f = fixture();
  try {
    await f.mount();
    await fillAndReview('TEST ONLY native');
    const retained = mockButtons['Create product']!.at(-1)!;
    await act(async () => {
      focus(false);
      focus(true);
      retained();
    });
    expect(f.routes).not.toContain('prepare');
    expect(f.routes).not.toContain('dispatch');
    expect(f.backend.raw()).toBeNull();
  } finally {
    await act(async () => f.stop());
  }
});

it('foreground/network ABA while native prepare credentials wait cannot dispatch or reuse the draft', async () => {
  const f = fixture();
  try {
    await f.mount();
    await fillAndReview('TEST ONLY native');
    f.hold();
    const press = fireEvent.press(await screen.findByRole('button', { name: 'Create product' }));
    await f.waitCookie();
    await act(async () => {
      f.foreground('background');
      f.publish(offline);
      f.foreground('active');
      f.publish(online);
      f.releaseCookie();
    });
    await press;
    expect(f.routes).not.toContain('prepare');
    expect(f.routes).not.toContain('dispatch');
    expect(f.routes).not.toContain('products');
    expect(f.backend.raw()).not.toBeNull();
  } finally {
    await act(async () => f.stop());
  }
});
