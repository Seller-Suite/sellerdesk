import type { CreateManualOrderInput } from '@repo/contracts';

import type { ChatOrderActor, ChatOrderRefusal } from '../chatLinkedOrder';
import type { SubmissionState } from '../createOrderSubmission/types';
import type { CHAT_HOST_REFUSALS, USER_INTENT_ACTIONS } from './constants';
import type { createChatLinkedOrderSession } from './session';

// Reads the coordinator visit status at the moment of the call, or null when no visit is open.
export type SubmissionStatusReader = () => SubmissionState['status'] | null;

export type ChatHostRefusal = (typeof CHAT_HOST_REFUSALS)[keyof typeof CHAT_HOST_REFUSALS];
export type ChatLinkedRefusal = ChatHostRefusal | ChatOrderRefusal;
export type UserIntentAction = (typeof USER_INTENT_ACTIONS)[keyof typeof USER_INTENT_ACTIONS];

declare const userIntentBrand: unique symbol;

// Opaque, single-use proof that a seller pressed one control. It exposes no field.
export type UserIntent = Readonly<{ [userIntentBrand]: true }>;

// A fresh proof from the guarded manual host. `epoch` is the source's change counter after the refresh and
// `ownChanges` is how many of its increments that very refresh caused. An external change during the refresh
// makes `epoch` exceed the launch's epoch plus `ownChanges`, so it can never pass for the refresh itself.
export type ProvenActor = Readonly<{ actor: ChatOrderActor; epoch: number; ownChanges: number }>;

// The exact opening and live generation of one launch. Every host callback carries it; a retained copy
// from an older launch is refused before it spends an intent or touches the newer launch.
export type LaunchBinding = Readonly<{ openId: string; generation: number }>;

// The guarded manual host's view of the current actor for one opening. The host owns every proof.
export type ActorSource = {
  // The proven actor for this opening, or null while the host has not proven one.
  current(openId: string): ChatOrderActor | null;
  // Counter that increases on any change of session, member, workspace, grant, currency, capability or client,
  // including a change that leaves the fingerprint the same. A refresh may add only its declared `ownChanges`.
  epoch(): number;
  // A fresh capability read for this opening through the host's own refresh path.
  refresh(request: { openId: string; signal: AbortSignal }): Promise<ProvenActor | null>;
  // Called after any such change so the session can retire a stale launch at once.
  subscribe(listener: () => void): () => void;
};

// What the durable recovery store is asked about; it never receives payload or contact data.
export type RecoveryScope = Readonly<{
  userId: string;
  workspaceId: string;
  memberId: string;
  customerId: string;
  conversationId: string;
  openId: string;
}>;

// Durable, cross-runtime record of an unknown create outcome. No implementation exists yet.
export type DurableRecovery = {
  check(scope: RecoveryScope, signal: AbortSignal): Promise<'clear' | 'pending' | 'unavailable'>;
};

// The current authorised Inbox read of one conversation, run inside its live visit.
export type ConversationReader = (request: {
  conversationId: string;
  workspaceId: string;
  signal: AbortSignal;
}) => Promise<unknown>;

export type ChatLinkedOrderDeps = {
  actors: ActorSource;
  readConversation: ConversationReader;
  // A fresh, unique opening id for the guarded manual host (never an idempotency key).
  nextOpenId: () => string;
  // Absent means durable recovery does not exist, so every launch is refused.
  recovery?: DurableRecovery | undefined;
};

// What the host may render. It carries only the linked customer's display name, never contact data.
export type ChatLinkedHostView =
  | { phase: 'idle' }
  | { phase: 'awaitingActor'; openId: string; generation: number }
  | { phase: 'reading'; openId: string; generation: number }
  | {
      phase: 'ready';
      openId: string;
      generation: number;
      conversationId: string;
      customer: { customerId: string; displayName: string };
      reviewed: boolean;
      attached: boolean;
    }
  | { phase: 'refused'; reason: ChatLinkedRefusal }
  | { phase: 'closed' };

export type ChatLinkedLaunchResult =
  { ok: true; openId: string; binding: LaunchBinding } | { ok: false; reason: ChatLinkedRefusal };

export type ChatLinkedReviewResult = { ok: true } | { ok: false; reason: ChatLinkedRefusal };

export type ChatLinkedAttachResult =
  { ok: true; input: CreateManualOrderInput } | { ok: false; reason: ChatLinkedRefusal };

// The synchronous last check before the coordinator dispatches the one linked input this opening attached.
export type ChatLinkedDispatchResult = { ok: true } | { ok: false; reason: ChatLinkedRefusal };

// The optional seam a guarded draft screen receives for one launch. Absent means a plain manual order.
// It carries the launch's exact binding, so a copy kept from an older launch is refused by the session.
export type ChatLinkSeam = Readonly<{
  customerId: string;
  // The seller pressed Confirm on this exact composed input; true only when a review was recorded.
  review(
    input: CreateManualOrderInput,
    press: UserIntent,
    readStatus: SubmissionStatusReader
  ): boolean;
  // The composed input changed or became invalid; any recorded review is dropped.
  discard(): void;
  // The seller pressed Create; resolves to the linked input to submit, or null when refused.
  attach(
    input: CreateManualOrderInput,
    press: UserIntent,
    readStatus: SubmissionStatusReader
  ): Promise<CreateManualOrderInput | null>;
  // The synchronous last check on the exact object `attach` returned, called with no await before dispatch.
  confirmDispatch(input: CreateManualOrderInput, readStatus: SubmissionStatusReader): boolean;
}>;

export type ChatLinkedOrderSession = ReturnType<typeof createChatLinkedOrderSession>;
