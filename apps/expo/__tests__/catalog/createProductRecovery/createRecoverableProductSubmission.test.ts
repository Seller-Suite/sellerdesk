import {
  createRecoverableProductSubmission,
  type RecoverableProductHandle,
} from '@/catalog/createProductRecovery/createRecoverableProductSubmission';
import type { RecoverableContext } from '@/catalog/createProductRecovery/types';

import {
  createMemoryBackend,
  createProductRecoveryDouble,
  RECOVERY_MEMBER_ID,
  RECOVERY_WORKSPACE_ID,
} from '../../utils/productRecoveryDouble';

const CLIENT = {} as RecoverableContext['client'];
const BODY = {
  name: 'TEST-ONLY Kurta',
  variants: [{ label: 'M', sku: 'RECOVERY-M', salePriceMinor: 1000 }],
};
const SECOND_BODY = { name: 'TEST-ONLY Second', variants: [{ label: 'L', salePriceMinor: 900 }] };

/** A verified, write-enabled scope for one open. */
function context(
  openId = 'open-1',
  overrides: Partial<RecoverableContext> = {}
): RecoverableContext {
  return {
    client: CLIENT,
    sessionId: 'session-1',
    userId: 'user-1',
    workspaceId: RECOVERY_WORKSPACE_ID,
    memberId: RECOVERY_MEMBER_ID,
    openId,
    permissions: ['products.write'],
    active: true,
    writeEnabled: true,
    isRecoveryCurrent: () => true,
    ...overrides,
  };
}

/** One owner over a shared device slot and server double; a new owner simulates an app restart. */
function harness() {
  const double = createProductRecoveryDouble();
  const backend = createMemoryBackend();
  const owner = () =>
    createRecoverableProductSubmission({
      isRegisteredDispatchCurrent: () => true,
      createStore: double.storeOver(backend),
      createPort: double.createPort,
    });
  return { double, backend, owner };
}

/** Opens a scope and returns its handle, failing loudly on a refused context. */
function open(
  owner: ReturnType<typeof harness>['owner'] extends () => infer O ? O : never,
  ctx = context()
) {
  const handle = owner.sync(ctx);
  if (!handle) throw new Error('expected an authorized scope');
  return handle as RecoverableProductHandle;
}

/** Waits until the synthetic server has actually received the write, so a retirement lands mid-flight. */
async function untilCreateStarts(double: ReturnType<typeof createProductRecoveryDouble>) {
  for (let attempt = 0; attempt < 200 && double.calls.create === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  expect(double.calls.create).toBe(1);
}

describe('recoverable product submission', () => {
  it('registers the pair, writes once, confirms and releases the slot', async () => {
    const { double, backend, owner } = harness();
    const handle = open(owner());
    expect(await handle.inspect()).toEqual({ status: 'clear' });
    const result = await handle.submit(BODY);
    expect(result.status).toBe('confirmed');
    expect(double.calls).toMatchObject({ prepare: 1, create: 1 });
    expect(backend.raw()).toBeNull();
    expect([...double.receipts.values()]).toEqual(['committed']);
    expect(await handle.submit(BODY)).toEqual({ status: 'completed' });
    expect(double.calls.create).toBe(1);
  });

  it('keeps only the operation id and fingerprint on the device', async () => {
    const { double, backend, owner } = harness();
    double.state.mode = 'loseBeforeCommit';
    await open(owner()).submit(BODY);
    const stored = JSON.parse(backend.raw()!);
    expect(Object.keys(stored).sort()).toEqual(['fingerprint', 'operationId']);
    expect(backend.raw()).not.toContain('TEST-ONLY');
    expect(backend.raw()).not.toContain('RECOVERY-M');
  });

  it('never creates twice after a lost response, a restart, or another form open', async () => {
    const { double, backend, owner } = harness();
    double.state.mode = 'commitThenLose';
    const first = owner();
    expect((await open(first).submit(BODY)).status).toBe('ambiguous');
    expect(backend.raw()).not.toBeNull();
    // Same runtime, another open: blocked without contacting the server's writer.
    expect(await open(first, context('open-2')).submit(SECOND_BODY)).toEqual({
      status: 'reconcile',
    });
    // Restart: a fresh owner finds the encrypted pair and still cannot create.
    const restarted = open(owner(), context('open-3'));
    expect(await restarted.inspect()).toEqual({ status: 'pending' });
    expect(await restarted.submit(SECOND_BODY)).toEqual({ status: 'reconcile' });
    expect(double.created).toHaveLength(1);
    expect(double.calls.create).toBe(1);
    // Authoritative terminal answer releases it; only then a new product gets a new pair.
    expect(await restarted.resolve()).toEqual({ status: 'committed' });
    expect(backend.raw()).toBeNull();
    double.state.mode = 'ok';
    expect((await restarted.submit(SECOND_BODY)).status).toBe('confirmed');
    expect(new Set(double.created.map((entry) => entry.operationId)).size).toBe(2);
  });

  it('closes the originating open when a lost response is authoritatively committed', async () => {
    const { double, backend, owner } = harness();
    const coordinator = owner();
    double.state.mode = 'commitThenLose';
    const handle = open(coordinator, context('origin-1'));
    expect(await handle.submit(BODY)).toEqual({ status: 'ambiguous' });
    expect(backend.raw()).not.toBeNull();
    expect(await handle.resolve()).toEqual({ status: 'committed', originatingOpen: true });
    expect(backend.raw()).toBeNull();
    expect(await handle.inspect()).toEqual({ status: 'completed' });

    // The old form's retained confirm cannot mint a new pair for its already-created draft.
    double.state.mode = 'ok';
    expect(await handle.submit(BODY)).toEqual({ status: 'completed' });
    handle.close();
    const replayedOpening = open(coordinator, context('origin-1'));
    expect(await replayedOpening.inspect()).toEqual({ status: 'completed' });
    expect(await replayedOpening.submit(BODY)).toEqual({ status: 'completed' });
    expect(double.created).toHaveLength(1);
    expect(double.calls).toMatchObject({ prepare: 1, create: 1 });
    expect(backend.raw()).toBeNull();

    // A genuinely new form is still allowed to create a different product.
    const fresh = open(coordinator, context('origin-2'));
    expect(await fresh.inspect()).toEqual({ status: 'clear' });
    expect(await fresh.submit(SECOND_BODY)).toMatchObject({ status: 'confirmed' });
    expect(double.created).toHaveLength(2);
    expect(new Set(double.created.map((entry) => entry.operationId)).size).toBe(2);
  });

  it('cannot treat a vanished originating pair as a fresh draft after a same-open remount', async () => {
    const { double, backend, owner } = harness();
    const coordinator = owner();
    double.state.mode = 'commitThenLose';
    const handle = open(coordinator, context('origin-1'));
    expect(await handle.submit(BODY)).toEqual({ status: 'ambiguous' });
    // Model another runtime clearing the encrypted slot without this open observing its outcome.
    const record = await backend.read();
    expect(record).not.toBeNull();
    expect(await backend.clearIfSame(record!, () => true)).toBe(true);
    handle.close();
    const reopened = open(coordinator, context('origin-1'));
    expect(await reopened.inspect()).toEqual({ status: 'unavailable' });
    expect(await reopened.resolve()).toEqual({ status: 'unavailable' });
    double.state.mode = 'ok';
    expect(await reopened.submit(BODY)).toEqual({ status: 'reconcile' });
    expect(double.calls).toMatchObject({ prepare: 1, create: 1 });
    expect(double.created).toHaveLength(1);
  });

  it('keeps an unconfirmed slot until the server fences the exact pair', async () => {
    const { double, backend, owner } = harness();
    double.state.mode = 'loseBeforeCommit';
    const handle = open(owner());
    expect((await handle.submit(BODY)).status).toBe('ambiguous');
    expect(await handle.resolve()).toEqual({ status: 'pending' });
    expect(backend.raw()).not.toBeNull();
    double.state.fenceFails = true;
    expect(await handle.discard()).toEqual({ status: 'unavailable' });
    expect(backend.raw()).not.toBeNull();
    double.state.fenceFails = false;
    expect(await handle.discard()).toEqual({ status: 'discarded' });
    expect(backend.raw()).toBeNull();
    double.state.mode = 'ok';
    expect((await handle.submit(BODY)).status).toBe('confirmed');
  });

  it.each(['skuConflict', 'unprocessable'] as const)(
    'never automatically fences a %s refusal; only explicit cancellation may release the pair',
    async (mode) => {
      const { double, backend, owner } = harness();
      double.state.mode = mode;
      const handle = open(owner());
      expect(await handle.submit(BODY)).toEqual({ status: 'reconcile' });
      expect(double.calls.fence).toBe(0);
      expect(backend.raw()).not.toBeNull();
      expect(await handle.resolve()).toEqual({ status: 'pending' });
      expect(await handle.submit(SECOND_BODY)).toEqual({ status: 'reconcile' });
      expect(double.calls).toMatchObject({ create: 1, fence: 0 });
      double.state.fenceFails = true;
      expect(await handle.discard()).toEqual({ status: 'unavailable' });
      expect(backend.raw()).not.toBeNull();
      double.state.fenceFails = false;
      expect(await handle.discard()).toEqual({ status: 'discarded' });
      expect(backend.raw()).toBeNull();
      expect(double.created).toEqual([]);
    }
  );

  it('does not retarget the visible recovery panel to a replacement pair before confirmation', async () => {
    const { double, backend, owner } = harness();
    double.state.mode = 'loseBeforeCommit';
    const handle = open(owner());
    expect(await handle.submit(BODY)).toEqual({ status: 'ambiguous' });
    expect(await handle.inspect()).toEqual({ status: 'pending' });
    const replacement = {
      operationId: '55555555-5555-4555-8555-555555555555',
      fingerprint: 'c'.repeat(64),
    };
    expect(await backend.clearIfSame((await backend.read())!, () => true)).toBe(true);
    expect(await backend.reserveIfEmpty(JSON.stringify(replacement), () => true)).toBe(true);
    double.receipts.set(replacement.operationId, 'committed');
    expect(await handle.resolve()).toEqual({ status: 'unavailable' });
    expect(await handle.discard()).toEqual({ status: 'unavailable' });
    expect(double.calls).toMatchObject({ status: 0, fence: 0 });
    expect(JSON.parse(backend.raw()!)).toEqual(replacement);
  });

  it('never fences a replacement slot following the explicit status proof', async () => {
    const double = createProductRecoveryDouble();
    const backend = createMemoryBackend();
    const replacement = {
      operationId: '55555555-5555-4555-8555-555555555555',
      fingerprint: 'c'.repeat(64),
    };
    let replace = false;
    const owner = createRecoverableProductSubmission({
      isRegisteredDispatchCurrent: () => true,
      createStore: double.storeOver(backend),
      createPort: () => ({
        ...double.port,
        async status(call) {
          const receipt = await double.port.status(call);
          if (replace) {
            replace = false;
            expect(await backend.clearIfSame((await backend.read())!, () => true)).toBe(true);
            expect(await backend.reserveIfEmpty(JSON.stringify(replacement), () => true)).toBe(
              true
            );
          }
          return receipt;
        },
      }),
    });
    double.state.mode = 'loseBeforeCommit';
    const handle = open(owner);
    expect(await handle.submit(BODY)).toEqual({ status: 'ambiguous' });
    replace = true;
    expect(await handle.discard()).toEqual({ status: 'unavailable' });
    expect(double.calls.fence).toBe(0);
    expect(JSON.parse(backend.raw()!)).toEqual(replacement);
  });

  it('does not reconcile a replacement pair after the previous product create succeeds', async () => {
    const double = createProductRecoveryDouble();
    const backend = createMemoryBackend();
    const replacement = {
      operationId: '55555555-5555-4555-8555-555555555555',
      fingerprint: 'c'.repeat(64),
    };
    const owner = createRecoverableProductSubmission({
      isRegisteredDispatchCurrent: () => true,
      createStore: double.storeOver(backend),
      createPort: () => ({
        ...double.port,
        async create(call) {
          const outcome = await double.port.create(call);
          expect(await backend.clearIfSame((await backend.read())!, () => true)).toBe(true);
          expect(await backend.reserveIfEmpty(JSON.stringify(replacement), () => true)).toBe(true);
          double.receipts.set(replacement.operationId, 'committed');
          return outcome;
        },
      }),
    });
    const handle = open(owner);
    expect((await handle.submit(BODY)).status).toBe('reconcile');
    expect(await handle.submit(SECOND_BODY)).toEqual({ status: 'completed' });
    expect(double.calls.status).toBe(0);
    expect(JSON.parse(backend.raw()!)).toEqual(replacement);
  });

  it('retains a successful response pair until the exact authoritative committed status arrives', async () => {
    const double = createProductRecoveryDouble();
    const backend = createMemoryBackend();
    let contradictory = true;
    const owner = createRecoverableProductSubmission({
      isRegisteredDispatchCurrent: () => true,
      createStore: double.storeOver(backend),
      createPort: () => ({
        ...double.port,
        async status(call) {
          const reply = await double.port.status(call);
          return contradictory
            ? {
                ...call.token,
                kind: call.kind,
                workspaceId: call.workspaceId,
                memberId: call.memberId,
                status: 'definitive_not_committed',
              }
            : reply;
        },
      }),
    });
    const handle = open(owner);
    expect(await handle.submit(BODY)).toEqual({ status: 'reconcile' });
    expect(backend.raw()).not.toBeNull();
    expect(await handle.resolve()).toEqual({ status: 'unavailable' });
    expect(await handle.submit(SECOND_BODY)).toEqual({ status: 'completed' });
    const reopened = open(owner, context('open-2'));
    expect(await reopened.inspect()).toEqual({ status: 'pending' });
    expect(await reopened.resolve()).toEqual({ status: 'unavailable' });
    expect(backend.raw()).not.toBeNull();
    contradictory = false;
    expect(await reopened.resolve()).toEqual({ status: 'committed' });
    expect(backend.raw()).toBeNull();
    expect(double.created).toHaveLength(1);
  });

  it('passes a captured actor and opening proof to the adapter, never a mutable current actor lookup', async () => {
    const double = createProductRecoveryDouble();
    const backend = createMemoryBackend();
    let live = true;
    let captured:
      | Parameters<Parameters<typeof createRecoverableProductSubmission>[0]['createPort']>[0]
      | undefined;
    let call: Parameters<typeof double.port.prepare>[0] | undefined;
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const owner = createRecoverableProductSubmission({
      isRegisteredDispatchCurrent: () => true,
      createStore: double.storeOver(backend),
      createPort: (opening) => {
        captured = opening;
        return {
          ...double.port,
          async prepare(next) {
            call = next;
            reached();
            await gate;
            if (!opening.isCurrent() || !next.isCurrent()) throw new Error('Retired opening');
            return double.port.prepare(next);
          },
        };
      },
    });
    const ctx = context('open-1', { isRecoveryCurrent: () => live });
    const handle = open(owner, ctx);
    const attempted = handle.submit(BODY);
    await entered;
    expect(captured).toMatchObject({
      client: ctx.client,
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      workspaceId: ctx.workspaceId,
      memberId: ctx.memberId,
      kind: 'product_create',
    });
    expect(call).toMatchObject({
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      workspaceId: ctx.workspaceId,
      memberId: ctx.memberId,
      kind: 'product_create',
    });
    expect(Object.isFrozen(captured)).toBe(true);
    expect(Object.isFrozen(call)).toBe(true);
    expect(captured!.isCurrent()).toBe(true);
    expect(call!.isCurrent()).toBe(true);
    live = false;
    expect(captured!.isCurrent()).toBe(false);
    expect(call!.isCurrent()).toBe(false);
    release();
    expect(await attempted).toEqual({ status: 'inactive' });
    expect(double.calls).toMatchObject({ prepare: 0, create: 0 });
    expect(backend.raw()).not.toBeNull();
  });

  it('reports a denial without releasing the slot', async () => {
    const { double, backend, owner } = harness();
    double.state.mode = 'denied';
    expect((await open(owner()).submit(BODY)).status).toBe('denied');
    expect(backend.raw()).not.toBeNull();
  });

  it('never sends the body when registration is not an exact pending echo', async () => {
    const { double, backend, owner } = harness();
    double.state.prepareFails = true;
    expect((await open(owner()).submit(BODY)).status).toBe('reconcile');
    double.state.prepareFails = false;
    expect(double.calls.create).toBe(0);
    expect(backend.raw()).not.toBeNull();
    for (const echo of [
      (call: { token: object; workspaceId: string; memberId: string }) => ({
        ...call.token,
        status: 'unknown',
      }),
      (call: { token: object; workspaceId: string; memberId: string }) => ({
        ...call.token,
        kind: 'product_create',
        status: 'committed',
        workspaceId: call.workspaceId,
        memberId: call.memberId,
      }),
      (call: { token: object; workspaceId: string; memberId: string }) => ({
        ...call.token,
        kind: 'stock_adjustment',
        status: 'pending',
        workspaceId: call.workspaceId,
        memberId: call.memberId,
      }),
      () => ({ garbage: true }),
    ]) {
      const fresh = harness();
      fresh.double.state.prepareEcho = echo as never;
      expect((await open(fresh.owner()).submit(BODY)).status).toBe('reconcile');
      expect(fresh.double.calls.create).toBe(0);
    }
  });

  it('blocks a slot whose registration never reached the server; does not re-prepare or fence it', async () => {
    const { double, backend, owner } = harness();
    double.state.prepareFails = true;
    const handle = open(owner());
    expect((await handle.submit(BODY)).status).toBe('reconcile');
    expect(backend.raw()).not.toBeNull();
    // Still offline: the pair stays blocked and nothing is created.
    expect(await handle.resolve()).toEqual({ status: 'unknown' });
    expect(backend.raw()).not.toBeNull();
    double.state.prepareFails = false;
    const before = { ...double.calls };
    expect(await handle.resolve()).toEqual({ status: 'unknown' });
    expect(double.calls.prepare).toBe(before.prepare);
    expect(double.calls.fence).toBe(before.fence);
    expect(await handle.discard()).toEqual({ status: 'unknown' });
    expect(backend.raw()).not.toBeNull();
    expect(double.calls).toMatchObject({ prepare: before.prepare, fence: before.fence, create: 0 });
    expect(await handle.submit(BODY)).toEqual({ status: 'reconcile' });
    expect(double.created).toHaveLength(0);
  });

  it('keeps blocking for a pair this runtime did not reserve until the server resolves it', async () => {
    const { double, backend, owner } = harness();
    // Another device or an earlier launch left a pair the server has never heard of for this account.
    const foreign = {
      operationId: '55555555-5555-4555-8555-555555555555',
      fingerprint: 'c'.repeat(64),
    };
    await backend.reserveIfEmpty(JSON.stringify(foreign), () => true);
    const handle = open(owner());
    expect(await handle.submit(BODY)).toEqual({ status: 'reconcile' });
    expect(await handle.resolve()).toEqual({ status: 'unknown' });
    expect(await handle.discard()).toEqual({ status: 'unknown' });
    expect(double.calls).toMatchObject({ prepare: 0, create: 0, fence: 0 });
    expect(backend.raw()).not.toBeNull();
    // The foreign operation is registered and settled elsewhere; the exact terminal answer frees the slot.
    double.receipts.set(foreign.operationId, 'committed');
    expect(await handle.resolve()).toEqual({ status: 'committed' });
    expect(backend.raw()).toBeNull();
  });

  it('treats a receipt for another workspace or member as blocked, never terminal', async () => {
    const { double, backend, owner } = harness();
    double.state.mode = 'commitThenLose';
    const handle = open(owner());
    await handle.submit(BODY);
    double.state.memberOverride = '99999999-9999-4999-8999-999999999999';
    expect(await handle.resolve()).toEqual({ status: 'unavailable' });
    expect(backend.raw()).not.toBeNull();
    double.state.memberOverride = undefined;
    double.state.statusFails = true;
    expect(await handle.resolve()).toEqual({ status: 'unavailable' });
    expect(backend.raw()).not.toBeNull();
  });

  it('retires a stale scope: no late result, and the pair survives', async () => {
    const { double, backend, owner } = harness();
    let release!: () => void;
    double.state.gate = new Promise<void>((resolve) => (release = resolve));
    const shared = owner();
    const stale = open(shared);
    const pending = stale.submit(BODY);
    await untilCreateStarts(double);
    shared.sync(context('open-1', { workspaceId: '33333333-3333-4333-8333-333333333333' }));
    release();
    expect(await pending).toEqual({ status: 'inactive' });
    expect(await stale.submit(BODY)).toEqual({ status: 'inactive' });
    expect(await stale.resolve()).toEqual({ status: 'unavailable' });
    expect(backend.raw()).not.toBeNull();
  });

  it('requires current authority at every await; retirement before hash completion never dispatches', async () => {
    const { double, backend } = harness();
    let current = true;
    let finishHash!: (hash: string) => void;
    const owner = createRecoverableProductSubmission({
      isRegisteredDispatchCurrent: () => true,
      createStore: double.storeOver(backend),
      createPort: double.createPort,
      hashRequest: () =>
        new Promise((resolve) => {
          finishHash = resolve;
        }),
    });
    const handle = open(owner, context('open-1', { isRecoveryCurrent: () => current }));
    const request = handle.submit(BODY);
    for (let i = 0; i < 20 && !finishHash; i++) await Promise.resolve();
    expect(finishHash).toBeDefined();
    current = false;
    finishHash('f'.repeat(64));
    expect(await request).toEqual({ status: 'inactive' });
    expect(double.calls).toMatchObject({ prepare: 0, create: 0 });
    expect(backend.raw()).toBeNull();
    expect(await handle.discard()).toEqual({ status: 'unavailable' });
  });

  it('refuses unauthorized or incomplete contexts and a missing device store', async () => {
    const { owner } = harness();
    const shared = owner();
    for (const bad of [
      context('open-1', { active: false }),
      context('open-1', { writeEnabled: false }),
      context('open-1', { permissions: [] }),
      context('open-1', { memberId: ' ' }),
      context('open-1', { workspaceId: 'not-a-uuid' }),
    ])
      expect(shared.sync(bad)).toBeUndefined();
    expect(shared.sync(null)).toBeUndefined();
    const unsupported = createRecoverableProductSubmission({
      isRegisteredDispatchCurrent: () => true,
      createStore: () => null,
      createPort: createProductRecoveryDouble().createPort,
    });
    const handle = open(unsupported);
    expect(unsupported.isSupported()).toBe(false);
    expect(await handle.submit(BODY)).toEqual({ status: 'unavailable' });
    expect(await handle.inspect()).toEqual({ status: 'unavailable' });
  });

  it('rejects an invalid body before touching the slot or server', async () => {
    const { double, backend, owner } = harness();
    expect(await open(owner()).submit({ name: '', variants: [] })).toEqual({ status: 'invalid' });
    expect(backend.raw()).toBeNull();
    expect(double.calls).toMatchObject({ prepare: 0, create: 0 });
  });

  it('blocks a second concurrent submit in the same scope', async () => {
    const { double, owner } = harness();
    let release!: () => void;
    double.state.gate = new Promise<void>((resolve) => (release = resolve));
    const handle = open(owner());
    const first = handle.submit(BODY);
    await untilCreateStarts(double);
    expect(await handle.submit(BODY)).toEqual({ status: 'busy' });
    release();
    expect((await first).status).toBe('confirmed');
    expect(double.created).toHaveLength(1);
  });
});

it('never accepts an untyped legacy business result as the registered acknowledgement', async () => {
  const double = createProductRecoveryDouble();
  const backend = createMemoryBackend();
  const owner = createRecoverableProductSubmission({
    isRegisteredDispatchCurrent: () => true,
    createStore: double.storeOver(backend),
    createPort: () => ({
      ...double.port,
      async create(call) {
        await double.port.create(call);
        return { replayed: false, product: { name: 'must not leak' } };
      },
    }),
  });
  const handle = open(owner);
  expect(await handle.submit(BODY)).toEqual({ status: 'reconcile' });
  expect(backend.raw()).not.toBeNull();
  expect(double.calls.status).toBe(0);
  expect(await handle.resolve()).toEqual({ status: 'committed', originatingOpen: true });
  expect(backend.raw()).toBeNull();
  expect(double.calls.create).toBe(1);
});

it('permits exact receipt resolution but never reserves or dispatches after the new-write gate closes', async () => {
  const { double, backend, owner } = harness();
  double.state.mode = 'commitThenLose';
  const initial = owner();
  expect(await open(initial).submit(BODY)).toEqual({ status: 'ambiguous' });
  const restarted = open(
    owner(),
    context('restart-recovery', { writeEnabled: false, recoveryOnly: true })
  );
  expect(await restarted.inspect()).toEqual({ status: 'pending' });
  expect(await restarted.submit(SECOND_BODY)).toEqual({ status: 'unavailable' });
  expect(await restarted.resolve()).toEqual({ status: 'committed' });
  expect(backend.raw()).toBeNull();
  expect(await restarted.submit(SECOND_BODY)).toEqual({ status: 'unavailable' });
  expect(double.calls).toMatchObject({ prepare: 1, create: 1, fence: 0 });
});

it('pins a possibly persisted product reservation across a same-open retirement and missing slot', async () => {
  const double = createProductRecoveryDouble();
  const backend = createMemoryBackend();
  let current = true;
  const ambiguous = {
    ...backend,
    async reserveIfEmpty(raw: string, isCurrent: () => boolean) {
      await backend.reserveIfEmpty(raw, isCurrent);
      current = false;
      throw new Error('lost persistence acknowledgement');
    },
  };
  const coordinator = createRecoverableProductSubmission({
    isRegisteredDispatchCurrent: () => true,
    createStore: double.storeOver(ambiguous),
    createPort: double.createPort,
  });
  const handle = open(coordinator, context('same-open', { isRecoveryCurrent: () => current }));
  expect(await handle.submit(BODY)).toEqual({ status: 'inactive' });
  const record = await backend.read();
  expect(record).not.toBeNull();
  expect(await backend.clearIfSame(record!, () => true)).toBe(true);
  const reopened = open(coordinator, context('same-open'));
  expect(await reopened.inspect()).toEqual({ status: 'unavailable' });
  expect(await reopened.submit(SECOND_BODY)).toEqual({ status: 'reconcile' });
  expect(double.calls).toMatchObject({ prepare: 0, create: 0, fence: 0 });
});

it('defaults new registered dispatch off even with ordinary write capability, while receipt resolution remains independent', async () => {
  const double = createProductRecoveryDouble();
  const backend = createMemoryBackend();
  const owner = createRecoverableProductSubmission({
    createStore: double.storeOver(backend),
    createPort: double.createPort,
  });
  const handle = open(owner);
  expect(await handle.submit(BODY)).toEqual({ status: 'unavailable' });
  expect(backend.raw()).toBeNull();
  expect(double.calls).toMatchObject({ prepare: 0, create: 0, fence: 0 });
});

it('exposes the per-action registered guard through held prepare and does not dispatch after gate retirement', async () => {
  const double = createProductRecoveryDouble();
  const backend = createMemoryBackend();
  let allowed = true;
  let release!: () => void;
  let reached!: () => void;
  const started = new Promise<void>((r) => {
    reached = r;
  });
  const held = new Promise<void>((r) => {
    release = r;
  });
  const owner = createRecoverableProductSubmission({
    isRegisteredDispatchCurrent: () => allowed,
    createStore: double.storeOver(backend),
    createPort: () => ({
      ...double.port,
      async prepare(call) {
        reached();
        await held;
        expect(call.isCurrent()).toBe(false);
        throw new Error('retired credential hold');
      },
    }),
  });
  const handle = open(owner);
  const request = handle.submit(BODY);
  await started;
  allowed = false;
  release();
  expect(await request).toEqual({ status: 'reconcile' });
  expect(double.calls.create).toBe(0);
  expect(backend.raw()).not.toBeNull();
});
