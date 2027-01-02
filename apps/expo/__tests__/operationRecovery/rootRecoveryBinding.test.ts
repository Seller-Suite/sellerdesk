import { createApiClient, createOperationRecoveryClient } from '@repo/api-client';
import type { Permission, WorkspaceWriteCapabilities } from '@repo/contracts';

import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import {
  createRootRecoveryBinding,
  createRecoveryKnownPairGuard,
} from '@/operationRecovery/rootRecoveryBinding';
import { captureRootRecoveryOpening } from '@/operationRecovery/rootRecoveryOpening';
import { createDeviceRecoveryStore } from '@/operationRecovery/storage';
import { createNativeRecoveryBackend } from '@/operationRecovery/storageBackend.native';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { createFakeConnection } from '../utils/connectionFixture';

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only',
}));

const workspaceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const memberId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const userId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const sessionId = 'session-1';
const token = { operationId: '11111111-1111-4111-8111-111111111111', fingerprint: 'a'.repeat(64) };
const successor = {
  operationId: '22222222-2222-4222-8222-222222222222',
  fingerprint: 'b'.repeat(64),
};
const kind = 'manual_order_create' as const;
const permissions = [
  'orders.create',
  'orders.read',
  'orders.recordPayment',
  'orders.recordRefund',
  'products.write',
] as const;
const settled = {
  data: { user: { id: userId, emailVerified: true }, session: { id: sessionId, userId } },
  isPending: false,
  isRefetching: false,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture(permitted: readonly Permission[] = permissions) {
  let raw = settled;
  const root = createRootSessionAuthority({ get: () => raw, listen: () => () => undefined });
  const proof = root.getSnapshot();
  const baseUrl = 'https://example.invalid';
  const cookieStarted = deferred<void>();
  const cookie = deferred<string>();
  let held = false;
  let stage = true;
  let dispatch = true;
  let focus = true;
  let cap = true;
  const auth = {
    usesBrowserCookies: false,
    getCookie: () => {
      cookieStarted.resolve(undefined);
      return held ? cookie.promise : 'test-cookie=synthetic';
    },
    captureRequestCurrent: () => {
      const opening = root.getSnapshot();
      return () => root.getSnapshot() === opening;
    },
  };
  const fetcher = jest.fn(
    async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ ...token, status: 'committed', kind, workspaceId, memberId }), {
        status: 200,
        headers: { 'cache-control': 'private, no-store' },
      })
  );
  const client = createApiClient(baseUrl, { auth, fetch: fetcher });
  const sdk = createOperationRecoveryClient(baseUrl, { auth, fetch: fetcher });
  const selection = createWorkspaceSelectionProof();
  const actor = { userId, sessionId, client };
  const select = () => selection.commit(workspaceId, [...permitted].sort().join(','), actor);
  select();
  const connection = createFakeConnection();
  const capability: WorkspaceWriteCapabilities = {
    workspaceId,
    memberId,
    permissions: [...permitted],
    currency: 'INR',
    canCreateOrder: true,
    canCreateProduct: permitted.includes('products.write'),
    canAdjustStock: permitted.includes('products.write'),
  };
  const capture = (
    selectedKind: Parameters<typeof captureRootRecoveryOpening>[0]['kind'] | null = kind
  ) =>
    captureRootRecoveryOpening({
      root: { proof, isCurrent: (value) => root.getSnapshot() === value },
      selection: selection.proof,
      connection: connection.proof,
      client,
      capability,
      isCapabilityCurrent: (value) => cap && value === capability,
      isOpeningCurrent: () => focus,
      isStagedCurrent: () => stage,
      isDispatchCurrent: () => dispatch,
      kind: selectedKind ?? undefined,
    });
  let value: string | null = null;
  let holdReservation = false;
  const reservationStarted = deferred<void>();
  const reservation = deferred<void>();
  const backend = createNativeRecoveryBackend({
    isAvailableAsync: async () => true,
    getItemAsync: async () => value,
    setItemAsync: async (_key, next) => {
      reservationStarted.resolve(undefined);
      if (holdReservation) await reservation.promise;
      value = next;
    },
    deleteItemAsync: async () => {
      value = null;
    },
  });
  const pairGuard = createRecoveryKnownPairGuard();
  const bind = (opening = capture(), guard = pairGuard) =>
    opening &&
    createRootRecoveryBinding({
      opening,
      client: sdk,
      pairGuard: guard,
      createStore: (reader) => createDeviceRecoveryStore(backend, reader),
    });
  return {
    capture,
    bind,
    fetcher,
    connection,
    cookie,
    cookieStarted,
    reservationStarted,
    reservation,
    holdReservation: () => {
      holdReservation = true;
    },
    holdCookie: () => {
      held = true;
    },
    rootFlap: () => {
      raw = { ...settled, isRefetching: true };
      root.getSnapshot();
      raw = settled;
      root.getSnapshot();
    },
    selectionFlap: () => {
      selection.retire();
      select();
    },
    close: () => {
      focus = false;
    },
    retireCapability: () => {
      cap = false;
    },
    retireDispatch: () => {
      dispatch = false;
    },
    retireStage: () => {
      stage = false;
    },
    raw: () => value,
    forget: () => {
      value = null;
    },
    corrupt: () => {
      value = 'not-an-encrypted-pair';
    },
  };
}

it.each([
  'manual_order_create',
  'product_create',
  'stock_adjustment',
  'payment_record',
  'refund_record',
] as const)('captures %s independently with exact proof', (k) => {
  expect(fixture().capture(k)).toMatchObject({ kind: k, workspaceId, memberId, userId, sessionId });
});
it.each(['rootFlap', 'selectionFlap', 'close', 'retireCapability', 'retireStage'] as const)(
  'retires on %s before transport',
  async (change) => {
    const f = fixture();
    const binding = f.bind()!;
    expect(await binding.store.reserve(binding.opening, token)).toEqual({ status: 'reserved' });
    f[change]();
    await expect(binding.prepare(token)).rejects.toThrow();
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(f.raw()).toBe(JSON.stringify(token));
  }
);
it('does not infer staged authority from legacy capability; connection ABA retires', () => {
  const f = fixture();
  const opening = f.capture()!;
  f.connection.flap();
  expect(opening.isCurrent()).toBe(false);
  f.retireStage();
  expect(f.capture()).toBeNull();
});
it('holds native credentials and never dispatches from a retired opening', async () => {
  const f = fixture();
  const b = f.bind()!;
  await b.store.reserve(b.opening, token);
  f.holdCookie();
  const dispatched = b.prepare(token);
  await f.cookieStarted.promise;
  f.rootFlap();
  f.cookie.resolve('test-cookie=synthetic');
  await expect(dispatched).rejects.toThrow();
  expect(f.fetcher).not.toHaveBeenCalled();
  expect(f.raw()).toBe(JSON.stringify(token));
});
it('uses typed status on the exact local pair and clears only terminal exact receipt', async () => {
  const f = fixture();
  const b = f.bind()!;
  expect(await b.store.reserve(b.opening, token)).toEqual({ status: 'reserved' });
  expect(await b.prepare(token)).toMatchObject({ status: 'committed' });
  expect(f.raw()).toBe(JSON.stringify(token));
  expect(await b.store.reconcileAndClear(b.opening, successor)).toEqual({ status: 'blocked' });
  const malformed = { ...token, forbidden: 'synthetic extra field' };
  expect(await b.store.reconcileAndClear(b.opening, malformed)).toEqual({ status: 'blocked' });
  expect(await b.store.reconcileAndClear(b.opening, token)).toEqual({
    status: 'resolved',
    outcome: 'committed',
    kind,
  });
  expect(f.fetcher).toHaveBeenCalledTimes(2);
  expect(f.raw()).toBeNull();
});
it('restores pair in a fresh in-memory guard after restart and never prepares without a pair', async () => {
  const f = fixture();
  const b = f.bind()!;
  await expect(b.prepare(token)).rejects.toThrow();
  await b.store.reserve(b.opening, token);
  const restored = f.bind(f.capture(), createRecoveryKnownPairGuard())!;
  expect(await restored.store.readPending(restored.opening)).toEqual({ status: 'pending', token });
  // A normal kind-specific restored opening can have fresh write admission, but no reserve grant.
  expect(restored.opening.canPrepare()).toBe(true);
  expect(await restored.store.reserve(restored.opening, token)).toEqual({ status: 'occupied' });
  await expect(restored.prepare(token)).rejects.toThrow();
  expect(f.fetcher).not.toHaveBeenCalled();
  expect(await restored.store.reconcileAndClear(restored.opening, token)).toMatchObject({
    status: 'resolved',
  });
});
it.each(['forget', 'corrupt'] as const)(
  'blocks %s known token across subsequent binding, no new pair',
  async (change) => {
    const f = fixture();
    const b = f.bind()!;
    await b.store.reserve(b.opening, token);
    f[change]();
    const next = f.bind()!;
    expect(await next.store.readPending(next.opening)).toEqual({ status: 'blocked' });
    expect(await next.store.reserve(next.opening, successor)).toEqual({ status: 'blocked' });
    expect(await next.store.reconcileAndClear(next.opening, token)).toEqual({ status: 'blocked' });
    await expect(next.status(token)).rejects.toThrow();
    expect(f.fetcher).not.toHaveBeenCalled();
  }
);

it('a restored kind-less opening can inspect and fence only, never prepare a new writer or clear from the fence response', async () => {
  const f = fixture();
  const b = f.bind()!;
  await b.store.reserve(b.opening, token);
  const restored = f.bind(f.capture(null))!;
  await expect(restored.prepare(token)).rejects.toThrow();
  expect(f.fetcher).not.toHaveBeenCalled();
  expect(await restored.status(token)).toMatchObject({ status: 'committed', kind });
  expect(await restored.fence(token)).toMatchObject({ status: 'committed', kind });
  expect(f.raw()).toBe(JSON.stringify(token));
  expect(await restored.store.reconcileAndClear(restored.opening, token)).toMatchObject({
    status: 'resolved',
    kind,
  });
  expect(f.fetcher).toHaveBeenCalledTimes(3);
});

it('keeps exact status/clear available after new write admission retires', async () => {
  const f = fixture();
  const b = f.bind()!;
  await b.store.reserve(b.opening, token);
  f.retireDispatch();
  expect(b.opening.isCurrent()).toBe(true);
  expect(b.opening.canPrepare()).toBe(false);
  await expect(b.prepare(token)).rejects.toThrow();
  expect(await b.store.reconcileAndClear(b.opening, token)).toMatchObject({ status: 'resolved' });
  expect(await b.store.reserve(b.opening, successor)).toEqual({ status: 'blocked' });
  expect(f.fetcher).toHaveBeenCalledTimes(1);
});

function receiptResponse(value: unknown) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'cache-control': 'private, no-store' },
  });
}
it('kind-less status and explicit fence reject a different member or an unpermitted found kind', async () => {
  const f = fixture(['orders.create']);
  const b = f.bind()!;
  await b.store.reserve(b.opening, token);
  const restored = f.bind(f.capture(null))!;
  f.fetcher.mockImplementation(async () =>
    receiptResponse({ ...token, status: 'pending', kind: 'product_create', workspaceId, memberId })
  );
  await expect(restored.status(token)).rejects.toThrow();
  await expect(restored.fence(token)).rejects.toThrow();
  expect(f.fetcher).toHaveBeenCalledTimes(2);
  f.fetcher.mockImplementation(async () =>
    receiptResponse({
      ...token,
      status: 'committed',
      kind,
      workspaceId,
      memberId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    })
  );
  expect(await restored.store.reconcileAndClear(restored.opening, token)).toEqual({
    status: 'blocked',
  });
  expect(f.raw()).toBe(JSON.stringify(token));
});
it('kind-less explicit fence observes permitted pending status first, still available after dispatch disabled', async () => {
  const f = fixture();
  const b = f.bind()!;
  await b.store.reserve(b.opening, token);
  const restored = f.bind(f.capture(null))!;
  f.retireDispatch();
  f.fetcher.mockResolvedValueOnce(
    receiptResponse({ ...token, status: 'pending', kind, workspaceId, memberId })
  );
  f.fetcher.mockResolvedValueOnce(
    receiptResponse({ ...token, status: 'definitive_not_committed', kind, workspaceId, memberId })
  );
  expect(await restored.fence(token)).toMatchObject({ status: 'definitive_not_committed' });
  expect(String(f.fetcher.mock.calls[0]?.[0])).toContain('/status');
  expect(String(f.fetcher.mock.calls[1]?.[0])).toContain('/fence');
  expect(f.raw()).toBe(JSON.stringify(token));
});

it('consumes a same-binding fresh reserve grant exactly once before a rejected or lost prepare response', async () => {
  const f = fixture();
  const b = f.bind()!;
  expect(await b.store.reserve(b.opening, token)).toEqual({ status: 'reserved' });
  f.fetcher.mockRejectedValueOnce(new Error('synthetic lost response'));
  await expect(b.prepare(token)).rejects.toThrow();
  await expect(b.prepare(token)).rejects.toThrow();
  expect(f.fetcher).toHaveBeenCalledTimes(1);
  expect(f.raw()).toBe(JSON.stringify(token));
});
it('does not grant prepare after an occupied reserve from a second feature binding', async () => {
  const f = fixture();
  const b = f.bind()!;
  await b.store.reserve(b.opening, token);
  const successor = f.bind()!;
  expect(await successor.store.reserve(successor.opening, token)).toEqual({ status: 'occupied' });
  await expect(successor.prepare(token)).rejects.toThrow();
  expect(f.fetcher).not.toHaveBeenCalled();
  await b.prepare(token);
  await expect(b.prepare(token)).rejects.toThrow();
  expect(f.fetcher).toHaveBeenCalledTimes(1);
});
it('known-kind fence never mutates another permitted kind discovered in device slot', async () => {
  const f = fixture();
  const b = f.bind()!;
  await b.store.reserve(b.opening, token);
  f.fetcher.mockResolvedValueOnce(
    receiptResponse({ ...token, status: 'pending', kind: 'product_create', workspaceId, memberId })
  );
  await expect(b.fence(token)).rejects.toThrow();
  expect(f.fetcher).toHaveBeenCalledTimes(1);
  expect(String(f.fetcher.mock.calls[0]?.[0])).toContain('/status');
  expect(f.raw()).toBe(JSON.stringify(token));
  // Resolving/fencing invalidates any unused new-write grant.
  await expect(b.prepare(token)).rejects.toThrow();
  expect(f.fetcher).toHaveBeenCalledTimes(1);
});

it('does not grant prepare if the fresh native reserve retires during OS persistence', async () => {
  const f = fixture();
  const b = f.bind()!;
  f.holdReservation();
  const reserving = b.store.reserve(b.opening, token);
  await f.reservationStarted.promise;
  f.close();
  f.reservation.resolve(undefined);
  expect(await reserving).toEqual({ status: 'blocked' });
  await expect(b.prepare(token)).rejects.toThrow();
  expect(f.raw()).toBe(JSON.stringify(token));
  expect(f.fetcher).not.toHaveBeenCalled();
});
it('a status resolution supersedes a credential-held prepare without granting a second prepare', async () => {
  const f = fixture();
  const b = f.bind()!;
  await b.store.reserve(b.opening, token);
  f.holdCookie();
  const first = b.prepare(token);
  await f.cookieStarted.promise;
  const status = b.status(token);
  f.cookie.resolve('test-cookie=synthetic');
  await expect(first).rejects.toThrow();
  expect(await status).toMatchObject({ status: 'committed' });
  await expect(b.prepare(token)).rejects.toThrow();
  expect(f.fetcher).toHaveBeenCalledTimes(1);
  expect(String(f.fetcher.mock.calls[0]?.[0])).toContain('/status');
});
