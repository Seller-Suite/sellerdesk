import {
  MAX_MINOR_UNITS,
  OrderDomainError,
  adjustOnHand,
  adjustStockInputSchema,
  adjustStockScopeSchema,
  availableStock,
  stockLevelSchema,
  type StockLevel,
} from '@repo/contracts';

import {
  SIGNED_WHOLE_NUMBER_PATTERN,
  STOCK_ADJUSTMENT_MESSAGES,
  STOCK_ADJUSTMENT_PERMISSION,
  STOCK_READ_PERMISSION,
  UNICODE_MINUS,
} from './constants';
import type {
  ParseResult,
  StockAdjustmentDraftResult,
  StockAdjustmentDraftText,
  StockAdjustmentPreview,
  StockAdjustmentScope,
  StockAdjustmentStock,
  StockAdjustmentUnavailable,
  StockSnapshot,
} from './types';

export const EMPTY_STOCK_ADJUSTMENT_DRAFT: StockAdjustmentDraftText = { quantity: '', reason: '' };

/** Both server permissions are necessary to preview an adjustment. The server still authorizes any later write. */
export function canAdjustStock(permissions: readonly string[]): boolean {
  return (
    permissions.includes(STOCK_ADJUSTMENT_PERMISSION) && permissions.includes(STOCK_READ_PERMISSION)
  );
}

/** Canonicalizes the complete permission set, so a role change remounts the draft even when write stays allowed. */
export function createStockAdjustmentPermissionKey(permissions: readonly string[]): string {
  return JSON.stringify([...new Set(permissions)].sort());
}

/** Identifies one authenticated, open draft. A new key means a new, empty draft. */
export function createStockAdjustmentDraftKey(
  scope: StockAdjustmentScope,
  permissions: readonly string[]
): string {
  return JSON.stringify([
    scope.userId,
    scope.sessionId,
    scope.workspaceId,
    scope.variantId,
    scope.openId,
    createStockAdjustmentPermissionKey(permissions),
  ]);
}

/** The client contract validates workspace and variant UUIDs; local actor/open tags must also exist. */
function isStockAdjustmentScopeValid(scope: StockAdjustmentScope): boolean {
  return (
    [scope.userId, scope.sessionId, scope.openId].every(
      (id) => typeof id === 'string' && id.trim().length > 0
    ) &&
    adjustStockScopeSchema.safeParse({ workspaceId: scope.workspaceId, variantId: scope.variantId })
      .success
  );
}

/** A scoped invalidation contains no old stock or input; consumers must discard results from closed scopes. */
export function unavailableStockAdjustmentDraft(
  scope: StockAdjustmentScope,
  permissionKey: string,
  unavailable: StockAdjustmentUnavailable
): StockAdjustmentDraftResult {
  const { userId, sessionId, workspaceId, variantId, openId } = scope;
  return {
    scope: { userId, sessionId, workspaceId, variantId, openId },
    permissionKey,
    variantId,
    unavailable,
    stockVersion: null,
    errors: {},
    before: null,
    preview: null,
    input: null,
  };
}

/** Reads the signed whole quantity: not blank, whole, not zero and within the stored movement bounds. */
export function parseStockQuantity(text: string): ParseResult<number> {
  const normalised = text.trim().replaceAll(UNICODE_MINUS, '-');
  if (normalised === '') {
    return { ok: false, error: STOCK_ADJUSTMENT_MESSAGES.QUANTITY_REQUIRED };
  }
  if (!SIGNED_WHOLE_NUMBER_PATTERN.test(normalised)) {
    return { ok: false, error: STOCK_ADJUSTMENT_MESSAGES.QUANTITY_WHOLE_NUMBER };
  }
  const quantity = Number(normalised);
  if (quantity === 0) {
    return { ok: false, error: STOCK_ADJUSTMENT_MESSAGES.QUANTITY_NONZERO };
  }
  if (!adjustStockInputSchema.shape.quantity.safeParse(quantity).success) {
    return { ok: false, error: STOCK_ADJUSTMENT_MESSAGES.QUANTITY_OUT_OF_RANGE };
  }
  return { ok: true, value: quantity };
}

/** Uses the actual shared request validator, mapping its issues to the existing field wording. */
export function parseStockReason(text: string): ParseResult<string> {
  const parsed = adjustStockInputSchema.shape.reason.safeParse(text);
  if (parsed.success) return { ok: true, value: parsed.data };
  switch (parsed.error.issues[0]?.code) {
    case 'too_small':
      return { ok: false, error: STOCK_ADJUSTMENT_MESSAGES.REASON_REQUIRED };
    case 'too_big':
      return { ok: false, error: STOCK_ADJUSTMENT_MESSAGES.REASON_TOO_LONG };
    case 'invalid_format':
      return { ok: false, error: STOCK_ADJUSTMENT_MESSAGES.REASON_SINGLE_LINE };
    case 'custom':
      return { ok: false, error: STOCK_ADJUSTMENT_MESSAGES.REASON_NO_CONTACT_DETAILS };
    default:
      return { ok: false, error: STOCK_ADJUSTMENT_MESSAGES.REASON_INVALID };
  }
}

/** Reads on hand, reserved and available from a stock level. */
export function toStockSnapshot(level: StockLevel): StockSnapshot {
  return { onHand: level.onHand, reserved: level.reserved, available: availableStock(level) };
}

/**
 * Accepts only a real, internally consistent server snapshot tagged for the exact session, permissions and opening.
 * The available count must agree with the server's on-hand/reserved invariant; never patch invalid data locally.
 */
export function readStockLevel(
  stock: StockAdjustmentStock | undefined,
  scope: StockAdjustmentScope,
  permissionKey: string
): StockLevel | null {
  if (
    !isStockAdjustmentScopeValid(scope) ||
    !stock ||
    stock.userId !== scope.userId ||
    stock.sessionId !== scope.sessionId ||
    stock.workspaceId !== scope.workspaceId ||
    stock.variantId !== scope.variantId ||
    stock.openId !== scope.openId ||
    stock.permissionKey !== permissionKey ||
    !Number.isSafeInteger(stock.version) ||
    stock.version < 1
  ) {
    return null;
  }
  const parsed = stockLevelSchema.safeParse({ onHand: stock.onHand, reserved: stock.reserved });
  return parsed.success && stock.available === availableStock(parsed.data) ? parsed.data : null;
}

/**
 * Shows the real before and after of a signed change using the shared `adjustOnHand` rule. A change that
 * would take on hand below what is reserved, or above the maximum, is refused with the API's wording.
 */
export function previewStockAdjustment(
  level: StockLevel,
  quantity: number
): ParseResult<StockAdjustmentPreview> {
  const parsed = parseStockQuantity(String(quantity));
  if (!parsed.ok) return parsed;
  try {
    const next = adjustOnHand(level, parsed.value);
    return { ok: true, value: { before: toStockSnapshot(level), after: toStockSnapshot(next) } };
  } catch (error) {
    if (!(error instanceof OrderDomainError)) {
      throw error;
    }
    return {
      ok: false,
      error:
        level.onHand + quantity > MAX_MINOR_UNITS
          ? STOCK_ADJUSTMENT_MESSAGES.STOCK_OVERFLOW
          : STOCK_ADJUSTMENT_MESSAGES.STOCK_BELOW_RESERVED,
    };
  }
}

type ValidateDraftInput = {
  scope: StockAdjustmentScope;
  stock: StockAdjustmentStock | undefined;
  text: StockAdjustmentDraftText;
  permissions: readonly string[];
};

/**
 * Validates the whole draft against the real stock for the scoped variant. Without permission, or without
 * stock read for this exact variant, nothing is previewed and nothing is ready; stock is never made up.
 */
export function validateStockAdjustmentDraft({
  scope,
  stock,
  text,
  permissions,
}: ValidateDraftInput): StockAdjustmentDraftResult {
  const permissionKey = createStockAdjustmentPermissionKey(permissions);
  if (!canAdjustStock(permissions)) {
    return unavailableStockAdjustmentDraft(scope, permissionKey, 'noPermission');
  }
  const level = readStockLevel(stock, scope, permissionKey);
  if (!level) {
    return unavailableStockAdjustmentDraft(scope, permissionKey, 'stockUnavailable');
  }

  const errors: StockAdjustmentDraftResult['errors'] = {};
  const quantity = parseStockQuantity(text.quantity);
  const reason = parseStockReason(text.reason);
  let preview: StockAdjustmentPreview | null = null;
  if (quantity.ok) {
    const result = previewStockAdjustment(level, quantity.value);
    if (result.ok) {
      preview = result.value;
    } else {
      errors.quantity = result.error;
    }
  } else {
    errors.quantity = quantity.error;
  }
  if (!reason.ok) {
    errors.reason = reason.error;
  }

  const validated =
    preview && quantity.ok && reason.ok
      ? adjustStockInputSchema.safeParse({ quantity: quantity.value, reason: reason.value })
      : null;
  const input = validated?.success ? validated.data : null;
  const { userId, sessionId, workspaceId, variantId, openId } = scope;
  return {
    scope: { userId, sessionId, workspaceId, variantId, openId },
    permissionKey,
    variantId,
    stockVersion: stock!.version,
    unavailable: null,
    errors,
    before: toStockSnapshot(level),
    preview,
    input,
  };
}
