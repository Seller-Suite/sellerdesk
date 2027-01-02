import { useApiClient } from '@repo/api-client';
import {
  OPERATION_RECOVERY_KINDS,
  workspaceWriteCapabilitiesSchema,
  type OperationRecoveryKind,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';
import { useLayoutEffect, useMemo, useRef } from 'react';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import { captureRootRecoveryOpening, type RootRecoveryOpening } from './rootRecoveryOpening';

type CaptureInput = Parameters<typeof captureRootRecoveryOpening>[0];
export type FreshRecoveryActionInput = Omit<
  CaptureInput,
  'root' | 'selection' | 'client' | 'kind'
> & {
  /** Invoke the actual authoritative capability hook's refresh exactly once. */
  refreshCapability: () => Promise<WorkspaceWriteCapabilities | null>;
} & (
    | { purpose?: 'dispatch'; kind: OperationRecoveryKind }
    | { purpose: 'resolve'; kind?: OperationRecoveryKind }
  );

function sameScope(a: WorkspaceWriteCapabilities, b: WorkspaceWriteCapabilities) {
  return (
    a.workspaceId === b.workspaceId &&
    a.memberId === b.memberId &&
    a.currency === b.currency &&
    [...a.permissions].sort().join(',') === [...b.permissions].sort().join(',')
  );
}

/** Staged action admission: keep the original root/selection/connection/target lifetime
 * independently of the old capability read serial. Begin before the explicit fresh read;
 * nothing can reserve or dispatch from this capability-independent lifetime alone.
 *
 * The caller's isOpeningCurrent must be a synchronous monotonic feature/target lease
 * (including focus/foreground/draft identity). It must not merely compare target strings.
 * After refresh, only the newly returned exact capability proof can authorize a binding.
 */
export function useFreshRecoveryAction() {
  const root = useRootSessionDispatch();
  const client = useApiClient();
  const { selectionProof } = useWorkspaceContext();
  const activation = useRef<{ registration: object } | null>(null);
  const activeAction = useRef<object | null>(null);

  const registration = useMemo(() => {
    const token = {};
    return {
      token,
      begin(input: FreshRecoveryActionInput) {
        const mounted = activation.current;
        if (!mounted || mounted.registration !== token || !root || !selectionProof) return null;
        const capturedRoot = root;
        const capturedSelectionProof = selectionProof;

        // A newer explicit action permanently retires the earlier action. No old capability
        // or target may revive through A→B→A or a batched refresh/render.
        const action = {};
        activeAction.current = action;
        function retire() {
          if (activeAction.current === action) activeAction.current = null;
        }
        try {
          // Snapshot the caller's specific callbacks and proof reference; mutating the input
          // object after begin must not replace an action's authority or refresh source.
          const captured = Object.freeze({ ...input });
          const rootProof = capturedRoot.proof;
          const selection = capturedSelectionProof.getSnapshot();
          const generation = captured.connection.getSnapshot();
          const initial = workspaceWriteCapabilitiesSchema.safeParse(captured.capability);
          if (!initial.success || !selection || generation === null) {
            retire();
            return null;
          }
          const isLifetimeCurrent = () => {
            try {
              return (
                activation.current === mounted &&
                activeAction.current === action &&
                capturedRoot.isCurrent(rootProof) &&
                capturedSelectionProof.getSnapshot() === selection &&
                captured.connection.getSnapshot() === generation &&
                captured.isOpeningCurrent() &&
                captured.isStagedCurrent()
              );
            } catch {
              return false;
            }
          };
          function capture(capability: WorkspaceWriteCapabilities) {
            return captureRootRecoveryOpening({
              root: capturedRoot,
              selection: capturedSelectionProof,
              client,
              capability,
              isCapabilityCurrent: captured.isCapabilityCurrent,
              connection: captured.connection,
              isOpeningCurrent: isLifetimeCurrent,
              isStagedCurrent: captured.isStagedCurrent,
              isDispatchCurrent:
                captured.purpose === 'resolve' ? () => false : captured.isDispatchCurrent,
              kind: captured.kind,
            });
          }

          function eligible(opening: RootRecoveryOpening | null) {
            if (!opening?.isCurrent()) return false;
            if (captured.purpose !== 'resolve') return opening.canPrepare();
            return captured.kind !== undefined
              ? opening.canResolveKind(captured.kind)
              : OPERATION_RECOVERY_KINDS.some((kind) => opening.canResolveKind(kind));
          }

          // Begin only from an actually current, admitted original proof. This opening is
          // intentionally not exposed: its capability serial will retire during refresh.
          const original = capture(captured.capability);
          if (!original || !eligible(original)) {
            retire();
            return null;
          }

          let consumed = false;
          return Object.freeze({
            isLifetimeCurrent,
            retire,
            async refresh() {
              if (consumed) return null;
              consumed = true;
              // A delay between begin and refresh cannot use a superseded original proof.
              if (!isLifetimeCurrent() || !eligible(original)) {
                retire();
                return null;
              }
              try {
                const fresh = await captured.refreshCapability();
                const parsed = workspaceWriteCapabilitiesSchema.safeParse(fresh);
                if (
                  !isLifetimeCurrent() ||
                  !fresh ||
                  fresh === captured.capability ||
                  !parsed.success ||
                  !sameScope(initial.data, parsed.data) ||
                  !captured.isCapabilityCurrent(fresh)
                ) {
                  retire();
                  return null;
                }
                const opening = capture(fresh);
                if (!opening || !eligible(opening)) {
                  retire();
                  return null;
                }
                return opening;
              } catch {
                retire();
                return null;
              }
            },
          });
        } catch {
          retire();
          return null;
        }
      },
    };
  }, [root, client, selectionProof]);

  useLayoutEffect(() => {
    const mounted = { registration: registration.token };
    activation.current = mounted;
    return () => {
      if (activation.current === mounted) {
        activation.current = null;
        activeAction.current = null;
      }
    };
  }, [registration]);

  return registration.begin;
}
