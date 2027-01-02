import {
  registeredWriterAckSchema,
  type OperationRecoveryResponse,
  type OperationRecoveryToken,
} from '@repo/contracts';

import type { RootRecoveryOpening } from '@/operationRecovery/rootRecoveryOpening';
import type { createSharedRootRecoveryAdapter } from '@/operationRecovery/sharedRootRecoveryAdapter';
import type { RecoveryOpening } from '@/operationRecovery/storage';

import {
  createStockRecovery,
  type StockRecoveryCall,
  type StockRecoveryContext,
} from './stockRecovery';
import { StockRecoveryHost } from './stockRecoveryHost';

const kind = 'stock_adjustment' as const;
type Adapter = NonNullable<ReturnType<typeof createSharedRootRecoveryAdapter>>;
type FeatureContext = Omit<
  StockRecoveryContext,
  'memberId' | 'port' | 'isCurrent' | 'isDispatchCurrent'
>;
type TestDependencies = Pick<
  Parameters<typeof createStockRecovery>[0],
  'hashRequest' | 'createToken'
>;

function samePair(left: OperationRecoveryToken, right: OperationRecoveryToken) {
  return left.operationId === right.operationId && left.fingerprint === right.fingerprint;
}
function pairKey(token: OperationRecoveryToken) {
  return JSON.stringify([token.operationId, token.fingerprint]);
}

/**
 * Binds the actual staged stock form to the root's one shared recovery adapter. Capture once
 * for this opening; replacing the root proof requires a new bridge. No provider/route or
 * ordinary stock adjustment entrypoint is changed. The caller must supply the reviewed stock
 * context from the same root-selected authenticated visit and its fresh stock proof callback.
 * If that callback refreshes the canonical capability reader, retiring this captured proof,
 * the bridge refuses the write. Future actual provider composition must capture coherent fresh
 * root/registered admission and reviewed-stock authority rather than relaxing this check.
 */
export function createStockRecoveryBridge({
  adapter,
  opening,
  context,
  testDependencies,
}: {
  adapter: Adapter | null;
  opening: RootRecoveryOpening | null;
  context: FeatureContext;
  /** Synthetic tests only; default uses the controller's secure runtime hash/token. */
  testDependencies?: TestDependencies;
}) {
  if (!adapter || !opening) return null;
  const scope = Object.freeze({ ...context.scope });
  function current(dispatch = false) {
    try {
      return (
        opening!.kind === kind &&
        opening!.userId === scope.userId &&
        opening!.sessionId === scope.sessionId &&
        opening!.workspaceId === scope.workspaceId &&
        opening!.isCurrent() &&
        opening!.canResolveKind(kind) &&
        (!dispatch || opening!.canPrepare())
      );
    } catch {
      return false;
    }
  }
  if (!context.active || !current()) return null;

  // The local check mirrors the stock coordinator's exact ACK contradiction protection.
  // The common adapter also retains verified ACKs across openings/feature bindings.
  const acknowledged = new Set<string>();
  function matches(receiptScope: RecoveryOpening) {
    return (
      receiptScope.userId === opening!.userId &&
      receiptScope.sessionId === opening!.sessionId &&
      receiptScope.workspaceId === opening!.workspaceId &&
      receiptScope.memberId === opening!.memberId &&
      receiptScope.kind === kind &&
      receiptScope.isCurrent()
    );
  }

  /** Pure terminal validator; never re-enters status or the serial shared store reader. */
  function validateReceipt(
    receiptScope: RecoveryOpening,
    token: OperationRecoveryToken,
    receipt: OperationRecoveryResponse
  ) {
    return (
      current() &&
      matches(receiptScope) &&
      samePair(receipt, token) &&
      (receipt.status === 'unknown' ||
        (receipt.kind === kind &&
          receipt.workspaceId === opening!.workspaceId &&
          receipt.memberId === opening!.memberId &&
          (receipt.status !== 'definitive_not_committed' || !acknowledged.has(pairKey(token)))))
    );
  }
  const binding = adapter.open(opening, validateReceipt);
  if (!binding || !current()) return null;

  function callCurrent(call: StockRecoveryCall, dispatch = false) {
    try {
      return current(dispatch) && !call.signal.aborted && matches(call);
    } catch {
      return false;
    }
  }
  function assertCall(call: StockRecoveryCall, dispatch = false) {
    if (!callCurrent(call, dispatch)) throw new Error('Stock recovery authority retired.');
  }
  const port: StockRecoveryContext['port'] = Object.freeze({
    async prepare(call) {
      assertCall(call, true);
      const result = await binding.prepare(call.token, call.signal, () => callCurrent(call, true));
      assertCall(call, true);
      return result;
    },
    async status(call) {
      assertCall(call);
      const result = await binding.status(call.token, call.signal, () => callCurrent(call));
      assertCall(call);
      return result;
    },
    async dispatch(call) {
      assertCall(call, true);
      if (call.variantId !== scope.variantId)
        throw new Error('Stock recovery target does not match the opening.');
      const response = await binding.dispatch(
        call.token,
        { kind, variantId: scope.variantId, input: call.input },
        call.signal,
        () => callCurrent(call, true)
      );
      assertCall(call, true);
      const ack = registeredWriterAckSchema.safeParse(response);
      if (
        !ack.success ||
        ack.data.kind !== kind ||
        ack.data.workspaceId !== opening.workspaceId ||
        ack.data.memberId !== opening.memberId ||
        !samePair(ack.data, call.token)
      )
        throw new Error('Stock recovery acknowledgment did not match.');
      acknowledged.add(pairKey(call.token));
      return ack.data;
    },
  });
  const refreshed = context.refreshBeforeSubmit;
  const owner = createStockRecovery({
    ...testDependencies,
    // This controller normally constructs a store using its own reader. Reuse ONLY the
    // root binding's guarded store. The pure validator above preserves the coordinator's
    // exact identity/ACK contradiction check at the common reader without a nested SDK
    // or store call (which would deadlock the shared serial pair lock).
    createStore: () => binding.store,
  });
  const boundContext: StockRecoveryContext = Object.freeze({
    ...context,
    scope,
    stock: context.stock && Object.freeze({ ...context.stock }),
    capability: context.capability && Object.freeze({ ...context.capability }),
    permissions: Object.freeze([...context.permissions]),
    memberId: opening.memberId,
    port,
    isCurrent: () => current(),
    isDispatchCurrent: () => current(true),
    refreshBeforeSubmit: async () => current(true) && (await refreshed()) && current(true),
  });
  return Object.freeze({ owner, context: boundContext });
}
type Bridge = NonNullable<ReturnType<typeof createStockRecoveryBridge>>;

/** Staged actual stock form. A failed binding renders no legacy fallback. */
export function StagedStockRecoveryHost({
  bridge,
  onClose,
  onRefreshStock,
}: {
  bridge: Bridge | null;
  onClose: () => void;
  onRefreshStock: () => void;
}) {
  if (!bridge) return null;
  return <StockRecoveryHost {...bridge} onClose={onClose} onRefreshStock={onRefreshStock} />;
}
