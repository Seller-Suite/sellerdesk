import {
  createOperationRecoveryClient,
  createRegisteredWriterClient,
  dispatchRegisteredWriter,
  type ApiClientOptions,
  type RegisteredWriterOpening,
} from '@repo/api-client';
import {
  operationRecoveryResponseSchema,
  operationRecoveryTokenSchema,
  registeredWriterCommandSchema,
  type OperationRecoveryResponse,
  type OperationRecoveryToken,
  type RegisteredWriterCommand,
} from '@repo/contracts';

import { createPlatformOperationRecoveryStore } from './index';
import {
  createRootRecoveryBinding,
  type createRecoveryKnownPairGuard,
} from './rootRecoveryBinding';
import type { RootRecoveryOpening } from './rootRecoveryOpening';
import type { createDeviceRecoveryStore, RecoveryOpening, RecoveryReceiptReader } from './storage';

type Store = ReturnType<typeof createDeviceRecoveryStore>;
type ReceiptValidator = (
  scope: RecoveryOpening,
  token: OperationRecoveryToken,
  receipt: OperationRecoveryResponse
) => boolean;
const blocked = { status: 'blocked' } as const;
const runtimeAcknowledgments = new Set<string>();

function samePair(a: OperationRecoveryToken, b: OperationRecoveryToken) {
  return a.operationId === b.operationId && a.fingerprint === b.fingerprint;
}

function pairKey(token: OperationRecoveryToken) {
  return JSON.stringify([token.operationId, token.fingerprint]);
}

function live(opening: RootRecoveryOpening, dispatch = false) {
  try {
    return opening.isCurrent() && (!dispatch || opening.canPrepare());
  } catch {
    return false;
  }
}

/** Staged-only composition for all five writer kinds. The actual root must supply its same
 * authenticated transport options, including the native cookie and exact request-current capture.
 * Nothing here mounts a production provider or authorizes a previously disabled mutation.
 *
 * The feature-specific receipt validator is local and pure: it checks the already-attested
 * receipt, never invokes another SDK/guarded store read (which would deadlock the slot).
 */
export function createSharedRootRecoveryAdapter({
  baseUrl,
  options,
  createStore = createPlatformOperationRecoveryStore,
  pairGuard,
  acknowledgments = runtimeAcknowledgments,
}: {
  baseUrl: string;
  options: ApiClientOptions;
  /** Synthetic tests only; actual composition uses the platform encrypted store. */
  createStore?: (reader: RecoveryReceiptReader) => Store | null;
  pairGuard?: ReturnType<typeof createRecoveryKnownPairGuard>;
  /** Synthetic test isolation only. No acknowledgment or identity is persisted. */
  acknowledgments?: Set<string>;
}) {
  if (!options.auth?.captureRequestCurrent) return null;
  const rootOptions = { ...options, auth: { ...options.auth } };
  const recoveryClient = createOperationRecoveryClient(baseUrl, rootOptions);
  const writerClient = createRegisteredWriterClient(baseUrl, rootOptions);

  function open(opening: RootRecoveryOpening, validateReceipt?: ReceiptValidator) {
    if (!live(opening)) return null;
    let activeActionGuard: (() => boolean) | undefined;
    function actionCurrent() {
      try {
        return !activeActionGuard || activeActionGuard() === true;
      } catch {
        return false;
      }
    }
    // All typed root requests consult the same original opening plus the current action's
    // synchronous caller lease. Superseded action signals are aborted before replacement.
    const boundOpening: RootRecoveryOpening = Object.freeze({
      ...opening,
      isCurrent: () => live(opening) && actionCurrent(),
      canPrepare: () => live(opening, true) && actionCurrent(),
      canResolveKind: (kind) => live(opening) && actionCurrent() && opening.canResolveKind(kind),
    });

    function verify(scope: RecoveryOpening, token: OperationRecoveryToken, raw: unknown) {
      const receipt = operationRecoveryResponseSchema.parse(raw);
      if (!live(opening) || !actionCurrent() || !scope.isCurrent() || !samePair(receipt, token))
        throw new Error('Recovery opening or pair retired.');
      if (
        (receipt.status === 'definitive_not_committed' && acknowledgments.has(pairKey(token))) ||
        (validateReceipt && !validateReceipt(scope, token, receipt))
      )
        throw new Error('Recovery receipt contradicted the original operation proof.');
      return receipt;
    }

    const binding = createRootRecoveryBinding({
      opening: boundOpening,
      client: recoveryClient,
      pairGuard,
      createStore: (reader) =>
        createStore(async (scope, token) => verify(scope, token, await reader(scope, token))),
    });
    if (!binding) return null;

    let epoch = 0;
    let activeAction: AbortController | undefined;
    type Grant = { token: OperationRecoveryToken; scope: RecoveryOpening; epoch: number };
    let reserveGrant: Grant | undefined;
    let dispatchGrant: Grant | undefined;
    function scopeCurrent(scope: RecoveryOpening) {
      try {
        return (
          live(opening, true) &&
          actionCurrent() &&
          scope.isCurrent() &&
          scope.userId === opening.userId &&
          scope.sessionId === opening.sessionId &&
          scope.workspaceId === opening.workspaceId &&
          scope.memberId === opening.memberId &&
          scope.kind === opening.kind
        );
      } catch {
        return false;
      }
    }
    function retireGrant() {
      activeAction?.abort();
      activeAction = undefined;
      activeActionGuard = undefined;
      reserveGrant = undefined;
      dispatchGrant = undefined;
      return ++epoch;
    }
    async function withActionSignal<T>(
      external: AbortSignal | undefined,
      guard: (() => boolean) | undefined,
      run: (signal: AbortSignal) => Promise<T>
    ): Promise<T> {
      const controller = new AbortController();
      activeAction = controller;
      activeActionGuard = guard;
      const abort = () => controller.abort();
      external?.addEventListener('abort', abort, { once: true });
      if (external?.aborted || !actionCurrent()) abort();
      try {
        return await run(controller.signal);
      } finally {
        external?.removeEventListener('abort', abort);
        if (activeAction === controller) {
          activeAction = undefined;
          activeActionGuard = undefined;
        }
      }
    }

    const store: Store = Object.freeze({
      readPending: binding.store.readPending,
      async reserve(scope, token) {
        const attempt = retireGrant();
        const parsed = operationRecoveryTokenSchema.safeParse(token);
        if (!parsed.success) return blocked;
        const result = await binding.store.reserve(scope, parsed.data);
        if (result.status === 'reserved' && epoch === attempt && scopeCurrent(scope))
          reserveGrant = { token: Object.freeze({ ...parsed.data }), scope, epoch: attempt };
        return result;
      },
      async reconcileAndClear(scope, expected) {
        const attempt = retireGrant();
        const lease: RecoveryOpening = Object.freeze({
          ...scope,
          isCurrent: () => epoch === attempt && scope.isCurrent(),
        });
        const state = await binding.store.readPending(lease);
        if (state.status === 'blocked') return blocked;
        if (state.status === 'empty') return expected ? blocked : state;
        const token = operationRecoveryTokenSchema.safeParse(expected ?? state.token);
        if (!token.success || !samePair(token.data, state.token)) return blocked;
        const result = await binding.store.reconcileAndClear(lease, token.data);
        if (result.status === 'resolved') acknowledgments.delete(pairKey(token.data));
        return result;
      },
    });

    async function exactLocalPair(token: OperationRecoveryToken) {
      const state = await store.readPending(opening);
      if (state.status !== 'pending' || !samePair(state.token, token) || !live(opening))
        throw new Error('Recovery pair unavailable.');
    }

    return Object.freeze({
      opening,
      store,
      async prepare(
        token: OperationRecoveryToken,
        signal?: AbortSignal,
        callCurrent?: () => boolean
      ) {
        const reserve = reserveGrant;
        const attempt = retireGrant();
        const parsed = operationRecoveryTokenSchema.parse(token);
        if (
          !reserve ||
          reserve.epoch !== attempt - 1 ||
          !samePair(reserve.token, parsed) ||
          !scopeCurrent(reserve.scope)
        )
          throw new Error('Recovery prepare admission unavailable.');
        return withActionSignal(signal, callCurrent, async (actionSignal) => {
          const result = await binding.prepare(parsed, actionSignal);
          if (epoch !== attempt || actionSignal?.aborted || !scopeCurrent(reserve.scope))
            throw new Error('Recovery prepare opening retired.');
          const receipt = verify(reserve.scope, parsed, result);
          // A positive terminal response is never admission to a writer.
          if (receipt.status === 'pending' && epoch === attempt && scopeCurrent(reserve.scope))
            dispatchGrant = {
              token: Object.freeze({ ...parsed }),
              scope: reserve.scope,
              epoch: attempt,
            };
          return receipt;
        });
      },
      async dispatch(
        token: OperationRecoveryToken,
        command: RegisteredWriterCommand,
        signal?: AbortSignal,
        callCurrent?: () => boolean
      ) {
        const grant = dispatchGrant;
        const attempt = retireGrant();
        const pair = operationRecoveryTokenSchema.safeParse(token);
        const parsed = registeredWriterCommandSchema.safeParse(command);
        const kind = opening.kind;
        if (
          !grant ||
          grant.epoch !== attempt - 1 ||
          !pair.success ||
          !samePair(grant.token, pair.data) ||
          !parsed.success ||
          kind === undefined ||
          parsed.data.kind !== kind ||
          !scopeCurrent(grant.scope)
        )
          throw new Error('Registered writer admission unavailable.');
        return withActionSignal(signal, callCurrent, async (actionSignal) => {
          await exactLocalPair(pair.data);
          const request: RegisteredWriterOpening = Object.freeze({
            client: writerClient,
            userId: opening.userId,
            sessionId: opening.sessionId,
            workspaceId: opening.workspaceId,
            memberId: opening.memberId,
            kind,
            token: Object.freeze({ ...pair.data }),
          });
          const isCurrent = () => epoch === attempt && scopeCurrent(grant.scope);
          const ack = await dispatchRegisteredWriter(
            writerClient,
            request,
            isCurrent,
            parsed.data,
            {
              signal: actionSignal,
            }
          );
          // The typed SDK attested this exact ACK while current. It is in-memory evidence only,
          // never a receipt, never enough to clear the protected pair.
          acknowledgments.add(pairKey(pair.data));
          if (!isCurrent() || actionSignal.aborted)
            throw new Error('Registered writer opening retired.');
          return ack;
        });
      },
      async status(
        token: OperationRecoveryToken,
        signal?: AbortSignal,
        callCurrent?: () => boolean
      ) {
        const attempt = retireGrant();
        const parsed = operationRecoveryTokenSchema.parse(token);
        return withActionSignal(signal, callCurrent, async (actionSignal) => {
          const result = await binding.status(parsed, actionSignal);
          if (epoch !== attempt || actionSignal?.aborted)
            throw new Error('Recovery status opening retired.');
          return verify(opening, parsed, result);
        });
      },
      async fence(
        token: OperationRecoveryToken,
        signal?: AbortSignal,
        callCurrent?: () => boolean
      ) {
        const attempt = retireGrant();
        const parsed = operationRecoveryTokenSchema.parse(token);
        // Acknowledged operations are not fence candidates. Feature validators see the
        // authoritative pending kind before any possible fence side effect.
        if (acknowledgments.has(pairKey(parsed)))
          throw new Error('Acknowledged operation requires status, not fence.');
        return withActionSignal(signal, callCurrent, async (actionSignal) => {
          const result = await binding.status(parsed, actionSignal);
          if (epoch !== attempt || actionSignal?.aborted)
            throw new Error('Recovery fence opening retired.');
          const observed = verify(opening, parsed, result);
          if (observed.status !== 'pending') return observed;
          if (!live(opening) || !opening.canResolveKind(observed.kind))
            throw new Error('Recovery fence permission unavailable.');
          // Pin the attested kind and this exact action lease on the inner status + fence.
          // A kind-less restoration cannot reserve or prepare, and a superseded action may
          // not dispatch after its native credential lookup completes.
          const resolutionOpening: RootRecoveryOpening = Object.freeze({
            ...opening,
            kind: observed.kind,
            canPrepare: () => false,
            isCurrent: () =>
              epoch === attempt &&
              live(opening) &&
              actionCurrent() &&
              !actionSignal?.aborted &&
              !acknowledgments.has(pairKey(parsed)),
          });
          const resolver = createRootRecoveryBinding({
            opening: resolutionOpening,
            client: recoveryClient,
            pairGuard,
            createStore: (reader) =>
              createStore(async (scope, pair) => verify(scope, pair, await reader(scope, pair))),
          });
          if (!resolver) throw new Error('Recovery fence opening unavailable.');
          const fenced = await resolver.fence(parsed, actionSignal);
          if (epoch !== attempt || actionSignal?.aborted || !resolutionOpening.isCurrent())
            throw new Error('Recovery fence opening retired.');
          return verify(resolutionOpening, parsed, fenced);
        });
      },
    });
  }
  return Object.freeze({ open });
}
