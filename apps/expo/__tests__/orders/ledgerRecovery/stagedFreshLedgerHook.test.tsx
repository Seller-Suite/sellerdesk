import { ApiClientProvider, createApiClient, type ApiClientOptions } from '@repo/api-client';
import {
  WorkspaceRole,
  type OperationRecoveryKind,
  type OperationRecoveryToken,
  type WorkspaceListItem,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
import { createRecoveryKnownPairGuard } from '@/operationRecovery/rootRecoveryBinding';
import { createSharedRootRecoveryAdapter } from '@/operationRecovery/sharedRootRecoveryAdapter';
import { createDeviceRecoveryStore } from '@/operationRecovery/storage';
import { createNativeRecoveryBackend } from '@/operationRecovery/storageBackend.native';
import { useStagedFreshLedgerBridge } from '@/orders/ledgerRecovery/useStagedFreshLedgerBridge';
import { WorkspaceProvider } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';

import { PaymentCard } from '../../../../../packages/orders/src/components/paymentCard';
import {
  buildOrderDetail,
  buildOrderTarget,
} from '../../../../../packages/orders/__tests__/utils/orderFixtures';
import { createFakeConnection } from '../../utils/connectionFixture';
import { createMemoryStorage, createTestQueryClient } from '../../utils/shellTestProviders';

const target = buildOrderTarget();
const sessionId = 'synthetic-session';
const memberId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const order = buildOrderDetail({
  payment: { paidMinor: 50000, refundedMinor: 0, netPaidMinor: 50000, remainingMinor: 60790 },
});
const mockSession = {
  data: {
    user: { id: target.userId, emailVerified: true },
    session: { id: sessionId, userId: target.userId },
  },
  isPending: false,
  isRefetching: false,
};
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: { atoms: { session: { get: () => mockSession, listen: () => () => undefined } } },
  },
}));
jest.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only' }));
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
const { webcrypto } = jest.requireActual<{ webcrypto: Crypto }>('node:crypto');

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type Bridge = ReturnType<typeof useStagedFreshLedgerBridge>;
function fixture() {
  const root = createRootSessionAuthority({
    get: () => mockSession,
    listen: () => () => undefined,
  });
  const proof = root.getSnapshot();
  const isRootCurrent = (candidate: typeof proof | undefined) => root.getSnapshot() === candidate;
  const connection = createFakeConnection();
  const queryClient = createTestQueryClient();
  const { storage } = createMemoryStorage();
  const workspace: WorkspaceListItem = {
    id: target.workspaceId,
    name: 'Synthetic',
    timezone: 'Asia/Kolkata',
    role: WorkspaceRole.OWNER,
    permissions: [...target.permissions],
  };
  const workspaces = [workspace];
  const capability: WorkspaceWriteCapabilities = {
    workspaceId: target.workspaceId,
    memberId,
    permissions: [...target.permissions],
    currency: 'INR',
    canCreateOrder: true,
    canCreateProduct: false,
    canAdjustStock: false,
  };
  let serverCapability = capability;
  let held = false;
  const refreshStarted = deferred<void>();
  const refreshGate = deferred<void>();
  let capReads = 0;
  let slot: string | null = null;
  let staged = true;
  let dispatchAllowed = true;
  let lifetime = true;
  let pair: OperationRecoveryToken | undefined;
  let kind: OperationRecoveryKind = 'payment_record';
  let verdict: 'pending' | 'committed' = 'pending';
  let loseDispatchResponse = false;
  const events: string[] = [];
  const baseUrl = 'https://synthetic-ledger-fresh.invalid';
  function response(body: unknown) {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'cache-control': 'private, no-store' },
    });
  }
  const fetcher = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const route = String(url).split('/').at(-1)!;
    if (route === 'write-capabilities') {
      expect(init?.method).toBe('GET');
      expect(init?.cache).toBe('no-store');
      capReads++;
      events.push('capabilities');
      if (capReads === 2 && held) {
        refreshStarted.resolve(undefined);
        await refreshGate.promise;
      }
      return response(serverCapability);
    }
    if (!['prepare', 'dispatch', 'status'].includes(route) || init?.method !== 'POST')
      throw new Error('Unmapped synthetic request');
    expect(init.cache).toBe('no-store');
    const body = JSON.parse(String(init.body));
    expect(body.expectedMemberId).toBe(memberId);
    expect(capReads).toBe(2);
    events.push(route);
    if (route === 'prepare') {
      expect(slot).toBe(
        JSON.stringify({ operationId: body.operationId, fingerprint: body.fingerprint })
      );
      kind = body.kind;
      pair = { operationId: body.operationId, fingerprint: body.fingerprint };
    } else {
      expect(body.operationId).toBe(pair?.operationId);
      expect(body.fingerprint).toBe(pair?.fingerprint);
      if (route === 'dispatch') {
        expect(body.kind).toBe(kind);
        expect(body.orderId).toBe(target.orderId);
        verdict = 'committed';
        if (loseDispatchResponse) throw new TypeError('Synthetic lost response');
        return response({
          ...pair,
          kind,
          workspaceId: target.workspaceId,
          memberId,
          ack: 'dispatched',
        });
      }
    }
    return response({ ...pair, kind, workspaceId: target.workspaceId, memberId, status: verdict });
  });
  const options: ApiClientOptions = {
    fetch: fetcher,
    auth: {
      usesBrowserCookies: false,
      getCookie: () => 'synthetic-cookie=1',
      captureRequestCurrent: () => {
        const opening = root.getSnapshot();
        return () => root.getSnapshot() === opening;
      },
    },
  };
  const client = createApiClient(baseUrl, options);
  const backend = createNativeRecoveryBackend({
    isAvailableAsync: async () => true,
    getItemAsync: async () => slot,
    setItemAsync: async (_key, raw) => {
      events.push('reserve');
      slot = raw;
    },
    deleteItemAsync: async () => {
      events.push('clear');
      slot = null;
    },
  });
  const shared = createSharedRootRecoveryAdapter({
    baseUrl,
    options,
    createStore: (reader) => createDeviceRecoveryStore(backend, reader),
    pairGuard: createRecoveryKnownPairGuard(),
    acknowledgments: new Set(),
  });
  let bridge: Bridge = null;
  const isOpeningCurrent = () => lifetime;
  const isStagedCurrent = () => staged;
  const isDispatchCurrent = () => dispatchAllowed;
  function Host() {
    bridge = useStagedFreshLedgerBridge({
      orderId: target.orderId,
      visitId: 'synthetic-order-visit',
      enabled: true,
      shared,
      connection: connection.proof,
      crypto: webcrypto,
      isOpeningCurrent,
      isStagedCurrent,
      isDispatchCurrent,
    });
    return (
      <PaymentCard
        order={order}
        target={target}
        permissions={target.permissions}
        registeredLedger={bridge}
      />
    );
  }
  async function mount() {
    const rendered = await render(
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={client}>
          <RootSessionDispatchProvider proof={proof} isCurrent={isRootCurrent}>
            <WorkspaceSelectionHostProvider client={client} sessionId={sessionId} isSettled>
              <WorkspaceProvider userId={target.userId} workspaces={workspaces} storage={storage}>
                <Host />
              </WorkspaceProvider>
            </WorkspaceSelectionHostProvider>
          </RootSessionDispatchProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    );
    await waitFor(() => expect(bridge?.getSnapshot().status).toBe('ready'));
    expect(capReads).toBe(1);
    return rendered;
  }
  return {
    mount,
    getBridge: () => bridge!,
    events,
    slot: () => slot,
    capReads: () => capReads,
    connection,
    refreshStarted,
    refreshGate,
    queryClient,
    holdRefresh: () => {
      held = true;
    },
    changeMember: () => {
      serverCapability = { ...capability, memberId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
    },
    restoreMember: () => {
      serverCapability = capability;
    },
    retireLifetime: () => {
      lifetime = false;
    },
    disableStage: () => {
      staged = false;
    },
    stopDispatch: () => {
      dispatchAllowed = false;
    },
    loseResponse: () => {
      loseDispatchResponse = true;
    },
  };
}
beforeEach(() => mockButtons.clear());

it.each(['payment', 'refund'] as const)(
  'actual mounted providers refresh canonical capability exactly once before %s reservation and use only fresh binding',
  async (kind) => {
    const f = fixture();
    const view = await f.mount();
    const initial = f.getBridge();
    const old = initial.getSnapshot();
    await fireEvent.changeText(screen.getByTestId(`ledger-${kind}-amount`), '10.50');
    const retained = mockButtons.get(kind === 'payment' ? 'Record payment' : 'Record refund')!;
    await fireEvent.press(screen.getByTestId(`ledger-${kind}-submit`));
    await waitFor(() => expect(f.getBridge().getSnapshot().status).toBe('committed'));
    expect(f.getBridge()).toBe(initial);
    expect(f.events).toEqual([
      'capabilities',
      'capabilities',
      'reserve',
      'prepare',
      'dispatch',
      'status',
      'clear',
    ]);
    expect(f.slot()).toBeNull();
    await act(async () => {
      retained();
      await initial.submit(old, target.orderId, { kind, method: 'upi', amountMinor: 200 });
    });
    expect(f.capReads()).toBe(2);
    expect(f.events.filter((e) => e === 'dispatch')).toHaveLength(1);
    await view.unmount();
    f.queryClient.clear();
  }
);

it('actual same-permission member replacement at refresh fails closed before reservation', async () => {
  const f = fixture();
  const view = await f.mount();
  f.changeMember();
  const bridge = f.getBridge();
  await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), '10');
  const retained = mockButtons.get('Record payment')!;
  await fireEvent.press(screen.getByTestId('ledger-payment-submit'));
  await waitFor(() => expect(bridge.getSnapshot().status).toBe('retired'));
  f.restoreMember();
  await act(async () => {
    retained();
  });
  expect(f.events).toEqual(['capabilities', 'capabilities']);
  expect(f.slot()).toBeNull();
  await view.unmount();
  f.queryClient.clear();
});

it('held actual refresh cannot reserve after connection ABA or repeated old callback', async () => {
  const f = fixture();
  const view = await f.mount();
  const bridge = f.getBridge();
  f.holdRefresh();
  await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), '10');
  const retained = mockButtons.get('Record payment')!;
  let send: ReturnType<typeof bridge.submit> = undefined;
  await act(async () => {
    send = bridge.submit(bridge.getSnapshot(), target.orderId, {
      kind: 'payment',
      method: 'upi',
      amountMinor: 1000,
    });
    await f.refreshStarted.promise;
  });
  await act(async () => {
    retained();
    f.connection.flap();
    f.refreshGate.resolve(undefined);
    await send;
  });
  expect(bridge.getSnapshot().status).toBe('retired');
  expect(f.events.filter((e) => ['reserve', 'prepare', 'dispatch'].includes(e))).toEqual([]);
  expect(f.slot()).toBeNull();
  await view.unmount();
  f.queryClient.clear();
});

it('dispatch rollback after an actual fresh lost response retains kindless status without another refresh', async () => {
  const f = fixture();
  const view = await f.mount();
  f.loseResponse();
  await fireEvent.changeText(screen.getByTestId('ledger-refund-amount'), '10');
  await fireEvent.press(screen.getByTestId('ledger-refund-submit'));
  const bridge = f.getBridge();
  await waitFor(() => expect(bridge.getSnapshot().status).toBe('blocked'));
  expect(f.slot()).not.toBeNull();
  f.stopDispatch();
  await fireEvent.press(screen.getByText('Check status'));
  await waitFor(() => expect(bridge.getSnapshot().status).toBe('committed'));
  expect(f.events).toEqual([
    'capabilities',
    'capabilities',
    'reserve',
    'prepare',
    'dispatch',
    'status',
    'clear',
  ]);
  expect(f.slot()).toBeNull();
  await view.unmount();
  f.queryClient.clear();
});

it('held positive actual refresh permits the original action only; retained presses neither replace controller nor start another read', async () => {
  const f = fixture();
  const view = await f.mount();
  const bridge = f.getBridge();
  f.holdRefresh();
  await fireEvent.changeText(screen.getByTestId('ledger-payment-amount'), '10');
  const retained = mockButtons.get('Record payment')!;
  let send: ReturnType<typeof bridge.submit> = undefined;
  await act(async () => {
    send = bridge.submit(bridge.getSnapshot(), target.orderId, {
      kind: 'payment',
      method: 'upi',
      amountMinor: 1000,
    });
    await f.refreshStarted.promise;
  });
  expect(bridge.getSnapshot().status).toBe('busy');
  expect(f.getBridge()).toBe(bridge);
  expect(f.events).toEqual(['capabilities', 'capabilities']);
  await act(async () => {
    retained();
    f.refreshGate.resolve(undefined);
    await send;
  });
  await waitFor(() => expect(bridge.getSnapshot().status).toBe('committed'));
  expect(f.getBridge()).toBe(bridge);
  expect(f.events).toEqual([
    'capabilities',
    'capabilities',
    'reserve',
    'prepare',
    'dispatch',
    'status',
    'clear',
  ]);
  await view.unmount();
  f.queryClient.clear();
});

it('a held fresh capability response cannot outlive the actual staged host unmount', async () => {
  const f = fixture();
  const view = await f.mount();
  const bridge = f.getBridge();
  f.holdRefresh();
  await fireEvent.changeText(screen.getByTestId('ledger-refund-amount'), '10');
  let send: ReturnType<typeof bridge.submit> = undefined;
  await act(async () => {
    send = bridge.submit(bridge.getSnapshot(), target.orderId, {
      kind: 'refund',
      method: 'upi',
      amountMinor: 1000,
    });
    await f.refreshStarted.promise;
  });
  await view.unmount();
  f.refreshGate.resolve(undefined);
  await send;
  expect(bridge.getSnapshot().status).toBe('retired');
  expect(f.events).toEqual(['capabilities', 'capabilities']);
  expect(f.slot()).toBeNull();
  f.queryClient.clear();
});
