import {
  canonicalizeCreateOrderInput,
  createManualOrderInputSchema,
  inboxConversationDetailSchema,
  resolveOrderCurrency,
} from '@repo/contracts';
import type { CreateManualOrderInput } from '@repo/contracts';

import { CHAT_ORDER_REFUSALS, UUID_PATTERN } from './constants';
import type {
  ChatOrderActor,
  ChatOrderAttachResult,
  ChatOrderDetailLoad,
  ChatOrderLaunch,
  ChatOrderOpenResult,
  ChatOrderRefusal,
  ChatOrderReviewResult,
  SellerReview,
} from './types';
import { actorFingerprint, checkActorReadiness, isPlaceholderId, normalizeId } from './utils';

// Build a refusal that names only a reason code, never customer or conversation data.
function refuse(reason: ChatOrderRefusal): { ok: false; reason: ChatOrderRefusal } {
  return { ok: false, reason };
}

// Check that the loader stamped this detail with the exact current actor context and a live signal.
function checkLoadScope(actor: ChatOrderActor, load: ChatOrderDetailLoad): ChatOrderRefusal | null {
  if (load.signal.aborted) return CHAT_ORDER_REFUSALS.LOAD_ABORTED;
  const sameScope =
    load.userId === actor.userId &&
    load.sessionId === actor.sessionId &&
    load.openId === actor.openId &&
    normalizeId(load.workspaceId) === normalizeId(actor.workspaceId) &&
    load.client === actor.client;
  return sameScope ? null : CHAT_ORDER_REFUSALS.LOAD_SCOPE_MISMATCH;
}

// Keep one active chat-linked launch per owner; opening another or closing retires the earlier one.
export function createChatOrderLauncher() {
  let activeToken: object | null = null;

  // Turn an authorised conversation detail into a frozen launch carrying its real linked customer.
  function open(actor: ChatOrderActor | null, load: ChatOrderDetailLoad): ChatOrderOpenResult {
    const notReady = checkActorReadiness(actor);
    if (notReady || !actor) return refuse(notReady ?? CHAT_ORDER_REFUSALS.ACTOR_NOT_READY);
    const scopeRefusal = checkLoadScope(actor, load);
    if (scopeRefusal) return refuse(scopeRefusal);
    const detail = inboxConversationDetailSchema.safeParse(load.detail);
    if (!detail.success) return refuse(CHAT_ORDER_REFUSALS.DETAIL_INVALID);
    const requested = load.requestedConversationId;
    if (
      !UUID_PATTERN.test(requested) ||
      isPlaceholderId(requested) ||
      normalizeId(requested) !== normalizeId(detail.data.id)
    )
      return refuse(CHAT_ORDER_REFUSALS.CONVERSATION_MISMATCH);
    // A null customer means no link or an erased customer. Never derive one from contact details.
    const { customer, contact } = detail.data;
    if (!customer) return refuse(CHAT_ORDER_REFUSALS.CUSTOMER_NOT_LINKED);
    if (isPlaceholderId(customer.id)) return refuse(CHAT_ORDER_REFUSALS.CUSTOMER_INVALID);

    const token = {};
    activeToken = token;
    const fingerprint = actorFingerprint(actor);
    const { client, signal } = load;
    const launch: ChatOrderLaunch = Object.freeze({
      workspaceId: normalizeId(actor.workspaceId),
      conversationId: normalizeId(detail.data.id),
      contactId: normalizeId(contact.id),
      channelType: detail.data.channelType,
      prefill: Object.freeze({
        customerId: normalizeId(customer.id),
        customerDisplayName: customer.displayName,
      }),
      requiresSellerReview: true as const,
      autoCreate: false as const,
      autoSend: false as const,
      // Report whether this is still the latest launch for the same ready actor, client and live signal.
      isCurrent(current: ChatOrderActor | null) {
        return (
          activeToken === token &&
          !signal.aborted &&
          current !== null &&
          checkActorReadiness(current) === null &&
          current.client === client &&
          actorFingerprint(current) === fingerprint
        );
      },
    });
    return { ok: true, launch };
  }

  // Retire the active launch, for example when the seller leaves the conversation.
  function close() {
    activeToken = null;
  }

  return { open, close };
}

// Per-review record, held only in memory and unreachable from the opaque review object.
// It is released with the review and is never serialized or logged.
type ReviewRecord = { launch: ChatOrderLaunch; openId: string; userId: string; canonical: string };
const reviewRecords = new WeakMap<SellerReview, ReviewRecord>();

// Validate a manual input against the current launch and actor, and return its exact linked payload.
// Currency follows the server contract: a stated currency must equal the workspace currency exactly.
function prepareLinkedInput(
  launch: ChatOrderLaunch,
  actor: ChatOrderActor,
  input: CreateManualOrderInput
):
  | { ok: true; input: CreateManualOrderInput; canonical: string }
  | { ok: false; reason: ChatOrderRefusal } {
  if (normalizeId(input.customerId) !== launch.prefill.customerId)
    return refuse(CHAT_ORDER_REFUSALS.CUSTOMER_MISMATCH);
  if (input.conversationId && normalizeId(input.conversationId) !== launch.conversationId)
    return refuse(CHAT_ORDER_REFUSALS.CONVERSATION_MISMATCH);
  try {
    resolveOrderCurrency(actor.currency ?? '', input.currency);
  } catch {
    return refuse(CHAT_ORDER_REFUSALS.CURRENCY_MISMATCH);
  }
  const parsed = createManualOrderInputSchema.safeParse({
    ...input,
    customerId: launch.prefill.customerId,
    conversationId: launch.conversationId,
  });
  if (!parsed.success) return refuse(CHAT_ORDER_REFUSALS.INPUT_INVALID);
  return { ok: true, input: parsed.data, canonical: canonicalizeCreateOrderInput(parsed.data) };
}

// Mint an opaque review for this launch, opening, seller and exact validated payload.
// Any later change to the payload, launch, opening or seller needs a new review.
export function confirmSellerReview(
  launch: ChatOrderLaunch,
  actor: ChatOrderActor | null,
  input: CreateManualOrderInput
): ChatOrderReviewResult {
  if (!actor || !launch.isCurrent(actor)) return refuse(CHAT_ORDER_REFUSALS.STALE_LAUNCH);
  const prepared = prepareLinkedInput(launch, actor, input);
  if (!prepared.ok) return prepared;
  const review = Object.freeze({}) as SellerReview;
  reviewRecords.set(review, {
    launch,
    openId: actor.openId,
    userId: actor.userId,
    canonical: prepared.canonical,
  });
  return { ok: true, review };
}

// Stage the conversation link onto the exact reviewed input. A review minted for another launch,
// opening, seller or payload is refused. It never sends the input; the existing submission path
// remains the only writer.
export function attachConversationLink(
  launch: ChatOrderLaunch,
  actor: ChatOrderActor | null,
  input: CreateManualOrderInput,
  review: SellerReview | null
): ChatOrderAttachResult {
  if (!actor || !launch.isCurrent(actor)) return refuse(CHAT_ORDER_REFUSALS.STALE_LAUNCH);
  const record = review ? reviewRecords.get(review) : undefined;
  if (!record) return refuse(CHAT_ORDER_REFUSALS.REVIEW_REQUIRED);
  if (record.launch !== launch || record.openId !== actor.openId || record.userId !== actor.userId)
    return refuse(CHAT_ORDER_REFUSALS.REVIEW_MISMATCH);
  const prepared = prepareLinkedInput(launch, actor, input);
  if (!prepared.ok) return prepared;
  if (prepared.canonical !== record.canonical) return refuse(CHAT_ORDER_REFUSALS.REVIEW_MISMATCH);
  return { ok: true, input: prepared.input };
}
