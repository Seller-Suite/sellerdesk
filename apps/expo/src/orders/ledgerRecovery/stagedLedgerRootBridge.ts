import {
  operationRecoveryReconcileRequestSchema,
  type RegisteredWriterCommand,
} from '@repo/contracts';

import type { RootRecoveryOpening } from '@/operationRecovery/rootRecoveryOpening';
import type { createSharedRootRecoveryAdapter } from '@/operationRecovery/sharedRootRecoveryAdapter';
import type { useRootRecoveryCapture } from '@/operationRecovery/useRootRecoveryCapture';
import type { RecoveryOpening } from '@/operationRecovery/storage';
import type { useFreshRecoveryAction } from '@/operationRecovery/useFreshRecoveryAction';

import {
  createRegisteredLedgerController,
  type RegisteredLedgerPort,
} from './registeredLedgerController';

type Capture = ReturnType<typeof useRootRecoveryCapture>;
type CaptureInput = Omit<Parameters<Capture>[0], 'kind'>;
type Shared = NonNullable<ReturnType<typeof createSharedRootRecoveryAdapter>>;
type Binding = NonNullable<ReturnType<Shared['open']>>;
type LedgerKind = 'payment_record' | 'refund_record';
type FreshAction = NonNullable<ReturnType<ReturnType<typeof useFreshRecoveryAction>>>;
type Validator = NonNullable<Parameters<Shared['open']>[1]>;

function ledgerKind(kind: unknown): kind is LedgerKind {
  return kind === 'payment_record' || kind === 'refund_record';
}

function current(check: () => boolean) {
  try {
    return check();
  } catch {
    return false;
  }
}

function sameActor(a: RecoveryOpening, b: RecoveryOpening) {
  return (
    a.userId === b.userId &&
    a.sessionId === b.sessionId &&
    a.workspaceId === b.workspaceId &&
    a.memberId === b.memberId
  );
}

function matching(a: RecoveryOpening, b: RecoveryOpening) {
  return sameActor(a, b) && current(a.isCurrent) && current(b.isCurrent);
}

/** Staged integration only. No production PaymentCard supplies this bridge.
 * A single guarded slot and kindless restore binding coordinate both payment and refund.
 * Reserve/prepare/dispatch share one exact per-kind binding and its untransferable grant. */
export function createStagedLedgerRootBridge({
  orderId,
  capture,
  input,
  shared,
  beginFreshAction,
  crypto,
}: {
  orderId: string;
  capture: Capture;
  input: CaptureInput;
  shared: Shared | null;
  /** Staged actual host supplies a fresh-action callback captured from canonical providers. */
  beginFreshAction?: (kind: LedgerKind, input: CaptureInput) => FreshAction | null;
  crypto?: Pick<Crypto, 'getRandomValues' | 'subtle'>;
}) {
  const id = operationRecoveryReconcileRequestSchema.shape.expectedMemberId.safeParse(orderId);
  if (!shared || !id.success || orderId !== orderId.toLowerCase()) return null;
  // Retiring the feature also retires the captured authority during held native credentials,
  // including root-store receipt reads that do not themselves receive a form AbortSignal.
  const adapter = shared;
  let retired = false;
  const captureInput = {
    ...input,
    isOpeningCurrent: () => !retired && input.isOpeningCurrent(),
  };
  const restored = capture(captureInput);
  if (!restored || restored.kind !== undefined) return null;
  const initialOpening: RootRecoveryOpening = restored;
  let restoreOpening: RootRecoveryOpening = initialOpening;
  let refreshing: FreshAction | undefined;
  let activeAction: FreshAction | undefined;
  let validate: Validator | undefined;
  const captureKind = (kind: LedgerKind) => {
    const opening = capture({ ...captureInput, kind });
    return opening?.kind === kind && matching(restoreOpening, opening) ? opening : null;
  };
  const paymentOpening = captureKind('payment_record');
  const refundOpening = captureKind('refund_record');
  let restore: Binding | null = null;
  let payment: Binding | null = null;
  let refund: Binding | null = null;
  function bindingFor(kind: LedgerKind) {
    return kind === 'payment_record' ? payment : refund;
  }
  function assertBinding(
    binding: Binding | null,
    call: Parameters<RegisteredLedgerPort['status']>[0]
  ) {
    if (
      !binding ||
      call.signal.aborted ||
      !current(call.isCurrent) ||
      !matching(restoreOpening, binding.opening) ||
      call.userId !== restoreOpening.userId ||
      call.sessionId !== restoreOpening.sessionId ||
      call.workspaceId !== restoreOpening.workspaceId ||
      call.memberId !== restoreOpening.memberId
    )
      throw new Error('Staged ledger opening unavailable.');
    return binding;
  }
  const port: RegisteredLedgerPort = {
    async prepare(call) {
      const binding = assertBinding(bindingFor(call.kind), call);
      if (!binding.opening.canPrepare()) throw new Error('Staged ledger admission unavailable.');
      return binding.prepare(call.token, call.signal, call.isCurrent);
    },
    async dispatch(call) {
      const binding = assertBinding(bindingFor(call.kind), call);
      if (!binding.opening.canPrepare() || call.orderId !== orderId)
        throw new Error('Staged ledger admission unavailable.');
      let command: RegisteredWriterCommand;
      if (call.kind === 'payment_record' && call.input.kind === 'payment') {
        command = { kind: 'payment_record', orderId, input: { ...call.input, kind: 'payment' } };
      } else if (call.kind === 'refund_record' && call.input.kind === 'refund') {
        command = { kind: 'refund_record', orderId, input: { ...call.input, kind: 'refund' } };
      } else throw new Error('Staged ledger kind unavailable.');
      return binding.dispatch(call.token, command, call.signal, call.isCurrent);
    },
    status(call) {
      // A restored pair carries no kind. Exact receipt schema and controller's pinned kind
      // validate the server attestation; never infer it from the selected form.
      return assertBinding(restore, call).status(call.token, call.signal, call.isCurrent);
    },
    fence(call) {
      const binding = assertBinding(restore, call);
      if (!restoreOpening.canResolveKind(call.kind))
        throw new Error('Staged ledger resolution unavailable.');
      return binding.fence(call.token, call.signal, call.isCurrent);
    },
  };
  async function refreshDispatch(kind: LedgerKind) {
    if (
      !beginFreshAction ||
      !validate ||
      retired ||
      activeAction ||
      !bindingFor(kind)?.opening.canPrepare()
    )
      return false;
    const action = beginFreshAction(kind, captureInput);
    if (!action) return false;
    activeAction = action;
    refreshing = action;
    let installed = false;
    try {
      const fresh = await action.refresh();
      if (
        !fresh ||
        retired ||
        !action.isLifetimeCurrent() ||
        fresh.kind !== kind ||
        !fresh.canPrepare() ||
        !sameActor(initialOpening, fresh)
      )
        return false;
      // The newly read capability has intentionally retired the cached proof. Preserve
      // the original monotonic action lease and use only the fresh exact opening.
      const newRestore: RootRecoveryOpening = Object.freeze({
        ...fresh,
        kind: undefined,
        canPrepare: () => false,
      });
      const freshWriter = adapter.open(fresh, validate);
      const freshRestore = adapter.open(newRestore, validate);
      if (
        !freshWriter ||
        !freshRestore ||
        !action.isLifetimeCurrent() ||
        !fresh.canPrepare() ||
        !newRestore.isCurrent()
      )
        return false;
      restoreOpening = newRestore;
      restore = freshRestore;
      payment = kind === 'payment_record' ? freshWriter : null;
      refund = kind === 'refund_record' ? freshWriter : null;
      installed = true;
      return true;
    } finally {
      refreshing = undefined;
      if (!installed) {
        retired = true;
        action.retire();
      }
    }
  }

  const controller = createRegisteredLedgerController({
    opening: Object.freeze({
      ...initialOpening,
      isCurrent: () =>
        !retired && (refreshing ? refreshing.isLifetimeCurrent() : restoreOpening.isCurrent()),
    }),
    orderId,
    port,
    canResolveKind: (kind) => restoreOpening.canResolveKind(kind),
    canDispatchKind: (kind) => bindingFor(kind)?.opening.canPrepare() === true,
    ...(beginFreshAction ? { beginFreshDispatch: refreshDispatch } : {}),
    crypto,
    createStore: (_reader, validateReceipt) => {
      // The shared binding reads typed status exactly once under CAS. The controller's
      // additional pure receipt validator preserves observed kind and ACK consistency.
      validate = validateReceipt;
      restore = adapter.open(restoreOpening, validateReceipt);
      const open = (opening: RootRecoveryOpening | null) =>
        opening ? adapter.open(opening, validateReceipt) : null;
      payment = open(paymentOpening);
      refund = open(refundOpening);
      if (!restore) return null;
      const blocked = { status: 'blocked' } as const;
      return {
        readPending: (scope) =>
          scope.kind === undefined && restore
            ? restore.store.readPending(scope)
            : Promise.resolve(blocked),
        reserve(scope, token) {
          const binding = ledgerKind(scope.kind) ? bindingFor(scope.kind) : null;
          return binding ? binding.store.reserve(scope, token) : Promise.resolve(blocked);
        },
        reconcileAndClear: (scope, token) =>
          scope.kind === undefined && restore
            ? restore.store.reconcileAndClear(scope, token)
            : Promise.resolve(blocked),
      };
    },
  });
  if (!restore) return null;
  return Object.freeze({
    ...controller,
    retire() {
      retired = true;
      activeAction?.retire();
      controller.retire();
    },
  });
}
