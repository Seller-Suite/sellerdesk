import { createApiClient, type ApiClientOptions } from '@repo/api-client';
import type {
  OperationRecoveryKind,
  OperationRecoveryToken,
  Permission,
  WorkspaceWriteCapabilities,
} from '@repo/contracts';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import { createRecoveryKnownPairGuard } from '@/operationRecovery/rootRecoveryBinding';
import { captureRootRecoveryOpening } from '@/operationRecovery/rootRecoveryOpening';
import { createSharedRootRecoveryAdapter } from '@/operationRecovery/sharedRootRecoveryAdapter';
import { createDeviceRecoveryStore } from '@/operationRecovery/storage';
import { createNativeRecoveryBackend } from '@/operationRecovery/storageBackend.native';
import { createStagedLedgerRootBridge } from '@/orders/ledgerRecovery/stagedLedgerRootBridge';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';

import { PaymentCard } from '../../../../../packages/orders/src/components/paymentCard';
import {
  buildOrderDetail,
  buildOrderTarget,
} from '../../../../../packages/orders/__tests__/utils/orderFixtures';
import { createFakeConnection } from '../../utils/connectionFixture';

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only',
}));

const { webcrypto } = jest.requireActual<{ webcrypto: Crypto }>('node:crypto');
const baseTarget = buildOrderTarget();
const memberId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const sessionId = 'synthetic-session';
const order = buildOrderDetail({
  payment: { paidMinor: 50000, refundedMinor: 0, netPaidMinor: 50000, remainingMinor: 60790 },
});
type Body = OperationRecoveryToken & {
  expectedMemberId: string;
  kind?: OperationRecoveryKind;
  orderId?: string;
  input?: unknown;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture(permissions: readonly Permission[] = baseTarget.permissions) {
  const target = { ...baseTarget, permissions };
  const root = createRootSessionAuthority({
    get: () => ({
      data: {
        user: { id: target.userId, emailVerified: true },
        session: { id: sessionId, userId: target.userId },
      },
      isPending: false,
      isRefetching: false,
    }),
    listen: () => () => undefined,
  });
  const proof = root.getSnapshot();
  const connection = createFakeConnection();
  const selection = createWorkspaceSelectionProof();
  let staged = true;
  let dispatchAllowed = true;
  let generation = 0;
  let slot: string | null = null;
  let kind: OperationRecoveryKind = 'payment_record';
  let pair: OperationRecoveryToken | undefined;
  let verdict: 'pending' | 'committed' | 'definitive_not_committed' = 'pending';
  let loseDispatchResponse = true;
  let held = false;
  const cookieStarted = deferred<void>();
  const cookie = deferred<string>();
  const requests: { route: string; body: Body }[] = [];
  const baseUrl = 'https://synthetic-ledger-registered.invalid';
  const fetcher = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const route = String(url).split('/').at(-1)!;
    if (!['prepare', 'dispatch', 'status', 'fence'].includes(route) || init?.method !== 'POST')
      throw new Error('Unmapped synthetic request');
    expect(String(url)).toContain(`/workspaces/${target.workspaceId}/operation-recovery/`);
    expect(init.cache).toBe('no-store');
    const body = JSON.parse(String(init.body)) as Body;
    expect(body.expectedMemberId).toBe(memberId);
    requests.push({ route, body });
    if (route === 'prepare') {
      expect(slot).toBe(
        JSON.stringify({ operationId: body.operationId, fingerprint: body.fingerprint })
      );
      kind = body.kind!;
      pair = { operationId: body.operationId, fingerprint: body.fingerprint };
      verdict = 'pending';
    } else {
      expect(body.operationId).toBe(pair?.operationId);
      expect(body.fingerprint).toBe(pair?.fingerprint);
      if (route === 'dispatch') {
        expect(body.orderId).toBe(target.orderId);
        expect(body.kind).toBe(kind);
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
      if (route === 'fence') {
        expect(verdict).toBe('pending');
        verdict = 'definitive_not_committed';
      }
    }
    return response({ ...pair, kind, workspaceId: target.workspaceId, memberId, status: verdict });
  });
  function response(body: unknown) {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'cache-control': 'private, no-store' },
    });
  }
  const options: ApiClientOptions = {
    fetch: fetcher,
    auth: {
      usesBrowserCookies: false,
      getCookie: () => {
        if (held) {
          cookieStarted.resolve(undefined);
          return cookie.promise;
        }
        return 'test-cookie=synthetic';
      },
      captureRequestCurrent: () => {
        const current = root.getSnapshot();
        return () => root.getSnapshot() === current;
      },
    },
  };
  const client = createApiClient(baseUrl, options);
  selection.commit(target.workspaceId, [...permissions].sort().join(','), {
    userId: target.userId,
    sessionId,
    client,
  });
  const capability: WorkspaceWriteCapabilities = {
    workspaceId: target.workspaceId,
    memberId,
    permissions: [...permissions],
    currency: 'INR',
    canCreateOrder: permissions.includes('orders.create'),
    canCreateProduct: false,
    canAdjustStock: false,
  };
  const backend = createNativeRecoveryBackend({
    isAvailableAsync: async () => true,
    getItemAsync: async () => slot,
    setItemAsync: async (_key, value) => {
      slot = value;
    },
    deleteItemAsync: async () => {
      slot = null;
    },
  });
  // Actual shared root adapter and typed SDK; only the platform OS and HTTP are synthetic.
  const shared = createSharedRootRecoveryAdapter({
    baseUrl,
    options,
    createStore: (read) => createDeviceRecoveryStore(backend, read),
    pairGuard: createRecoveryKnownPairGuard(),
    acknowledgments: new Set<string>(),
  })!;
  function open() {
    const exactGeneration = generation;
    return createStagedLedgerRootBridge({
      orderId: target.orderId,
      crypto: webcrypto,
      shared,
      capture: (input) =>
        captureRootRecoveryOpening({
          ...input,
          root: { proof, isCurrent: (value) => root.getSnapshot() === value },
          selection: selection.proof,
          client,
        }),
      input: {
        connection: connection.proof,
        capability,
        isCapabilityCurrent: (value) => value === capability,
        isOpeningCurrent: () => generation === exactGeneration,
        isStagedCurrent: () => staged,
        isDispatchCurrent: () => dispatchAllowed,
      },
    })!;
  }
  return {
    open,
    target,
    requests,
    connection,
    fetcher,
    cookieStarted,
    cookie,
    slot: () => slot,
    erase: () => {
      slot = null;
    },
    retire: () => {
      generation++;
    },
    stopDispatch: () => {
      dispatchAllowed = false;
    },
    disableStage: () => {
      staged = false;
    },
    holdCookie: () => {
      held = true;
    },
    keepAck: () => {
      loseDispatchResponse = false;
    },
    setVerdict: (value: typeof verdict) => {
      verdict = value;
    },
    setKind: (value: typeof kind) => {
      kind = value;
    },
  };
}
type Bridge = ReturnType<ReturnType<typeof fixture>['open']>;
async function mount(f: ReturnType<typeof fixture>, bridge: Bridge | null) {
  return render(
    <PaymentCard
      order={order}
      target={f.target}
      permissions={f.target.permissions}
      registeredLedger={bridge}
    />
  );
}

it.each(['payment', 'refund'] as const)(
  'actual staged PaymentCard sends one scoped typed %s and resolves lost response only via exact receipt',
  async (kind) => {
    const f = fixture();
    const bridge = f.open();
    await mount(f, bridge);
    await waitFor(() => expect(bridge.getSnapshot().status).toBe('ready'));
    await fireEvent.changeText(screen.getByTestId(`ledger-${kind}-amount`), '10.50');
    await fireEvent.changeText(screen.getByTestId(`ledger-${kind}-reference`), ' TEST-ONLY ');
    await fireEvent.press(screen.getByTestId(`ledger-${kind}-submit`));
    await waitFor(() => expect(bridge.getSnapshot().status).toBe('blocked'));
    expect(f.requests.map((call) => call.route)).toEqual(['prepare', 'dispatch']);
    expect(f.requests[1]?.body).toMatchObject({
      kind: `${kind}_record`,
      orderId: f.target.orderId,
      input: { kind, amountMinor: 1050, method: 'upi', reference: 'TEST-ONLY' },
    });
    expect(Object.keys(JSON.parse(f.slot()!)).sort()).toEqual(['fingerprint', 'operationId']);
    f.stopDispatch();
    await fireEvent.press(screen.getByText('Check status'));
    await waitFor(() => expect(bridge.getSnapshot().status).toBe('committed'));
    expect(f.requests.map((call) => call.route)).toEqual(['prepare', 'dispatch', 'status']);
    expect(f.slot()).toBeNull();
  }
);

it('actual root connection ABA retires held credential before any SDK wire dispatch', async () => {
  const f = fixture();
  const bridge = f.open();
  await bridge.inspect();
  f.holdCookie();
  const send = bridge.submit(bridge.getSnapshot(), f.target.orderId, {
    kind: 'payment',
    method: 'upi',
    amountMinor: 200,
  });
  await f.cookieStarted.promise;
  f.connection.flap();
  f.cookie.resolve('test-cookie=synthetic');
  await send;
  expect(bridge.getSnapshot().status).toBe('retired');
  expect(f.requests).toHaveLength(0);
  expect(f.slot()).not.toBeNull();
});

it('same actual root shared guard blocks known-pair disappearance across separate ledger bridges', async () => {
  const f = fixture();
  const first = f.open();
  await first.inspect();
  await first.submit(first.getSnapshot(), f.target.orderId, {
    kind: 'payment',
    method: 'upi',
    amountMinor: 200,
  });
  expect(f.slot()).not.toBeNull();
  first.retire();
  f.retire();
  f.erase();
  const second = f.open();
  await second.inspect();
  expect(second.getSnapshot().status).toBe('blocked');
  await second.resolve(second.getSnapshot(), true);
  await second.submit(second.getSnapshot(), f.target.orderId, {
    kind: 'refund',
    method: 'upi',
    amountMinor: 200,
  });
  expect(f.requests.map((r) => r.route)).toEqual(['prepare', 'dispatch']);
});

it('restored kindless bridge cannot fence contradictory already-acknowledged pending status', async () => {
  const f = fixture();
  // Observe a private typed ACK, but independent status contradicts terminal commit.
  f.keepAck();
  const original = f.open();
  await original.inspect();
  const fetcher = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async (url, init) => {
    const response = await fetcher(url, init);
    if (String(url).endsWith('/dispatch')) f.setVerdict('pending');
    return response;
  });
  await original.submit(original.getSnapshot(), f.target.orderId, {
    kind: 'payment',
    method: 'upi',
    amountMinor: 200,
  });
  expect(original.getSnapshot().status).toBe('blocked');
  expect(f.slot()).not.toBeNull();
  original.retire();
  f.retire();
  const restored = f.open();
  await restored.inspect();
  await restored.resolve(restored.getSnapshot(), true);
  expect(restored.getSnapshot().status).toBe('blocked');
  expect(f.requests.some((call) => call.route === 'fence')).toBe(false);
  expect(f.slot()).not.toBeNull();
  f.setVerdict('committed');
  await restored.resolve(restored.getSnapshot());
  expect(restored.getSnapshot().status).toBe('committed');
  expect(f.slot()).toBeNull();
});

it('kind-specific capability admission never uses the opposite kind or ordinary legacy form', async () => {
  const f = fixture(['orders.read', 'orders.recordRefund']);
  const bridge = f.open();
  await mount(f, bridge);
  await waitFor(() => expect(bridge.getSnapshot().status).toBe('ready'));
  expect(screen.queryByTestId('ledger-payment-submit')).toBeNull();
  expect(bridge.canSubmit('payment')).toBe(false);
  expect(bridge.canSubmit('refund')).toBe(true);
  await act(async () =>
    bridge.submit(bridge.getSnapshot(), f.target.orderId, {
      kind: 'payment',
      method: 'upi',
      amountMinor: 200,
    })
  );
  expect(f.requests).toHaveLength(0);
  await fireEvent.changeText(screen.getByTestId('ledger-refund-amount'), '10');
  await fireEvent.press(screen.getByTestId('ledger-refund-submit'));
  await waitFor(() => expect(bridge.getSnapshot().status).toBe('blocked'));
  expect(f.requests.map((r) => r.route)).toEqual(['prepare', 'dispatch']);
  expect(f.requests[1]?.body.kind).toBe('refund_record');
});

it('explicit seller fence of an unacknowledged pending ledger receipt uses the same kindless restore binding', async () => {
  const f = fixture();
  const bridge = f.open();
  await bridge.inspect();
  await bridge.submit(bridge.getSnapshot(), f.target.orderId, {
    kind: 'refund',
    method: 'upi',
    amountMinor: 200,
  });
  f.setVerdict('pending');
  await bridge.resolve(bridge.getSnapshot(), true);
  expect(bridge.getSnapshot().status).toBe('discarded');
  expect(f.requests.filter((call) => call.route === 'fence')).toHaveLength(1);
  expect(f.requests.filter((call) => call.route === 'dispatch')).toHaveLength(1);
  expect(f.requests.filter((call) => call.route === 'status').length).toBeGreaterThan(1);
  expect(f.slot()).toBeNull();
});

it('retiring staged bridge while its kindless store status waits for native credentials prevents dispatch and clearance', async () => {
  const f = fixture();
  const bridge = f.open();
  await bridge.inspect();
  await bridge.submit(bridge.getSnapshot(), f.target.orderId, {
    kind: 'payment',
    method: 'upi',
    amountMinor: 200,
  });
  expect(bridge.getSnapshot().status).toBe('blocked');
  f.holdCookie();
  const resolution = bridge.resolve(bridge.getSnapshot());
  await f.cookieStarted.promise;
  bridge.retire();
  f.cookie.resolve('test-cookie=synthetic');
  await resolution;
  expect(bridge.getSnapshot().status).toBe('retired');
  expect(f.requests.map((call) => call.route)).toEqual(['prepare', 'dispatch']);
  expect(f.slot()).not.toBeNull();
});

it('kindless restore cannot fence or clear a receipt attested to an unrelated writer kind', async () => {
  const f = fixture();
  const original = f.open();
  await original.inspect();
  await original.submit(original.getSnapshot(), f.target.orderId, {
    kind: 'payment',
    method: 'upi',
    amountMinor: 200,
  });
  original.retire();
  f.retire();
  f.setKind('product_create');
  f.setVerdict('pending');
  const restored = f.open();
  await restored.inspect();
  await restored.resolve(restored.getSnapshot(), true);
  expect(restored.getSnapshot().status).toBe('blocked');
  expect(f.requests.some((call) => call.route === 'fence')).toBe(false);
  expect(f.slot()).not.toBeNull();
});
