import {
  canonicalizeCreateOrderInput,
  createManualOrderInputSchema,
  type CreateManualOrderInput,
} from '@repo/contracts';

import {
  attachConversationLink,
  CHAT_ORDER_REFUSALS,
  confirmSellerReview,
  createChatOrderLauncher,
  type ChatOrderActor,
  type ChatOrderLaunch,
  type SellerReview,
} from '../chatLinkedOrder';
import { PLACEHOLDER_IDS, UUID_PATTERN } from '../chatLinkedOrder/constants';
import { actorFingerprint, checkActorReadiness, normalizeId } from '../chatLinkedOrder/utils';
import {
  CHAT_HOST_REFUSALS,
  CHAT_LINKED_ORDER_HOST_ENABLED,
  SUBMITTABLE_STATUSES,
  USER_INTENT_ACTIONS,
} from './constants';
import type {
  ChatLinkedAttachResult,
  ChatLinkedDispatchResult,
  ChatLinkedHostView,
  ChatLinkedLaunchResult,
  ChatLinkedOrderDeps,
  ChatLinkedRefusal,
  ChatLinkedReviewResult,
  LaunchBinding,
  RecoveryScope,
  SubmissionStatusReader,
  UserIntent,
} from './types';
import { spendUserIntent } from './utils';

// One launch's private state. It is dropped when the launch is retired and never serialised.
type Run = {
  openId: string;
  generation: number;
  conversationId: string;
  controller: AbortController;
  unsubscribe: () => void;
  phase: 'awaitingActor' | 'reading' | 'ready';
  actor: ChatOrderActor | null;
  fingerprint: string;
  epoch: number;
  launch: ChatOrderLaunch | null;
  review: SellerReview | null;
  attach: 'none' | 'inFlight' | 'attached';
  // The one linked input this opening attached, and whether it has been cleared for dispatch.
  linked: CreateManualOrderInput | null;
  linkedCanonical: string | null;
  dispatched: boolean;
  // True only while this launch's own capability refresh is outstanding.
  refreshing: boolean;
};

const IDLE_VIEW: ChatLinkedHostView = Object.freeze({ phase: 'idle' });

// Compose an explicit Inbox Launch into the guarded manual host without creating, sending or
// inventing anything. Hard-false: with the gate off every call is refused before any read or ask.
// Each launch is one opening; a newer launch, close or any scope change retires every older callback.
export function createChatLinkedOrderSession(
  deps: ChatLinkedOrderDeps,
  enabled: boolean = CHAT_LINKED_ORDER_HOST_ENABLED
) {
  const launcher = createChatOrderLauncher();
  const usedOpenings = new Set<string>();
  const listeners = new Set<() => void>();
  let current: Run | null = null;
  let lastGeneration = 0;
  let view: ChatLinkedHostView = IDLE_VIEW;

  // Publish a new immutable view to every subscriber.
  function setView(next: ChatLinkedHostView) {
    view = Object.freeze(next);
    listeners.forEach((listener) => listener());
  }

  // True only for the newest launch that has not been retired or aborted.
  function isLive(run: Run): boolean {
    return current === run && !run.controller.signal.aborted;
  }

  // Retire a launch for good: abort its work, drop its review and refuse every late callback.
  function retire(run: Run, next: ChatLinkedHostView) {
    if (current !== run) return;
    current = null;
    run.review = null;
    run.attach = 'none';
    run.controller.abort();
    run.unsubscribe();
    launcher.close();
    setView(next);
  }

  // Retire with a refusal the host can show.
  function refuseRun(run: Run, reason: ChatLinkedRefusal) {
    retire(run, { phase: 'refused', reason });
  }

  // The live launch for exactly this opening id and generation, or null for any retained older callback.
  function bound(binding: LaunchBinding | null | undefined): Run | null {
    const run = current;
    if (!run || !binding || run.openId !== binding.openId || run.generation !== binding.generation)
      return null;
    return isLive(run) ? run : null;
  }

  // Return the proven actor only if nothing changed since this launch captured it; otherwise retire.
  function checkpoint(run: Run): ChatOrderActor | null {
    if (!isLive(run) || !run.actor) return null;
    const actor = deps.actors.current(run.openId);
    const same =
      actor !== null &&
      actor.openId === run.openId &&
      actor.client === run.actor.client &&
      deps.actors.epoch() === run.epoch &&
      actorFingerprint(actor) === run.fingerprint &&
      (run.launch === null || run.launch.isCurrent(actor));
    if (!same) {
      refuseRun(run, CHAT_HOST_REFUSALS.CAPABILITY_STALE);
      return null;
    }
    return actor;
  }

  // Ask the durable recovery store about this linked customer; anything but an explicit clear refuses.
  async function checkRecovery(run: Run, scope: RecoveryScope): Promise<ChatLinkedRefusal | null> {
    if (!deps.recovery) return CHAT_HOST_REFUSALS.RECOVERY_UNAVAILABLE;
    let verdict: 'clear' | 'pending' | 'unavailable';
    try {
      verdict = await deps.recovery.check(scope, run.controller.signal);
    } catch {
      verdict = 'unavailable';
    }
    if (verdict === 'clear') return null;
    return verdict === 'pending'
      ? CHAT_HOST_REFUSALS.RECOVERY_PENDING
      : CHAT_HOST_REFUSALS.RECOVERY_UNAVAILABLE;
  }

  // Build the recovery scope from the frozen launch and the proven member.
  function recoveryScope(run: Run, launch: ChatOrderLaunch, actor: ChatOrderActor): RecoveryScope {
    return {
      userId: actor.userId,
      workspaceId: launch.workspaceId,
      memberId: normalizeId(actor.memberId),
      customerId: launch.prefill.customerId,
      conversationId: launch.conversationId,
      openId: run.openId,
    };
  }

  // Read the conversation once the host has proven an actor, then open the launch and check recovery.
  async function startRead(run: Run) {
    const actor = deps.actors.current(run.openId);
    if (!actor) return;
    const notReady = checkActorReadiness(actor);
    if (notReady || actor.openId !== run.openId)
      return refuseRun(run, notReady ?? CHAT_HOST_REFUSALS.ACTOR_UNAVAILABLE);
    run.actor = actor;
    run.fingerprint = actorFingerprint(actor);
    run.epoch = deps.actors.epoch();
    run.phase = 'reading';
    setView({ phase: 'reading', openId: run.openId, generation: run.generation });
    let detail: unknown;
    try {
      detail = await deps.readConversation({
        conversationId: run.conversationId,
        workspaceId: actor.workspaceId,
        signal: run.controller.signal,
      });
    } catch {
      if (isLive(run)) refuseRun(run, CHAT_HOST_REFUSALS.READ_FAILED);
      return;
    }
    const now = checkpoint(run);
    if (!now) return;
    const opened = launcher.open(now, {
      userId: actor.userId,
      sessionId: actor.sessionId,
      openId: actor.openId,
      workspaceId: actor.workspaceId,
      client: actor.client,
      signal: run.controller.signal,
      requestedConversationId: run.conversationId,
      detail,
    });
    if (!opened.ok) return refuseRun(run, opened.reason);
    run.launch = opened.launch;
    const recoveryRefusal = await checkRecovery(run, recoveryScope(run, opened.launch, now));
    if (!checkpoint(run)) return;
    if (recoveryRefusal) return refuseRun(run, recoveryRefusal);
    run.phase = 'ready';
    setView({
      phase: 'ready',
      openId: run.openId,
      generation: run.generation,
      conversationId: opened.launch.conversationId,
      customer: {
        customerId: opened.launch.prefill.customerId,
        displayName: opened.launch.prefill.customerDisplayName,
      },
      reviewed: false,
      attached: false,
    });
  }

  // React to any host change: wait for the first proof, or retire a launch whose actor moved. The change
  // counter is compared even when the fingerprint is the same. Only this launch's own outstanding refresh
  // may move it, and that is settled against its declared own changes when the refresh resolves.
  function onActorSignal(run: Run) {
    if (!isLive(run)) return;
    if (run.phase === 'awaitingActor') return void startRead(run);
    const actor = deps.actors.current(run.openId);
    if (
      !actor ||
      actor.client !== run.actor?.client ||
      actorFingerprint(actor) !== run.fingerprint ||
      (!run.refreshing && deps.actors.epoch() !== run.epoch)
    )
      refuseRun(run, CHAT_HOST_REFUSALS.CAPABILITY_STALE);
  }

  // Begin one launch from an explicit Launch press for one conversation. It returns the fresh opening
  // id the guarded manual host must mount with; it reads, creates and sends nothing by itself.
  function launch(intent: UserIntent, conversationId: string): ChatLinkedLaunchResult {
    if (!enabled) return { ok: false, reason: CHAT_HOST_REFUSALS.DISABLED };
    const spent = spendUserIntent(intent, USER_INTENT_ACTIONS.LAUNCH);
    if (spent !== 'ok')
      return {
        ok: false,
        reason:
          spent === 'used' ? CHAT_HOST_REFUSALS.INTENT_USED : CHAT_HOST_REFUSALS.INTENT_INVALID,
      };
    if (!deps.recovery) return { ok: false, reason: CHAT_HOST_REFUSALS.RECOVERY_UNAVAILABLE };
    if (
      typeof conversationId !== 'string' ||
      !UUID_PATTERN.test(conversationId) ||
      PLACEHOLDER_IDS.includes(normalizeId(conversationId))
    )
      return { ok: false, reason: CHAT_HOST_REFUSALS.CONVERSATION_INVALID };
    let openId: string;
    try {
      openId = deps.nextOpenId();
    } catch {
      return { ok: false, reason: CHAT_HOST_REFUSALS.OPENING_NOT_UNIQUE };
    }
    if (typeof openId !== 'string' || !openId.trim() || usedOpenings.has(openId))
      return { ok: false, reason: CHAT_HOST_REFUSALS.OPENING_NOT_UNIQUE };
    if (current) retire(current, { phase: 'closed' });
    usedOpenings.add(openId);
    const run: Run = {
      openId,
      generation: ++lastGeneration,
      conversationId: normalizeId(conversationId),
      controller: new AbortController(),
      unsubscribe: () => undefined,
      phase: 'awaitingActor',
      actor: null,
      fingerprint: '',
      epoch: -1,
      launch: null,
      review: null,
      attach: 'none',
      linked: null,
      linkedCanonical: null,
      dispatched: false,
      refreshing: false,
    };
    current = run;
    setView({ phase: 'awaitingActor', openId, generation: run.generation });
    run.unsubscribe = deps.actors.subscribe(() => onActorSignal(run));
    onActorSignal(run);
    return { ok: true, openId, binding: Object.freeze({ openId, generation: run.generation }) };
  }

  // The coordinator visit for this opening must exist and still be able to take a first submit.
  function submissionReady(readStatus: SubmissionStatusReader): boolean {
    const status = readStatus();
    return status !== null && SUBMITTABLE_STATUSES.includes(status);
  }

  // Record the seller's explicit review of one exact composed input. Any earlier review is dropped.
  function reviewDraft(
    binding: LaunchBinding,
    intent: UserIntent,
    input: CreateManualOrderInput,
    readStatus: SubmissionStatusReader
  ): ChatLinkedReviewResult {
    const run = bound(binding);
    if (!run) return { ok: false, reason: CHAT_HOST_REFUSALS.RETIRED };
    if (run.phase !== 'ready' || !run.launch)
      return { ok: false, reason: CHAT_HOST_REFUSALS.NOT_READY };
    const spent = spendUserIntent(intent, USER_INTENT_ACTIONS.REVIEW);
    if (spent !== 'ok')
      return {
        ok: false,
        reason:
          spent === 'used' ? CHAT_HOST_REFUSALS.INTENT_USED : CHAT_HOST_REFUSALS.INTENT_INVALID,
      };
    if (run.attach !== 'none') return { ok: false, reason: CHAT_HOST_REFUSALS.ALREADY_ATTACHED };
    const actor = checkpoint(run);
    if (!actor) return { ok: false, reason: CHAT_HOST_REFUSALS.CAPABILITY_STALE };
    run.review = null;
    publishReady(run);
    if (!submissionReady(readStatus))
      return { ok: false, reason: CHAT_HOST_REFUSALS.SUBMISSION_NOT_READY };
    const minted = confirmSellerReview(run.launch, actor, input);
    if (!minted.ok) return minted;
    run.review = minted.review;
    publishReady(run);
    return { ok: true };
  }

  // Re-publish the ready view with the current review and attach flags.
  function publishReady(run: Run) {
    if (!run.launch || !isLive(run)) return;
    setView({
      phase: 'ready',
      openId: run.openId,
      generation: run.generation,
      conversationId: run.launch.conversationId,
      customer: {
        customerId: run.launch.prefill.customerId,
        displayName: run.launch.prefill.customerDisplayName,
      },
      reviewed: run.review !== null,
      attached: run.attach === 'attached',
    });
  }

  // Hand the reviewed input, with only the verified conversation added, to the existing submit path.
  // It re-checks durable recovery and a fresh capability, works once per opening and sends nothing.
  async function attachForSubmit(
    binding: LaunchBinding,
    intent: UserIntent,
    input: CreateManualOrderInput,
    readStatus: SubmissionStatusReader
  ): Promise<ChatLinkedAttachResult> {
    const run = bound(binding);
    if (!run) return { ok: false, reason: CHAT_HOST_REFUSALS.RETIRED };
    if (run.phase !== 'ready' || !run.launch)
      return { ok: false, reason: CHAT_HOST_REFUSALS.NOT_READY };
    const spent = spendUserIntent(intent, USER_INTENT_ACTIONS.CREATE);
    if (spent !== 'ok')
      return {
        ok: false,
        reason:
          spent === 'used' ? CHAT_HOST_REFUSALS.INTENT_USED : CHAT_HOST_REFUSALS.INTENT_INVALID,
      };
    if (run.attach === 'attached')
      return { ok: false, reason: CHAT_HOST_REFUSALS.ALREADY_ATTACHED };
    if (run.attach === 'inFlight')
      return { ok: false, reason: CHAT_HOST_REFUSALS.ATTACH_IN_FLIGHT };
    if (!run.review) return { ok: false, reason: CHAT_ORDER_REFUSALS.REVIEW_REQUIRED };
    const { launch: linked, review } = { launch: run.launch, review: run.review };
    run.attach = 'inFlight';
    try {
      const before = checkpoint(run);
      if (!before) return { ok: false, reason: CHAT_HOST_REFUSALS.CAPABILITY_STALE };
      const recoveryRefusal = await checkRecovery(run, recoveryScope(run, linked, before));
      if (!isLive(run)) return { ok: false, reason: CHAT_HOST_REFUSALS.RETIRED };
      // The held recovery answer may have landed after an external change that kept the same fingerprint.
      // Check the launch's original epoch now, before any refresh can move or overwrite it.
      if (!checkpoint(run)) return { ok: false, reason: CHAT_HOST_REFUSALS.CAPABILITY_STALE };
      if (recoveryRefusal) return { ok: false, reason: recoveryRefusal };
      let fresh: Awaited<ReturnType<ChatLinkedOrderDeps['actors']['refresh']>>;
      run.refreshing = true;
      try {
        fresh = await deps.actors.refresh({ openId: run.openId, signal: run.controller.signal });
      } catch {
        fresh = null;
      }
      // Settle in the same turn the refresh resolved: the epoch must be the launch's own plus exactly the
      // changes this refresh declared, and still be the source's live epoch. Only then is it adopted.
      const settled =
        isLive(run) &&
        fresh !== null &&
        fresh.actor.openId === run.openId &&
        fresh.actor.client === run.actor?.client &&
        linked.isCurrent(fresh.actor) &&
        Number.isInteger(fresh.ownChanges) &&
        fresh.ownChanges >= 0 &&
        fresh.epoch === run.epoch + fresh.ownChanges &&
        deps.actors.epoch() === fresh.epoch;
      if (settled && fresh) {
        run.actor = fresh.actor;
        run.epoch = fresh.epoch;
      }
      run.refreshing = false;
      if (!isLive(run)) return { ok: false, reason: CHAT_HOST_REFUSALS.RETIRED };
      if (!settled) {
        refuseRun(run, CHAT_HOST_REFUSALS.CAPABILITY_STALE);
        return { ok: false, reason: CHAT_HOST_REFUSALS.CAPABILITY_STALE };
      }
      const actor = checkpoint(run);
      if (!actor) return { ok: false, reason: CHAT_HOST_REFUSALS.CAPABILITY_STALE };
      if (run.review !== review) return { ok: false, reason: CHAT_ORDER_REFUSALS.REVIEW_REQUIRED };
      if (!submissionReady(readStatus))
        return { ok: false, reason: CHAT_HOST_REFUSALS.SUBMISSION_NOT_READY };
      const attached = attachConversationLink(linked, actor, input, review);
      run.review = null;
      if (!attached.ok) {
        publishReady(run);
        return attached;
      }
      run.attach = 'attached';
      run.linked = attached.input;
      run.linkedCanonical = canonicalizeCreateOrderInput(attached.input);
      publishReady(run);
      return attached;
    } finally {
      run.refreshing = false;
      if (current === run && run.attach === 'inFlight') run.attach = 'none';
    }
  }

  // The last, synchronous check before the coordinator dispatches the attached input. It binds the exact opening,
  // the live generation, the adopted post-refresh actor and epoch (never an earlier proof) and the one attached
  // input object, once. Any failure retires this launch. The caller must dispatch in the same turn, with no await.
  function confirmDispatch(
    binding: LaunchBinding,
    input: CreateManualOrderInput,
    readStatus: SubmissionStatusReader
  ): ChatLinkedDispatchResult {
    const run = bound(binding);
    if (!run) return { ok: false, reason: CHAT_HOST_REFUSALS.RETIRED };
    if (run.dispatched) {
      refuseRun(run, CHAT_HOST_REFUSALS.ALREADY_DISPATCHED);
      return { ok: false, reason: CHAT_HOST_REFUSALS.ALREADY_DISPATCHED };
    }
    if (run.phase !== 'ready' || run.attach !== 'attached' || !run.linked || run.linked !== input) {
      refuseRun(run, CHAT_HOST_REFUSALS.DISPATCH_MISMATCH);
      return { ok: false, reason: CHAT_HOST_REFUSALS.DISPATCH_MISMATCH };
    }
    const parsed = createManualOrderInputSchema.safeParse(input);
    if (!parsed.success || canonicalizeCreateOrderInput(parsed.data) !== run.linkedCanonical) {
      refuseRun(run, CHAT_HOST_REFUSALS.DISPATCH_MISMATCH);
      return { ok: false, reason: CHAT_HOST_REFUSALS.DISPATCH_MISMATCH };
    }
    if (!checkpoint(run)) return { ok: false, reason: CHAT_HOST_REFUSALS.CAPABILITY_STALE };
    if (!submissionReady(readStatus)) {
      refuseRun(run, CHAT_HOST_REFUSALS.SUBMISSION_NOT_READY);
      return { ok: false, reason: CHAT_HOST_REFUSALS.SUBMISSION_NOT_READY };
    }
    run.dispatched = true;
    return { ok: true };
  }

  // Drop any recorded review at once, for example when the composed input changed. It only removes authority.
  function discardReview(binding: LaunchBinding) {
    const run = bound(binding);
    if (!run || run.phase !== 'ready' || run.attach === 'attached') return;
    run.review = null;
    publishReady(run);
  }

  // Leave the conversation, lose access or cancel: retire exactly this launch and every late callback.
  // A retained binding from an older launch closes nothing, so it can never end a newer launch.
  function close(binding: LaunchBinding): boolean {
    const run = bound(binding);
    if (!run) return false;
    retire(run, { phase: 'closed' });
    return true;
  }

  return {
    launch,
    reviewDraft,
    attachForSubmit,
    confirmDispatch,
    discardReview,
    close,
    getView: () => view,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
