import type {
  CustomerDirectoryDetail,
  CustomerDirectoryItem,
  CustomerDirectoryListBody,
  CustomerDirectoryListResponse,
  CustomerDirectoryOrder,
  Permission,
} from '@repo/contracts';

export type CustomerListItem = CustomerDirectoryItem;

/** One page of customers; `nextCursor` is null on the last page. */
export type CustomerListPage = CustomerDirectoryListResponse;

export type CustomerRecentOrder = CustomerDirectoryOrder;

/** Read-only customer profile. There is deliberately no customer-level outstanding balance. */
export type CustomerDetail = CustomerDirectoryDetail;

/** An optional explicit search and an opaque cursor; both are sent only in a request body. */
export type CustomerListRequest = CustomerDirectoryListBody;

export type CustomerReadOptions = { signal?: AbortSignal };

/** Port the authorized customer-read API client implements; the UI never builds URLs itself. */
export type CustomerDirectoryReader = {
  listCustomers: (
    workspaceId: string,
    request: CustomerListRequest,
    options: CustomerReadOptions
  ) => Promise<CustomerListPage>;
  getCustomer: (
    workspaceId: string,
    customerId: string,
    options: CustomerReadOptions
  ) => Promise<CustomerDetail>;
};

/**
 * The verified session, client and active workspace the directory may read for; absent means fail closed.
 * Every field is part of the visit identity, so a change of any of them retires the whole visit.
 */
export type CustomerDirectoryScope = {
  userId: string;
  sessionId: string;
  /** The user the actual session belongs to; the route builds a scope only when it equals `userId`. */
  sessionUserId: string;
  clientRevision: number;
  workspaceId: string;
  permissions: readonly Permission[];
};

/** A refusal (401, 403 or 404) closes the directory; anything else is a transient, retryable failure. */
export type CustomerFailureKind = 'forbidden' | 'failed';
