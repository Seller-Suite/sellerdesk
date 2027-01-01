import {
  CUSTOMER_DIRECTORY_SEARCH_MAX,
  CUSTOMER_DIRECTORY_SEARCH_MIN,
  type Permission,
} from '@repo/contracts';

/** The existing customer visibility permission (docs/unified-inbox/08: "customer panel"); no customers.read exists. */
export const CUSTOMER_DIRECTORY_PERMISSIONS = ['inbox.read'] as const;

/** The one permission that shows the erasure impact review on a profile; the server decides again on every read. */
export const CUSTOMER_ERASURE_REVIEW_PERMISSION = 'customers.erase' satisfies Permission;

/** The existing permission the order detail route requires; the directory opens an order only when the workspace grants it. */
export const CUSTOMER_RECENT_ORDER_PERMISSION = 'orders.read' satisfies Permission;

/** The existing Expo Router order detail route (`src/app/(workspace)/orders/[orderId].tsx`); it re-authorizes on its own. */
export const CUSTOMER_RECENT_ORDER_ROUTE = '/orders/[orderId]' as const;

export const CUSTOMER_SEARCH_MIN = CUSTOMER_DIRECTORY_SEARCH_MIN;
export const CUSTOMER_SEARCH_MAX = CUSTOMER_DIRECTORY_SEARCH_MAX;
/** The field limit counts UTF-16 units (an emoji is two); the real limit is CUSTOMER_SEARCH_MAX code points, checked on submit. */
export const CUSTOMER_SEARCH_INPUT_MAX_UNITS = CUSTOMER_DIRECTORY_SEARCH_MAX * 2;
export const CUSTOMER_DIRECTORY_QUERY_KEY = 'customer-directory';
export const CUSTOMER_TWO_PANE_MIN_WIDTH = 1024;
export const NOT_PROVIDED = 'Not provided';

export const CUSTOMER_MESSAGES = {
  loading: 'Loading customers…',
  loadingProfile: 'Loading customer…',
  profileOpened: 'Customer profile',
  listShown: 'Customers',
  signedOut: 'Sign in and select a workspace to view customers.',
  forbidden: 'You do not have access to customers in this workspace.',
  emptyDirectory: 'No customers yet',
  emptyDirectoryHint: 'Customers appear here once they message you or place an order.',
  searchInvalid: `Enter ${CUSTOMER_SEARCH_MIN} to ${CUSTOMER_SEARCH_MAX} characters, without control characters.`,
  listFailed: 'Could not load customers.',
  detailFailed: 'Could not load this customer.',
  noResults: 'No matching customers',
  noResultsHint: 'Try a different name or phone fragment.',
  loadMore: 'Load more customers',
  ordersHidden: 'Order history is not available for your role.',
} as const;
