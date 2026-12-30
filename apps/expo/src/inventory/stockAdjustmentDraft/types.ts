import type { AdjustStockInput } from '@repo/contracts';

/** What a draft belongs to. A draft never outlives a change to any of these. */
export type StockAdjustmentScope = {
  userId: string;
  /** Validated authentication session id, not a token. */
  sessionId: string;
  /** Caller-provided unique identity for every opening, even when all other ids are unchanged. */
  openId: string;
  workspaceId: string;
  variantId: string;
};

/**
 * Authoritative stock snapshot tagged by the caller for this exact authenticated scope and open draft.
 * Preserve the server's available and version as well as onHand/reserved; do not invent a snapshot.
 */
export type StockAdjustmentStock = StockAdjustmentScope &
  StockSnapshot & {
    permissionKey: string;
    version: number;
    /** Optional label from the same scoped variant snapshot, never an untagged separate prop. */
    variantLabel?: string;
  };

export type StockSnapshot = {
  onHand: number;
  reserved: number;
  available: number;
};

export type StockAdjustmentPreview = {
  before: StockSnapshot;
  after: StockSnapshot;
};

/** The raw text a seller typed; parsing and validation happen on every read, never on write. */
export type StockAdjustmentDraftText = {
  quantity: string;
  reason: string;
};

export type StockAdjustmentFieldErrors = {
  quantity?: string;
  reason?: string;
};

/** Why the draft cannot be used at all, as opposed to a field being invalid. */
export type StockAdjustmentUnavailable = 'noPermission' | 'stockUnavailable' | 'scopeClosed';

/** The exact shared request contract; no duplicated DTO. */
export type StockAdjustmentInput = AdjustStockInput;

export type StockAdjustmentDraftResult = {
  variantId: string;
  /** Compare these tags against the current authenticated draft before consuming any result. */
  scope: StockAdjustmentScope;
  permissionKey: string;
  stockVersion: number | null;
  unavailable: StockAdjustmentUnavailable | null;
  errors: StockAdjustmentFieldErrors;
  /** Current stock, present only when it was read for this variant and passed the stock invariant. */
  before: StockSnapshot | null;
  /** Before and after, present only when the quantity is valid and allowed by the stock invariant. */
  preview: StockAdjustmentPreview | null;
  /** Present only when the whole draft is valid. Nothing here has been sent anywhere. */
  input: StockAdjustmentInput | null;
};

export type StockAdjustmentFieldName = keyof StockAdjustmentDraftText;

export type ParseResult<Value> = { ok: true; value: Value } | { ok: false; error: string };
