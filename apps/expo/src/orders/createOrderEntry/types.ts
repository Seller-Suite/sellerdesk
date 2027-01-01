import type { createOrderSubmission } from '@repo/orders';

import type { CapabilityConnectionProof } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

export type CreateOrderOwner = ReturnType<typeof createOrderSubmission>;

/**
 * Authoritative host connection for order dispatch: the capability hook's own proof type (#164).
 * `null` means offline or unknown; every recovery publishes a new, never-reused generation.
 */
export type CreateOrderConnectionProof = CapabilityConnectionProof;

/** The environment a connection proof observes; injected so tests need no browser. */
export type ConnectionEnvironment = {
  isLive: () => boolean;
  listen: (notify: () => void) => () => void;
};
