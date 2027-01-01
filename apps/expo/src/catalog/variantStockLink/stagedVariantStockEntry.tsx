import { ApiError, useApiClient } from '@repo/api-client';
import { Button, Text } from '@repo/ui';
import { useId, useLayoutEffect, useRef } from 'react';

import { authClient } from '@/lib/authClient';
import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import type { Product } from '../catalogRows';
import { useCatalogClientId } from '../hooks';
import { useVariantStockConnection } from './connection';
import {
  VARIANT_STOCK_LINK_CAPABILITY_LABELS,
  VARIANT_STOCK_LINK_ENABLED,
  VARIANT_STOCK_LINK_PERMISSION,
} from './constants';
import { LinkedProductVariants } from './linkedProductVariants';
import type { CatalogConnectionProof } from './types';
import { catalogReadScope, isCatalogReadSettled } from './utils';

type Props = {
  scope: string;
  workspaceId: string;
  product: Product;
  visit: PrivateReadVisit;
  /** Must be supplied by the canonical W20/W30 host, not inferred from the selected workspace row. */
  selectionCurrent: () => boolean;
  /** Unique root and selection proof opening, retained only for this read stretch. */
  opening: string;
  enabled?: boolean;
  /** Test or future platform-proof seam. The default intentionally refuses unknown native connectivity. */
  connectionOverride?: CatalogConnectionProof;
};

/** Renders no private view while a coherent identity or authoritative member is unavailable. */
function LoadingLinkedCatalog() {
  return (
    <Text accessibilityRole="progressbar" accessibilityState={{ busy: true }}>
      Loading catalog…
    </Text>
  );
}

/** Only explicitly transient failures may be retried: 5xx, timeout (408), rate limit (429) or a fetch TypeError. Validation (400/422) and refusals are final. */
function isRetryableCapabilityError(error: unknown) {
  if (error instanceof ApiError)
    return error.status === 408 || error.status === 429 || error.status >= 500;
  return error instanceof TypeError;
}

/** Honest settled-failure state for the capability read, with an in-place retry only when a retry can help. */
function CapabilityUnavailable({ onRetry }: { onRetry?: () => void }) {
  return (
    <>
      <Text accessibilityRole="alert" className="mb-2 text-destructive">
        {VARIANT_STOCK_LINK_CAPABILITY_LABELS.error}
      </Text>
      {onRetry ? (
        <Button label={VARIANT_STOCK_LINK_CAPABILITY_LABELS.retry} onPress={onRetry} />
      ) : null}
    </>
  );
}

/**
 * Staged composition of the current capability reader and variant/ledger view, guarded by the actual route.
 * The gate remains off; the canonical host supplies exact workspace selection and verified connectivity
 * before this reads even the capability. The server's GET remains the authorization boundary.
 */
export function StagedVariantStockEntry({
  scope,
  workspaceId,
  product,
  visit,
  selectionCurrent,
  opening,
  enabled = VARIANT_STOCK_LINK_ENABLED,
  connectionOverride,
}: Props) {
  const clientId = useCatalogClientId();
  const session = authClient.useSession();
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const browserConnection = useVariantStockConnection(enabled && connectionOverride === undefined);
  const connection = connectionOverride ?? browserConnection;
  const userId = session.data?.user?.id;
  const sessionId = session.data?.session?.id;
  if (!enabled || visit.refused) return null;
  // No identity is available to bind a capability reader. Do not mount the hook on a partial session.
  if (!userId || !sessionId || clientId === undefined || !selectedWorkspace)
    return <LoadingLinkedCatalog />;
  const currentScope = catalogReadScope(
    sessionId,
    userId,
    workspaceId,
    selectedWorkspace.permissions,
    clientId
  );
  // The identity key and membership proof are independent of temporary readiness changes.
  const ready = Boolean(
    isCatalogReadSettled(session, isSelectionReady) &&
    selectionCurrent() &&
    connection.source !== undefined &&
    connection.generation !== null &&
    connection.generation !== undefined &&
    connection.ready &&
    connection.isCurrent() &&
    selectedWorkspace.id === workspaceId &&
    selectedWorkspace.permissions.includes(VARIANT_STOCK_LINK_PERMISSION) &&
    scope === currentScope
  );
  return (
    <CapabilityLinkedEntry
      key={JSON.stringify([currentScope, opening, connection.generation])}
      {...{ scope, workspaceId, product, visit, selectionCurrent, opening }}
      userId={userId}
      sessionId={sessionId}
      ready={ready}
      connection={connection}
    />
  );
}

/** Keeps the real capability reader's denial latch during temporary readiness loss in the same identity. */
function CapabilityLinkedEntry({
  scope,
  workspaceId,
  product,
  visit,
  selectionCurrent,
  opening,
  userId,
  sessionId,
  ready,
  connection,
}: Omit<Props, 'enabled' | 'connectionOverride'> & {
  userId: string;
  sessionId: string;
  ready: boolean;
  connection: CatalogConnectionProof;
}) {
  const client = useApiClient();
  const instance = useId();
  const { capability, isCurrent, error, isPending, refresh } = useWorkspaceWriteCapabilities({
    enabled: ready && !visit.refused,
    visitId: instance,
    connection: connection.source,
    onAccessRefused: visit.refuse,
  });
  // The read hook comes from the same authenticated session and client, and validates the server's
  // persisted permissions and member. It is not a write gate for this read-only feature.
  const authorization =
    ready && capability && !error
      ? {
          client,
          userId,
          sessionId,
          workspaceId: capability.workspaceId,
          memberId: capability.memberId,
          permissions: capability.permissions,
          opening,
          isCurrent: () => selectionCurrent() && connection.isCurrent() && isCurrent(capability),
        }
      : null;
  // Only the latest committed render may retry, so a handler retained from an earlier proof does nothing.
  const generation = {};
  const committed = useRef<object | null>(null);
  useLayoutEffect(() => {
    committed.current = generation;
    return () => {
      committed.current = null;
    };
  });
  /** Re-reads the capability in place, but never after the outer visit has latched a refusal, even before a render shows it. */
  function retryCapability() {
    if (
      committed.current !== generation ||
      !ready ||
      visit.refused ||
      !visit.isCurrent() ||
      !selectionCurrent() ||
      !connection.isCurrent()
    )
      return;
    void refresh();
  }
  // A pending read keeps the loading state; a refusal is latched by the visit and never reaches here.
  if (
    ready &&
    !visit.refused &&
    !isPending &&
    !authorization &&
    error &&
    !isPrivateReadRefusal(error)
  )
    return (
      <CapabilityUnavailable
        onRetry={isRetryableCapabilityError(error) ? retryCapability : undefined}
      />
    );
  return (
    <LinkedProductVariants
      scope={scope}
      workspaceId={workspaceId}
      product={product}
      visit={visit}
      enabled
      authorization={authorization}
      connection={connection}
    />
  );
}
