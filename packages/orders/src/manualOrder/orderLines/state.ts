import {
  catalogVariantSchema,
  createOrderLineInputSchema,
  ORDER_LINES_MAX,
  ORDER_LINE_QUANTITY_MAX,
  orderQuantitySchema,
} from '@repo/contracts';

import { DRAFT_QUANTITY_TEXT_MAX, ORDER_LINES_COPY as copy } from './constants';
import type {
  DraftLineProjection,
  DraftOrderLine,
  DraftOrderLinesAction,
  DraftOrderLinesState,
  DraftVariantSelection,
} from './types';

/** Creates a new empty draft. No catalog rows are shared with another session. */
export function createDraftOrderLines(): DraftOrderLinesState {
  return { lines: [], notice: null };
}

/** Parses only whole decimal digits in the contract's positive, capped quantity range. */
export function parseDraftLineQuantity(text: string): number | null {
  if (text.length > DRAFT_QUANTITY_TEXT_MAX || !/^\d+$/.test(text)) return null;
  const quantity = orderQuantitySchema.safeParse(Number(text));
  return quantity.success ? quantity.data : null;
}

/** Validates the actual catalog DTO and checks that the selected ID really names that variant. */
function readSelection(selection: unknown): DraftVariantSelection | null {
  if (
    !selection ||
    typeof selection !== 'object' ||
    !('variantId' in selection) ||
    !('variant' in selection)
  )
    return null;
  const line = createOrderLineInputSchema.safeParse({
    variantId: selection.variantId,
    quantity: 1,
  });
  const variant = catalogVariantSchema.safeParse(selection.variant);
  if (
    !line.success ||
    !variant.success ||
    line.data.variantId.toLowerCase() !== variant.data.id.toLowerCase()
  )
    return null;
  return { variantId: line.data.variantId.toLowerCase(), variant: variant.data };
}

/** Sets a visible advisory notice without changing any quantities or dropping an item. */
function withNotice(state: DraftOrderLinesState, notice: string): DraftOrderLinesState {
  return { ...state, notice };
}

/** Replaces one line without mutating the previous draft state. */
function replaceLine(
  state: DraftOrderLinesState,
  line: DraftOrderLine,
  notice: string | null = null
): DraftOrderLinesState {
  return {
    lines: state.lines.map((existing) => (existing.variantId === line.variantId ? line : existing)),
    notice,
  };
}

/** Accepts a new selection at quantity one, or increments the existing distinct variant using the fresh stock snapshot. */
function selectLine(
  state: DraftOrderLinesState,
  selected: DraftVariantSelection
): DraftOrderLinesState {
  const previous = state.lines.find((line) => line.variantId === selected.variantId);
  if (!previous) {
    if (state.lines.length >= ORDER_LINES_MAX) return withNotice(state, copy.lineLimit);
    if (selected.variant.available < 1) return withNotice(state, copy.stockLimit);
    return { lines: [...state.lines, { ...selected, quantityText: '1' }], notice: null };
  }
  if (selected.variant.version < previous.variant.version)
    return withNotice(state, copy.staleSelection);
  const updated = { ...previous, variant: selected.variant };
  const quantity = parseDraftLineQuantity(previous.quantityText);
  if (quantity === null) return replaceLine(state, updated, copy.quantityInvalid);
  if (quantity >= ORDER_LINE_QUANTITY_MAX) return replaceLine(state, updated, copy.quantityLimit);
  if (quantity + 1 > updated.variant.available) return replaceLine(state, updated, copy.stockLimit);
  return replaceLine(state, { ...updated, quantityText: String(quantity + 1) });
}

/** Refreshes a selected snapshot without changing the user's quantity, even when stock has dropped. */
function refreshLine(
  state: DraftOrderLinesState,
  selected: DraftVariantSelection
): DraftOrderLinesState {
  const previous = state.lines.find((line) => line.variantId === selected.variantId);
  if (!previous) return state;
  if (selected.variant.version < previous.variant.version)
    return withNotice(state, copy.staleSelection);
  return replaceLine(state, { ...previous, variant: selected.variant });
}

/** Allows incomplete quantity text for correction, but refuses a well-formed increase beyond last-known stock. */
function changeLineQuantity(
  state: DraftOrderLinesState,
  variantId: string,
  text: string
): DraftOrderLinesState {
  const line = state.lines.find((existing) => existing.variantId === variantId.toLowerCase());
  if (!line) return state;
  if (text.length > DRAFT_QUANTITY_TEXT_MAX) return withNotice(state, copy.quantityInvalid);
  const next = parseDraftLineQuantity(text);
  const previous = parseDraftLineQuantity(line.quantityText);
  // A stock update can leave a shortfall. Reducing the quantity remains possible, even if it is still
  // above last-known availability; the advisory warning stays until it is reconciled.
  if (next !== null && next > line.variant.available && (previous === null || next > previous)) {
    return withNotice(state, copy.stockLimit);
  }
  return replaceLine(state, { ...line, quantityText: text });
}

/** Pure draft reducer; no API calls, stock writes, payments or totals are calculated here. */
export function reduceDraftOrderLines(
  state: DraftOrderLinesState,
  action: DraftOrderLinesAction
): DraftOrderLinesState {
  switch (action.type) {
    case 'select':
    case 'refresh': {
      const selection = readSelection(action.selection);
      if (!selection) return withNotice(state, copy.invalidSelection);
      return action.type === 'select'
        ? selectLine(state, selection)
        : refreshLine(state, selection);
    }
    case 'quantity':
      return changeLineQuantity(state, action.variantId, action.text);
    case 'remove': {
      const lines = state.lines.filter((line) => line.variantId !== action.variantId.toLowerCase());
      return lines.length === state.lines.length ? state : { lines, notice: null };
    }
    case 'reset':
      return createDraftOrderLines();
  }
}

/** Projects only contract-valid line fragments with the schema's default discount, never client prices or totals. */
export function projectDraftOrderLines(state: DraftOrderLinesState): DraftLineProjection {
  const lines: Extract<DraftLineProjection, { ok: true }>['lines'] = [];
  const errors: Record<string, string> = Object.create(null);
  const stockWarnings: DraftLineProjection['stockWarnings'] = [];
  if (state.lines.length === 0 || state.lines.length > ORDER_LINES_MAX) {
    return {
      ok: false,
      errors: { lines: state.lines.length === 0 ? copy.empty : copy.lineLimit },
      stockWarnings,
    };
  }
  const seen = new Set<string>();
  for (const line of state.lines) {
    const selected = readSelection({ variantId: line.variantId, variant: line.variant });
    if (!selected || seen.has(selected.variantId)) {
      errors[line.variantId] = copy.invalidSelection;
      continue;
    }
    seen.add(selected.variantId);
    const quantity = parseDraftLineQuantity(line.quantityText);
    const input = createOrderLineInputSchema.safeParse({ variantId: selected.variantId, quantity });
    if (!input.success || quantity === null) {
      errors[line.variantId] = copy.quantityInvalid;
      continue;
    }
    lines.push(input.data);
    if (quantity > selected.variant.available)
      stockWarnings.push({
        variantId: selected.variantId,
        quantity,
        available: selected.variant.available,
      });
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors, stockWarnings };
  return { ok: true, lines, stockWarnings };
}
