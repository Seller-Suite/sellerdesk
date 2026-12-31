# Chat-linked order: typed launch boundary (P0-04, staged)

Status: staged adapter and synthetic tests only. Nothing is mounted, wired or enabled. Baseline:
main `7450519` (includes #90 guarded manual order host and the typed Inbox detail contract).

## What exists (actual, merged)

- `createManualOrderInputSchema` accepts an optional `conversationId` beside the required
  `customerId` (`@repo/contracts`, `orders/orders.ts`).
- The API create service (`apps/api/src/modules/orders/createOrder.ts`, spec §10) needs `orders.create`
  plus `inbox.read` for a linked conversation, locks the contact before the conversation, and returns
  422 on field `conversationId` unless the conversation is in the workspace and its contact is linked
  to the same, non-erased customer. Order items and address are immutable snapshots. The write gate
  `ORDERS_CREATE_ENABLED` stays off by default.
- The typed Inbox detail (`inboxConversationDetailSchema`) carries `customer: { id, displayName } | null`.
  The API fills it from a same-workspace contact→customer join that excludes erased customers
  (`apps/api/src/modules/inbox/queries.ts`), so `null` means unlinked **or** erased. That is the only
  real customer binding; contact name, handle and phone are never used to find a customer.
- The submission coordinator's receipt check (`createOrderSubmission/receipt.ts`) already compares
  `conversationId`.

## What this slice adds (`packages/orders/src/chatLinkedOrder/`)

Pure, frozen, transport-free functions. No React, no route, no `@repo/api-client` runtime import (a
test proves the module loads with that package and the submission/draft/manual modules forbidden).

- `createChatOrderLauncher().open(actor, load)` returns `{ ok: true, launch }` or `{ ok: false, reason }`.
  It requires, in order:
  1. A ready actor: non-blank user, session and opening; UUID workspace and member; the four grants the
     manual host needs (`orders.create`, `orders.read`, `inbox.read`, `products.read`); `canCreateOrder`;
     a supported order currency.
  2. A load stamped by its loader with the same user, session, opening, workspace and the identical
     client object, and a signal that has not aborted.
  3. A detail that parses with `inboxConversationDetailSchema`, whose `id` equals the requested
     conversation id (placeholder ids refused).
  4. A non-null, non-placeholder `customer`. Otherwise `customer_not_linked` — no guest or invented customer.
- The launch is a deep-frozen, detached snapshot: workspace, conversation, contact, channel type and
  `prefill: { customerId, customerDisplayName }`, with `requiresSellerReview: true`,
  `autoCreate: false`, `autoSend: false`. It carries no phone, handle or message content.
- `launch.isCurrent(actor)` is true only for the latest open launch, while its signal is live, and
  only for an actor that is still ready with the same fingerprint (user, session, opening, workspace,
  member, permission set, currency, write capability) and the same client object. Opening another
  launch or `close()` retires the earlier one, so a late callback is refused.
- `confirmSellerReview(launch, actor, input)` mints an **opaque** `SellerReview` (a frozen object with no
  field, serialising to `{}`). It validates the input first (see below) and records, in a module-level
  `WeakMap` keyed by that object, the exact launch, opening, seller and canonical payload
  (`canonicalizeCreateOrderInput` of the input with the verified customer and conversation). The record is
  in memory only, unreachable from the review, released with it and never serialised or logged; the review
  holds no personal data. A flag-and-user object can no longer stand in for a review.
- `attachConversationLink(launch, actor, input, review)` is the staged final step. In order it refuses:
  a stale launch or actor (`stale_launch`); no minted review (`review_required`); a review minted for a
  different launch, opening, seller or **any changed payload** — line, quantity, discount, price override,
  fulfilment method, shipping, address or notes (`review_mismatch`); another customer (`customer_mismatch`;
  the linked customer is immutable and never silently unlinked); a different pre-set conversation
  (`conversation_mismatch`); a currency the server would reject (`currency_mismatch`); and an input the
  schema rejects (`input_invalid`). It returns a new input with only the verified `conversationId` added
  and never mutates its argument or sends anything. A changed payload needs a new `confirmSellerReview`.
  Reuse of one seller's review across a newer opening, a second launch or a different linked customer is
  refused because the review is bound to the exact launch object, and a superseded launch is stale.
- Currency follows the actual server contract (`resolveOrderCurrency`, `createOrder.ts`): the workspace
  currency must be a supported order currency (today only INR, also checked at readiness) and a stated
  request currency must equal it exactly; an omitted currency means the workspace's. The actor's
  currency is also part of the launch fingerprint, so a currency change after review makes the launch stale.
  The explicit review checks of `openId` and `userId` are defence in depth: the launch fingerprint already
  pins them.

Refusal reasons (`CHAT_ORDER_REFUSALS`) carry no customer data. The server remains authoritative: a 422
or 403 at create time still wins over anything this adapter allowed.

## Blockers (exact, not worked around)

1. **No Inbox conversation-detail client or screen.** `packages/api-client` has no inbox module
   and `apps/expo/src/inbox` contains only the first-channel connect screen. The adapter therefore
   takes an already fetched detail plus provenance stamp; a future Inbox loader must supply it.
2. **Detail has no workspace.** `inboxConversationDetailSchema` has no `workspaceId` or member id, so
   tenant provenance is only as good as the loader's stamp. A wrong-tenant detail stamped as the
   current workspace cannot be detected client-side; the server's create-time checks are the backstop.
3. **Manual host cannot carry the link.** `composeManualOrder` builds the input without
   `conversationId`; `DraftScope`, `ScreenScope`, `OrderWriteCapability` and `CreateOrderHost` have no
   conversation or locked-customer input, and the customer picker lets the seller change customer.
   Using `attachConversationLink` needs a host change that is out of scope here.
4. **Hold condition.** Wiring waits until the manual order flow is durable (guarded host, writes gate
   decision) and Inbox has an actor-ready detail surface. No shared Inbox/Orders route, navigation or
   second modal is added.

## Staged future integration contract

When blockers 1 and 3 are resolved, in one place that composes Inbox and Orders (a route or workflow
layer, not either feature package's internals):

1. Inbox loads detail through the typed client with the host's actor and a per-open `AbortSignal`, then
   stamps `{ userId, sessionId, openId, workspaceId, client, signal, requestedConversationId, detail }`.
2. The host calls `launcher.open(actor, load)`. On refusal it shows nothing prefilled and offers the
   plain manual flow; it never fabricates a customer.
3. The manual host opens with `launch.prefill.customerId` as a locked selection; the seller edits lines,
   address and notes and reviews the order as usual.
4. After `composeManualOrder`, the seller's explicit review of that exact composed input calls
   `confirmSellerReview`; the host then calls `attachConversationLink` with the same input and review and
   the current actor (any edit after review needs a new review); only an `ok` input reaches the existing coordinator and idempotent create. No
   automatic create or send; success links to the order the server returned.
5. On leaving the conversation, access loss or a new open, call `launcher.close()`; the coordinator keeps
   its own unresolved-attempt rules.

## Tests (synthetic only)

`packages/orders/__tests__/chatLinkedOrder/`: ready launch and frozen/detached snapshot; id case
normalization; every actor-readiness refusal; wrong workspace, user, session, opening and client;
aborted load; malformed detail; wrong conversation; unlinked/erased (`customer: null`) with contact
details present; placeholder customer; staleness (session, user, workspace, opening, permission,
capability, currency, client, superseded launch, close, abort); review binding (opaque review, forged or old-shape review, older opening or launch, second linked
customer, other seller; changed line, variant, quantity, discount, price override, added line,
fulfilment method, shipping, address or notes); link attachment (success, no mutation, wrong customer,
other conversation, currency mismatch, invalid input, lost grant). No provider, live data, real
customer, gate or spend.
