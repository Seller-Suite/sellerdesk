import type {
  OrderPaymentStatus,
  PaymentHistoryQuery,
  PaymentHistoryResponse,
  Permission,
  RecordLedgerEntryInput,
  WorkspaceRole,
} from '@repo/contracts';

/** Trusted route context: session user, tenant and member never come from a request body. */
export type RecordLedgerEntryRequest = {
  userId: string;
  workspaceId: string;
  memberId: string;
  permissions: readonly Permission[];
  orderId: string;
  idempotencyKey: string;
  input: RecordLedgerEntryInput;
};

/** One ledger entry as a caller may see it: no workspace, idempotency key or request hash. */
export type PublicLedgerEntry = {
  id: string;
  orderId: string;
  kind: RecordLedgerEntryInput['kind'];
  amountMinor: number;
  method: RecordLedgerEntryInput['method'];
  reference: string | null;
  recordedByMemberId: string;
  recordedAt: string;
};

/** The order's own money position, never a customer-level balance. */
export type OrderLedgerSummary = {
  paymentStatus: OrderPaymentStatus;
  totalMinor: number;
  paidMinor: number;
  refundedMinor: number;
  netMinor: number;
  remainingMinor: number;
};

export type RecordLedgerEntryResult = {
  /** The entry this idempotency key recorded; on a replay, the original one. */
  entry: PublicLedgerEntry;
  /** The order's ledger position when the call was served (current, not as of the original entry). */
  ledger: OrderLedgerSummary;
  /** True when the key had already recorded this entry, so nothing new was written. */
  replayed: boolean;
};

/** Records one entry for the trusted request; the route is wired to `recordLedgerEntry`. */
export type LedgerRecorder = (
  request: RecordLedgerEntryRequest
) => Promise<RecordLedgerEntryResult>;

/** History belongs to one authorized order; identity and permissions are supplied by the authenticated route. */
export type PaymentHistoryRequest = {
  /** The validated session account; the member row must still belong to it. */
  userId: string;
  workspaceId: string;
  memberId: string;
  permissions: readonly Permission[];
  orderId: string;
  query: PaymentHistoryQuery;
};

export type PaymentHistoryReader = (
  request: PaymentHistoryRequest
) => Promise<PaymentHistoryResponse>;

/** Private final proof for a page; the captured credential stays inside the server closure. */
export type PaymentHistoryActorCapture = (
  headers: Headers,
  expectedUserId: string
) => Promise<{
  verify: (expected: {
    workspaceId: string;
    memberId: string;
    role: WorkspaceRole;
  }) => Promise<'active' | 'no_session' | 'no_member' | 'forbidden'>;
} | null>;
