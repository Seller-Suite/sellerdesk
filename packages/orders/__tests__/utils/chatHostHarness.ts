import type { CreateManualOrderInput } from '@repo/contracts';

import type { ChatOrderActor } from '../../src/chatLinkedOrder';
import {
  createChatLinkedOrderSession,
  createUserIntent,
  type ActorSource,
  type ChatLinkedHostView,
  type DurableRecovery,
  type LaunchBinding,
  type ProvenActor,
  type SubmissionStatusReader,
  type UserIntent,
} from '../../src/chatLinkedOrderHost';
import {
  buildActor,
  buildClient,
  buildDetail,
  buildManualInput,
  CONVERSATION_ID,
} from './chatOrderFixtures';

/** Synthetic helpers only: a fake guarded host, a fake Inbox read and a fake recovery store. */
export function buildDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** Let queued promise callbacks run. */
export function flush() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

type SubmissionStatus = ReturnType<SubmissionStatusReader>;

/** A session wired to fakes, with controls to prove, change and refresh the actor. */
export function buildHost(options: { enabled?: boolean; withRecovery?: boolean } = {}) {
  const { client, fetchMock } = buildClient();
  const state: { actor: ChatOrderActor | null; epoch: number } = { actor: null, epoch: 0 };
  const listeners = new Set<() => void>();
  const refreshImpl = {
    current: async (): Promise<ProvenActor | null> =>
      state.actor ? { actor: state.actor, epoch: state.epoch, ownChanges: 0 } : null,
  };
  const actors: ActorSource = {
    current: jest.fn((openId: string) => (state.actor?.openId === openId ? state.actor : null)),
    epoch: jest.fn(() => state.epoch),
    refresh: jest.fn(() => refreshImpl.current()),
    subscribe: jest.fn((listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    }),
  };
  const recovery: DurableRecovery = {
    check: jest.fn(async () => 'clear' as 'clear' | 'pending' | 'unavailable'),
  };
  const readConversation = jest.fn(
    async ({ conversationId }: { conversationId: string }): Promise<unknown> =>
      buildDetail({ id: conversationId })
  );
  let openCount = 0;
  const nextOpenId = jest.fn(() => `TEST-ONLY-open-${++openCount}`);
  const submission = { status: 'ready' as SubmissionStatus };
  const readSubmissionStatus = jest.fn(() => submission.status);
  const rawSession = createChatLinkedOrderSession(
    {
      actors,
      readConversation,
      nextOpenId,
      recovery: options.withRecovery === false ? undefined : recovery,
    },
    options.enabled ?? true
  );
  // Most tests act on the newest launch, so bind its exact opening and generation into the bound methods.
  const NO_BINDING: LaunchBinding = Object.freeze({ openId: 'TEST-ONLY-none', generation: 0 });
  let binding: LaunchBinding = NO_BINDING;
  const session = {
    ...rawSession,
    launch: (intent: UserIntent, conversationId: string) => {
      const result = rawSession.launch(intent, conversationId);
      if (result.ok) binding = result.binding;
      return result;
    },
    reviewDraft: (intent: UserIntent, input: CreateManualOrderInput) =>
      rawSession.reviewDraft(binding, intent, input, readSubmissionStatus),
    attachForSubmit: (intent: UserIntent, input: CreateManualOrderInput) =>
      rawSession.attachForSubmit(binding, intent, input, readSubmissionStatus),
    confirmDispatch: (input: CreateManualOrderInput) =>
      rawSession.confirmDispatch(binding, input, readSubmissionStatus),
    discardReview: () => rawSession.discardReview(binding),
    close: () => rawSession.close(binding),
  };
  // Change the proven actor like the guarded host would; `silent` skips the change notification.
  function change(overrides: Partial<ChatOrderActor> | null, silent = false) {
    state.actor = overrides === null || !state.actor ? null : { ...state.actor, ...overrides };
    state.epoch += 1;
    if (!silent) [...listeners].forEach((listener) => listener());
  }
  // Prove a ready actor for the opening, as the guarded host does once it has verified.
  function prove(openId: string, overrides: Partial<ChatOrderActor> = {}) {
    state.actor = buildActor(client, { openId, ...overrides });
    state.epoch += 1;
    [...listeners].forEach((listener) => listener());
  }
  // A refresh the host's own way: it bumps the counter once, notifies, and declares that one change.
  function useOwnBumpRefresh() {
    refreshImpl.current = async () => {
      state.epoch += 1;
      [...listeners].forEach((listener) => listener());
      return { actor: state.actor!, epoch: state.epoch, ownChanges: 1 };
    };
  }
  return {
    session,
    rawSession,
    binding: () => binding,
    useOwnBumpRefresh,
    client,
    fetchMock,
    state,
    actors,
    recovery,
    readConversation,
    nextOpenId,
    submission,
    readSubmissionStatus,
    refreshImpl,
    change,
    prove,
    listeners,
  };
}

export type Host = ReturnType<typeof buildHost>;

/** Mint the press proof for one action. */
export function press(action: 'launch' | 'review' | 'create'): UserIntent {
  return createUserIntent(action);
}

/** Launch and prove the actor until the session is ready, requiring success. */
export async function launchReady(host: Host, conversationId = CONVERSATION_ID) {
  const launched = host.session.launch(press('launch'), conversationId);
  if (!launched.ok) throw new Error(`expected launch, got ${launched.reason}`);
  host.prove(launched.openId);
  await flush();
  const view = host.session.getView();
  if (view.phase !== 'ready') throw new Error(`expected ready, got ${JSON.stringify(view)}`);
  return { openId: launched.openId, binding: launched.binding, view };
}

/** Review and then attach one exact input, requiring both to succeed. */
export async function reviewAndAttach(
  host: Host,
  input: CreateManualOrderInput = buildManualInput()
) {
  const reviewed = host.session.reviewDraft(press('review'), input);
  if (!reviewed.ok) throw new Error(`expected review, got ${reviewed.reason}`);
  return host.session.attachForSubmit(press('create'), input);
}

/** The view's phase, for compact assertions. */
export function phaseOf(view: ChatLinkedHostView) {
  return view.phase === 'refused' ? `refused:${view.reason}` : view.phase;
}
