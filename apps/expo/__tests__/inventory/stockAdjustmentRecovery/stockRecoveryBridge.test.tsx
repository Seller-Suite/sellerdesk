import { createApiClient } from '@repo/api-client';
import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import { createStockAdjustmentPermissionKey } from '@/inventory/stockAdjustmentDraft';
import {
  createStockRecoveryBridge,
  StagedStockRecoveryHost,
} from '@/inventory/stockAdjustmentRecovery/stockRecoveryBridge';
import { createRecoveryKnownPairGuard } from '@/operationRecovery/rootRecoveryBinding';
import { captureRootRecoveryOpening } from '@/operationRecovery/rootRecoveryOpening';
import { createSharedRootRecoveryAdapter } from '@/operationRecovery/sharedRootRecoveryAdapter';
import { createDeviceRecoveryStore, type RecoveryRecord } from '@/operationRecovery/storage';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { createFakeConnection } from '../../utils/connectionFixture';

const baseUrl = 'https://registered.test';
const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const workspaceId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const memberId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const variantId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const sessionId = 'session';
const pair = {
  operationId: '11111111-1111-4111-8111-111111111111',
  fingerprint: 'a'.repeat(64),
};
const permissions = ['products.read', 'products.write'] as const;
const kind = 'stock_adjustment' as const;
const headers = { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

function fixture(web = false) {
  const session = {
    data: { user: { id: userId, emailVerified: true }, session: { id: sessionId, userId } },
    isPending: false,
    isRefetching: false,
  };
  let authValue = session;
  const root = createRootSessionAuthority({ get: () => authValue, listen: () => () => undefined });
  let dispatchAllowed = true;
  let capabilityCurrent = true;
  let heldCookie = false;
  let dispatchAck = false;
  let clearSharedAckOnStatus = false;
  let holdStatus = false;
  const statusStarted = deferred<void>();
  const statusRelease = deferred<void>();
  let receiptStatus: 'pending' | 'committed' | 'definitive_not_committed' = 'pending';
  let record: RecoveryRecord | null = null;
  let revision = 0;
  const ackMemory = new Set<string>();
  const cookieStarted = deferred<void>();
  const cookie = deferred<string>();
  const getCookie = jest.fn(() => {
    // The prepare request acquires credentials first. Hold only the registered dispatch.
    if (heldCookie && getCookie.mock.calls.length === 2) {
      cookieStarted.resolve(undefined);
      return cookie.promise;
    }
    return 'synthetic=only';
  });
  const auth = {
    usesBrowserCookies: web,
    getCookie,
    captureRequestCurrent: () => {
      const captured = root.getSnapshot();
      return () => root.getSnapshot() === captured;
    },
  };
  const wire: {
    path: string;
    body: unknown;
    cookie: string | null;
    credentials?: RequestCredentials;
  }[] = [];
  const fetcher = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    const body = await request.json();
    wire.push({
      path,
      body,
      cookie: request.headers.get('cookie'),
      credentials: init?.credentials,
    });
    const receipt = { ...pair, kind, workspaceId, memberId };
    expect(init?.cache).toBe('no-store');
    expect(request.method).toBe('POST');
    if (path === '/api/workspaces/' + workspaceId + '/operation-recovery/prepare')
      return Response.json({ ...receipt, status: 'pending' }, { headers });
    if (path === '/api/workspaces/' + workspaceId + '/operation-recovery/dispatch') {
      if (!dispatchAck) {
        receiptStatus = 'committed';
        throw new Error('synthetic lost response');
      }
      return Response.json({ ...receipt, ack: 'dispatched' }, { headers });
    }
    if (path === '/api/workspaces/' + workspaceId + '/operation-recovery/status') {
      if (clearSharedAckOnStatus) ackMemory.clear();
      if (holdStatus) {
        statusStarted.resolve(undefined);
        await statusRelease.promise;
      }
      return Response.json({ ...receipt, status: receiptStatus }, { headers });
    }
    throw new Error('Unexpected transport: ' + path);
  });
  const options = { auth, fetch: fetcher };
  const client = createApiClient(baseUrl, options);
  const connection = createFakeConnection();
  const selection = createWorkspaceSelectionProof();
  selection.commit(workspaceId, [...permissions].sort().join(','), { userId, sessionId, client });
  const capability: WorkspaceWriteCapabilities = {
    workspaceId,
    memberId,
    currency: 'INR',
    permissions: [...permissions],
    canCreateOrder: false,
    canCreateProduct: true,
    canAdjustStock: true,
  };
  function opening(selectedKind: typeof kind | 'product_create' = kind) {
    return captureRootRecoveryOpening({
      root: { proof: root.getSnapshot(), isCurrent: (proof) => root.getSnapshot() === proof },
      selection: selection.proof,
      connection: connection.proof,
      client,
      capability,
      isCapabilityCurrent: (value) => capabilityCurrent && value === capability,
      isOpeningCurrent: () => true,
      isStagedCurrent: () => true,
      isDispatchCurrent: () => dispatchAllowed,
      kind: selectedKind,
    });
  }
  const backend = {
    read: jest.fn(async () => record),
    reserveIfEmpty: jest.fn(async (raw: string, current: () => boolean) => {
      if (record || !current()) return false;
      record = { raw, revision: String(++revision) };
      return true;
    }),
    clearIfSame: jest.fn(async (expected: RecoveryRecord, current: () => boolean) => {
      if (expected !== record || !current()) return false;
      record = null;
      return true;
    }),
  };
  const createStore = jest.fn((reader: Parameters<typeof createDeviceRecoveryStore>[1]) =>
    createDeviceRecoveryStore(backend, reader)
  );
  const adapter = createSharedRootRecoveryAdapter({
    baseUrl,
    options,
    createStore,
    pairGuard: createRecoveryKnownPairGuard(),
    acknowledgments: ackMemory,
  });
  function context(openId = 'stock-opening') {
    const scope = { userId, workspaceId, sessionId, variantId, openId };
    const permissionKey = createStockAdjustmentPermissionKey(permissions);
    return {
      active: true,
      client,
      scope,
      permissions,
      capability: { ...scope, enabled: true as const, permissionKey },
      stock: {
        ...scope,
        permissionKey,
        version: 3,
        onHand: 10,
        reserved: 3,
        available: 7,
        variantLabel: 'TEST Blue',
      },
      refreshBeforeSubmit: jest.fn(async () => true),
    };
  }
  const testDependencies = {
    hashRequest: jest.fn(async () => 'b'.repeat(64)),
    createToken: jest.fn(async () => pair),
  };
  function bridge(openId = 'stock-opening') {
    return createStockRecoveryBridge({
      adapter,
      opening: opening(),
      context: context(openId),
      testDependencies,
    });
  }
  return {
    bridge,
    adapter,
    context,
    opening,
    testDependencies,
    wire,
    fetcher,
    getCookie,
    createStore,
    getRecord: () => record,
    deleteRecord: () => {
      record = null;
    },
    retireCapability: () => {
      capabilityCurrent = false;
    },
    gateOff: () => {
      dispatchAllowed = false;
    },
    holdDispatchCookie: () => {
      heldCookie = true;
    },
    ackDispatch: () => {
      dispatchAck = true;
    },
    setReceiptStatus: (value: typeof receiptStatus) => {
      receiptStatus = value;
    },
    clearSharedAck: () => {
      clearSharedAckOnStatus = true;
    },
    rootFlap: () => {
      authValue = { ...session, isRefetching: true };
      root.getSnapshot();
      authValue = session;
      root.getSnapshot();
    },
    cookieStarted,
    cookie,
    holdStatus: () => {
      holdStatus = true;
    },
    statusStarted,
    statusRelease,
  };
}
async function mount(bridge: ReturnType<typeof createStockRecoveryBridge>) {
  const refresh = jest.fn();
  const onClose = jest.fn();
  const view = await render(
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <StagedStockRecoveryHost bridge={bridge} onClose={onClose} onRefreshStock={refresh} />
    </ThemeModeProvider>
  );
  return { ...view, refresh, onClose };
}
async function typeDraft() {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Adjust stock' })).toBeDisabled());
  await fireEvent.changeText(screen.getByTestId('stockAdjustmentQuantityInput'), '-2');
  await fireEvent.changeText(screen.getByTestId('stockAdjustmentReasonInput'), 'Damaged packing');
}
const press = (label: string) => fireEvent.press(screen.getByRole('button', { name: label }));
const endpoint = (step: string) => '/api/workspaces/' + workspaceId + '/operation-recovery/' + step;

it.each([true, false])(
  'actual staged stock host uses registered SDK only and resolves lost response (web=%s)',
  async (web) => {
    const f = fixture(web);
    const bridge = f.bridge();
    expect(bridge).not.toBeNull();
    const v = await mount(bridge);
    await typeDraft();
    await press('Adjust stock');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
    );
    expect(f.createStore).toHaveBeenCalledTimes(1);
    expect(f.wire.map((x) => x.path)).toEqual([endpoint('prepare'), endpoint('dispatch')]);
    expect(f.wire[0]?.body).toEqual({ ...pair, kind, expectedMemberId: memberId });
    expect(f.wire[1]?.body).toEqual({
      ...pair,
      kind,
      expectedMemberId: memberId,
      variantId,
      input: { quantity: -2, reason: 'Damaged packing' },
    });
    expect(JSON.parse(f.getRecord()!.raw)).toEqual(pair);
    expect(v.refresh).not.toHaveBeenCalled();
    f.gateOff();
    await press('Check recovery status');
    await waitFor(() => expect(v.refresh).toHaveBeenCalledTimes(1));
    expect(f.wire.map((x) => x.path)).toEqual([
      endpoint('prepare'),
      endpoint('dispatch'),
      endpoint('status'),
    ]);
    expect(f.wire[2]?.body).toEqual({ ...pair, expectedMemberId: memberId });
    expect(f.getRecord()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
    expect(f.wire.map((x) => x.cookie)).toEqual(Array(3).fill(web ? null : 'synthetic=only'));
    expect(f.wire.map((x) => x.credentials)).toEqual(Array(3).fill(web ? 'include' : 'omit'));
    if (web) expect(f.getCookie).not.toHaveBeenCalled();
  }
);

it('held native registered dispatch credential retires with new-write admission, but status still works', async () => {
  const f = fixture();
  f.holdDispatchCookie();
  const v = await mount(f.bridge());
  await typeDraft();
  await press('Adjust stock');
  await f.cookieStarted.promise;
  f.gateOff();
  f.cookie.resolve('synthetic=only');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
  );
  expect(f.wire.map((x) => x.path)).toEqual([endpoint('prepare')]);
  expect(JSON.parse(f.getRecord()!.raw)).toEqual(pair);
  f.setReceiptStatus('definitive_not_committed');
  await press('Check recovery status');
  await waitFor(() => expect(v.refresh).toHaveBeenCalledTimes(1));
  expect(f.wire.map((x) => x.path)).toEqual([endpoint('prepare'), endpoint('status')]);
  expect(f.getRecord()).toBeNull();
});

it('feature pure ACK validator blocks contradictory terminal even if synthetic common ACK memory cleared', async () => {
  const f = fixture(true);
  f.ackDispatch();
  f.setReceiptStatus('definitive_not_committed');
  f.clearSharedAck();
  const v = await mount(f.bridge());
  await typeDraft();
  await press('Adjust stock');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
  );
  expect(f.wire.map((x) => x.path)).toEqual([
    endpoint('prepare'),
    endpoint('dispatch'),
    endpoint('status'),
  ]);
  expect(f.getRecord()).not.toBeNull();
  expect(v.refresh).not.toHaveBeenCalled();
  f.setReceiptStatus('committed');
  await press('Check recovery status');
  await waitFor(() => expect(v.refresh).toHaveBeenCalledTimes(1));
  expect(f.getRecord()).toBeNull();
});

it('same runtime shared pair guard blocks a vanished known token across separate stock bridges', async () => {
  const f = fixture(true);
  const original = await mount(f.bridge());
  await typeDraft();
  await press('Adjust stock');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
  );
  await original.unmount();
  f.deleteRecord();
  await mount(f.bridge('new'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
  );
  expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
  await press('Check recovery status');
  expect(f.wire.map((x) => x.path)).toEqual([endpoint('prepare'), endpoint('dispatch')]);
  expect(f.createStore).toHaveBeenCalledTimes(2);
});

it('wrong root kind/actor and retired captured authority fail binding without any store/transport', () => {
  const f = fixture();
  expect(
    createStockRecoveryBridge({
      adapter: f.adapter,
      opening: f.opening('product_create'),
      context: f.context(),
    })
  ).toBeNull();
  const context = f.context();
  expect(
    createStockRecoveryBridge({
      adapter: f.adapter,
      opening: f.opening(),
      context: { ...context, scope: { ...context.scope, userId: memberId } },
    })
  ).toBeNull();
  const opening = f.opening();
  f.rootFlap();
  expect(createStockRecoveryBridge({ adapter: f.adapter, opening, context })).toBeNull();
  expect(f.createStore).not.toHaveBeenCalled();
  expect(f.fetcher).not.toHaveBeenCalled();
});

it('late terminal status after actual root ABA cannot clear the old pair or refresh the retired host', async () => {
  const f = fixture(true);
  const v = await mount(f.bridge());
  await typeDraft();
  await press('Adjust stock');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
  );
  f.holdStatus();
  await press('Check recovery status');
  await f.statusStarted.promise;
  f.rootFlap();
  await act(async () => {
    f.statusRelease.resolve(undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await waitFor(() =>
    expect(f.wire.map((x) => x.path)).toEqual([
      endpoint('prepare'),
      endpoint('dispatch'),
      endpoint('status'),
    ])
  );
  expect(f.getRecord()).not.toBeNull();
  expect(v.refresh).not.toHaveBeenCalled();
});

it('fresh stock/admission proof that retires captured canonical authority cannot reserve or send', async () => {
  const f = fixture(true);
  const context = f.context();
  const fresh = jest.fn(async () => {
    f.retireCapability();
    return true;
  });
  const bridge = createStockRecoveryBridge({
    adapter: f.adapter,
    opening: f.opening(),
    context: { ...context, refreshBeforeSubmit: fresh },
    testDependencies: f.testDependencies,
  });
  const v = await mount(bridge);
  await typeDraft();
  await press('Adjust stock');
  await waitFor(() => expect(fresh).toHaveBeenCalledTimes(1));
  expect(f.getRecord()).toBeNull();
  expect(f.fetcher).not.toHaveBeenCalled();
  expect(v.refresh).not.toHaveBeenCalled();
});
