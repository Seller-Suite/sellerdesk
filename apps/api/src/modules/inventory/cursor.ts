import { createHash, timingSafeEqual } from 'node:crypto';

import {
  STOCK_HISTORY_CURSOR_MAX_LENGTH,
  STOCK_HISTORY_CURSOR_PATTERN,
  type StockHistoryQuery,
} from '@repo/contracts';

import { CURSOR_DOMAIN, CURSOR_TOKEN_PATTERN, CURSOR_VERSION, MAC_HEX_LENGTH } from './constants';
import type { StockHistoryAnchor, StockHistoryFilters } from './types';

/** Reduces a request's filters to one canonical form, so equal filters always bind to the same token. */
export function normalizeStockHistoryFilters(
  query: Pick<StockHistoryQuery, 'productId' | 'variantId' | 'from' | 'to'>
): StockHistoryFilters {
  return {
    productId: query.productId?.toLowerCase() ?? null,
    variantId: query.variantId?.toLowerCase() ?? null,
    // Stored times have millisecond precision, so the filters are cut to the same precision.
    fromMs: query.from ? new Date(query.from).getTime() : null,
    toMs: query.to ? new Date(query.to).getTime() : null,
  };
}

/** Unkeyed checksum of workspace, canonical filters and anchor; not cryptographic authentication. */
function computeTag(
  workspaceId: string,
  filters: StockHistoryFilters,
  anchor: StockHistoryAnchor
): string {
  const material = JSON.stringify([
    CURSOR_DOMAIN,
    CURSOR_VERSION,
    workspaceId.toLowerCase(),
    filters.productId,
    filters.variantId,
    filters.fromMs,
    filters.toMs,
    anchor.createdAtMs,
    anchor.id.toLowerCase(),
  ]);
  return createHash('sha256').update(material).digest('hex').slice(0, MAC_HEX_LENGTH);
}

/** Builds the opaque token for the position after a page's last row, bound to this workspace and these filters. */
export function encodeStockHistoryCursor(
  workspaceId: string,
  filters: StockHistoryFilters,
  anchor: StockHistoryAnchor
): string {
  const tag = computeTag(workspaceId, filters, anchor);
  const plain = `${CURSOR_VERSION}|${anchor.createdAtMs}|${anchor.id.toLowerCase()}|${tag}`;
  return Buffer.from(plain, 'utf8').toString('base64url');
}

/**
 * Reads a token back into its anchor, or null for malformed, non-canonical or checksum-mismatched
 * tokens. Anyone can recompute this unkeyed checksum, so a match does not prove server issuance.
 * The service independently authorizes identity, workspace, filters and anchor; every refusal looks
 * the same to the caller.
 */
export function decodeStockHistoryCursor(
  token: string,
  workspaceId: string,
  filters: StockHistoryFilters
): StockHistoryAnchor | null {
  if (token.length > STOCK_HISTORY_CURSOR_MAX_LENGTH || !STOCK_HISTORY_CURSOR_PATTERN.test(token)) {
    return null;
  }
  const bytes = Buffer.from(token, 'base64url');
  // A token that does not re-encode to itself carries stray bits, so reject it as non-canonical.
  if (bytes.toString('base64url') !== token) {
    return null;
  }
  const match = CURSOR_TOKEN_PATTERN.exec(bytes.toString('utf8'));
  if (!match || Number(match[1]) !== CURSOR_VERSION) {
    return null;
  }
  const createdAtMs = Number(match[2]);
  if (!Number.isSafeInteger(createdAtMs) || Number.isNaN(new Date(createdAtMs).getTime())) {
    return null;
  }
  const anchor: StockHistoryAnchor = { createdAtMs, id: match[3]! };
  const expected = Buffer.from(computeTag(workspaceId, filters, anchor), 'utf8');
  const actual = Buffer.from(match[4]!, 'utf8');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return null;
  }
  return anchor;
}
