/** Query key of the signed-in user's workspace list; creating a workspace refreshes it. */
export const WORKSPACES_QUERY_KEY = ['workspaces'] as const;

/** Extra attempts after the first one when a create fails on the network or on the server. */
export const CREATE_WORKSPACE_MAX_RETRIES = 2;
