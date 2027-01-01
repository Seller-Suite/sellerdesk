import { Button, Modal, ModalBody, Text } from '@repo/ui';
import type { ApiError } from '@repo/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { AiCopilotPanel } from './aiCopilotPanel';
import { AI_COPILOT_HOST_STRINGS, AI_COPILOT_STRINGS } from './constants';
import type {
  AiCopilotActorProof,
  AiCopilotConnectionProof,
  AiCopilotOpening,
  AiCopilotThreadAuthority,
  CopyText,
} from './types';
import { useAiCopilotIdentity } from './useAiCopilotIdentity';

export type AiCopilotHostProps = {
  /** The conversation (thread) the seller is looking at; the actor, workspace, client and grants are read live. */
  conversationId: string;
  /** Canonical workspace membership proof from the current capability visit, never a workspace-list guess. */
  actorProof: AiCopilotActorProof;
  /**
   * Authoritative connectivity from the host root. When supplied, nothing opens, asks or copies while it is
   * unavailable, and any offline and online return retires the opening. Absent, behaviour is unchanged.
   * The object's identity is part of the opening: replacing, removing or re-adding it retires the opening, so
   * it must be referentially stable across renders (memoize it), never rebuilt inline.
   */
  connection?: AiCopilotConnectionProof;
  /** Required by the actual conversation adapter, never inferred from render-only state. */
  authority?: AiCopilotThreadAuthority;
  /** Clipboard writer; defaults to the device clipboard. Tests inject their own. */
  copyText?: CopyText;
  topInset?: number;
  bottomInset?: number;
};

/**
 * Opens the draft-only assistant for one conversation from a button, in the shared responsive dialog (centred
 * on wide layouts, full screen on narrow ones). Each opening is a new, unique visit: the panel exists only
 * while it is open and is keyed by the live identity and the opening, so closing, reopening, or a change of
 * actor, session, client, workspace, grants or conversation always starts from nothing.
 *
 * Open and Close are guarded twice. A generation counter moves on every identity or readiness change and on
 * every open, close, refusal and unmount; each callback captures the generation it was built for and, when it
 * runs, compares it with the live one and the live identity, so a callback kept from an earlier render does
 * nothing (an old Close cannot close a newer opening, an old Open cannot start one after the seller went away
 * and came back). A refusal reported by any request, even one that ignored its abort and answered after the
 * dialog closed, latches a denial for exactly that identity: later openings show the denial and request
 * nothing. A refusal under another identity is ignored. The denial clears only on a newly settled identity or explicit settled logout. A missing
 * or errored session snapshot cannot clear it, and a late refusal during that gap is still recorded.
 * A connection proof, when supplied, is part of that identity: its loss or any recovery retires the opening.
 * Without the assistant's grants there is no entry point. Nothing is requested until the seller asks inside.
 */
export function AiCopilotHost({
  conversationId,
  actorProof,
  connection,
  authority,
  copyText,
  topInset,
  bottomInset,
}: AiCopilotHostProps) {
  const queryClient = useQueryClient();
  const { scopeKey, signedOut, ready, authorized, isProofCurrent, connectionKey } =
    useAiCopilotIdentity(conversationId, actorProof, connection);
  const [opening, setOpening] = useState<AiCopilotOpening | null>(null);
  const [deniedFor, setDeniedFor] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const [observed, setObserved] = useState({ scopeKey, ready, connectionKey });
  // Only settled, coherent proof or explicit logout can replace the last confirmed authorization scope.
  const [confirmedScope, setConfirmedScope] = useState<string | null>(ready ? scopeKey : null);
  const nextConfirmedScope = signedOut
    ? null
    : ready && scopeKey !== null
      ? scopeKey
      : confirmedScope;
  if (nextConfirmedScope !== confirmedScope) {
    setConfirmedScope(nextConfirmedScope);
    setOpening(null);
    setDeniedFor(null);
  }
  const openingCount = useRef(0);
  // What is live right now, read when a callback runs; cleared on unmount so nothing acts afterwards.
  const liveGeneration = useRef(0);
  const liveActionScope = useRef<string | null>(null);
  const liveIdentity = useRef<string | null>(null);

  /** Moves to a new generation at once, so every callback built for an earlier one is stale. */
  const retire = useCallback(() => {
    liveGeneration.current += 1;
    setGeneration(liveGeneration.current);
  }, []);

  /** Latches a refusal for the identity it ran under, but only while that is still the live identity, and refreshes the grants. */
  const reportDenied = useCallback(
    (deniedScopeKey: string, error: ApiError) => {
      // Always forward the concrete refusal to the original Inbox identity, even
      // after this modal or child host retired. The captured visit owns its latch.
      if (authority) {
        authority.onRefusal(error);
        // The actual Inbox visit owns retirement and refusal recovery. A retired
        // modal must never invalidate a replacement root's workspace queries.
        return;
      }
      if (liveIdentity.current === null || liveIdentity.current !== deniedScopeKey) {
        return;
      }
      retire();
      setDeniedFor(deniedScopeKey);
      // Refreshes the workspace grants, so a role change on the server can clear the denial through a changed identity.
      void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
    },
    [retire, queryClient, authority]
  );

  // Retire every earlier callback and discard the opening on a missing/changed snapshot, but do not clear
  // a refusal for the last confirmed actor merely because session/workspace data is temporarily unavailable.
  if (
    observed.scopeKey !== scopeKey ||
    observed.ready !== ready ||
    observed.connectionKey !== connectionKey
  ) {
    setObserved({ scopeKey, ready, connectionKey });
    setGeneration(generation + 1);
    if (observed.scopeKey !== scopeKey || observed.connectionKey !== connectionKey) {
      setOpening(null);
    }
  }
  const isDenied = ready && deniedFor !== null && deniedFor === scopeKey;
  const activeOpening =
    opening !== null &&
    opening.scopeKey === scopeKey &&
    opening.connectionKey === connectionKey &&
    ready &&
    authorized &&
    !isDenied
      ? opening
      : null;
  if (opening && !activeOpening) {
    setOpening(null);
  }

  // Aligns the live values with the rendered ones before any later callback runs, and retires them all on unmount.
  useLayoutEffect(() => {
    liveGeneration.current = generation;
    liveActionScope.current = ready && authorized ? scopeKey : null;
    liveIdentity.current = nextConfirmedScope;
  });
  useLayoutEffect(() => {
    return () => {
      liveGeneration.current = -1;
      liveActionScope.current = null;
      liveIdentity.current = null;
    };
  }, []);

  /** True only for a callback of the latest generation, under the live identity of a ready, authorized actor. */
  function isCurrentRender(): boolean {
    return (
      scopeKey !== null &&
      liveActionScope.current === scopeKey &&
      liveGeneration.current === generation &&
      isProofCurrent() &&
      (!authority || (!authority.signal.aborted && authority.isCurrent()))
    );
  }

  /** Starts a new, unique opening, only from a current render and never while a denial is latched. */
  function openAssistant() {
    if (!isCurrentRender() || scopeKey === null || isDenied || activeOpening) {
      return;
    }
    openingCount.current += 1;
    retire();
    setOpening({ scopeKey, connectionKey, openingId: String(openingCount.current) });
  }

  /** Ends the opening this render shows; the panel unmounts, aborting any request in flight and dropping its draft. */
  function closeAssistant() {
    if (!isCurrentRender() || !activeOpening) {
      return;
    }
    retire();
    setOpening(null);
  }

  if (!authorized) {
    return null;
  }
  if (isDenied) {
    return (
      <View className="rounded-lg border border-border bg-card px-3 py-2">
        <Text accessibilityRole="alert" variant="caption">
          {AI_COPILOT_STRINGS.NO_ACCESS}
        </Text>
      </View>
    );
  }
  return (
    <>
      <Button
        accessibilityHint={AI_COPILOT_HOST_STRINGS.OPEN_HINT}
        disabled={!ready}
        label={AI_COPILOT_HOST_STRINGS.OPEN}
        onPress={openAssistant}
        size="sm"
        variant="secondary"
      />
      <Modal
        bottomInset={bottomInset}
        closeLabel={AI_COPILOT_HOST_STRINGS.CLOSE}
        isOpen={activeOpening !== null}
        onClose={closeAssistant}
        title={AI_COPILOT_HOST_STRINGS.DIALOG_TITLE}
        topInset={topInset}
      >
        {activeOpening ? (
          <ModalBody>
            <AiCopilotPanel
              key={`${activeOpening.scopeKey}:${activeOpening.openingId}:${activeOpening.connectionKey}`}
              conversationId={conversationId}
              actorProof={actorProof}
              connection={connection}
              copyText={copyText}
              onAccessDenied={reportDenied}
              authority={authority}
              isHostCurrent={isCurrentRender}
            />
          </ModalBody>
        ) : null}
      </Modal>
    </>
  );
}
