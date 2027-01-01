import { Banner, Button, Text } from '@repo/ui';
import type { ApiError } from '@repo/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { setStringAsync } from 'expo-clipboard';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import { View } from 'react-native';

import { usePrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { AI_COPILOT_STRINGS, DRAFT_STALE_AFTER_MS } from './constants';
import { DraftOrderReview } from './draftOrderReview';
import { HandoffReview } from './handoffReview';
import { useAiProposal } from './hooks';
import { ReplyReview } from './replyReview';
import type {
  AiCopilotActorProof,
  AiCopilotConnectionProof,
  AiCopilotVisitScope,
  AiCopilotThreadAuthority,
  CopyText,
} from './types';
import { useAiCopilotIdentity } from './useAiCopilotIdentity';
import { AiCopilotRetiredError, describeProposalFailure } from './utils';

export type AiCopilotPanelProps = {
  /** The conversation the seller is looking at; the user, session, workspace and grants come from live state. */
  conversationId: string;
  /** Current canonical workspace membership snapshot and authoritative live check. */
  actorProof: AiCopilotActorProof;
  /**
   * Authoritative connectivity from the host root; when supplied, a loss, any recovery, or a replaced, removed or
   * re-added source retires this panel's visit, so the object must be referentially stable across renders.
   */
  connection?: AiCopilotConnectionProof;
  /** Clipboard writer; defaults to the device clipboard. Tests inject their own. */
  copyText?: CopyText;
  /** Told, with the identity the request ran under, when the server refused it; the host latches it across openings. */
  onAccessDenied?: (scopeKey: string, error: ApiError) => void;
  authority?: AiCopilotThreadAuthority;
  /** The exact owning host opening is still current; absent only in standalone synthetic reviews. */
  isHostCurrent?: () => boolean;
};

type NoticeKind = 'rejected' | 'canceled';

/** Writes to the device clipboard and reports a refused write as a failure. */
async function copyToDeviceClipboard(text: string): Promise<void> {
  if (!(await setStringAsync(text))) {
    throw new Error('Clipboard write was refused');
  }
}

/** A short, bounded message block for states that carry no private content. */
function PanelMessage({ children, alert = false }: { children: string; alert?: boolean }) {
  return (
    <View className="rounded-lg border border-border bg-card p-4">
      <Text accessibilityRole={alert ? 'alert' : undefined}>{children}</Text>
    </View>
  );
}

type ScopedPanelProps = AiCopilotVisitScope & {
  ready: boolean;
  /** The scope key the app is live in right now, or null while it is not ready or not coherent. */
  liveScope: MutableRefObject<string | null>;
  copyText: CopyText;
  onAccessDenied?: (scopeKey: string, error: ApiError) => void;
  authority?: AiCopilotThreadAuthority;
  isHostCurrent?: () => boolean;
};

/**
 * Runs one authenticated visit: ask, review, then edit, copy or reject. The visit is retired when the user,
 * session, client, workspace, permissions or conversation change. A generation counter retires every
 * callback of an earlier draft or attempt: it moves on each new request, reject, cancel, refusal and loss of
 * readiness. Each callback captures the generation it was built for and, when it runs, reads the live
 * generation and the live scope synchronously; a mismatch makes it a no-op.
 */
function ScopedAiCopilotPanel({
  scopeKey,
  workspaceId,
  memberId,
  conversationId,
  ready,
  liveScope,
  copyText,
  onAccessDenied,
  authority,
  isHostCurrent,
}: ScopedPanelProps) {
  const queryClient = useQueryClient();
  const cancelRef = useRef<() => void>(() => undefined);
  // The live generation, read when a callback runs; `generation` is the value this render captured.
  const liveGeneration = useRef(0);
  const [generation, setGeneration] = useState(0);
  const [observedReady, setObservedReady] = useState(ready);

  /** Moves to a new generation at once, so every callback built for an earlier one is stale; returns it. */
  const retire = useCallback(() => {
    liveGeneration.current += 1;
    setGeneration(liveGeneration.current);
    return liveGeneration.current;
  }, []);

  const visit = usePrivateReadVisit(() => {
    retire();
    cancelRef.current();
    if (!authority) void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  });
  const { refused, refuse, isCurrent } = visit;
  /** Fresh read at call time: this visit is current and its scope is still the actual one. */
  const isLive = useCallback(
    () =>
      isCurrent() &&
      liveScope.current === scopeKey &&
      (isHostCurrent?.() ?? true) &&
      (!authority || (!authority.signal.aborted && authority.isCurrent())),
    [isCurrent, liveScope, scopeKey, isHostCurrent, authority]
  );
  const isAttemptCurrent = useCallback((attempt: number) => liveGeneration.current === attempt, []);
  const proposal = useAiProposal({
    workspaceId,
    memberId,
    conversationId,
    scopeKey,
    isLive,
    isAttemptCurrent,
    onRefusal: refuse,
    onDenied: onAccessDenied,
    authority,
  });
  const { mutate, cancel, reset, data, error, isPending, isError, submittedAt } = proposal;
  const [notice, setNotice] = useState<NoticeKind | null>(null);
  // Holds only the request time of the stale draft, never its content.
  const [staleFor, setStaleFor] = useState<number | null>(null);

  // Losing readiness moves to a new generation, so nothing built before the outage can act after recovery.
  if (observedReady !== ready) {
    setObservedReady(ready);
    if (!ready) {
      setGeneration(generation + 1);
    }
  }

  // Aligns the live generation with the rendered one before any later callback runs, and retires them all on unmount.
  useLayoutEffect(() => {
    liveGeneration.current = generation;
    cancelRef.current = cancel;
  }, [generation, cancel]);
  useLayoutEffect(
    () => () => {
      liveGeneration.current = -1;
    },
    []
  );

  // A temporary readiness outage keeps nothing: the draft and any request in flight are dropped.
  useEffect(() => {
    if (!ready) {
      cancel();
    }
  }, [ready, cancel]);

  // A draft goes stale after a while: stock and price may have moved, so the seller is told to ask again.
  useEffect(() => {
    if (!data) {
      return undefined;
    }
    const timer = setTimeout(() => setStaleFor(submittedAt), DRAFT_STALE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [data, submittedAt]);
  const stale = data !== undefined && staleFor === submittedAt;

  /** True only while this render's generation is still the live one and the visit and scope are live. */
  function isCurrentDraft(): boolean {
    return isLive() && liveGeneration.current === generation;
  }

  /** The copy action the reviews get: bound to this draft's generation, it refuses once that draft is retired. */
  const guardedCopy: CopyText = async (text) => {
    if (!isCurrentDraft()) {
      throw new AiCopilotRetiredError();
    }
    await copyText(text);
  };

  /** Starts a fresh attempt, only from the current generation; every older callback is retired first. */
  function requestDraft() {
    if (!isCurrentDraft()) {
      return;
    }
    const attempt = retire();
    setNotice(null);
    setStaleFor(null);
    if (!isLive() || !isAttemptCurrent(attempt)) return;
    mutate(attempt);
  }

  /** Aborts the request in flight and says so; its late answer is dropped. */
  function cancelRequest() {
    if (!isCurrentDraft()) {
      return;
    }
    retire();
    cancel();
    setStaleFor(null);
    setNotice('canceled');
  }

  /** Drops the draft the seller does not want; nothing was sent, so nothing needs undoing. */
  function rejectDraft() {
    if (!isCurrentDraft()) {
      return;
    }
    retire();
    reset();
    setStaleFor(null);
    setNotice('rejected');
  }

  if (!ready) {
    return <PanelMessage>{AI_COPILOT_STRINGS.LOADING_SCOPE}</PanelMessage>;
  }
  if (refused) {
    return <PanelMessage alert>{AI_COPILOT_STRINGS.NO_ACCESS}</PanelMessage>;
  }

  const failure = isError ? describeProposalFailure(error) : null;

  return (
    <View className="gap-3 rounded-lg border border-border bg-card p-4">
      <Text accessibilityRole="header" variant="title">
        {AI_COPILOT_STRINGS.TITLE}
      </Text>
      {isPending ? (
        <View className="gap-3">
          <Text accessibilityLiveRegion="polite">{AI_COPILOT_STRINGS.LOADING}</Text>
          <View className="flex-row">
            <Button label={AI_COPILOT_STRINGS.CANCEL} variant="secondary" onPress={cancelRequest} />
          </View>
        </View>
      ) : failure ? (
        <View className="gap-3">
          <Banner tone="error">{failure.message}</Banner>
          {failure.retryable ? (
            <View className="flex-row">
              <Button label={AI_COPILOT_STRINGS.RETRY} onPress={requestDraft} />
            </View>
          ) : null}
        </View>
      ) : data ? (
        <View className="gap-3">
          <Banner tone="info">{AI_COPILOT_STRINGS.DRAFT_ONLY}</Banner>
          {stale ? (
            <View className="gap-2">
              <Banner tone="error">{AI_COPILOT_STRINGS.STALE}</Banner>
              <View className="flex-row">
                <Button label={AI_COPILOT_STRINGS.REQUEST_AGAIN} onPress={requestDraft} />
              </View>
            </View>
          ) : null}
          {data.proposal.kind === 'suggest_reply' ? (
            <ReplyReview
              key={submittedAt}
              suggestion={data.proposal.text}
              copyText={guardedCopy}
              onReject={rejectDraft}
            />
          ) : data.proposal.kind === 'draft_order' ? (
            <DraftOrderReview
              key={submittedAt}
              lines={data.proposal.lines}
              copyText={guardedCopy}
              onReject={rejectDraft}
            />
          ) : (
            <HandoffReview proposal={data.proposal} onDismiss={rejectDraft} />
          )}
        </View>
      ) : (
        <View className="gap-3">
          <Text className="text-muted-foreground">
            {notice === 'rejected'
              ? AI_COPILOT_STRINGS.REJECTED
              : notice === 'canceled'
                ? AI_COPILOT_STRINGS.CANCELED
                : AI_COPILOT_STRINGS.INTRO}
          </Text>
          <View className="flex-row">
            <Button
              label={notice ? AI_COPILOT_STRINGS.REQUEST_AGAIN : AI_COPILOT_STRINGS.REQUEST}
              onPress={requestDraft}
            />
          </View>
        </View>
      )}
    </View>
  );
}

/**
 * The draft-only seller copilot review panel. It binds to the live user, session, session owner, API
 * client, workspace, permissions, conversation and readiness (no pending, refetching or errored session),
 * and remounts when any identity part changes, so a draft, a request in flight or a retained callback never
 * carries over. While the session is not ready or does not match its user, nothing is requested, copied or
 * shown. Without the required permissions it shows a denial and makes no request.
 */
export function AiCopilotPanel({
  conversationId,
  actorProof,
  connection,
  copyText = copyToDeviceClipboard,
  onAccessDenied,
  authority,
  isHostCurrent,
}: AiCopilotPanelProps) {
  const {
    scopeKey,
    ready,
    authorized,
    workspaceId,
    memberId,
    permissions,
    isProofCurrent,
    connectionKey,
  } = useAiCopilotIdentity(conversationId, actorProof, connection);
  const liveScope = useRef<string | null>(null);

  // The live registration: actions compare their visit's scope with this, read fresh when they run.
  useLayoutEffect(() => {
    liveScope.current = ready && authorized ? scopeKey : null;
    return () => {
      liveScope.current = null;
    };
  });

  if (!scopeKey || !workspaceId || !memberId) {
    return <PanelMessage>{AI_COPILOT_STRINGS.LOADING_SCOPE}</PanelMessage>;
  }
  if (!authorized) {
    return ready ? (
      <PanelMessage alert>{AI_COPILOT_STRINGS.NO_ACCESS}</PanelMessage>
    ) : (
      <PanelMessage>{AI_COPILOT_STRINGS.LOADING_SCOPE}</PanelMessage>
    );
  }
  return (
    <ScopedAiCopilotPanel
      key={`${scopeKey}:${connectionKey}`}
      scopeKey={scopeKey}
      workspaceId={workspaceId}
      memberId={memberId}
      conversationId={conversationId}
      permissions={permissions}
      ready={ready}
      liveScope={liveScope}
      copyText={copyText}
      onAccessDenied={onAccessDenied}
      authority={authority}
      isHostCurrent={() => isProofCurrent() && (isHostCurrent?.() ?? true)}
    />
  );
}
