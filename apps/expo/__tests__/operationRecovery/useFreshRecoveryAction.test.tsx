import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  WorkspaceRole,
  type WorkspaceListItem,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
import {
  useFreshRecoveryAction,
  type FreshRecoveryActionInput,
} from '@/operationRecovery/useFreshRecoveryAction';
import { useWorkspaceContext, WorkspaceProvider } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';
import { createFakeConnection } from '../utils/connectionFixture';
import { createMemoryStorage, createTestQueryClient } from '../utils/shellTestProviders';

const userId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const sessionId = 'synthetic-session';
const settled = {
  data: { user: { id: userId, emailVerified: true }, session: { id: sessionId, userId } },
  isPending: false,
  isRefetching: false,
};
let mockSession = settled;
const mockListeners = new Set<() => void>();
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
const capability: WorkspaceWriteCapabilities = {
  workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  memberId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  permissions: ['orders.create', 'products.write', 'orders.recordPayment', 'orders.recordRefund'],
  currency: 'INR',
  canCreateOrder: true,
  canCreateProduct: true,
  canAdjustStock: true,
};
const workspace: WorkspaceListItem = {
  id: capability.workspaceId,
  name: 'TEST ONLY A',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: capability.permissions,
};
const other = { ...workspace, id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: 'TEST ONLY B' };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function setup({ writes = true }: { writes?: boolean } = {}) {
  mockSession = settled;
  let dispatchEnabled = writes;
  let featureGeneration = 0;
  let stage = true;
  const root = createRootSessionAuthority({
    get: () => mockSession,
    listen: (listener) => {
      mockListeners.add(listener);
      return () => mockListeners.delete(listener);
    },
  });
  const stopRoot = root.subscribe(() => undefined);
  const proof = root.getSnapshot();
  const rootCurrent = (candidate: typeof proof | undefined) => root.getSnapshot() === candidate;
  const connection = createFakeConnection();
  const queryClient = createTestQueryClient();
  const { storage } = createMemoryStorage();
  let serverCapability = {
    ...capability,
    canCreateOrder: writes,
    canCreateProduct: writes,
    canAdjustStock: writes,
  };
  let held:
    | {
        started: ReturnType<typeof deferred<void>>;
        result: ReturnType<typeof deferred<WorkspaceWriteCapabilities>>;
      }
    | undefined;
  const fetcher = jest.fn(async (url: RequestInfo | URL) => {
    if (!String(url).includes('/write-capabilities')) throw new Error('Unmapped synthetic request');
    const h = held;
    if (h) {
      held = undefined;
      h.started.resolve(undefined);
      return Response.json(await h.result.promise);
    }
    return Response.json(serverCapability);
  });
  const client = createApiClient('https://synthetic.invalid', { fetch: fetcher });
  const workspaces = [workspace, other];
  const Wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={client}>
        <RootSessionDispatchProvider proof={proof} isCurrent={rootCurrent}>
          <WorkspaceSelectionHostProvider client={client} sessionId={sessionId} isSettled>
            <WorkspaceProvider userId={userId} workspaces={workspaces} storage={storage}>
              {children}
            </WorkspaceProvider>
          </WorkspaceSelectionHostProvider>
        </RootSessionDispatchProvider>
      </ApiClientProvider>
    </QueryClientProvider>
  );
  const rendered = await renderHook(
    () => ({
      begin: useFreshRecoveryAction(),
      context: useWorkspaceContext(),
      controller: useWorkspaceWriteCapabilities({
        enabled: true,
        visitId: 'TEST ONLY visit',
        connection: connection.proof,
      }),
    }),
    { wrapper: Wrapper }
  );
  await waitFor(() => expect(rendered.result.current.controller.capability).not.toBeNull());
  function input(
    purpose: 'dispatch' | 'resolve' = 'dispatch',
    kind: FreshRecoveryActionInput['kind'] = 'stock_adjustment'
  ): FreshRecoveryActionInput {
    const { controller } = rendered.result.current;
    if (!controller.capability) throw new Error('No current proof');
    const target = featureGeneration;
    const base = {
      capability: controller.capability,
      isCapabilityCurrent: controller.isCurrent,
      refreshCapability: controller.refresh,
      connection: connection.proof,
      isOpeningCurrent: () => target === featureGeneration,
      isStagedCurrent: () => stage,
      isDispatchCurrent: () => dispatchEnabled,
    };
    return purpose === 'resolve' ? { ...base, purpose, kind } : { ...base, purpose, kind: kind! };
  }
  return {
    ...rendered,
    input,
    fetcher,
    connection,
    serverValue: () => serverCapability,
    holdRefresh() {
      const next = { started: deferred<void>(), result: deferred<WorkspaceWriteCapabilities>() };
      held = next;
      return {
        started: next.started.promise,
        release: (value = serverCapability) => next.result.resolve(value),
      };
    },
    rootFlap() {
      mockSession = { ...settled, isRefetching: true };
      mockListeners.forEach((listener) => listener());
      mockSession = settled;
      mockListeners.forEach((listener) => listener());
    },
    selectionFlap() {
      rendered.result.current.context.selectWorkspace(other.id);
      rendered.result.current.context.selectWorkspace(workspace.id);
    },
    targetFlap() {
      featureGeneration += 2;
    },
    disableWrites() {
      dispatchEnabled = false;
    },
    retireStage() {
      stage = false;
    },
    async cleanup() {
      await rendered.unmount();
      stopRoot();
      queryClient.clear();
      mockListeners.clear();
    },
  };
}

it('actual canonical capability refresh retires old proof but preserves original action lifetime and admits exact fresh serial once', async () => {
  const f = await setup();
  const initial = f.input();
  const action = f.result.current.begin(initial)!;
  expect(action.isLifetimeCurrent()).toBe(true);
  const h = f.holdRefresh();
  const count = f.fetcher.mock.calls.length;
  let result!: ReturnType<typeof action.refresh>;
  await act(async () => {
    result = action.refresh();
    await h.started;
    expect(initial.isCapabilityCurrent(initial.capability)).toBe(false);
    expect(action.isLifetimeCurrent()).toBe(true);
  });
  let fresh: Awaited<typeof result>;
  await act(async () => {
    h.release();
    fresh = await result;
  });
  expect(fresh!).toMatchObject({
    kind: 'stock_adjustment',
    memberId: capability.memberId,
    workspaceId: capability.workspaceId,
  });
  expect(fresh!.canPrepare()).toBe(true);
  expect(fresh!.isCurrent()).toBe(true);
  expect(initial.isCapabilityCurrent(initial.capability)).toBe(false);
  expect(f.fetcher).toHaveBeenCalledTimes(count + 1);
  expect(await action.refresh()).toBeNull();
  expect(f.fetcher).toHaveBeenCalledTimes(count + 1);
  // A later external capability refresh retires the fresh write proof; no grant is rebound.
  await act(async () => {
    expect(await f.result.current.controller.refresh()).not.toBeNull();
  });
  expect(fresh!.isCurrent()).toBe(false);
  expect(fresh!.canPrepare()).toBe(false);
  expect(action.isLifetimeCurrent()).toBe(true);
  action.retire();
  expect(action.isLifetimeCurrent()).toBe(false);
  await f.cleanup();
});

it.each(['rootFlap', 'selectionFlap', 'targetFlap', 'connectionFlap', 'retireStage'] as const)(
  'cannot recapture a fresh capability across original %s during held read',
  async (change) => {
    const f = await setup();
    const action = f.result.current.begin(f.input())!;
    const h = f.holdRefresh();
    let result!: ReturnType<typeof action.refresh>;
    await act(async () => {
      result = action.refresh();
      await h.started;
    });
    await act(async () => {
      if (change === 'connectionFlap') f.connection.flap();
      else f[change]();
      expect(action.isLifetimeCurrent()).toBe(false);
      h.release();
      expect(await result).toBeNull();
    });
    expect(action.isLifetimeCurrent()).toBe(false);
    await f.cleanup();
  }
);

it('fresh actual read refuses same-permission replacement member and cannot recover old action by returning original member', async () => {
  const f = await setup();
  const action = f.result.current.begin(f.input())!;
  const h = f.holdRefresh();
  let result!: ReturnType<typeof action.refresh>;
  await act(async () => {
    result = action.refresh();
    await h.started;
  });
  await act(async () => {
    h.release({ ...f.serverValue(), memberId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' });
    expect(await result).toBeNull();
  });
  expect(action.isLifetimeCurrent()).toBe(false);
  expect(await action.refresh()).toBeNull();
  expect(f.result.current.controller.capability).toBeNull();
  await f.cleanup();
});

it('same original scope but changed currency or new write admission disabled during read blocks prepare', async () => {
  for (const changed of ['currency', 'gate'] as const) {
    const f = await setup();
    const action = f.result.current.begin(f.input())!;
    const h = f.holdRefresh();
    let result!: ReturnType<typeof action.refresh>;
    await act(async () => {
      result = action.refresh();
      await h.started;
    });
    await act(async () => {
      if (changed === 'gate') f.disableWrites();
      h.release(changed === 'currency' ? { ...f.serverValue(), currency: 'USD' } : f.serverValue());
      expect(await result).toBeNull();
    });
    expect(action.isLifetimeCurrent()).toBe(false);
    await f.cleanup();
  }
});

it('explicit resolve purpose refreshes real permission proof with dispatch disabled and never permits new write', async () => {
  const f = await setup({ writes: false });
  expect(f.result.current.begin(f.input())).toBeNull();
  const action = f.result.current.begin(f.input('resolve', 'stock_adjustment'))!;
  let fresh: Awaited<ReturnType<typeof action.refresh>>;
  await act(async () => {
    fresh = await action.refresh();
  });
  expect(fresh!.kind).toBe('stock_adjustment');
  expect(fresh!.isCurrent()).toBe(true);
  expect(fresh!.canResolveKind('stock_adjustment')).toBe(true);
  expect(fresh!.canPrepare()).toBe(false);
  // A kind-less restoration is also explicitly read/resolve-only.
  const next = f.result.current.begin({
    ...f.input('resolve'),
    purpose: 'resolve',
    kind: undefined,
  })!;
  let restored: Awaited<ReturnType<typeof next.refresh>>;
  await act(async () => {
    restored = await next.refresh();
  });
  expect(restored!.kind).toBeUndefined();
  expect(restored!.isCurrent()).toBe(true);
  expect(restored!.canPrepare()).toBe(false);
  expect(fresh!.isCurrent()).toBe(false);
  await f.cleanup();
});

it('retained begin and action cannot refresh after provider unmount', async () => {
  const f = await setup();
  const input = f.input();
  const begin = f.result.current.begin;
  const action = begin(input)!;
  await f.cleanup();
  expect(action.isLifetimeCurrent()).toBe(false);
  expect(await action.refresh()).toBeNull();
  expect(begin(input)).toBeNull();
});

it('a newer explicit action invalidates an earlier retained action before any refresh', async () => {
  const f = await setup();
  const count = f.fetcher.mock.calls.length;
  const older = f.result.current.begin(f.input())!;
  const newer = f.result.current.begin(f.input())!;
  expect(older.isLifetimeCurrent()).toBe(false);
  expect(await older.refresh()).toBeNull();
  expect(f.fetcher).toHaveBeenCalledTimes(count);
  await act(async () => expect((await newer.refresh())?.canPrepare()).toBe(true));
  expect(f.fetcher).toHaveBeenCalledTimes(count + 1);
  await f.cleanup();
});

it('explicit resolve-purpose is never a write admission even when new writes are enabled', async () => {
  const f = await setup();
  const action = f.result.current.begin(f.input('resolve', 'stock_adjustment'))!;
  await act(async () => {
    const fresh = await action.refresh();
    expect(fresh?.canResolveKind('stock_adjustment')).toBe(true);
    expect(fresh?.canPrepare()).toBe(false);
  });
  await f.cleanup();
});

it('authoritative permission-fingerprint change during refresh cannot produce a new opening', async () => {
  const f = await setup();
  const action = f.result.current.begin(f.input())!;
  const h = f.holdRefresh();
  let result!: ReturnType<typeof action.refresh>;
  await act(async () => {
    result = action.refresh();
    await h.started;
    h.release({
      ...f.serverValue(),
      permissions: f
        .serverValue()
        .permissions.filter((permission) => permission !== 'orders.create'),
      canCreateOrder: false,
    });
    expect(await result).toBeNull();
  });
  expect(action.isLifetimeCurrent()).toBe(false);
  await f.cleanup();
});
