import type { ApiClient } from '@repo/api-client';
import type { Permission } from '@repo/contracts';

import type { CapabilityConnectionProof } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import type { Variant } from '../catalogRows';

/** The only facts about a variant that the history view needs; all come from the server row. */
export type VariantStockTarget = Pick<Variant, 'id' | 'productId' | 'productName' | 'label'>;

/** The current verified member proof from the host's authoritative reader, never inferred from a catalog row. */
export type CatalogReadProof = {
  client: ApiClient;
  userId: string;
  sessionId: string;
  workspaceId: string;
  memberId: string;
  permissions: readonly Permission[];
  /** Immutable root/selection opening when composed by the actual route. */
  opening?: string;
  /** The actual reader must reject a retired, refetching or superseded proof synchronously. */
  isCurrent: () => boolean;
};

/** A settled connection and a synchronous check for a private read. Unknown is not online. */
export type CatalogConnectionProof = {
  ready: boolean;
  isCurrent: () => boolean;
  /** The exact live generation is mandatory for the staged capability admission. */
  source?: CapabilityConnectionProof;
  generation?: number | null;
};

/** A coherent, authorized scope in which a stock-history read may start; null means no link. */
export type VariantStockGate = {
  scopeKey: string;
  workspaceId: string;
  permissions: readonly Permission[];
};

/** The session facts catalog reads need; the shape matches the auth client's session hook. */
export type CatalogSessionState = {
  isPending: boolean;
  isRefetching?: boolean;
  error?: unknown;
  data?: { user?: { id: string }; session?: { id: string; userId?: string } | null } | null;
};

/** The exact current actor, selection and fail-closed rollout facts for the staged route. */
export type VariantStockGateInput = {
  enabled: boolean;
  session: CatalogSessionState;
  selectedWorkspace?: { id: string; permissions: readonly Permission[] };
  isSelectionReady: boolean;
  workspaceId: string;
  catalogScope: string;
  client: ApiClient;
  clientId: number | undefined;
  authorization: CatalogReadProof | null;
  connection: CatalogConnectionProof | null;
};
