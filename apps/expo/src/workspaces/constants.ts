/** Query key of the signed-in user's workspace list; creating a workspace refreshes it. */
export const WORKSPACES_QUERY_KEY = ['workspaces'] as const;

/** Extra attempts after the first one when a create fails on the network or on the server. */
export const CREATE_WORKSPACE_MAX_RETRIES = 2;

/** Shown when a create fails without a usable message from the server. */
export const CREATE_WORKSPACE_FALLBACK_MESSAGE =
  'We couldn’t create your business. Please try again.';

/** Shown when the request never reached the API. */
export const CREATE_WORKSPACE_NETWORK_MESSAGE =
  'We couldn’t reach SellerDesk. Check your connection and try again.';

/** Form fields the server may attach a validation message to. */
export const WORKSPACE_SETUP_FIELDS = [
  'name',
  'category',
  'country',
  'currency',
  'description',
  'websiteUrl',
  'taxId',
  'companyEmail',
] as const;
