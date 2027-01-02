import {
  createProductInputSchema,
  type OperationRecoveryResponse,
  type OperationRecoveryToken,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';
import type { ApiClient } from '@repo/api-client';
import { useMemo } from 'react';

import { createRecoverableProductSubmission } from '@/catalog/createProductRecovery/createRecoverableProductSubmission';
import type {
  ProductRecoveryCall,
  ProductRecoveryOpening,
} from '@/catalog/createProductRecovery/types';
import { CreateProductHost } from '@/catalog/createProductScreen/createProductHost';
import { RegisteredManualOrderHost } from '@/orders/createOrderHost';
import {
  createRegisteredOrderDispatch,
  type RegisteredOrderPort,
} from '@/orders/createOrderEntry/registeredOrderDispatch';
import type { CreateOrderConnectionProof } from '@/orders/createOrderEntry/types';

import type { RootRecoveryOpening } from './rootRecoveryOpening';
import type { createSharedRootRecoveryAdapter } from './sharedRootRecoveryAdapter';
import type { RecoveryOpening } from './storage';
import type { useRootRecoveryCapture } from './useRootRecoveryCapture';
import type { useFreshRecoveryAction } from './useFreshRecoveryAction';

type Shared = NonNullable<ReturnType<typeof createSharedRootRecoveryAdapter>>;
type Capture = ReturnType<typeof useRootRecoveryCapture>;
type Begin = ReturnType<typeof useFreshRecoveryAction>;
type Purpose = 'dispatch' | 'resolve';
type Input = Omit<Parameters<Capture>[0], 'kind'>;
type Kind = 'manual_order_create' | 'product_create';
type Validator = (
  scope: RecoveryOpening,
  token: OperationRecoveryToken,
  receipt: OperationRecoveryResponse
) => boolean;
const blocked = { status: 'blocked' } as const;

function current(check: () => boolean) {
  try {
    return check() === true;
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
function samePair(a: OperationRecoveryToken, b: OperationRecoveryToken) {
  return a.operationId === b.operationId && a.fingerprint === b.fingerprint;
}

/**
 * Private staged bridge only. All methods use a single supplied root recovery runtime;
 * the kindless reader cannot prepare, and the kind-specific binding retains one fresh
 * reserve/prepare/dispatch grant. The feature-level call lease is narrowed into the
 * original shared root opening so even a held native cookie rechecks that exact call.
 */
function captureBindings({
  shared,
  capture,
  begin,
  input,
  kind,
  featureCurrent,
}: {
  shared: Shared;
  capture: Capture;
  begin: Begin;
  input: Input;
  kind: Kind;
  featureCurrent: () => boolean;
}) {
  const initialRestore = capture(input);
  const initialWriter = capture({ ...input, kind });
  if (
    !initialRestore ||
    initialRestore.kind !== undefined ||
    !initialWriter ||
    initialWriter.kind !== kind ||
    !sameActor(initialRestore, initialWriter) ||
    !current(initialRestore.isCurrent) ||
    !current(initialWriter.isCurrent)
  )
    return null;

  const restored = initialRestore;
  const writer = initialWriter;

  let activeCall: (() => boolean) | undefined;
  let retired = false;
  // Original root/selection/connection/feature lease never changes. Only the fresh capability
  // serial can be replaced; every old binding loses its immutable generation.
  let active = { restored, writer, epoch: Symbol() };
  let currentLifetime = () => current(restored.isCurrent) && current(writer.isCurrent);
  let currentAction: NonNullable<ReturnType<Begin>> | undefined;
  let refreshing = false;
  const lifetime = () => !retired && current(currentLifetime) && current(input.isOpeningCurrent);
  const actionCurrent = () =>
    lifetime() && current(featureCurrent) && (!activeCall || current(activeCall));
  const narrow = (opening: RootRecoveryOpening, epoch: symbol): RootRecoveryOpening =>
    Object.freeze({
      ...opening,
      isCurrent: () => active.epoch === epoch && current(opening.isCurrent) && actionCurrent(),
      canPrepare: () =>
        active.epoch === epoch &&
        opening.kind === kind &&
        current(opening.canPrepare) &&
        actionCurrent(),
      canResolveKind: (actualKind) =>
        active.epoch === epoch && opening.canResolveKind(actualKind) && actionCurrent(),
    });
  async function refreshFresh(
    prior: WorkspaceWriteCapabilities,
    refresh: () => Promise<WorkspaceWriteCapabilities | null>,
    isCapabilityCurrent: (proof: WorkspaceWriteCapabilities) => boolean,
    purpose: Purpose
  ): Promise<WorkspaceWriteCapabilities | null> {
    if (
      !lifetime() ||
      activeCall ||
      refreshing ||
      !isCapabilityCurrent(prior) ||
      prior.workspaceId !== restored.workspaceId ||
      prior.memberId !== restored.memberId
    )
      return null;
    refreshing = true;
    let fresh: WorkspaceWriteCapabilities | null = null;
    const action = begin({
      ...input,
      kind,
      purpose,
      capability: prior,
      isCapabilityCurrent,
      refreshCapability: async () => {
        fresh = await refresh();
        return fresh;
      },
    });
    if (!action) {
      refreshing = false;
      retired = true;
      return null;
    }
    // Retire the earlier transport generation before the intentional capability read.
    currentAction = action;
    currentLifetime = action.isLifetimeCurrent;
    active = { ...active, epoch: Symbol() };
    try {
      const nextWriter = await action.refresh();
      if (
        !nextWriter ||
        !fresh ||
        !lifetime() ||
        !isCapabilityCurrent(fresh) ||
        !sameActor(writer, nextWriter)
      ) {
        action.retire();
        retired = true;
        return null;
      }
      const refreshedInput = {
        ...input,
        capability: fresh,
        isCapabilityCurrent,
        isOpeningCurrent: () => action.isLifetimeCurrent() && input.isOpeningCurrent(),
      };
      const nextRestore = capture(refreshedInput);
      if (
        !nextRestore ||
        nextRestore.kind !== undefined ||
        !sameActor(restored, nextRestore) ||
        !current(nextRestore.isCurrent) ||
        !current(nextWriter.isCurrent) ||
        !lifetime()
      ) {
        action.retire();
        retired = true;
        return null;
      }
      active = { restored: nextRestore, writer: nextWriter, epoch: Symbol() };
      return fresh;
    } catch {
      action.retire();
      retired = true;
      return null;
    } finally {
      refreshing = false;
    }
  }
  function open(validate: Validator) {
    type Bound = NonNullable<ReturnType<Shared['open']>>;
    let cached: { epoch: symbol; restore: Bound; write: Bound } | undefined;
    function ensure() {
      const selected = active;
      if (
        refreshing ||
        !actionCurrent() ||
        !current(selected.restored.isCurrent) ||
        !current(selected.writer.isCurrent)
      )
        return null;
      if (cached?.epoch === selected.epoch) return cached;
      const restore = shared.open(narrow(selected.restored, selected.epoch), validate);
      const write = shared.open(narrow(selected.writer, selected.epoch), validate);
      if (!restore || !write || active !== selected) return null;
      return (cached = { epoch: selected.epoch, restore, write });
    }
    if (!ensure()) return null;
    type Scope = RecoveryOpening;
    function restoredScope(scope: Scope, epoch: symbol): Scope {
      return Object.freeze({
        ...scope,
        kind: undefined,
        isCurrent: () =>
          active.epoch === epoch &&
          current(scope.isCurrent) &&
          current(active.restored.isCurrent) &&
          actionCurrent(),
      });
    }
    function requireBinding() {
      const binding = ensure();
      if (!binding) throw new Error('No fresh root recovery binding.');
      return binding;
    }
    // Stable facade. A stale captured binding is never revived or used to create a new grant.
    return {
      get restore() {
        return requireBinding().restore;
      },
      get write() {
        return requireBinding().write;
      },
      store: Object.freeze({
        readPending(scope: Scope) {
          const binding = ensure();
          return binding && sameActor(scope, restored) && scope.kind === kind
            ? binding.restore.store.readPending(restoredScope(scope, binding.epoch))
            : Promise.resolve(blocked);
        },
        reserve(scope: Scope, token: OperationRecoveryToken) {
          const binding = ensure();
          return binding && sameActor(scope, writer) && scope.kind === kind
            ? binding.write.store.reserve(scope, token)
            : Promise.resolve(blocked);
        },
        reconcileAndClear(scope: Scope, token?: OperationRecoveryToken) {
          const binding = ensure();
          return binding && sameActor(scope, restored) && scope.kind === kind
            ? binding.restore.store.reconcileAndClear(restoredScope(scope, binding.epoch), token)
            : Promise.resolve(blocked);
        },
      }),
    };
  }
  async function call<T>(guard: () => boolean, run: () => Promise<T>): Promise<T> {
    if (activeCall || !actionCurrent() || !current(guard))
      throw new Error('Recovery feature call unavailable.');
    activeCall = guard;
    try {
      const result = await run();
      if (!actionCurrent()) throw new Error('Recovery feature call retired.');
      return result;
    } finally {
      if (activeCall === guard) activeCall = undefined;
    }
  }
  return {
    restored,
    writer,
    open,
    call,
    lifetime,
    refreshFresh,
    isNewWriteAvailable: () => lifetime() && current(input.isDispatchCurrent ?? (() => false)),
    canDispatch: () =>
      !refreshing && lifetime() && current(active.writer.canPrepare) && current(featureCurrent),
    retire() {
      retired = true;
      currentAction?.retire();
    },
  };
}

export function createStagedManualOrderRootBridge({
  shared,
  capture,
  begin,
  input,
  crypto,
}: {
  shared: Shared;
  capture: Capture;
  begin: Begin;
  input: Input;
  crypto?: Pick<Crypto, 'getRandomValues' | 'subtle'>;
}) {
  let dispatch: ReturnType<typeof createRegisteredOrderDispatch> | undefined;
  const scopes = captureBindings({
    shared,
    capture,
    begin,
    input,
    kind: 'manual_order_create',
    featureCurrent: () => dispatch?.isCurrent() ?? true,
  });
  if (!scopes) return null;
  let mustCommit: OperationRecoveryToken | undefined;
  const bindings = scopes.open(
    (scope, token, receipt) =>
      sameActor(scope, scopes.restored) &&
      current(scope.isCurrent) &&
      samePair(receipt, token) &&
      (receipt.status === 'unknown' ||
        (receipt.kind === 'manual_order_create' &&
          receipt.workspaceId === scope.workspaceId &&
          receipt.memberId === scope.memberId &&
          (receipt.status !== 'definitive_not_committed' ||
            !mustCommit ||
            !samePair(mustCommit, token))))
  );
  if (!bindings) return null;
  const port: RegisteredOrderPort = {
    prepare(call) {
      return scopes.call(call.isCurrent, () =>
        bindings.write.prepare(call.token, call.signal, call.isCurrent)
      );
    },
    dispatch(call) {
      return scopes.call(call.isCurrent, () =>
        bindings.write.dispatch(
          call.token,
          { kind: 'manual_order_create', input: call.input },
          call.signal,
          call.isCurrent
        )
      );
    },
    fence(call) {
      return scopes.call(call.isCurrent, () =>
        bindings.restore.fence(call.token, call.signal, call.isCurrent)
      );
    },
  };
  dispatch = createRegisteredOrderDispatch({
    opening: { ...scopes.writer, kind: 'manual_order_create', isCurrent: scopes.lifetime },
    port,
    crypto,
    isRegisteredDispatchCurrent: scopes.canDispatch,
    store: {
      readPending: bindings.store.readPending,
      reserve: bindings.store.reserve,
      async reconcileExact(scope, expected, requireCommitted) {
        if (requireCommitted) mustCommit = expected;
        const result = await bindings.store.reconcileAndClear(scope, expected);
        if (result.status === 'resolved' && mustCommit && samePair(mustCommit, expected))
          mustCommit = undefined;
        return result;
      },
    },
  });
  return Object.freeze({
    dispatch,
    refreshFresh: scopes.refreshFresh,
    isNewWriteAvailable: scopes.isNewWriteAvailable,
    retire() {
      scopes.retire();
      dispatch?.retire();
    },
  });
}

export function createStagedProductRootBridge({
  shared,
  capture,
  begin,
  input,
  client,
  hashRequest,
  createToken,
}: {
  shared: Shared;
  capture: Capture;
  begin: Begin;
  input: Input;
  client: ApiClient;
  hashRequest?: Parameters<typeof createRecoverableProductSubmission>[0]['hashRequest'];
  createToken?: Parameters<typeof createRecoverableProductSubmission>[0]['createToken'];
}) {
  let feature: ProductRecoveryOpening | undefined;
  const scopes = captureBindings({
    shared,
    capture,
    begin,
    input,
    kind: 'product_create',
    featureCurrent: () => (feature ? current(feature.isCurrent) : true),
  });
  if (!scopes) return null;
  type Bindings = NonNullable<ReturnType<typeof scopes.open>>;
  let bindings: Bindings | null = null;
  function assertCall(call: ProductRecoveryCall, writing = false) {
    if (
      !bindings ||
      !feature ||
      !current(feature.isCurrent) ||
      !current(call.isCurrent) ||
      !sameActor(call, scopes!.restored) ||
      call.kind !== 'product_create' ||
      (writing && !scopes!.canDispatch())
    )
      throw new Error('Product recovery feature retired.');
    return bindings;
  }
  const owner = createRecoverableProductSubmission({
    hashRequest,
    createToken,
    isRegisteredDispatchCurrent: scopes.canDispatch,
    createStore: (_reader, validateReceipt) => {
      // The controller's exact pure validator runs on the single root-owned status read.
      bindings = scopes.open(validateReceipt);
      return bindings?.store ?? null;
    },
    createPort(opening) {
      if (
        !bindings ||
        opening.client !== client ||
        !sameActor(opening, scopes.restored) ||
        opening.kind !== 'product_create'
      )
        return null;
      feature = opening;
      return {
        prepare(call) {
          const b = assertCall(call, true);
          return scopes.call(call.isCurrent, () =>
            b.write.prepare(call.token, call.signal, call.isCurrent)
          );
        },
        status(call) {
          const b = assertCall(call);
          return scopes.call(call.isCurrent, () =>
            b.restore.status(call.token, call.signal, call.isCurrent)
          );
        },
        fence(call) {
          const b = assertCall(call);
          return scopes.call(call.isCurrent, () =>
            b.restore.fence(call.token, call.signal, call.isCurrent)
          );
        },
        create(call) {
          const b = assertCall(call, true);
          const input = createProductInputSchema.parse(JSON.parse(call.payload));
          return scopes.call(call.isCurrent, () =>
            b.write.dispatch(
              call.token,
              { kind: 'product_create', input },
              call.signal,
              call.isCurrent
            )
          );
        },
      };
    },
  });
  if (!bindings) return null;
  return Object.freeze({
    owner,
    refreshFresh: scopes.refreshFresh,
    isNewWriteAvailable: scopes.isNewWriteAvailable,
    retire() {
      scopes.retire();
      owner.sync(null);
    },
  });
}

/** Explicit staged hosts only; null bridge never falls through to a legacy writer. */
export function StagedManualOrderRootHost({
  bridge,
  openId,
  connection,
  onAccessLost,
  onRefreshOrders,
}: {
  bridge: ReturnType<typeof createStagedManualOrderRootBridge>;
  openId: string;
  connection: CreateOrderConnectionProof;
  onAccessLost: () => void;
  onRefreshOrders: () => void;
}) {
  const recovery = useMemo(
    () =>
      bridge
        ? {
            dispatch: bridge.dispatch,
            onRefreshOrders,
            refreshFresh: bridge.refreshFresh,
            isNewWriteAvailable: bridge.isNewWriteAvailable,
          }
        : null,
    [bridge, onRefreshOrders]
  );
  if (!recovery) return null;
  return (
    <RegisteredManualOrderHost
      openId={openId}
      connection={connection}
      onAccessLost={onAccessLost}
      recovery={recovery}
    />
  );
}
export function StagedProductRootHost({
  bridge,
  openId,
  isOpeningCurrent,
  subscribeOpening,
}: {
  bridge: ReturnType<typeof createStagedProductRootBridge>;
  openId: string;
  isOpeningCurrent: () => boolean;
  subscribeOpening?: (notify: () => void) => () => void;
}) {
  if (!bridge) return null;
  return (
    <CreateProductHost
      owner={bridge.owner}
      openId={openId}
      isOpeningCurrent={isOpeningCurrent}
      subscribeOpening={subscribeOpening}
      allowRecoveryOnly
      refreshFresh={bridge.refreshFresh}
      isNewWriteAvailable={bridge.isNewWriteAvailable}
    />
  );
}
