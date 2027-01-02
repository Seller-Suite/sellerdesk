import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { createSharedRootRecoveryAdapter } from '@/operationRecovery/sharedRootRecoveryAdapter';
import { useFreshRecoveryAction } from '@/operationRecovery/useFreshRecoveryAction';
import { useRootRecoveryCapture } from '@/operationRecovery/useRootRecoveryCapture';
import {
  useWorkspaceWriteCapabilities,
  type CapabilityConnectionProof,
} from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { createStagedLedgerRootBridge } from './stagedLedgerRootBridge';

type Bridge = NonNullable<ReturnType<typeof createStagedLedgerRootBridge>>;
type Registration = { token: object; bridge: Bridge | null };

/** Staged-only actual feature hook. No production host supplies its return value.
 * The caller must hold a monotonic order/focus/foreground visit lease and independent
 * staged resolution/new-write flags. The live capability reader is refreshed only
 * at the admitted explicit form action, never merely by displaying this host.
 *
 * A render during the refresh must not replace the controller and its draft. The
 * registration is keyed by the real opening, not by the mutable capability serial.
 */
export function useStagedFreshLedgerBridge({
  orderId,
  visitId,
  enabled,
  shared,
  connection,
  isOpeningCurrent,
  isStagedCurrent,
  isDispatchCurrent,
  crypto,
}: {
  orderId: string;
  visitId: string | number;
  enabled: boolean;
  shared: ReturnType<typeof createSharedRootRecoveryAdapter>;
  connection: CapabilityConnectionProof;
  isOpeningCurrent: () => boolean;
  isStagedCurrent: () => boolean;
  isDispatchCurrent: () => boolean;
  crypto?: Pick<Crypto, 'getRandomValues' | 'subtle'>;
}) {
  const capture = useRootRecoveryCapture();
  const begin = useFreshRecoveryAction();
  const capability = useWorkspaceWriteCapabilities({ enabled, visitId, connection });
  const active = useRef<Registration | null>(null);
  const [rendered, setRendered] = useState<Registration | null>(null);

  // Callback dependencies are captured feature authority, not a lookup of newer props.
  const token = useMemo(
    () => ({
      orderId,
      visitId,
      enabled,
      shared,
      connection,
      capture,
      begin,
      isOpeningCurrent,
      isStagedCurrent,
      isDispatchCurrent,
      crypto,
    }),
    [
      orderId,
      visitId,
      enabled,
      shared,
      connection,
      capture,
      begin,
      isOpeningCurrent,
      isStagedCurrent,
      isDispatchCurrent,
      crypto,
    ]
  );

  useLayoutEffect(() => {
    const registration = { token, bridge: null } as Registration;
    active.current = registration;
    return () => {
      if (active.current === registration) active.current = null;
      registration.bridge?.retire();
    };
  }, [token]);

  useLayoutEffect(() => {
    const registration = active.current;
    const proof = capability.capability;
    if (
      !enabled ||
      !shared ||
      !proof ||
      !registration ||
      registration.token !== token ||
      registration.bridge
    )
      return;
    const bridge = createStagedLedgerRootBridge({
      orderId,
      capture,
      shared,
      crypto,
      input: {
        capability: proof,
        isCapabilityCurrent: capability.isCurrent,
        connection,
        isOpeningCurrent: () => active.current === registration && isOpeningCurrent(),
        isStagedCurrent,
        isDispatchCurrent,
      },
      // The canonical hook's exact retained refresh and isCurrent callbacks are bound
      // at this registration. No cached or unrelated capability substitutes for refresh.
      beginFreshAction: (kind, input) =>
        begin({ ...input, kind, refreshCapability: capability.refresh }),
    });
    if (!bridge) return;
    registration.bridge = bridge;
    setRendered(registration);
  }, [
    capability.capability,
    capability.isCurrent,
    capability.refresh,
    enabled,
    shared,
    token,
    orderId,
    capture,
    crypto,
    connection,
    isStagedCurrent,
    isDispatchCurrent,
    isOpeningCurrent,
    begin,
  ]);

  // Explicit null is staged unavailable, never the undefined legacy form.
  return rendered?.token === token ? rendered.bridge : null;
}
