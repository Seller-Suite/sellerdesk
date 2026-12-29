import type { OrderDetail, Permission } from '@repo/contracts';

/** Every order step the detail screen can offer; each maps to one API endpoint. */
export type OrderActionId =
  | 'confirm'
  | 'process'
  | 'cancel'
  | 'pack'
  | 'unpack'
  | 'ship'
  | 'deliver'
  | 'returnToOrigin'
  | 'requestReturn'
  | 'approveReturn'
  | 'rejectReturn'
  | 'receiveReturn'
  | 'closeReturn';

/** The two ledger entry kinds, each with its own endpoint and permission. */
export type LedgerEntryKind = 'payment' | 'refund';

/** The workspace an order screen acts in: the signed-in user, its id and what that member may do there. */
export type OrderWorkspaceScope = {
  userId: string;
  workspaceId: string;
  permissions: readonly Permission[];
};

/** One order step the state allows, with whether the member may take it. */
export type AvailableOrderAction = {
  id: OrderActionId;
  permitted: boolean;
};

/** Whether a ledger entry can be recorded now, and why not when it cannot. */
export type LedgerEntryAvailability = {
  available: boolean;
  permitted: boolean;
};

/** The categories a failed request is shown under; each has its own copy and recovery. */
export type OrderErrorKind =
  | 'gate'
  | 'forbidden'
  | 'notFound'
  | 'versionConflict'
  | 'idempotencyConflict'
  | 'validation'
  | 'unauthorized'
  | 'network'
  | 'unknown';

/** A failed request reduced to what the screen shows: its kind, a message and any per-field messages. */
export type OrderErrorView = {
  kind: OrderErrorKind;
  message: string;
  fields: Record<string, string>;
};

/** The result of reading a rupee amount typed into a form: paise on success, a message on failure. */
export type MinorAmountParseResult = { ok: true; minor: number } | { ok: false; message: string };

/** The order the detail screen renders, as the API returns it. */
export type OrderDetailView = OrderDetail;
