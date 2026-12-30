import type { Permission, StockHistoryQuery, StockHistoryResponse } from '@repo/contracts';

/** What the authenticated route passes: tenant, member and permissions come from the session, never the query. */
export type StockHistoryRequest = {
  workspaceId: string;
  memberId: string;
  /** The signed-in account; the database must show this exact user holds this exact membership. */
  userId: string;
  permissions: readonly Permission[];
  query: StockHistoryQuery;
};

export type StockHistoryReader = (request: StockHistoryRequest) => Promise<StockHistoryResponse>;

/** A request's filters in canonical form: lower-case ids and times as epoch milliseconds. */
export type StockHistoryFilters = {
  productId: string | null;
  variantId: string | null;
  fromMs: number | null;
  toMs: number | null;
};

/** The ledger position a page token points at: the last row of the page before it. */
export type StockHistoryAnchor = { createdAtMs: number; id: string };
