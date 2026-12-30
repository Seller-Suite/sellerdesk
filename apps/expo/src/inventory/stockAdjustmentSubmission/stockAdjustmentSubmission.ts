import { adjustStock, ApiError, type ApiClient } from '@repo/api-client';
import {
  API_ERROR_CODES,
  adjustStockInputSchema,
  IDEMPOTENCY_KEY_PATTERN,
  workspaceListItemSchema,
} from '@repo/contracts';

import {
  canAdjustStock,
  createStockAdjustmentDraftKey,
  createStockAdjustmentPermissionKey,
  validateStockAdjustmentDraft,
  type StockAdjustmentDraftResult,
  type StockAdjustmentScope,
  type StockAdjustmentStock,
  type StockSnapshot,
} from '../stockAdjustmentDraft';
import { readStockLevel } from '../stockAdjustmentDraft/utils';
import type { StockAdjustmentSubmissionContext, StockAdjustmentSubmissionResult } from './types';
import {
  createStockAdjustmentMarkerKey,
  stockAdjustmentUncertainty,
  type StockAdjustmentUncertainty,
} from './uncertainty';

const MAX_TERMINAL_OPENINGS = 100;
type Attempt = Readonly<{ key: string; input: string }>;
type Opening = {
  token: symbol;
  identity: string;
  markerKey: string;
  usedKeys: Set<string>;
  snapshot: string;
  client: ApiClient;
  scope: StockAdjustmentScope;
  stock: StockAdjustmentStock;
  permissions: readonly string[];
  state: 'ready' | 'completed' | 'denied' | 'stockConflict' | 'rejected';
  attempt?: Attempt;
};

/** Copy the exact tags; never trust a subsequently mutated caller object. */
function scopeCopy({ userId, sessionId, workspaceId, variantId, openId }: StockAdjustmentScope) {
  return { userId, sessionId, workspaceId, variantId, openId };
}

function sameStock(left: StockSnapshot, right: StockSnapshot) {
  return (
    left.onHand === right.onHand &&
    left.reserved === right.reserved &&
    left.available === right.available
  );
}

/** No caller-supplied preview, version, quantity or reason can bypass the actual shared draft validator. */
function validatedPayload(opening: Opening, draft: StockAdjustmentDraftResult) {
  if (
    !draft ||
    draft.unavailable !== null ||
    draft.variantId !== opening.scope.variantId ||
    createStockAdjustmentDraftKey(draft.scope, opening.permissions) !== opening.identity ||
    draft.permissionKey !== opening.stock.permissionKey ||
    draft.stockVersion !== opening.stock.version
  )
    return;
  const parsed = adjustStockInputSchema.safeParse(draft.input);
  if (!parsed.success) return;
  const current = validateStockAdjustmentDraft({
    scope: opening.scope,
    stock: opening.stock,
    permissions: opening.permissions,
    text: { quantity: String(parsed.data.quantity), reason: parsed.data.reason },
  });
  if (
    !current.input ||
    !current.before ||
    !current.preview ||
    !draft.before ||
    !draft.preview ||
    !sameStock(draft.before, current.before) ||
    !sameStock(draft.preview.before, current.preview.before) ||
    !sameStock(draft.preview.after, current.preview.after)
  )
    return;
  return JSON.stringify(current.input);
}

/**
 * Owner-scoped coordinator. The host must sync the actual authenticated context and
 * authoritative stock on every change/close, and supply a proven positive capability, not infer
 * one from permission or a default flag. The stock/version check is UX safety, NOT a server CAS:
 * the server accepts a signed delta only and applies it to its locked current stock.
 * No auto submit, generated key, retry, or inferred confirmation. An attempt is marked uncertain, by
 * account, workspace and variant, in a runtime-lifetime registry the moment its key is committed. If it loses
 * its scope or original stock snapshot, its private key and body are dropped but the marker remains and blocks
 * fresh adjustments of that variant. Only a definitive server answer clears it; a refresh alone cannot show
 * whether this particular adjustment committed, and no lookup-only endpoint exists.
 */
export function createStockAdjustmentSubmission(
  uncertainty: StockAdjustmentUncertainty = stockAdjustmentUncertainty
) {
  let current: Opening | undefined;
  let flight: AbortController | undefined;
  let preparing = false;
  const ownMarkers = new Set<string>();
  const terminalOpenings = new Map<string, 'denied' | 'completed'>();

  /** Remembers a finished opening id, keeping only the most recent so the map stays small. */
  function rememberTerminal(openId: string, state: 'denied' | 'completed') {
    terminalOpenings.set(openId, state);
    if (terminalOpenings.size > MAX_TERMINAL_OPENINGS) {
      terminalOpenings.delete(terminalOpenings.keys().next().value as string);
    }
  }

  /** Drops the opening and its private key and body. An unresolved attempt stays marked by account, workspace and variant. */
  function retire() {
    current = undefined;
    flight?.abort();
  }

  /** The key may have committed; block fresh adjustments of this variant until the server answers definitively. */
  function markUncertain(opening: Opening) {
    uncertainty.mark(opening.markerKey);
    ownMarkers.add(opening.markerKey);
  }

  /** A definitive server answer for this attempt ends the uncertainty. */
  function settle(opening: Opening) {
    uncertainty.clear(opening.markerKey);
    ownMarkers.delete(opening.markerKey);
  }

  function reconcile(opening: Opening): StockAdjustmentSubmissionResult {
    opening.attempt = undefined;
    return { status: 'reconcile' };
  }

  function failure(
    opening: Opening,
    error: unknown,
    retry: boolean
  ): StockAdjustmentSubmissionResult {
    if (error instanceof ApiError) {
      const denied = [401, 403, 404].includes(error.status);
      const conflict = error.status === 409 && error.code === API_ERROR_CODES.STOCK_CONFLICT;
      const rejected = error.status === 422 && error.code === API_ERROR_CODES.VALIDATION_FAILED;
      if (error.status === 409 && error.code === API_ERROR_CODES.IDEMPOTENCY_CONFLICT)
        return reconcile(opening);
      if (denied || conflict || rejected) {
        // A retry refusal says nothing about whether the original uncertain attempt committed.
        if (retry) return reconcile(opening);
        opening.attempt = undefined;
        settle(opening);
        opening.state = denied ? 'denied' : conflict ? 'stockConflict' : 'rejected';
        if (denied) rememberTerminal(opening.scope.openId, 'denied');
        return { status: opening.state };
      }
    }
    return { status: 'ambiguous' };
  }

  async function send(
    token: symbol,
    draft?: StockAdjustmentDraftResult,
    key?: string,
    retry = false
  ): Promise<StockAdjustmentSubmissionResult> {
    const opening = current;
    if (!opening || opening.token !== token) return { status: 'inactive' };
    if (opening.state !== 'ready') return { status: opening.state };
    if (preparing || flight) return { status: 'busy' };
    preparing = true;
    try {
      if (retry) {
        if (!opening.attempt) {
          return uncertainty.has(opening.markerKey)
            ? { status: 'reconcile' }
            : { status: 'inactive' };
        }
      } else {
        if (opening.attempt || uncertainty.has(opening.markerKey)) return { status: 'reconcile' };
        let input: string | undefined;
        try {
          input = draft && validatedPayload(opening, draft);
        } catch {
          return { status: 'invalid' };
        }
        if (current !== opening) return { status: 'inactive' };
        if (!input) return { status: 'invalid' };
        if (
          typeof key !== 'string' ||
          !IDEMPOTENCY_KEY_PATTERN.test(key) ||
          opening.usedKeys.has(key)
        )
          return { status: 'invalidKey' };
        opening.usedKeys.add(key);
        opening.attempt = Object.freeze({ key, input });
        markUncertain(opening);
      }
    } finally {
      preparing = false;
    }
    const controller = new AbortController();
    flight = controller;
    try {
      const attempt = opening.attempt!;
      const outcome = await adjustStock(
        opening.client,
        { workspaceId: opening.scope.workspaceId, variantId: opening.scope.variantId },
        JSON.parse(attempt.input),
        { idempotencyKey: attempt.key, signal: controller.signal }
      );
      if (current !== opening) return { status: 'inactive' };
      // Typed client checks movement identity, normalized reason, delta, variant, and stock invariant.
      // A replay can return a later version/stock; don't invent before/after or compare to preview.
      opening.attempt = undefined;
      settle(opening);
      opening.state = 'completed';
      rememberTerminal(opening.scope.openId, 'completed');
      return { status: 'confirmed', outcome };
    } catch (error) {
      if (current !== opening) return { status: 'inactive' };
      return failure(opening, error, retry);
    } finally {
      flight = undefined;
    }
  }

  function sync(context: StockAdjustmentSubmissionContext | null) {
    const { scope, stock, permissions, capability } = context ?? {};
    if (
      !context ||
      context.active !== true ||
      !scope ||
      !stock ||
      !permissions ||
      !workspaceListItemSchema.shape.permissions.safeParse(permissions).success ||
      !canAdjustStock(permissions) ||
      !capability ||
      capability.enabled !== true
    ) {
      retire();
      return;
    }
    const permissionKey = createStockAdjustmentPermissionKey(permissions);
    const identity = createStockAdjustmentDraftKey(scope, permissions);
    if (
      capability.permissionKey !== permissionKey ||
      createStockAdjustmentDraftKey(capability, permissions) !== identity ||
      !readStockLevel(stock, scope, permissionKey)
    ) {
      retire();
      return;
    }
    const snapshot = JSON.stringify([stock.version, stock.onHand, stock.reserved, stock.available]);
    if (
      current?.identity !== identity ||
      current.client !== context.client ||
      current.snapshot !== snapshot
    ) {
      retire();
      // Denial or successful submission cannot be cleared by a stock refresh in the same opening.
      current = {
        token: Symbol(),
        identity,
        markerKey: createStockAdjustmentMarkerKey(scope),
        usedKeys: new Set(),
        snapshot,
        client: context.client,
        scope: scopeCopy(scope),
        stock: {
          ...scopeCopy(scope),
          permissionKey,
          version: stock.version,
          onHand: stock.onHand,
          reserved: stock.reserved,
          available: stock.available,
        },
        permissions: [...permissions],
        state: terminalOpenings.get(scope.openId) ?? 'ready',
      };
    }
    const token = current.token;
    return {
      submit: (draft: StockAdjustmentDraftResult, key: string) => send(token, draft, key),
      // The explicit recovery action cannot substitute a body or key; it sends the immutable original.
      retry: () => send(token, undefined, undefined, true),
      close: () => {
        if (current?.token === token) retire();
      },
    };
  }
  return {
    sync,
    /** True while an adjustment of the given variant (or any this owner started) may have committed. */
    needsReconciliation: (scope?: StockAdjustmentScope) => {
      if (scope) return uncertainty.has(createStockAdjustmentMarkerKey(scope));
      return (
        Boolean(current && uncertainty.has(current.markerKey)) ||
        [...ownMarkers].some((key) => uncertainty.has(key))
      );
    },
  };
}
