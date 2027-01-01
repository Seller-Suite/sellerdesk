import type {
  CustomerDirectoryDetail,
  CustomerDirectoryItem,
  CustomerDirectoryListBody,
  CustomerDirectoryListResponse,
  CustomerDirectoryOrder,
  Permission,
} from '@repo/contracts';

import type { CUSTOMER_RECENT_ORDER_ROUTE } from './constants';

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
  /** Canonical root identity epoch for the paired feature host; a readiness gap does not reuse a different identity. */
  rootIdentityEpoch?: number;
  workspaceId: string;
  permissions: readonly Permission[];
};

/** A refusal (401, 403 or 404) closes the directory; anything else is a transient, retryable failure. */
export type CustomerFailureKind = 'forbidden' | 'failed';

/** The existing order detail route with the order id as its only parameter; nothing else may travel in the URL. */
export type CustomerRecentOrderHref = {
  pathname: typeof CUSTOMER_RECENT_ORDER_ROUTE;
  params: { orderId: string };
};

/** Opens the existing order detail route; the directory calls it only after every current-visit check passed. */
export type CustomerOrderNavigator = (href: CustomerRecentOrderHref) => void;

export type RecentOrderOpenRequest = {
  orderId: string;
  scope: CustomerDirectoryScope;
  /** The customer whose profile is selected now. */
  selectedId: string | null;
  /** The profile read for the selected customer. */
  detail: { isSuccess: boolean; isFetching: boolean; data: CustomerDetail | undefined };
  /** False for a retired, refused or superseded render, so a retained callback does nothing. */
  isCurrent: () => boolean;
  /** False while another screen (such as an order already opened from here) is on top. */
  screenFocused: boolean;
};
