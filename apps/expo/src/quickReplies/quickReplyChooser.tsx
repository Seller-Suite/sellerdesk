import { ApiError, listQuickReplies } from '@repo/api-client';
import type { QuickReplyItem, QuickReplyReadResponse } from '@repo/contracts';
import { Box, Button, Pressable, SearchInput, SkeletonRow, Text } from '@repo/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import { QUICK_REPLY_READ_COPY as copy } from './strings';
import type { QuickReplyOpening, QuickReplyOpeningProof } from './types';

const DEFAULT_ENABLED = false;
const noSnapshot = () => null;
const ids = new WeakMap<QuickReplyOpening, number>();
let lastId = 0;
type Lifetime = Readonly<{ id: number; controller: AbortController }>;
let lastLifetimeId = 0;

/** A committed effect owns exactly one request lifetime. Never reuse an aborted controller or
 * a query namespace, even when React immediately replays the same opening's layout effects. */
function createLifetimeOwner() {
  let active: Lifetime | null = null;
  const listeners = new Set<() => void>();
  function publish(next: Lifetime | null) {
    active = next;
    for (const listener of [...listeners]) listener();
  }
  return {
    getSnapshot: () => active,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    activate() {
      active?.controller.abort();
      const next = Object.freeze({ id: ++lastLifetimeId, controller: new AbortController() });
      publish(next);
      return next;
    },
    retire(lifetime: Lifetime) {
      lifetime.controller.abort();
      if (active === lifetime) publish(null);
    },
    isCurrent(lifetime: Lifetime) {
      return active === lifetime && !lifetime.controller.signal.aborted;
    },
  };
}

/** Refusal belongs to the immutable root opening, including an in-flight request from a
 * retired effect. Notify a current replay of that same opening; never a different opening. */
function createRefusalLatch() {
  let refused = false;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => refused,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refuse() {
      if (refused) return;
      refused = true;
      for (const listener of [...listeners]) listener();
    },
  };
}
const refusals = new WeakMap<QuickReplyOpening, ReturnType<typeof createRefusalLatch>>();
function refusalFor(opening: QuickReplyOpening) {
  let refusal = refusals.get(opening);
  if (!refusal) {
    refusal = createRefusalLatch();
    refusals.set(opening, refusal);
  }
  return refusal;
}
function openingId(opening: QuickReplyOpening) {
  const prior = ids.get(opening);
  if (prior !== undefined) return prior;
  const next = ++lastId;
  ids.set(opening, next);
  return next;
}

/** Default-off, read-only feature host: the canonical root publishes exact opening proofs.
 * There are no write methods, automation rules, provider requests, or template decisions here. */
export function StagedQuickReplyChooser({
  openingProof,
  enabled = DEFAULT_ENABLED,
}: {
  openingProof: QuickReplyOpeningProof;
  enabled?: boolean;
}) {
  return enabled ? <CurrentQuickReplies proof={openingProof} /> : null;
}

function CurrentQuickReplies({ proof }: { proof: QuickReplyOpeningProof }) {
  const opening = useSyncExternalStore(proof.subscribe, proof.getSnapshot, noSnapshot);
  if (
    !opening ||
    !opening.isCurrent() ||
    !opening.attempt.isCurrent() ||
    !opening.attempt.permissions.includes('inbox.read')
  )
    return <Text accessibilityRole="alert">{copy.unavailable}</Text>;
  return <ReadQuickReplies key={openingId(opening)} proof={proof} opening={opening} />;
}

/** One screen/chooser, keyed to the original root and current selected conversation when applicable. */
function ReadQuickReplies({
  opening,
  proof,
}: {
  opening: QuickReplyOpening;
  proof: QuickReplyOpeningProof;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState('');
  const [page, setPage] = useState<{
    search: string;
    cursors: (string | undefined)[];
    generation: number;
  }>({
    search: '',
    cursors: [undefined],
    generation: 0,
  });
  const [preview, setPreview] = useState<{
    item: QuickReplyItem;
    response: QuickReplyReadResponse;
    revision: number;
  } | null>(null);
  const [notice, setNotice] = useState(false);
  const revision = useRef(0);
  const [renderRevision, setRenderRevision] = useState(0);
  const advanceRevision = () => {
    const next = ++revision.current;
    setRenderRevision(next);
    return next;
  };
  const readGeneration = useRef(0);
  const [draftTarget] = useState(() => opening.draft);
  const [draftRegistration] = useState(() => opening.draft?.registration);
  const [draftConversation] = useState(() => opening.draft?.conversationId);
  const [lifetimeOwner] = useState(createLifetimeOwner);
  const lifetime = useSyncExternalStore(
    lifetimeOwner.subscribe,
    lifetimeOwner.getSnapshot,
    noSnapshot
  );
  const [refusal] = useState(() => refusalFor(opening));
  const refused = useSyncExternalStore(refusal.subscribe, refusal.getSnapshot, refusal.getSnapshot);
  const cursor = page.cursors[page.cursors.length - 1];
  const key = [
    'quick-replies-read',
    openingId(opening),
    lifetime?.id ?? 'uncommitted',
    page.generation,
    page.search,
    cursor ?? 'first',
  ] as const;
  const isLifetimeLive = (captured: Lifetime) =>
    lifetimeOwner.isCurrent(captured) &&
    !refusal.getSnapshot() &&
    proof.getSnapshot() === opening &&
    opening.isCurrent() &&
    opening.attempt.isCurrent();
  const isLive = () => lifetime !== null && isLifetimeLive(lifetime);

  useLayoutEffect(() => {
    const captured = lifetimeOwner.activate();
    const retire = () => {
      lifetimeOwner.retire(captured);
      // The namespace is unique to this effect; cleanup never deletes a successor's data.
      queryClient.removeQueries({
        queryKey: ['quick-replies-read', openingId(opening), captured.id],
      });
    };
    const check = () => {
      if (!isLifetimeLive(captured)) retire();
    };
    const unsubscribeProof = proof.subscribe(check);
    const unsubscribeRefusal = refusal.subscribe(check);
    check();
    return () => {
      retire();
      unsubscribeProof();
      unsubscribeRefusal();
    };
    // Each committed effect registers a new lifetime under the same immutable opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening, proof, lifetimeOwner, refusal, queryClient]);

  const result = useQuery({
    queryKey: key,
    enabled: lifetime !== null && !refused,
    queryFn: async ({ signal }) => {
      if (!lifetime || !isLive() || page.generation !== readGeneration.current)
        throw new Error(copy.unavailable);
      const controller = new AbortController();
      const abort = () => controller.abort();
      lifetime.controller.signal.addEventListener('abort', abort, { once: true });
      signal.addEventListener('abort', abort, { once: true });
      if (lifetime.controller.signal.aborted || signal.aborted) abort();
      const scope = opening.attempt;
      const pageRevision = page.generation;
      try {
        const response = await listQuickReplies(
          {
            ...scope,
            isCurrent: () => isLive() && readGeneration.current === pageRevision,
          },
          { search: page.search || undefined, cursor, limit: 50 },
          controller.signal
        );
        if (!isLive() || readGeneration.current !== pageRevision) throw new Error(copy.unavailable);
        return response;
      } catch (error) {
        // A real late refusal remains bound to this original opening, not a newer actor.
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
          refusal.refuse();
        }
        throw error;
      } finally {
        lifetime.controller.signal.removeEventListener('abort', abort);
        signal.removeEventListener('abort', abort);
      }
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
    retryOnMount: false,
    networkMode: 'always',
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    structuralSharing: false,
  });
  const visible =
    lifetime !== null &&
    !refused &&
    proof.getSnapshot() === opening &&
    opening.isCurrent() &&
    opening.attempt.isCurrent() &&
    result.isSuccess &&
    result.fetchStatus === 'idle'
      ? result.data
      : undefined;

  /** Every callback acts on its captured successful idle response, never a newer choice. */
  function matches(response: QuickReplyReadResponse, capturedRevision: number) {
    const state = queryClient.getQueryState<QuickReplyReadResponse>(key);
    return (
      isLive() &&
      revision.current === capturedRevision &&
      page.generation === readGeneration.current &&
      state?.status === 'success' &&
      state.fetchStatus === 'idle' &&
      state.data === response
    );
  }
  function changePage(next: Omit<typeof page, 'generation'>) {
    if (!isLive() || revision.current !== renderRevision) return;
    advanceRevision();
    void queryClient.cancelQueries({ queryKey: key });
    setPreview(null);
    setNotice(false);
    setPage({ ...next, generation: ++readGeneration.current });
  }
  function choose(item: QuickReplyItem, response: QuickReplyReadResponse) {
    if (!matches(response, renderRevision) || !response.items.includes(item)) return;
    setNotice(false);
    setPreview({ item, response, revision: advanceRevision() });
  }
  function insert(selection: NonNullable<typeof preview>) {
    const target = draftTarget;
    if (
      !target ||
      !opening.attempt.permissions.includes('inbox.reply') ||
      !target.isCurrent() ||
      target !== opening.draft ||
      target.getLiveRegistration() !== draftRegistration ||
      target.getConversationId() !== draftConversation ||
      !matches(selection.response, selection.revision) ||
      !selection.response.items.includes(selection.item) ||
      !target.conversationId
    ) {
      if (isLive()) setNotice(true);
      return;
    }
    // Revoke this confirmation synchronously; a retained callback cannot insert twice.
    advanceRevision();
    setPreview(null);
    target.insertText(selection.item.body);
  }

  if (refused || !opening.isCurrent() || !opening.attempt.isCurrent())
    return <Text accessibilityRole="alert">{copy.unavailable}</Text>;
  const currentPreview =
    preview && visible === preview.response && preview.revision === renderRevision ? preview : null;
  return (
    <Box className="gap-4 p-3" testID="quick-reply-read-only">
      <Text variant="title">{copy.title}</Text>
      <Text className="text-muted-foreground">{copy.subtitle}</Text>
      <Text variant="caption">{copy.noSend}</Text>
      <SearchInput
        accessibilityLabel={copy.search}
        clearAccessibilityLabel={copy.clear}
        placeholder={copy.search}
        value={draft}
        onChangeText={setDraft}
      />
      <Button
        label={copy.apply}
        onPress={() => changePage({ search: draft.trim(), cursors: [undefined] })}
      />
      {notice ? <Text accessibilityRole="alert">{copy.changed}</Text> : null}
      {result.isError ? (
        <Box className="gap-2">
          <Text accessibilityRole="alert">{copy.error}</Text>
          <Button
            label={copy.retry}
            onPress={() => {
              if (isLive() && revision.current === renderRevision)
                changePage({ search: page.search, cursors: page.cursors });
            }}
          />
        </Box>
      ) : !visible ? (
        <SkeletonRow accessibilityLabel={copy.loading} />
      ) : (
        <>
          {visible.items.length === 0 ? (
            <Text>{copy.empty}</Text>
          ) : (
            visible.items.map((item) => (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityLabel={`${copy.preview} /${item.shortcut}`}
                className="min-h-11 rounded-lg border border-border bg-card p-3 gap-1"
                onPress={() => choose(item, visible)}
              >
                <Text variant="label">/{item.shortcut}</Text>
                <Text numberOfLines={2} className="text-muted-foreground">
                  {item.body}
                </Text>
              </Pressable>
            ))
          )}
          {page.cursors.length > 1 ? (
            <Button
              label={copy.previous}
              variant="secondary"
              onPress={() => {
                if (matches(visible, renderRevision))
                  changePage({ search: page.search, cursors: page.cursors.slice(0, -1) });
              }}
            />
          ) : null}
          {visible.nextCursor ? (
            <Button
              label={copy.next}
              variant="secondary"
              onPress={() => {
                if (matches(visible, renderRevision))
                  changePage({
                    search: page.search,
                    cursors: [...page.cursors, visible.nextCursor!],
                  });
              }}
            />
          ) : null}
        </>
      )}
      {currentPreview ? (
        <Box
          className="rounded-lg border border-border bg-card p-3 gap-3"
          testID="quick-reply-preview"
        >
          <Text variant="label">/{currentPreview.item.shortcut}</Text>
          <Text>{currentPreview.item.body}</Text>
          {opening.draft && opening.attempt.permissions.includes('inbox.reply') ? (
            <Button label={copy.insert} onPress={() => insert(currentPreview)} />
          ) : null}
          <Button
            label={copy.cancel}
            variant="secondary"
            onPress={() => {
              if (isLive() && revision.current === renderRevision) {
                advanceRevision();
                setPreview(null);
              }
            }}
          />
        </Box>
      ) : null}
    </Box>
  );
}
