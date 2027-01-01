import { ApiError, useApiClient, type InboxAssignmentClient } from '@repo/api-client';
import type { AssignConversationResult } from '@repo/contracts';
import { useLayoutEffect, useMemo, useReducer, useState, useSyncExternalStore } from 'react';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { AssignmentSheet } from './assignmentSheet';
import { AssignmentSheetView } from './assignmentSheetView';
import { createActorBoundAssignmentApi } from './createActorBoundAssignmentApi';
import {
  createAssignmentWebConnectionProof,
  type AssignmentOpening,
  type AssignmentOpeningProof,
} from './stagedOpening';

const ASSIGNMENT_HOST_ENABLED = false;
const noSubscription = () => () => undefined;
const noSnapshot = () => null;
type Props = {
  openingProof: AssignmentOpeningProof;
  /** Only a future reviewed integration or an isolated synthetic host may opt in. */
  enabled?: boolean;
  onChanged?: (result: AssignConversationResult) => void;
  onClose: () => void;
};

class RefusalLatch {
  private hasRefused = false;
  private abort?: () => void;
  get refused() {
    return this.hasRefused;
  }
  bind(abort: () => void) {
    this.abort = abort;
  }
  unbind(abort: () => void) {
    if (this.abort === abort) this.abort = undefined;
  }
  refuse() {
    if (this.hasRefused) return false;
    this.hasRefused = true;
    this.abort?.();
    return true;
  }
}

type Latch = {
  opening: AssignmentOpening;
  client: ReturnType<typeof useApiClient>;
  identityEpoch: number;
  userId: string;
  sessionId: string;
  permissions: string;
  refusal: RefusalLatch;
};

class Registration {
  readonly controller = new AbortController();
  private active = false;
  get isActive() {
    return this.active && !this.controller.signal.aborted;
  }
  activate() {
    this.active = true;
  }
  retire() {
    this.active = false;
    this.controller.abort();
  }
}

/** Default-off, unmounted feature host. No production Inbox or API route integration is performed. */
export function StagedAssignmentHost({ enabled = ASSIGNMENT_HOST_ENABLED, ...props }: Props) {
  return enabled ? <BoundAssignmentHost {...props} /> : null;
}

function BoundAssignmentHost({ openingProof, onChanged, onClose }: Omit<Props, 'enabled'>) {
  const root = useRootSessionDispatch();
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const client = useApiClient();
  const opening = useSyncExternalStore(
    openingProof.subscribe,
    openingProof.getSnapshot,
    noSnapshot
  );
  const selection = useSyncExternalStore(
    selectionProof?.subscribe ?? noSubscription,
    selectionProof?.getSnapshot ?? noSnapshot,
    noSnapshot
  );
  const [connection] = useState(createAssignmentWebConnectionProof);
  const connectionGeneration = useSyncExternalStore(
    connection.subscribe,
    connection.getSnapshot,
    noSnapshot
  );
  const original = root?.proof;
  const authority = original?.authority;
  const userId = authority?.kind === 'signed-in' ? authority.userId : '';
  const sessionId = authority?.kind === 'signed-in' ? authority.sessionId : '';
  const permissions = selectedWorkspace?.permissions ?? [];
  const fingerprint = [...permissions].sort().join(',');
  const currentSelection = () =>
    Boolean(
      original &&
      root?.isCurrent(original) &&
      original.access?.canUseWorkspace &&
      userId &&
      sessionId &&
      opening &&
      openingProof.getSnapshot() === opening &&
      isSelectionReady &&
      selectedWorkspace?.id === opening.workspaceId &&
      selection &&
      selectionProof?.getSnapshot() === selection &&
      selection.workspaceId === opening.workspaceId &&
      selection.permissionFingerprint === fingerprint &&
      selection.authority?.client === client &&
      selection.authority?.userId === userId &&
      selection.authority?.sessionId === sessionId
    );
  const hasPermission = permissions.includes('inbox.read') && permissions.includes('members.view');
  const eligible = currentSelection() && hasPermission && connectionGeneration !== null;

  // RootSessionRoutes publishes its committed request registration after child render.
  // Re-evaluate only this exact opening/proof after the parent layout has committed;
  // every actual dispatch still synchronously checks currentSelection and capability.
  const [, recheckRoot] = useReducer((value: number) => value + 1, 0);
  useLayoutEffect(() => {
    if (!original || !opening || eligible) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (active && currentSelection() && hasPermission && connection.getSnapshot() !== null)
        recheckRoot();
    });
    return () => {
      active = false;
    };
    // Each proof replacement rechecks its own committed registration, not a newer one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [original, opening, selection, connectionGeneration, eligible]);

  // Latch a real late refusal to the original auth/opening even if temporary readiness
  // disappears. A fresh root identity/opening gets its own latch, never the retired one.
  const [bindings] = useState(() => new WeakMap<AssignmentOpening, Latch[]>());
  const [, notify] = useReducer((value: number) => value + 1, 0);
  const latch = useMemo(() => {
    if (!opening || !original || !userId || !sessionId || !selectedWorkspace) return null;
    const openingBindings = bindings.get(opening) ?? [];
    const prior = openingBindings.find(
      (entry) =>
        entry.opening === opening &&
        entry.client === client &&
        entry.identityEpoch === original.identityEpoch &&
        entry.userId === userId &&
        entry.sessionId === sessionId &&
        entry.permissions === fingerprint
    );
    if (prior) return prior;
    const next: Latch = {
      opening,
      client,
      identityEpoch: original.identityEpoch,
      userId,
      sessionId,
      permissions: fingerprint,
      refusal: new RefusalLatch(),
    };
    openingBindings.push(next);
    bindings.set(opening, openingBindings);
    return next;
  }, [bindings, opening, original, userId, sessionId, selectedWorkspace, client, fingerprint]);

  const capabilities = useWorkspaceWriteCapabilities({
    enabled: eligible && Boolean(latch && !latch.refusal.refused),
    visitId: opening?.generation ?? -1,
    connection,
  });
  const { capability, error } = capabilities;
  useLayoutEffect(() => {
    if (latch && error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      if (latch.refusal.refuse()) notify();
    }
  }, [latch, error]);

  // One registration per exact root proof, connection generation, selection, opening and
  // authoritative member proof. Abort on actual port retirement before a queued transport.
  const refused = latch?.refusal.refused;
  const registration = useMemo(() => {
    if (
      !eligible ||
      !latch ||
      refused ||
      !opening ||
      !capability ||
      error ||
      capability.workspaceId !== opening.workspaceId ||
      !capability.permissions.includes('inbox.read') ||
      !capability.permissions.includes('members.view')
    )
      return null;
    return new Registration();
    // Every exact input proof replacement retires the previous registration.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    eligible,
    latch,
    refused,
    opening,
    capability,
    error,
    original,
    selection,
    connectionGeneration,
  ]);
  const live = () =>
    Boolean(
      registration &&
      registration.isActive &&
      latch &&
      !latch.refusal.refused &&
      currentSelection() &&
      connection.getSnapshot() === connectionGeneration &&
      connectionGeneration !== null &&
      capability &&
      capabilities.isCurrent(capability)
    );

  useLayoutEffect(() => {
    if (!registration) return;
    registration.activate();
    const abort = () => registration.controller.abort();
    latch?.refusal.bind(abort);
    const check = () => {
      if (!live()) registration.controller.abort();
    };
    const stopOpening = openingProof.subscribe(check);
    const stopSelection = selectionProof?.subscribe(check);
    const stopConnection = connection.subscribe(check);
    check();
    return () => {
      registration.retire();
      latch?.refusal.unbind(abort);
      stopOpening();
      stopSelection?.();
      stopConnection();
    };
    // The current checks are bound to the exact registration's committed inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registration, openingProof, selectionProof, connection]);

  const api = useMemo(() => {
    if (!registration || !latch || !opening || !capability) return null;
    // The canonical app client already owns actual root dispatch retirement/credentials.
    // The staged typed route exists only in the separate assignment router, not AppType;
    // this projection never creates a second auth transport.
    const assignmentClient = client as unknown as InboxAssignmentClient;
    return createActorBoundAssignmentApi(
      {
        client: assignmentClient,
        workspaceId: opening.workspaceId,
        conversationId: opening.conversationId,
        memberId: capability.memberId,
        isCurrent: live,
      },
      registration.controller.signal,
      () => {
        if (latch.refusal.refuse()) notify();
      }
    );
    // The registration is replaced for any changed proof; keep the API identity stable within it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registration, latch, opening, capability, client]);

  if (!opening) return null;
  const close = () => {
    if (openingProof.getSnapshot() === opening) onClose();
  };
  // Do not ask the legacy sheet to guess an actor or read without a current proof.
  if (
    !api ||
    !capability ||
    !registration ||
    registration.controller.signal.aborted ||
    latch?.refusal.refused
  ) {
    const accessLost = Boolean(latch?.refusal.refused || (selectedWorkspace && !hasPermission));
    const isLoading = eligible && capabilities.isPending && !accessLost;
    return (
      <AssignmentSheetView
        canChange={false}
        isOpen
        onClose={close}
        onChoose={() => undefined}
        state={{
          rows: [],
          accessLost,
          isActive: false,
          canChange: false,
          isLoading,
          hasLoadError: !accessLost && !isLoading,
          isRefreshing: false,
          isSaving: false,
          saveError: null,
          retryLoad: () => {
            if (currentSelection() && !latch?.refusal.refused && connection.getSnapshot() !== null)
              void capabilities.refresh();
          },
          assign: () => undefined,
          requestClose: close,
        }}
      />
    );
  }
  return (
    <AssignmentSheet
      key={opening.generation}
      api={api}
      conversationId={opening.conversationId}
      currentMemberId={capability.memberId}
      isOpen
      onClose={() => {
        if (live()) close();
      }}
      onChanged={(result) => {
        if (live()) onChanged?.(result);
      }}
    />
  );
}
