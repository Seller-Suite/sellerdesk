import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  WorkspaceRole,
  type WorkspaceListItem,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useLayoutEffect } from 'react';
import type { GestureResponderEvent } from 'react-native';

import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
import { createStockAdjustmentPermissionKey } from '@/inventory/stockAdjustmentDraft';
import { FreshStockRecoveryHost } from '@/inventory/stockAdjustmentRecovery/freshStockRecoveryHost';
import { createRecoveryKnownPairGuard } from '@/operationRecovery/rootRecoveryBinding';
import { createSharedRootRecoveryAdapter } from '@/operationRecovery/sharedRootRecoveryAdapter';
import { createDeviceRecoveryStore, type RecoveryRecord } from '@/operationRecovery/storage';
import { useWorkspaceContext, WorkspaceProvider } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { createFakeConnection } from '../../utils/connectionFixture';
import { createMemoryStorage, createTestQueryClient } from '../../utils/shellTestProviders';

let mockRetainedSubmit: (() => void) | undefined;
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual<typeof import('@repo/ui')>('@repo/ui');
  const react = jest.requireActual<typeof import('react')>('react');
  return {
    ...actual,
    Button: (props: React.ComponentProps<typeof actual.Button>) => {
      if (props.label === 'Adjust stock') {
        const onPress = props.onPress;
        mockRetainedSubmit = onPress ? () => onPress({} as GestureResponderEvent) : undefined;
      }
      return react.createElement(actual.Button, props);
    },
  };
});
const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const workspaceId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const memberId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const variantId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const otherWorkspace = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const sessionId = 'session';
const baseUrl = 'https://registered.test';
const pair = {
  operationId: '11111111-1111-4111-8111-111111111111',
  fingerprint: 'a'.repeat(64),
};
const permissions = ['products.read', 'products.write'] as const;
const scope = { userId, workspaceId, sessionId, variantId, openId: 'stock-draft-opening' };
const permissionKey = createStockAdjustmentPermissionKey(permissions);
const stock = {
  ...scope,
  permissionKey,
  version: 3,
  onHand: 10,
  reserved: 3,
  available: 7,
  variantLabel: 'TEST Blue',
};
const capability: WorkspaceWriteCapabilities = {
  workspaceId,
  memberId,
  currency: 'INR',
  permissions: [...permissions],
  canCreateOrder: false,
  canCreateProduct: true,
  canAdjustStock: true,
};
const originalSession = {
  data: { user: { id: userId, emailVerified: true }, session: { id: sessionId, userId } },
  isPending: false,
  isRefetching: false,
};
let mockSession = originalSession;
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: { atoms: { session: { get: () => mockSession, listen: () => () => undefined } } },
  },
}));
beforeEach(() => {
  mockSession = originalSession;
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const endpoint = (step: string) => '/api/workspaces/' + workspaceId + '/operation-recovery/' + step;
const responseHeaders = {
  'Cache-Control': 'private, no-store',
  'Content-Type': 'application/json',
};

function fixture(web = true) {
  const connection = createFakeConnection();
  const root = createRootSessionAuthority({
    get: () => mockSession,
    listen: () => () => undefined,
  });
  const proof = root.getSnapshot();
  const rootCurrent = (candidate: typeof proof | undefined) => root.getSnapshot() === candidate;
  let capReads = 0;
  let holdFresh = false;
  let targetCurrent = true;
  let dispatchAllowed = true;
  let serverCap = capability;
  let serverStock = stock;
  let hostScope = scope;
  let hostStock = stock;
  let record: RecoveryRecord | null = null;
  let revision = 0;
  let select: ((value: string) => void) | undefined;
  const heldFreshStarted = deferred<void>();
  const heldFreshResponse = deferred<void>();
  const wire: { path: string; body: unknown }[] = [];
  let receiptStatus: 'pending' | 'committed' | 'definitive_not_committed' = 'pending';
  const auth = {
    usesBrowserCookies: web,
    getCookie: () => 'synthetic=only',
    captureRequestCurrent: () => {
      const captured = root.getSnapshot();
      return () => root.getSnapshot() === captured;
    },
  };
  const fetcher = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (path.endsWith('/write-capabilities')) {
      capReads++;
      if (capReads === 2 && holdFresh) {
        heldFreshStarted.resolve(undefined);
        await heldFreshResponse.promise;
      }
      return Response.json(serverCap);
    }
    wire.push({ path, body: await request.json() });
    const receipt = { ...pair, kind: 'stock_adjustment', workspaceId, memberId };
    if (path === endpoint('prepare'))
      return Response.json({ ...receipt, status: 'pending' }, { headers: responseHeaders });
    if (path === endpoint('dispatch')) {
      receiptStatus = 'committed';
      throw new Error('synthetic lost response');
    }
    if (path === endpoint('status'))
      return Response.json({ ...receipt, status: receiptStatus }, { headers: responseHeaders });
    throw new Error('Unexpected synthetic route: ' + path);
  });
  const options = { auth, fetch: fetcher };
  const client = createApiClient(baseUrl, options);
  const backend = {
    read: jest.fn(async () => record),
    reserveIfEmpty: jest.fn(async (raw: string, current: () => boolean) => {
      if (record || !current()) return false;
      record = { raw, revision: String(++revision) };
      return true;
    }),
    clearIfSame: jest.fn(async (expected: RecoveryRecord, current: () => boolean) => {
      if (record !== expected || !current()) return false;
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
    acknowledgments: new Set<string>(),
  });
  const workspaces: WorkspaceListItem[] = [
    {
      id: workspaceId,
      name: 'Synthetic A',
      timezone: 'Asia/Kolkata',
      role: WorkspaceRole.OWNER,
      permissions: [...permissions],
    },
    {
      id: otherWorkspace,
      name: 'Synthetic B',
      timezone: 'Asia/Kolkata',
      role: WorkspaceRole.OWNER,
      permissions: [...permissions],
    },
  ];
  const queryClient = createTestQueryClient();
  const { storage } = createMemoryStorage();
  const refresh = jest.fn();
  const onClose = jest.fn();
  const readFreshStock = jest.fn(async () => serverStock);
  const props = {
    adapter,
    scope,
    permissions,
    stock,
    connection: connection.proof,
    isHostCurrent: () => targetCurrent,
    isStagedCurrent: () => targetCurrent,
    isDispatchCurrent: () => dispatchAllowed,
    readFreshStock,
    onRefreshStock: refresh,
    onClose,
    testDependencies: {
      hashRequest: jest.fn(async () => 'b'.repeat(64)),
      createToken: jest.fn(async () => pair),
    },
  };
  function SelectedHost() {
    const context = useWorkspaceContext();
    useLayoutEffect(() => {
      select = context.selectWorkspace;
    }, [context.selectWorkspace]);
    return <FreshStockRecoveryHost {...props} scope={hostScope} stock={hostStock} />;
  }
  const tree = () => (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={client}>
          <RootSessionDispatchProvider proof={proof} isCurrent={rootCurrent}>
            <WorkspaceSelectionHostProvider client={client} sessionId={sessionId} isSettled>
              <WorkspaceProvider userId={userId} workspaces={workspaces} storage={storage}>
                <SelectedHost />
              </WorkspaceProvider>
            </WorkspaceSelectionHostProvider>
          </RootSessionDispatchProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
  return {
    tree,
    queryClient,
    wire,
    backend,
    createStore,
    refresh,
    readFreshStock,
    reads: () => capReads,
    record: () => record,
    heldFreshStarted,
    heldFreshResponse,
    holdCapability: () => {
      holdFresh = true;
    },
    settleNotCommitted: () => {
      receiptStatus = 'definitive_not_committed';
    },
    gateOff: () => {
      dispatchAllowed = false;
    },
    connectionFlap: () => connection.flap(),
    targetRetire: () => {
      targetCurrent = false;
    },
    selectFlap: () => {
      select?.(otherWorkspace);
      select?.(workspaceId);
    },
    rootFlap: () => {
      mockSession = { ...originalSession, isRefetching: true };
      root.getSnapshot();
      mockSession = originalSession;
      root.getSnapshot();
    },
    replaceMember: () => {
      serverCap = { ...capability, memberId: variantId };
    },
    switchTarget: () => {
      hostScope = { ...scope, variantId: otherWorkspace };
      hostStock = { ...stock, ...hostScope };
    },
    replaceDisplayedStock: () => {
      hostStock = { ...stock, version: 4, onHand: 9, available: 6 };
    },
    restoreTargetStock: () => {
      hostScope = scope;
      hostStock = stock;
    },
    changeStock: () => {
      serverStock = { ...stock, version: 4, onHand: 9, available: 6 };
    },
  };
}
async function enterDraft() {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Adjust stock' })).toBeDisabled());
  await fireEvent.changeText(screen.getByTestId('stockAdjustmentQuantityInput'), '-2');
  await fireEvent.changeText(screen.getByTestId('stockAdjustmentReasonInput'), 'Damaged packing');
}
const press = (label: string) => fireEvent.press(screen.getByRole('button', { name: label }));
async function flush(callback: () => void) {
  await act(async () => {
    callback();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it.each([true, false])(
  'mounted actual canonical hook refreshes once and fresh captured stock action dispatches exactly once (web=%s)',
  async (web) => {
    const f = fixture(web);
    f.holdCapability();
    const v = await render(f.tree());
    await enterDraft();
    expect(f.reads()).toBe(1);
    expect(f.createStore).toHaveBeenCalledTimes(1); // local inspection only
    await press('Adjust stock');
    await f.heldFreshStarted.promise;
    expect(f.reads()).toBe(2);
    expect(f.backend.reserveIfEmpty).not.toHaveBeenCalled();
    expect(f.wire).toEqual([]);
    expect(f.createStore).toHaveBeenCalledTimes(1);
    await flush(() => f.heldFreshResponse.resolve(undefined));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
    );
    expect(f.reads()).toBe(2); // never refresh canonical proof after grant
    expect(f.createStore).toHaveBeenCalledTimes(2); // one exact writer binding
    expect(f.readFreshStock).toHaveBeenCalledTimes(2);
    expect(f.backend.reserveIfEmpty).toHaveBeenCalledTimes(1);
    expect(f.wire.map((x) => x.path)).toEqual([endpoint('prepare'), endpoint('dispatch')]);
    expect(f.wire[1]?.body).toEqual({
      ...pair,
      kind: 'stock_adjustment',
      expectedMemberId: memberId,
      variantId,
      input: { quantity: -2, reason: 'Damaged packing' },
    });
    expect(JSON.parse(f.record()!.raw)).toEqual(pair);
    f.gateOff();
    await press('Check recovery status');
    await waitFor(() => expect(f.refresh).toHaveBeenCalledTimes(1));
    expect(f.reads()).toBe(2);
    expect(f.wire.map((x) => x.path)).toEqual([
      endpoint('prepare'),
      endpoint('dispatch'),
      endpoint('status'),
    ]);
    expect(f.record()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
    await v.unmount();
    f.queryClient.clear();
  }
);

it.each(['root', 'selection', 'connection', 'target', 'draft', 'member'] as const)(
  'actual held capability action refuses %s replacement/ABA before any reserve',
  async (mode) => {
    const f = fixture();
    f.holdCapability();
    const v = await render(f.tree());
    await enterDraft();
    await press('Adjust stock');
    await f.heldFreshStarted.promise;
    if (mode === 'draft') {
      await fireEvent.changeText(screen.getByTestId('stockAdjustmentQuantityInput'), '-3');
    } else {
      await flush(() => {
        if (mode === 'root') f.rootFlap();
        if (mode === 'selection') f.selectFlap();
        if (mode === 'connection') f.connectionFlap();
        if (mode === 'target') f.targetRetire();
        if (mode === 'member') f.replaceMember();
      });
    }
    await flush(() => f.heldFreshResponse.resolve(undefined));
    expect(f.backend.reserveIfEmpty).not.toHaveBeenCalled();
    expect(f.wire).toEqual([]);
    expect(f.record()).toBeNull();
    expect(f.refresh).not.toHaveBeenCalled();
    await v.unmount();
    f.queryClient.clear();
  }
);

it('fresh current capability alone cannot submit a different authoritative stock version', async () => {
  const f = fixture();
  const v = await render(f.tree());
  await enterDraft();
  f.changeStock();
  await press('Adjust stock');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
  );
  expect(f.reads()).toBe(2);
  expect(f.readFreshStock).toHaveBeenCalledTimes(1);
  expect(f.backend.reserveIfEmpty).not.toHaveBeenCalled();
  expect(f.wire).toEqual([]);
  expect(f.record()).toBeNull();
  await v.unmount();
  f.queryClient.clear();
});

it('new-write admission retirement after prepare leaves exact pair and current status resolution', async () => {
  const f = fixture(false);
  const held = deferred<typeof stock>();
  const started = deferred<void>();
  f.readFreshStock
    .mockImplementationOnce(async () => stock)
    .mockImplementationOnce(async () => {
      started.resolve(undefined);
      return held.promise;
    });
  const v = await render(f.tree());
  await enterDraft();
  await press('Adjust stock');
  await started.promise;
  expect(f.wire.map((x) => x.path)).toEqual([endpoint('prepare')]);
  expect(f.record()).not.toBeNull();
  f.gateOff();
  await flush(() => held.resolve(stock));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
  );
  expect(f.wire.map((x) => x.path)).toEqual([endpoint('prepare')]);
  expect(f.reads()).toBe(2);
  f.settleNotCommitted();
  await press('Check recovery status');
  await waitFor(() => expect(f.refresh).toHaveBeenCalledTimes(1));
  expect(f.wire.map((x) => x.path)).toEqual([endpoint('prepare'), endpoint('status')]);
  expect(f.record()).toBeNull();
  await v.unmount();
  f.queryClient.clear();
});

it.each(['target', 'stock'] as const)(
  'committed %s A-B-A while actual canonical refresh is held cannot resurrect the original draft action',
  async (mode) => {
    const f = fixture();
    f.holdCapability();
    const v = await render(f.tree());
    await enterDraft();
    await press('Adjust stock');
    await f.heldFreshStarted.promise;
    if (mode === 'target') f.switchTarget();
    else f.replaceDisplayedStock();
    await v.rerender(f.tree());
    f.restoreTargetStock();
    await v.rerender(f.tree());
    await flush(() => f.heldFreshResponse.resolve(undefined));
    expect(f.backend.reserveIfEmpty).not.toHaveBeenCalled();
    expect(f.wire).toEqual([]);
    expect(f.record()).toBeNull();
    await v.unmount();
    f.queryClient.clear();
  }
);

it('retained old draft submit cannot even refresh capability after a same-opening edit', async () => {
  const f = fixture();
  const v = await render(f.tree());
  await enterDraft();
  const old = mockRetainedSubmit!;
  await fireEvent.changeText(screen.getByTestId('stockAdjustmentQuantityInput'), '-3');
  await fireEvent.changeText(screen.getByTestId('stockAdjustmentReasonInput'), 'New reason');
  await flush(old);
  expect(f.reads()).toBe(1);
  expect(f.wire).toEqual([]);
  expect(f.backend.reserveIfEmpty).not.toHaveBeenCalled();
  await press('Adjust stock');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Check recovery status' })).toBeEnabled()
  );
  expect(f.wire[1]?.body).toMatchObject({ input: { quantity: -3, reason: 'New reason' } });
  expect(f.reads()).toBe(2);
  await v.unmount();
  f.queryClient.clear();
});
