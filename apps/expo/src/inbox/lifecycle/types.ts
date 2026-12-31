/** The host must supply a settled connectivity proof plus route and app visibility, not a native default-true guess. */
export type InboxLifecycleSnapshot = { online: boolean; visible: boolean };

/** A synchronous live snapshot and a listener notified whenever either proof changes. */
export type InboxLifecyclePort = {
  read: () => InboxLifecycleSnapshot;
  subscribe: (listener: () => void) => () => void;
};

/** One exact mounted read target. Cancellation is limited to its own exact query. */
export type InboxRefreshTarget = {
  refresh: (requestedAt: number | null) => Promise<unknown>;
  cancel: () => void;
};
