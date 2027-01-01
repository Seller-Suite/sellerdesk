import type { ApiClient } from '@repo/api-client';
import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import { Banner, Button, Modal, ModalBody, ModalFooter } from '@repo/ui';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { isPrivateReadRefusal } from '@/providers/usePrivateReadVisit';
import {
  useWorkspaceWriteCapabilities,
  type CapabilityConnectionProof,
} from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { StockAdjustmentDialog } from '../stockAdjustmentDialog/stockAdjustmentDialog';
import {
  createStockAdjustmentPermissionKey,
  type StockAdjustmentStock,
} from '../stockAdjustmentDraft';
import type {
  StockAdjustmentCapability,
  StockAdjustmentSubmissionContext,
} from '../stockAdjustmentSubmission/types';
import type { StockVariant } from '../stockWorkspace/types';

import { STOCK_ADJUSTMENT_MOUNT_COPY } from './constants';
import type { StockAdjustmentIdentity, StockAdjustmentOwner } from './types';
import {
  createStockAdjustmentCapability,
  createStockAdjustmentStock,
  readStockAdjustmentProof,
  readStockWhileConnected,
} from './utils';

export type StockAdjustmentMountProps = StockAdjustmentIdentity & {
  owner: StockAdjustmentOwner;
  /** Authoritative host connectivity; the canonical capability reader yields no proof without a known, current connection. */
  connection: CapabilityConnectionProof;
  /** Synchronously true only while the host's authorized visit and latest mounted render are still current. */
  isHostCurrent: () => boolean;
  /** Opens the read-only movement ledger of this variant; offered only when an earlier attempt blocks a new adjustment. */
  onViewHistory?: (variantId: string) => void;
  /** Unique for this opening; it scopes the capability read and the coordinator's terminal guard. */
  openId: string;
  variantId: string;
  /** The live loaded variant, re-resolved by the host on every render; undefined once it is no longer loaded. */
  variant: StockVariant | undefined;
  /** Re-reads authoritative stock and returns this variant, or undefined when it cannot be proven. */
  readFreshVariant: (variantId: string) => Promise<StockVariant | undefined>;
  /** `refresh` is true once the adjustment dialog was actually offered, so stock and history are re-read. */
  onClose: (result: { refresh: boolean }) => void;
  /** A refusal of the capability read is an access loss for the whole private inventory visit. */
  onAccessRefused: () => void;
  onConfirmed: () => void;
};

/** What the first positive proof of this opening established; every later proof must match it. */
type Baseline = {
  memberId: string;
  currency: WorkspaceWriteCapabilities['currency'];
  client: ApiClient;
};

/** Explains why the adjustment dialog is not offered, without exposing any stock form. */
function Notice({ message, onClose }: { message: string; onClose: () => void }) {
  return (
    <Modal isOpen onClose={onClose} title={STOCK_ADJUSTMENT_MOUNT_COPY.TITLE}>
      <ModalBody>
        <Banner tone="info">{message}</Banner>
      </ModalBody>
      <ModalFooter>
        <Button label="Close" variant="secondary" onPress={onClose} />
      </ModalFooter>
    </Modal>
  );
}

/** True when two stock snapshots agree on the version and every figure. */
function sameStock(left: StockAdjustmentStock, right: StockAdjustmentStock): boolean {
  return (
    left.version === right.version &&
    left.onHand === right.onHand &&
    left.reserved === right.reserved &&
    left.available === right.available
  );
}

/**
 * Mounts the guarded dialog for one opening. Capabilities are read for this opening only, and before every
 * send or retry a fresh capability read and a fresh stock read must both match what the seller saw. The dialog
 * may write only while that exact fresh proof is still current. Default-off servers yield no proof.
 */
export function StockAdjustmentMount({
  owner,
  connection,
  isHostCurrent,
  onViewHistory,
  openId,
  variantId,
  variant,
  readFreshVariant,
  client,
  userId,
  sessionId,
  workspaceId,
  permissions,
  onClose,
  onAccessRefused,
  onConfirmed,
}: StockAdjustmentMountProps) {
  const capabilities = useWorkspaceWriteCapabilities({
    enabled: true,
    visitId: openId,
    connection,
  });
  const proof = readStockAdjustmentProof(capabilities.capability, workspaceId);
  const [scope] = useState(() => ({ userId, sessionId, workspaceId, variantId, openId }));
  // One adapter object per proof, so a proof refreshed in the background and one refreshed on demand compare equal.
  const [adapters] = useState(() => ({
    byProof: new WeakMap<WorkspaceWriteCapabilities, StockAdjustmentCapability>(),
    byAdapter: new WeakMap<StockAdjustmentCapability, WorkspaceWriteCapabilities>(),
  }));
  /** Returns the canonical capability object for a server proof. */
  const adapterFor = (serverProof: WorkspaceWriteCapabilities) => {
    let adapter = adapters.byProof.get(serverProof);
    if (!adapter) {
      adapter = createStockAdjustmentCapability(scope, permissions);
      adapters.byProof.set(serverProof, adapter);
      adapters.byAdapter.set(adapter, serverProof);
    }
    return adapter;
  };
  // While a re-read is in flight the hook reports no capability. Keep the opening's last positive proof meanwhile so
  // the dialog and its draft stay mounted; sends are gated only by refreshCapability and isCapabilityCurrent, and a
  // settled negative answer or an error drops it at once.
  const [heldProof, setHeldProof] = useState<WorkspaceWriteCapabilities>();
  if (proof && proof !== heldProof) setHeldProof(proof);
  const displayedProof =
    proof ?? (capabilities.isPending && !capabilities.error ? heldProof : undefined);
  const capability = displayedProof ? adapterFor(displayedProof) : undefined;
  const liveStock = createStockAdjustmentStock(scope, permissions, variant);
  // Once confirmed, keep the figures the seller confirmed against so the refreshed list cannot reset the dialog.
  const [confirmedStock, setConfirmedStock] = useState<StockAdjustmentStock>();
  const [baseline, setBaseline] = useState<Baseline>();
  if (proof && !baseline)
    setBaseline({ memberId: proof.memberId, currency: proof.currency, client });
  const offered = Boolean(baseline);

  const latest = useRef({
    capabilities,
    baseline,
    client,
    permissions,
    liveStock,
    readFreshVariant,
    adapterFor,
    isHostCurrent,
  });
  useLayoutEffect(() => {
    latest.current = {
      capabilities,
      baseline,
      client,
      permissions,
      liveStock,
      readFreshVariant,
      adapterFor,
      isHostCurrent,
    };
  });
  // A refused capability read means this visit lost access; the screen latches it like a denied stock read.
  const accessRefused = useRef(onAccessRefused);
  useLayoutEffect(() => {
    accessRefused.current = onAccessRefused;
  });
  const hasRefusal = isPrivateReadRefusal(capabilities.error);
  useLayoutEffect(() => {
    if (hasRefusal) accessRefused.current();
  }, [hasRefusal]);

  /**
   * Obtains a fresh proof for the exact capability and stock the seller reviewed: a new server capability read for
   * the same member, currency, permissions and client, and a new stock read whose version and figures are unchanged.
   * Any mismatch or failure returns null and nothing is sent.
   */
  const refreshCapability = useCallback(
    async (candidate: StockAdjustmentCapability, reviewed: StockAdjustmentStock) => {
      const start = latest.current;
      const generation = connection.getSnapshot();
      if (
        generation === null ||
        !adapters.byAdapter.has(candidate) ||
        !start.baseline ||
        start.client !== start.baseline.client ||
        !start.isHostCurrent()
      )
        return null;
      const fresh = await start.capabilities.refresh();
      const freshProof = fresh && readStockAdjustmentProof(fresh, workspaceId);
      const { baseline: held, permissions: currentPermissions } = latest.current;
      if (
        !freshProof ||
        !held ||
        !latest.current.isHostCurrent() ||
        connection.getSnapshot() !== generation ||
        !latest.current.capabilities.isCurrent(freshProof) ||
        freshProof.memberId !== held.memberId ||
        freshProof.currency !== held.currency ||
        createStockAdjustmentPermissionKey(freshProof.permissions) !==
          createStockAdjustmentPermissionKey(currentPermissions)
      )
        return null;
      const freshVariant = await readStockWhileConnected(connection, generation, () =>
        latest.current.readFreshVariant(variantId)
      );
      const freshStock = createStockAdjustmentStock(
        scope,
        latest.current.permissions,
        freshVariant
      );
      if (
        !freshStock ||
        !sameStock(freshStock, reviewed) ||
        latest.current.client !== held.client ||
        !latest.current.isHostCurrent()
      )
        return null;
      return latest.current.adapterFor(freshProof);
    },
    [adapters, connection, scope, variantId, workspaceId]
  );
  /** The proof must still be the settled read the hook holds, checked synchronously at the moment of writing. */
  const isCapabilityCurrent = useCallback(
    (candidate: StockAdjustmentCapability) => {
      const serverProof = adapters.byAdapter.get(candidate);
      const { baseline: held, client: currentClient, capabilities: reader } = latest.current;
      // The reader's own check covers session, selection, connection generation and the settled read; the host adds its visit.
      return (
        serverProof !== undefined &&
        held?.client === currentClient &&
        latest.current.isHostCurrent() &&
        readStockAdjustmentProof(serverProof, workspaceId) === serverProof &&
        reader.isCurrent(serverProof)
      );
    },
    [adapters, workspaceId]
  );
  /** Freezes the confirmed figures, then asks the screen to refresh stock and history. */
  const handleConfirmed = useCallback(() => {
    setConfirmedStock(latest.current.liveStock);
    onConfirmed();
  }, [onConfirmed]);
  /** Closes the opening; stock is re-read only when the dialog was offered and no confirmation already refreshed it. */
  const close = () => onClose({ refresh: offered && !confirmedStock });

  if (!displayedProof && !offered) {
    const settled = !capabilities.isPending && (capabilities.capability || capabilities.error);
    const message = !settled
      ? STOCK_ADJUSTMENT_MOUNT_COPY.CHECKING
      : capabilities.capability
        ? STOCK_ADJUSTMENT_MOUNT_COPY.DISABLED
        : STOCK_ADJUSTMENT_MOUNT_COPY.UNVERIFIED;
    return <Notice message={message} onClose={close} />;
  }
  const context: StockAdjustmentSubmissionContext = {
    client,
    active: true,
    scope,
    permissions,
    capability,
    stock: confirmedStock ?? liveStock,
  };
  return (
    <StockAdjustmentDialog
      owner={owner}
      context={context}
      refreshCapability={refreshCapability}
      isCapabilityCurrent={isCapabilityCurrent}
      onClose={close}
      onConfirmed={handleConfirmed}
      onViewHistory={onViewHistory ? () => onViewHistory(variantId) : undefined}
    />
  );
}
