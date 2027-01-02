import { createApiClient, type ApiClientOptions } from '@repo/api-client';
import {
  permissionsForRole,
  WorkspaceRole,
  type OperationRecoveryKind,
  type OperationRecoveryResponse,
  type OperationRecoveryToken,
  type RegisteredWriterCommand,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';

import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import { createRecoveryKnownPairGuard } from '@/operationRecovery/rootRecoveryBinding';
import { captureRootRecoveryOpening } from '@/operationRecovery/rootRecoveryOpening';
import { createSharedRootRecoveryAdapter } from '@/operationRecovery/sharedRootRecoveryAdapter';
import { createDeviceRecoveryStore } from '@/operationRecovery/storage';
import { createNativeRecoveryBackend } from '@/operationRecovery/storageBackend.native';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';

import { createOperationRecoveryRoutes } from '../../../api/src/modules/operationRecovery/routes';
import { createRegisteredWriterRoutes } from '../../../api/src/modules/operationRecovery/registeredWriterRoutes';
import { createFakeConnection } from '../utils/connectionFixture';

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only',
}));

const workspaceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const memberId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const userId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const target = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const sessionId = 'session-test-only';
const token = { operationId: '11111111-1111-4111-8111-111111111111', fingerprint: 'a'.repeat(64) };
const other = { operationId: '22222222-2222-4222-8222-222222222222', fingerprint: 'b'.repeat(64) };
const commands: RegisteredWriterCommand[] = [
  {
    kind: 'manual_order_create',
    input: {
      customerId: target,
      fulfilmentMethod: 'pickup',
      lines: [{ variantId: target, quantity: 1 }],
    },
  },
  { kind: 'product_create', input: { name: 'TEST ONLY', variants: [{ salePriceMinor: 100 }] } },
  { kind: 'stock_adjustment', variantId: target, input: { quantity: 1, reason: 'TEST ONLY' } },
  {
    kind: 'payment_record',
    orderId: target,
    input: { kind: 'payment', amountMinor: 100, method: 'upi' },
  },
  {
    kind: 'refund_record',
    orderId: target,
    input: { kind: 'refund', amountMinor: 100, method: 'upi' },
  },
];
const stock = commands[2]!;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup() {
  const settled = {
    data: { user: { id: userId, emailVerified: true }, session: { id: sessionId, userId } },
    isPending: false,
    isRefetching: false,
  };
  let session = settled;
  const root = createRootSessionAuthority({ get: () => session, listen: () => () => undefined });
  const proof = root.getSnapshot();
  let dispatchEnabled = true;
  let resolutionEnabled = true;
  let cookieHeld = false;
  let loseResponse: 'prepare' | 'dispatch' | undefined;
  let cookieState = deferred<string>();
  let cookieStarted = deferred<void>();
  const auth = {
    usesBrowserCookies: false,
    getCookie: () => {
      cookieStarted.resolve(undefined);
      return cookieHeld ? cookieState.promise : 'synthetic=only';
    },
    captureRequestCurrent: () => {
      const captured = root.getSnapshot();
      return () => root.getSnapshot() === captured;
    },
  };
  let receipt: OperationRecoveryResponse | undefined;
  const reply = (payload: OperationRecoveryToken): OperationRecoveryResponse =>
    receipt &&
    receipt.operationId === payload.operationId &&
    receipt.fingerprint === payload.fingerprint
      ? receipt
      : { ...payload, status: 'unknown' };
  const user = { id: userId, name: 'TEST ONLY', role: 'user' };
  const getSessionUser = async (headers: Headers) =>
    headers.get('cookie') === 'synthetic=only' ? user : null;
  const findMembership = async (w: string, u: string) =>
    w === workspaceId && u === userId ? { memberId, role: WorkspaceRole.OWNER } : null;
  const db = {} as Parameters<typeof createOperationRecoveryRoutes>[0]['db'];
  const prepareService = jest.fn(
    async (
      _db: typeof db,
      _actor: unknown,
      kind: OperationRecoveryKind,
      pair: OperationRecoveryToken
    ) => {
      if (!receipt) receipt = { ...pair, kind, workspaceId, memberId, status: 'pending' };
      return reply(pair);
    }
  );
  const fenceService = jest.fn(
    async (_db: typeof db, _actor: unknown, pair: OperationRecoveryToken) => {
      const found = reply(pair);
      if (found.status === 'pending') receipt = { ...found, status: 'definitive_not_committed' };
      return reply(pair);
    }
  );
  const writerService = jest.fn(
    async (
      _db: typeof db,
      _actor: unknown,
      command: Parameters<Parameters<typeof createRegisteredWriterRoutes>[0]['dispatch']>[2]
    ) => {
      const found = reply(command);
      if (found.status !== 'pending' || found.kind !== command.kind)
        throw new Error('Synthetic writer unavailable');
      receipt = { ...found, status: 'committed' };
    }
  );
  const recovery = createOperationRecoveryRoutes({
    db,
    getSessionUser,
    findMembership,
    enabled: true,
    // Only these five synthetic registered writer kinds are enabled in this fixture.
    isPrepareKindEnabled: (kind) => commands.some((command) => command.kind === kind),
    prepareOperation: prepareService,
    readOperationStatus: async (_db, _actor, pair) => reply(pair),
    fenceOperation: fenceService,
  });
  const writer = createRegisteredWriterRoutes({
    db,
    getSessionUser,
    findMembership,
    enabled: true,
    isKindEnabled: () => true,
    dispatch: writerService,
  });
  const routes: string[] = [];
  const fetcher = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const route = new URL(req.url).pathname.split('/').at(-1)!;
    routes.push(route);
    expect(new URL(req.url).search).toBe('');
    expect(init?.cache).toBe('no-store');
    const response = await (route === 'dispatch' ? writer.request(req) : recovery.request(req));
    if (loseResponse === route) {
      loseResponse = undefined;
      throw new Error('TEST ONLY response lost');
    }
    return response;
  });
  const options: ApiClientOptions = { auth, fetch: fetcher };
  const client = createApiClient('https://synthetic.invalid', options);
  const selection = createWorkspaceSelectionProof();
  const permissions = permissionsForRole(WorkspaceRole.OWNER);
  selection.commit(workspaceId, [...permissions].sort().join(','), { userId, sessionId, client });
  const capability: WorkspaceWriteCapabilities = {
    workspaceId,
    memberId,
    permissions,
    currency: 'INR',
    canCreateOrder: true,
    canCreateProduct: true,
    canAdjustStock: true,
  };
  const connection = createFakeConnection();
  let raw: string | null = null;
  const backend = createNativeRecoveryBackend({
    isAvailableAsync: async () => true,
    getItemAsync: async () => raw,
    setItemAsync: async (_key, value) => {
      raw = value;
    },
    deleteItemAsync: async () => {
      raw = null;
    },
  });
  const adapter = createSharedRootRecoveryAdapter({
    baseUrl: 'https://synthetic.invalid',
    options,
    pairGuard: createRecoveryKnownPairGuard(),
    acknowledgments: new Set(),
    createStore: (reader) => createDeviceRecoveryStore(backend, reader),
  })!;
  const capture = (kind?: OperationRecoveryKind) =>
    captureRootRecoveryOpening({
      root: { proof, isCurrent: (value) => root.getSnapshot() === value },
      selection: selection.proof,
      connection: connection.proof,
      client,
      capability,
      isCapabilityCurrent: (value) => value === capability,
      isOpeningCurrent: () => true,
      isStagedCurrent: () => resolutionEnabled,
      isDispatchCurrent: () => dispatchEnabled,
      kind,
    })!;
  return {
    adapter,
    capture,
    routes,
    writerService,
    prepareService,
    fenceService,
    fetcher,
    raw: () => raw,
    lose: (route: 'prepare' | 'dispatch') => {
      loseResponse = route;
    },
    forceReceipt: (next: OperationRecoveryResponse) => {
      receipt = next;
    },
    disableWrites: () => {
      dispatchEnabled = false;
    },
    disableAll: () => {
      resolutionEnabled = false;
    },
    holdCookie: () => {
      cookieHeld = true;
      cookieState = deferred<string>();
      cookieStarted = deferred<void>();
      return {
        started: cookieStarted.promise,
        release: () => cookieState.resolve('synthetic=only'),
      };
    },
    flapRoot: () => {
      session = { ...settled, isRefetching: true };
      root.getSnapshot();
      session = settled;
      root.getSnapshot();
    },
  };
}

it.each(commands)('connects actual typed SDK and Hono routes for $kind', async (command) => {
  const f = setup();
  const opening = f.capture(command.kind);
  const observations: string[] = [];
  const b = f.adapter.open(opening, (_scope, _token, receipt) => {
    observations.push(receipt.status);
    return true;
  })!;
  expect(await b.store.reserve(opening, token)).toEqual({ status: 'reserved' });
  expect(f.raw()).toBe(JSON.stringify(token));
  expect(await b.prepare(token)).toMatchObject({ status: 'pending', kind: command.kind });
  expect(await b.dispatch(token, command)).toEqual({
    ...token,
    ack: 'dispatched',
    workspaceId,
    memberId,
    kind: command.kind,
  });
  expect(f.raw()).toBe(JSON.stringify(token));
  await expect(b.dispatch(token, command)).rejects.toThrow();
  expect(await b.store.reconcileAndClear(opening, token)).toMatchObject({
    status: 'resolved',
    outcome: 'committed',
  });
  expect(f.raw()).toBeNull();
  expect(f.routes).toEqual(['prepare', 'dispatch', 'status']);
  expect(observations).toEqual(['pending', 'committed']);
  expect(f.writerService).toHaveBeenCalledTimes(1);
});
it('lost prepare or dispatch cannot authorize replay; restored exact pair reconciles only', async () => {
  for (const lost of ['prepare', 'dispatch'] as const) {
    const f = setup(),
      opening = f.capture(stock.kind),
      b = f.adapter.open(opening)!;
    await b.store.reserve(opening, token);
    f.lose(lost);
    if (lost === 'prepare') await expect(b.prepare(token)).rejects.toThrow();
    else {
      await b.prepare(token);
      await expect(b.dispatch(token, stock)).rejects.toThrow();
    }
    await expect(b.prepare(token)).rejects.toThrow();
    await expect(b.dispatch(token, stock)).rejects.toThrow();
    const replacement = f.adapter.open(f.capture(stock.kind))!;
    expect(await replacement.store.reserve(replacement.opening, token)).toEqual({
      status: 'occupied',
    });
    await expect(replacement.prepare(token)).rejects.toThrow();
    await expect(replacement.dispatch(token, stock)).rejects.toThrow();
    expect(await replacement.store.reconcileAndClear(replacement.opening, token)).toMatchObject({
      status: lost === 'prepare' ? 'pending' : 'resolved',
    });
    expect(f.writerService).toHaveBeenCalledTimes(lost === 'prepare' ? 0 : 1);
  }
});
it('ACK contradiction stays blocked across feature binding replacement and prevents any fence', async () => {
  const f = setup(),
    opening = f.capture(stock.kind),
    b = f.adapter.open(opening)!;
  await b.store.reserve(opening, token);
  await b.prepare(token);
  await b.dispatch(token, stock);
  const replacement = f.adapter.open(f.capture())!;
  f.forceReceipt({
    ...token,
    kind: stock.kind,
    workspaceId,
    memberId,
    status: 'definitive_not_committed',
  });
  expect(await replacement.store.reconcileAndClear(replacement.opening, token)).toEqual({
    status: 'blocked',
  });
  expect(f.raw()).toBe(JSON.stringify(token));
  f.forceReceipt({ ...token, kind: stock.kind, workspaceId, memberId, status: 'pending' });
  await expect(replacement.fence(token)).rejects.toThrow();
  expect(f.fenceService).not.toHaveBeenCalled();
  expect(f.raw()).toBe(JSON.stringify(token));
});
it('kind-less restore observes pending kind with feature validator before fence; no dispatch grant while writes off', async () => {
  const f = setup(),
    opening = f.capture(stock.kind),
    b = f.adapter.open(opening)!;
  await b.store.reserve(opening, token);
  await b.prepare(token);
  f.disableWrites();
  await expect(b.dispatch(token, stock)).rejects.toThrow();
  const denied = f.adapter.open(
    f.capture(),
    (_scope, _token, receipt) => receipt.status === 'unknown' || receipt.kind === 'payment_record'
  )!;
  await expect(denied.fence(token)).rejects.toThrow();
  expect(f.fenceService).not.toHaveBeenCalled();
  expect(f.raw()).toBe(JSON.stringify(token));
  const restored = f.adapter.open(f.capture())!;
  await expect(restored.prepare(token)).rejects.toThrow();
  expect(await restored.fence(token)).toMatchObject({ status: 'definitive_not_committed' });
  expect(f.fenceService).toHaveBeenCalledTimes(1);
  expect(f.raw()).toBe(JSON.stringify(token));
  expect(await restored.store.reconcileAndClear(restored.opening, token)).toMatchObject({
    status: 'resolved',
  });
});
it('held native writer credential retires on root ABA; stale grant does not dispatch', async () => {
  const f = setup(),
    opening = f.capture(stock.kind),
    b = f.adapter.open(opening)!;
  await b.store.reserve(opening, token);
  await b.prepare(token);
  const cookie = f.holdCookie();
  const dispatched = b.dispatch(token, stock);
  await cookie.started;
  f.flapRoot();
  cookie.release();
  await expect(dispatched).rejects.toThrow();
  expect(f.writerService).not.toHaveBeenCalled();
  expect(f.raw()).toBe(JSON.stringify(token));
});
it('cannot use a mismatched pair or command, and passive status supersedes pending dispatch admission', async () => {
  const f = setup(),
    opening = f.capture(stock.kind),
    b = f.adapter.open(opening)!;
  await b.store.reserve(opening, token);
  await b.prepare(token);
  await expect(b.dispatch(other, stock)).rejects.toThrow();
  await expect(b.dispatch(token, stock)).rejects.toThrow();
  expect(f.writerService).not.toHaveBeenCalled();
  expect(await b.status(token)).toMatchObject({ status: 'pending' });
  expect(f.raw()).toBe(JSON.stringify(token));
});
it('requires authenticated root capture, and custom pure receipt validation prevents terminal clearance', async () => {
  expect(
    createSharedRootRecoveryAdapter({ baseUrl: 'https://synthetic.invalid', options: {} })
  ).toBeNull();
  const f = setup(),
    opening = f.capture(stock.kind);
  const b = f.adapter.open(opening, (_scope, _token, receipt) => receipt.status !== 'committed')!;
  await b.store.reserve(opening, token);
  await b.prepare(token);
  await b.dispatch(token, stock);
  expect(await b.store.reconcileAndClear(opening, token)).toEqual({ status: 'blocked' });
  expect(f.raw()).toBe(JSON.stringify(token));
});

it.each(['prepare', 'dispatch', 'status', 'fence'] as const)(
  'retains exact per-call feature guard through held native %s credentials',
  async (method) => {
    const f = setup();
    const opening = f.capture(stock.kind);
    const b = f.adapter.open(opening)!;
    await b.store.reserve(opening, token);
    if (method !== 'prepare') await b.prepare(token);
    const before = f.routes.length;
    let current = true;
    const held = f.holdCookie();
    const result =
      method === 'dispatch'
        ? b.dispatch(token, stock, undefined, () => current)
        : b[method](token, undefined, () => current);
    await held.started;
    current = false;
    held.release();
    await expect(result).rejects.toThrow();
    expect(f.routes).toHaveLength(before);
    expect(f.raw()).toBe(JSON.stringify(token));
  }
);

it('a superseding status aborts a held earlier action before native transport', async () => {
  const f = setup(),
    opening = f.capture(stock.kind),
    b = f.adapter.open(opening)!;
  await b.store.reserve(opening, token);
  await b.prepare(token);
  const held = f.holdCookie();
  const earlier = b.status(token);
  await held.started;
  const newer = b.status(token);
  held.release();
  await expect(earlier).rejects.toThrow();
  expect(await newer).toMatchObject({ status: 'pending' });
  expect(f.routes).toEqual(['prepare', 'status']);
});

it('a known operation scope retirement after prepare blocks dispatch even if root remains live', async () => {
  const f = setup(),
    opening = f.capture(stock.kind),
    b = f.adapter.open(opening)!;
  let featureLive = true;
  const scope = Object.freeze({ ...opening, isCurrent: () => opening.isCurrent() && featureLive });
  await b.store.reserve(scope, token);
  await b.prepare(token);
  featureLive = false;
  await expect(b.dispatch(token, stock)).rejects.toThrow();
  expect(f.writerService).not.toHaveBeenCalled();
  expect(f.raw()).toBe(JSON.stringify(token));
});
