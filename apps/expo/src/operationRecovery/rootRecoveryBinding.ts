import {
  fenceOperationRecovery,
  prepareOperationRecovery,
  readOperationRecoveryStatus,
  type OperationRecoveryClient,
  type OperationRecoveryOpening,
} from '@repo/api-client';
import {
  operationRecoveryTokenSchema,
  type OperationRecoveryResponse,
  type OperationRecoveryToken,
} from '@repo/contracts';

import { createPlatformOperationRecoveryStore } from './index';
import type { RootRecoveryOpening } from './rootRecoveryOpening';
import type { createDeviceRecoveryStore, RecoveryOpening, RecoveryReceiptReader } from './storage';

type Store = ReturnType<typeof createDeviceRecoveryStore>;
type CreateStore = (reader: RecoveryReceiptReader) => Store | null;
const blocked = { status: 'blocked' } as const;

function samePair(a: OperationRecoveryToken, b: OperationRecoveryToken) {
  return a.operationId === b.operationId && a.fingerprint === b.fingerprint;
}

function current(opening: RecoveryOpening) {
  try {
    return opening.isCurrent();
  } catch {
    return false;
  }
}

/** Shared in-memory safety latch across feature and root bindings in one runtime.
 * No marker, actor, kind, payload or other metadata is persisted. Known missing or replaced
 * pairs block; total storage deletion across process restart is indistinguishable from fresh
 * installation. Native locking is single runtime and web storage CAS is per origin. */
export function createRecoveryKnownPairGuard() {
  let known: OperationRecoveryToken | undefined;
  let tail: Promise<unknown> = Promise.resolve();
  function serial<T>(run: () => Promise<T>): Promise<T> {
    const next = tail.then(run);
    tail = next.catch(() => undefined);
    return next;
  }
  async function inspect(store: Store, opening: RecoveryOpening) {
    const result = await store.readPending(opening);
    if (!current(opening)) return blocked;
    if (result.status === 'pending') {
      if (known && !samePair(known, result.token)) return blocked;
      known = Object.freeze({ ...result.token });
    } else if (result.status === 'empty' && known) return blocked;
    return result;
  }
  return {
    wrap(store: Store): Store {
      return Object.freeze({
        readPending: (opening: RecoveryOpening) => serial(() => inspect(store, opening)),
        reserve: (opening: RecoveryOpening, token: OperationRecoveryToken) =>
          serial(async () => {
            const state = await inspect(store, opening);
            if (state.status === 'blocked') return blocked;
            if (state.status === 'pending') return { status: 'occupied' as const };
            const parsed = operationRecoveryTokenSchema.safeParse(token);
            if (!parsed.success || !current(opening) || opening.kind === undefined) return blocked;
            const result = await store.reserve(opening, parsed.data);
            // A blocked/retired OS write may already have persisted the pair. Never assume
            // absence is safe in this runtime after an ambiguous reservation.
            if (result.status === 'reserved' || result.status === 'blocked')
              known = Object.freeze({ ...parsed.data });
            return result;
          }),
        reconcileAndClear: (opening: RecoveryOpening, expected?: OperationRecoveryToken) =>
          serial(async () => {
            const state = await inspect(store, opening);
            if (state.status === 'blocked') return blocked;
            if (state.status === 'empty') return expected ? blocked : state;
            if (expected !== undefined) {
              const parsed = operationRecoveryTokenSchema.safeParse(expected);
              if (!parsed.success || !samePair(parsed.data, state.token)) return blocked;
            }
            const result = await store.reconcileAndClear(opening, state.token);
            if (result.status === 'resolved' && current(opening)) known = undefined;
            return result;
          }),
      });
    },
  };
}

const runtimePairGuard = createRecoveryKnownPairGuard();

/** Staged composition only. The SDK client must be constructed with the actual root's captured
 * authenticated transport options, including native cookie hold and session retirement checks.
 * An ordinary legacy client or flag is not a registered write admission. */
export function createRootRecoveryBinding({
  opening,
  client,
  createStore = createPlatformOperationRecoveryStore,
  pairGuard = runtimePairGuard,
}: {
  opening: RootRecoveryOpening;
  client: OperationRecoveryClient;
  createStore?: CreateStore;
  pairGuard?: ReturnType<typeof createRecoveryKnownPairGuard>;
}) {
  if (!current(opening)) return null;
  function matches(scope: RecoveryOpening) {
    return (
      current(opening) &&
      current(scope) &&
      opening.userId === scope.userId &&
      opening.sessionId === scope.sessionId &&
      opening.workspaceId === scope.workspaceId &&
      opening.memberId === scope.memberId &&
      opening.kind === scope.kind
    );
  }
  function request(
    scope: RecoveryOpening,
    token: OperationRecoveryToken,
    kind = opening.kind
  ): OperationRecoveryOpening {
    if (!matches(scope)) throw new Error('Recovery opening retired.');
    return Object.freeze({
      client,
      workspaceId: opening.workspaceId,
      memberId: opening.memberId,
      userId: opening.userId,
      sessionId: opening.sessionId,
      kind,
      token: Object.freeze({ ...token }),
    });
  }
  function validateReceipt(receipt: OperationRecoveryResponse) {
    if (
      !current(opening) ||
      (receipt.status !== 'unknown' && !opening.canResolveKind(receipt.kind))
    )
      throw new Error('Recovery receipt permission unavailable.');
    return receipt;
  }
  const readReceipt: RecoveryReceiptReader = async (scope, token) =>
    validateReceipt(
      await readOperationRecoveryStatus(client, request(scope, token), () => matches(scope))
    );
  const raw = createStore(readReceipt);
  if (!raw || !current(opening)) return null;
  const guarded = pairGuard.wrap(raw);
  function bindScope(scope: RecoveryOpening, forPrepare = false): RecoveryOpening {
    return Object.freeze({
      ...opening,
      isCurrent: () => matches(scope) && (!forPrepare || opening.canPrepare()),
    });
  }
  // Only a successful fresh reservation from this exact binding can authorize one prepare.
  // The grant is never persisted, reconstructed from a read, or transferred to a new opening.
  let prepareGrant: { token: OperationRecoveryToken; scope: RecoveryOpening } | undefined;
  let grantEpoch = 0;
  function retirePrepareGrant() {
    prepareGrant = undefined;
    return ++grantEpoch;
  }
  const store: Store = Object.freeze({
    readPending: (scope) => guarded.readPending(bindScope(scope)),
    async reserve(scope, token) {
      const epoch = retirePrepareGrant();
      const parsed = operationRecoveryTokenSchema.safeParse(token);
      if (!parsed.success) return blocked;
      const fresh = bindScope(scope, true);
      const result = await guarded.reserve(fresh, parsed.data);
      if (result.status === 'reserved' && current(fresh) && grantEpoch === epoch)
        prepareGrant = { token: Object.freeze({ ...parsed.data }), scope: fresh };
      return result;
    },
    reconcileAndClear(scope, expected) {
      retirePrepareGrant();
      return guarded.reconcileAndClear(bindScope(scope), expected);
    },
  });
  async function exact(token: OperationRecoveryToken) {
    const state = await store.readPending(opening);
    if (state.status !== 'pending' || !samePair(state.token, token) || !current(opening))
      throw new Error('Recovery pair unavailable.');
    return request(opening, token);
  }
  return Object.freeze({
    opening,
    store,
    async prepare(token: OperationRecoveryToken, signal?: AbortSignal) {
      const grant = prepareGrant;
      const epoch = retirePrepareGrant();
      if (!grant || !samePair(grant.token, token) || !current(grant.scope) || !opening.canPrepare())
        throw new Error('Recovery prepare admission unavailable.');
      const bound = await exact(token);
      return validateReceipt(
        await prepareOperationRecovery(
          client,
          bound,
          () => grantEpoch === epoch && current(grant.scope) && opening.canPrepare(),
          { signal }
        )
      );
    },
    async status(token: OperationRecoveryToken, signal?: AbortSignal) {
      retirePrepareGrant();
      const bound = await exact(token);
      return validateReceipt(
        await readOperationRecoveryStatus(client, bound, () => current(opening), { signal })
      );
    },
    async fence(token: OperationRecoveryToken, signal?: AbortSignal) {
      retirePrepareGrant();
      const bound = await exact(token);
      // The fence wire carries only pair + expected member, not a client kind. Always prove
      // the actual pending kind first, even in a known-kind opening; never fence another kind
      // and reject only after the server has already mutated its receipt.
      const receipt = validateReceipt(
        await readOperationRecoveryStatus(client, bound, () => current(opening), { signal })
      );
      if (receipt.status !== 'pending') return receipt;
      const actualKind = receipt.kind;
      await exact(token);
      if (!opening.canResolveKind(actualKind))
        throw new Error('Recovery fence permission unavailable.');
      return validateReceipt(
        await fenceOperationRecovery(
          client,
          request(opening, token, actualKind),
          () => current(opening) && opening.canResolveKind(actualKind),
          { signal }
        )
      );
    },
  });
}
