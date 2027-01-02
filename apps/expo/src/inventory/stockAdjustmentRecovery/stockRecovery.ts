import {
  adjustStockInputSchema,
  adjustStockScopeSchema,
  operationRecoveryResponseSchema,
  workspaceListItemSchema,
  type AdjustStockInput,
  type OperationRecoveryToken,
} from '@repo/contracts';
import { createSecureRecoveryToken } from '@/operationRecovery/crypto';
import type {
  createDeviceRecoveryStore,
  RecoveryOpening,
  RecoveryReceiptReader,
} from '@/operationRecovery/storage';
import {
  canAdjustStock,
  createStockAdjustmentDraftKey,
  createStockAdjustmentPermissionKey,
  validateStockAdjustmentDraft,
  type StockAdjustmentDraftResult,
} from '../stockAdjustmentDraft';
import { readStockLevel } from '../stockAdjustmentDraft/utils';
import type { StockAdjustmentSubmissionContext } from '../stockAdjustmentSubmission/types';

const kind = 'stock_adjustment' as const;
type DeviceStore = ReturnType<typeof createDeviceRecoveryStore>;
export type StockRecoveryCall = Readonly<
  RecoveryOpening & { kind: typeof kind; token: OperationRecoveryToken; signal: AbortSignal }
>;
export type StockRecoveryPort = Readonly<{
  prepare: (call: StockRecoveryCall) => Promise<unknown>;
  status: (call: StockRecoveryCall) => Promise<unknown>;
  /** Acknowledgment only; the result must never stand in for exact receipt status. */
  dispatch: (
    call: StockRecoveryCall & { variantId: string; input: AdjustStockInput }
  ) => Promise<unknown>;
}>;
export type StockRecoveryContext = Readonly<
  StockAdjustmentSubmissionContext & {
    memberId: string;
    /** Captured monotonic root/member/session/visit/connection proof. */
    isCurrent: () => boolean;
    /** Separate monotonic new-write proof, independent of existing receipt resolution.
     * The root must retain the fresh registered admission through credentials and dispatch.
     * An absent, false or throwing proof never authorizes reservation or transport. */
    isDispatchCurrent: () => boolean;
    /** Fresh registered-capability and unchanged reviewed stock; old write flag alone is insufficient. */
    refreshBeforeSubmit: () => Promise<boolean>;
    port: StockRecoveryPort;
  }
>;
export type StockRecoveryStatus =
  | 'clear'
  | 'pending'
  | 'blocked'
  | 'busy'
  | 'invalid'
  | 'inactive'
  | 'committed'
  | 'definitive_not_committed';

export async function hashStockRecoveryRequest(
  workspaceId: string,
  memberId: string,
  variantId: string,
  input: AdjustStockInput,
  subtle: Pick<SubtleCrypto, 'digest'> | undefined = globalThis.crypto?.subtle
) {
  const parsed = adjustStockInputSchema.parse(input);
  if (!subtle) throw new Error('Secure hashing unavailable.');
  const preimage = JSON.stringify([
    'stock.adjust',
    workspaceId.toLowerCase(),
    memberId.toLowerCase(),
    variantId.toLowerCase(),
    parsed.quantity,
    parsed.reason,
  ]);
  const bytes = new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(preimage)));
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}

type Dependencies = {
  createStore: (readReceipt: RecoveryReceiptReader) => DeviceStore | null;
  hashRequest?: typeof hashStockRecoveryRequest;
  createToken?: typeof createSecureRecoveryToken;
};

function pairKey(token: OperationRecoveryToken) {
  return JSON.stringify([token.operationId, token.fingerprint]);
}

function samePair(a: OperationRecoveryToken, b: OperationRecoveryToken) {
  return a.operationId === b.operationId && a.fingerprint === b.fingerprint;
}

/** Strict staged ACK contract shared with the registered transport; never interpret it as a receipt. */
function exactAck(value: unknown, call: StockRecoveryCall) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const ack = value as Record<string, unknown>;
  return (
    Object.keys(ack).sort().join(',') === 'ack,fingerprint,kind,memberId,operationId,workspaceId' &&
    ack.ack === 'dispatched' &&
    ack.kind === call.kind &&
    ack.workspaceId === call.workspaceId &&
    ack.memberId === call.memberId &&
    ack.operationId === call.token.operationId &&
    ack.fingerprint === call.token.fingerprint
  );
}

function validDraft(context: StockRecoveryContext, draft: StockAdjustmentDraftResult) {
  const { scope, permissions, stock, capability } = context;
  const permissionKey = createStockAdjustmentPermissionKey(permissions);
  if (
    !context.active ||
    !canAdjustStock(permissions) ||
    !workspaceListItemSchema.shape.permissions.safeParse(permissions).success ||
    !stock ||
    !capability ||
    capability.enabled !== true ||
    capability.permissionKey !== permissionKey ||
    createStockAdjustmentDraftKey(capability, permissions) !==
      createStockAdjustmentDraftKey(scope, permissions) ||
    !readStockLevel(stock, scope, permissionKey) ||
    draft.unavailable !== null ||
    draft.permissionKey !== permissionKey ||
    draft.stockVersion !== stock.version ||
    draft.variantId !== scope.variantId ||
    createStockAdjustmentDraftKey(draft.scope, permissions) !==
      createStockAdjustmentDraftKey(scope, permissions)
  )
    return null;
  const parsed = adjustStockInputSchema.safeParse(draft.input);
  if (!parsed.success) return null;
  const checked = validateStockAdjustmentDraft({
    scope,
    permissions,
    stock,
    text: { quantity: String(parsed.data.quantity), reason: parsed.data.reason },
  });
  return checked.input &&
    JSON.stringify(checked.before) === JSON.stringify(draft.before) &&
    JSON.stringify(checked.preview) === JSON.stringify(draft.preview)
    ? checked.input
    : null;
}

/**
 * Staged stock host coordinator. Never sends a raw/legacy key, retries dispatch, adopts a foreign
 * recovery pair, or clears storage on transport acknowledgment. The original draft lives only
 * within a single submit call; only the protected pair persists across route/device restarts.
 */
export function createStockRecovery({
  createStore,
  hashRequest = hashStockRecoveryRequest,
  createToken = createSecureRecoveryToken,
}: Dependencies) {
  type Lease = {
    context: StockRecoveryContext;
    opening: RecoveryOpening;
    controller: AbortController;
    identity: string;
    terminal?: 'committed' | 'definitive_not_committed';
  };
  let active: Lease | undefined;
  let busy = false;
  let observed: OperationRecoveryToken | undefined;
  const completed = new Set<string>();
  const acknowledged = new Set<string>();

  function live(lease: Lease) {
    try {
      return active === lease && !lease.controller.signal.aborted && lease.context.isCurrent();
    } catch {
      return false;
    }
  }
  function dispatchCurrent(lease: Lease) {
    try {
      return live(lease) && lease.context.isDispatchCurrent?.() === true;
    } catch {
      return false;
    }
  }
  function call(
    lease: Lease,
    token: OperationRecoveryToken,
    authority: RecoveryOpening = lease.opening
  ): StockRecoveryCall {
    return Object.freeze({
      ...authority,
      kind,
      token: Object.freeze({ ...token }),
      signal: lease.controller.signal,
    });
  }
  const store = createStore(async (opening, token) => {
    const lease = active;
    if (!lease || lease.opening !== opening || !live(lease))
      throw new Error('Retired stock recovery.');
    const receipt = await lease.context.port.status(call(lease, token));
    if (!live(lease)) throw new Error('Retired stock recovery.');
    const parsed = operationRecoveryResponseSchema.safeParse(receipt);
    if (
      acknowledged.has(pairKey(token)) &&
      parsed.success &&
      parsed.data.status === 'definitive_not_committed'
    )
      throw new Error('Inconsistent recovery receipt.');
    return receipt;
  });

  function retire() {
    const previous = active;
    active = undefined;
    previous?.controller.abort();
  }

  async function inspect(lease: Lease): Promise<StockRecoveryStatus> {
    if (!store || !live(lease)) return 'blocked';
    if (lease.terminal) return lease.terminal;
    if (completed.has(lease.identity)) return 'blocked';
    const slot = await store.readPending(lease.opening);
    if (!live(lease) || slot.status === 'blocked') return 'blocked';
    if (observed && (slot.status !== 'pending' || !samePair(slot.token, observed)))
      return 'blocked';
    if (slot.status === 'pending') {
      observed = slot.token;
      return 'pending';
    }
    return 'clear';
  }

  async function resolve(lease: Lease): Promise<StockRecoveryStatus> {
    const result = await inspect(lease);
    if (result !== 'pending' || !observed || !store || !live(lease)) return result;
    const token = observed;
    const receipt = await store.reconcileAndClear(lease.opening, token);
    if (!live(lease)) return 'inactive';
    if (receipt.status !== 'resolved') return receipt.status === 'pending' ? 'pending' : 'blocked';
    observed = undefined;
    acknowledged.delete(pairKey(token));
    // Retire this opening even when it observed a previous variant's receipt; never silently
    // reuse the same draft to submit after resolving any previous operation.
    completed.add(lease.identity);
    lease.terminal = receipt.outcome;
    return receipt.outcome;
  }

  async function submit(
    lease: Lease,
    draft: StockAdjustmentDraftResult
  ): Promise<StockRecoveryStatus> {
    if (!store || !live(lease)) return 'inactive';
    if (completed.has(lease.identity)) return 'blocked';
    const input = validDraft(lease.context, draft);
    if (!input) return 'invalid';
    if ((await inspect(lease)) !== 'clear' || !live(lease)) return 'blocked';
    if (!(await lease.context.refreshBeforeSubmit()) || !dispatchCurrent(lease)) return 'blocked';
    const { workspaceId, variantId } = lease.context.scope;
    const hash = await hashRequest(workspaceId, lease.context.memberId, variantId, input);
    if (!dispatchCurrent(lease)) return 'blocked';
    const token = Object.freeze({ ...(await createToken(kind, hash)) });
    if (!dispatchCurrent(lease)) return 'blocked';
    // This authority is deliberately distinct from the resolution opening. The protected
    // backend and credential holding adapter must recheck it at their actual commit boundary.
    const writeOpening = Object.freeze({
      ...lease.opening,
      isCurrent: () => dispatchCurrent(lease),
    });
    const reserved = await store.reserve(writeOpening, token);
    if (reserved.status !== 'occupied') observed = token;
    if (!dispatchCurrent(lease) || reserved.status !== 'reserved') return 'blocked';
    const prepared = operationRecoveryResponseSchema.safeParse(
      await lease.context.port.prepare(call(lease, token, writeOpening))
    );
    if (
      !dispatchCurrent(lease) ||
      !prepared.success ||
      prepared.data.status !== 'pending' ||
      prepared.data.kind !== kind ||
      prepared.data.workspaceId !== workspaceId ||
      prepared.data.memberId !== lease.context.memberId ||
      !samePair(prepared.data, token)
    )
      return 'blocked';
    const slot = await store.readPending(writeOpening);
    if (!dispatchCurrent(lease) || slot.status !== 'pending' || !samePair(slot.token, token))
      return 'blocked';
    if (!(await lease.context.refreshBeforeSubmit()) || !dispatchCurrent(lease)) return 'blocked';
    // No replay. A rejected or lost response still leaves the exact pair reserved for status.
    try {
      const request = call(lease, token, writeOpening);
      if (!request.isCurrent()) return 'blocked';
      const ack = await lease.context.port.dispatch({ ...request, variantId, input });
      if (!live(lease)) return 'inactive';
      if (!request.isCurrent() || !exactAck(ack, request)) return 'pending';
      acknowledged.add(pairKey(token));
    } catch {
      return 'pending';
    }
    return resolve(lease);
  }

  async function guarded(lease: Lease, fn: () => Promise<StockRecoveryStatus>) {
    if (!live(lease)) return 'inactive' as const;
    if (busy) return 'busy' as const;
    busy = true;
    try {
      return await fn();
    } catch {
      return 'blocked' as const;
    } finally {
      busy = false;
    }
  }

  function open(context: StockRecoveryContext) {
    retire();
    const { scope, permissions } = context;
    if (
      !context.active ||
      !canAdjustStock(permissions) ||
      !workspaceListItemSchema.shape.permissions.safeParse(permissions).success ||
      !adjustStockScopeSchema.safeParse({
        workspaceId: scope.workspaceId,
        variantId: scope.variantId,
      }).success ||
      !context.memberId ||
      !scope.openId ||
      !scope.userId ||
      !scope.sessionId
    )
      return null;
    const controller = new AbortController();
    const captured = Object.freeze({
      ...context,
      scope: Object.freeze({ ...scope }),
      permissions: Object.freeze([...permissions]),
      stock: context.stock && Object.freeze({ ...context.stock }),
      capability: context.capability && Object.freeze({ ...context.capability }),
      port: Object.freeze({ ...context.port }),
    });
    const lease: Lease = {
      context: captured,
      controller,
      identity: JSON.stringify([
        createStockAdjustmentDraftKey(scope, permissions),
        context.memberId,
      ]),
      opening: Object.freeze({
        userId: scope.userId,
        sessionId: scope.sessionId,
        workspaceId: scope.workspaceId,
        memberId: context.memberId,
        kind,
        isCurrent: () => live(lease),
      }),
    };
    active = lease;
    return {
      inspect: () => guarded(lease, () => inspect(lease)),
      submit: (draft: StockAdjustmentDraftResult) => guarded(lease, () => submit(lease, draft)),
      resolve: () => guarded(lease, () => resolve(lease)),
      close: () => {
        if (active === lease) retire();
      },
    };
  }
  return { open };
}
