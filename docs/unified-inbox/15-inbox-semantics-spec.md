# 15 — Inbox Semantics Spec

> **Status: PLAN — specification; nothing implemented.**
> Binding inputs: doc 10 (decision register D1–D24) and doc 11 §6 (naming contract). Where this spec needs a name, state, or field that the contract lacks, it proposes a change in §11.2 (CR-n) and does not rename anything.
> Target code: `apps/api/src/modules/inbox/projection/{needsAction,window,statusRank,mappers}.ts`, plus proposed `projection/unread.ts` and `projection/tabs.ts` (CR-9). The client mirrors the display-only logic in `@repo/inbox` and runs the same fixtures (§10) for parity.

**Evidence tags.** `[V]` read in source by this author (`path:line`; Chatwoot paths are under `/Users/p0m072g/Documents/chatwoot/`). `[V-note]` verified in `12-verification.md` or analysis docs 02/03 and cited by claim, not re-read here. `[I]` inferred. `[S#]` depends on spike S# (doc 10 §5). `[NR]` not run. `[ENT — do not copy]` lives in `enterprise/`.

## Contents

1. Conversation status model · 2. Message model · 3. Unread (D8) · 4. Needs Action (D9) · 5. Tabs, counts and search (D10) · 6. Reply window (D11) · 7. Customer linking (D16) · 8. Timeline composition · 9. Formatting · 10. Test matrix · 11. Open questions and contract change requests

## 0. Terms

- **P0 / P1.** P0 is the MVP scope (AGENTS §7, D23). P1 is scheduled after the pilot (doc 10 §4).
- **Public message.** `is_private = false` and `kind ≠ activity`. Only public messages drive previews, `last_message_at`, unread, needs-action and the window.
- **Customer message.** `direction = incoming` (origin `customer`). **Seller message.** Outgoing with origin `seller`. **Echo.** Outgoing with origin `native_echo`: sent from the customer's WhatsApp Business or Instagram app.
- **Clocks.** `createdAt` is the provider message time (Chatwoot `created_at`). Ordering uses provider times, never arrival order. SellerDesk's own clock is used only for `now` in window checks and for the read-cursor fallback (§3.4).
- **Member.** A `workspace_members` row (`owner` · `admin` · `agent`). Unread is per member; every other rule is per conversation.

## 1. Conversation status model

### 1.1 States

| Status (`ConversationStatus`) | P0 meaning                                                             | Who sets it                                                                                                 | Included in tabs                 |
| ----------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `open`                        | Active thread. Default on create (D21 pins no bot and no auto-assign). | Chatwoot on create; reopen (§1.2)                                                                           | All, Unread, Needs Action        |
| `pending`                     | Waiting for a bot or a human. No P0 producer: no bots, no auto-assign. | Chatwoot only; SellerDesk never sets it in P0                                                               | All, Unread, Needs Action (D9)   |
| `snoozed`                     | Parked. SellerDesk creates no snoozes in P0.                           | Chatwoot only; P1 SellerDesk-owned (§1.4)                                                                   | All, Unread (never Needs Action) |
| `resolved`                    | Closed.                                                                | Seller resolve; Chatwoot creates a conversation as resolved for a blocked contact [V-note research 02 §1.1] | All, Unread, Resolved            |

### 1.2 Who may transition

| #   | From → to                         | Actor and trigger                                            | Chatwoot effect and handling                                                                                                                                                                                                                                               |
| --- | --------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | open, pending, snoozed → resolved | Seller presses Resolve → `POST …/status {status:"resolved"}` | Adapter `setConversationStatus` sends an explicit status, never the toggle. Write-through records `last_resolved_at` from the response and clears `needs_action_manual` (§4.4). Idempotent: resolving a resolved conversation returns current state with no provider call. |
| T2  | resolved → open                   | Seller presses Reopen                                        | Same adapter path. Side effect: Chatwoot's human open assigns the caller's agent identity [V-note research 02 §1.2; `conversations_controller.rb:181-187`]. Accepted for P0 and documented (Q12).                                                                          |
| T3  | resolved → open                   | Customer message (Chatwoot-driven)                           | With `lock_to_single_conversation` (D21) the message reuses the contact inbox's latest conversation whatever its status [V `app/builders/conversation_builder.rb:11-13`]; `reopen_resolved_conversation` then calls `open!` [V `app/models/message.rb:481-491`].           |
| T4  | snoozed → open                    | Customer message (Chatwoot-driven)                           | `reopen_conversation` calls `open!` on a snoozed conversation [V `app/models/message.rb:460-467`].                                                                                                                                                                         |
| T5  | snoozed → open                    | Chatwoot wake job, every 5 min                               | Only rows with `snoozed_until` in the last 3 days [V `app/jobs/conversations/reopen_snoozed_conversations_job.rb:5`]. The 3 days is a lookback: older snoozes never wake [V-note 12 claim 14]. Dormant in P0.                                                              |
| T6  | open → resolved                   | Chatwoot auto-resolve                                        | Disabled by D21 (`auto_resolve_after` unset). A `resolved` with no matching SellerDesk command is recorded as `drift_found{kind="unexpected_resolve"}`. Status is mirrored from Chatwoot, not reverted (D4).                                                               |
| T7  | any → resolved                    | Chatwoot mute or contact block                               | SellerDesk never mutes (D21). Chatwoot mute = resolve + block contact [V `app/models/concerns/conversation_mute_helpers.rb:5-12`]. Inbound from a blocked contact is dropped before SellerDesk sees it [V-note research 03 §K.14].                                         |
| T8  | pending → open                    | Human assignment                                             | P1 only.                                                                                                                                                                                                                                                                   |

### 1.3 State machine

```mermaid
stateDiagram-v2
  [*] --> open : created
  open --> resolved : seller resolve
  pending --> resolved : seller resolve
  snoozed --> resolved : seller resolve
  resolved --> open : seller reopen
  resolved --> open : customer message
  snoozed --> open : customer message or wake
  open --> snoozed : P1 snooze
  pending --> open : P1 assignment
```

### 1.4 Snooze

- **P0.** The projection stores and displays `snoozed`. No SellerDesk UI creates or wakes snoozes. A snoozed row is excluded from Needs Action and included in All and Unread.
- **Chatwoot wake gap.** The wake job does not wake snoozes older than 3 days (T5). Whether the API accepts a past `snoozed_until` is unverified [S7].
- **P1 recommendation.** SellerDesk owns the wake. A bounded per-workspace loop (at most 100 rows per tick) selects `snoozed` rows whose stored `snoozed_until ≤ now`, calls `setConversationStatus(open)`, recomputes needs-action (§4.6) and re-reads the window. The Chatwoot job remains a secondary path. Gated by S7 and Q4.

### 1.5 One thread per customer per channel

- D21 pins `lock_to_single_conversation = true`, so a customer's next message reuses the contact inbox's latest conversation whatever its status (T3). "Reopen" is the normal path. A new conversation is created only when the contact inbox has none. `allow_messages_after_resolved = true` is pinned for consistency; in Chatwoot it gates only the web-widget path [V-note research 02 §1.2].
- A reopen arrives as up to three webhooks in any order: `message_created` (incoming), `conversation_status_changed` (open) and `conversation_updated` (status is on its key list) [V-note 12 claims 4, 9]. Each applies monotonically (§2.8), and needs-action is recomputed from timestamps (§4.2), so arrival order does not change the result (SEM-006).
- No SellerDesk-synthesised timeline row is created for a reopen in P0. Chatwoot activity rows ("Conversation was reopened") are not webhook-sendable and arrive only through reconciliation [V-note 12 claim 5].
- Each reconcile re-reads `lock_to_single_conversation` for every inbox. `false` raises `drift_found{kind="inbox_settings"}`.

### 1.6 Mute and blocked contacts

- SellerDesk never mutes and never exposes mute or block in P0 (D21; AGENTS §7 marks both as unconfirmed).
- A blocked Chatwoot contact produces no inbound rows, and its conversation stays `resolved`. The projection shows no muted state. The reconciler counts blocked contacts that have a linked conversation as `drift_found{kind="contact_blocked"}` for review.
- Consequence: Needs Action never reopens a conversation whose contact is blocked (§4.5 row 11).

### 1.7 Provider value normalisation (`mappers.ts`)

- **Unset timestamps.** Chatwoot's conversation JSON encodes unset `waiting_since`, `first_reply_created_at`, `agent_last_seen_at` and `contact_last_seen_at` as `0` [V-note 12 claim 9]. Every timestamp mapper converts `0` to `null`.
- **Encodings.** Webhook payloads and conversation JSON use string labels (`message_type`, `status`, `content_type`) [V-note 12 claim 5c]. The REST message-create response uses an integer `message_type` [V-note 12 claim 6]. Each mapper accepts only the encoding of the endpoint it reads and rejects any other value. A rejected event goes to the dead-letter state (`inbox_webhook_events.status = dead`).
- **Placeholder names.** Chatwoot names an unresolved Instagram profile `Unknown (IG: <id>)` [V-note research 04 §3d]. A WhatsApp name equal to the phone number is the phone fallback. The mapper stores both as `null` (§7.5).

## 2. Message model

### 2.1 Mapping (Chatwoot → projection)

| Chatwoot signal                                                              | direction | kind              | origin      | is_private | Notes                                                                                                                                                                   |
| ---------------------------------------------------------------------------- | --------- | ----------------- | ----------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `incoming`, not private                                                      | incoming  | by content (§2.2) | customer    | false      | Only public incoming counts as a customer message.                                                                                                                      |
| `outgoing`, sender is a member `User`                                        | outgoing  | by content        | seller      | false      | `sender_member_id` via the agent-identity map (D3). An unmapped human sender is still `seller`, as in Chatwoot's `human_response?` [V `app/models/message.rb:417-428`]. |
| `outgoing`, `content_attributes.external_echo = true`                        | outgoing  | by content        | native_echo | false      | No sender. No delivery ticks (§2.6). Chatwoot stores echoes as `delivered` by default [V-note research 04 §3c].                                                         |
| `outgoing`, sender is `AgentBot` or Captain, or `automation_rule_id` present | outgoing  | by content        | automation  | false      | Cannot occur in P0. Policy Q1 (§4.2). Bot sender types [V `app/models/message.rb:430-433`].                                                                             |
| `outgoing`, `private = true`                                                 | outgoing  | by content        | seller      | true       | Never customer-facing. Excluded from previews, unread, needs-action, window and customer-facing search.                                                                 |
| `template` (message_type 3)                                                  | outgoing  | template          | seller      | false      | Template name and language from `additional_attributes.template_params` [V-note analysis 03 §0.2 C4].                                                                   |
| `activity` (message_type 2)                                                  | system    | activity          | system      | false      | Reconciliation only; never sent by webhook [V-note 12 claim 5].                                                                                                         |

### 2.2 Kind from content

- Attachments present → `media` (image, video, audio, file), `location`, `contact_card`, `unsupported`, or `media` with attachment kind `story` or `share` (`AttachmentKind` keeps the detail).
- `content_attributes.is_unsupported = true` → `unsupported` [V-note research 03 §G; research 04 §3c].
- WhatsApp button and list replies become `text` with the reply title as content. `reaction`, `ephemeral` and `request_welcome` are never stored [V-note research 03 §G]. Instagram reactions are ignored [V-note research 04 §3b]. Reactions therefore never appear (D23). Otherwise the kind is `text`.

### 2.3 Deleted messages

- Chatwoot marks an Instagram unsend with `content_attributes.deleted = true`, replaces the content and destroys attachments [V `app/models/message.rb:114`; V-note research 04 §3c].
- SellerDesk sets `is_deleted = true`. The body shows the SellerDesk placeholder "Message deleted" (i18n), never Chatwoot's text. Attachments are hidden. The preview is "Message deleted".
- Deleted messages keep their timestamps and every counting rule (unread, `last_incoming_at`, needs-action, window basis). The record still exists at the provider, and ordering must not change [I]. Whether Meta's window is reset by an unsend is [NR]; verify with current Meta developer documentation.

### 2.4 Preview text

Applies to `lastMessage` in list items. Normalisation: newlines and runs of whitespace become one space, the result is trimmed, and at most `PREVIEW_MAX_CHARS = 120` characters are stored. The UI adds the ellipsis (§9.5).

| Message                  | Preview                                                                    |
| ------------------------ | -------------------------------------------------------------------------- |
| text                     | normalised text                                                            |
| media with caption       | caption                                                                    |
| media without caption    | image → "Photo"; video → "Video"; file → "Document"; audio → "Audio" (Q10) |
| location                 | "Location"                                                                 |
| contact_card             | "Contact"                                                                  |
| unsupported              | "Unsupported message"                                                      |
| template (seller)        | rendered body if stored, else "Template: \<template name\>"                |
| deleted                  | "Message deleted"                                                          |
| story / share            | "Story" / "Shared post"                                                    |
| activity or private note | never a preview                                                            |

### 2.5 Last message and sort time

- `lastMessage` is the latest public message, ordered by (`createdAt`, provider message ref). `last_message_at` equals its `createdAt`; private notes and activity never move it (D10).

### 2.6 Delivery status, rank and ticks

- `DeliveryStatus` is `sent | delivered | read | failed`. Rank is `sent 0 < delivered 1 < read 2`; `failed` is non-absorbing. Stored only on seller and template messages.
- Echoes and private notes carry no delivery meaning and show no ticks.
- Transition rule (`statusRank.ts`). It mirrors Chatwoot's guard [V `app/services/messages/status_update_service.rb:36-45`]:
  - `failed` applies from any state.
  - From `failed`, `sent`, `delivered` or `read` applies.
  - Otherwise the new status applies only if its rank is greater than or equal to the current rank. Equal is a no-op.
- The stricter variant in research 03 §J.6 (failed only from sent or delivered) is not used. D4 makes Chatwoot authoritative, and a stricter SellerDesk guard would leave the two stores apart permanently, reported as drift forever. Consequence: a message can show `failed` after it was `delivered`. Retry is therefore offered only when no `delivered` or `read` was ever observed for that message (CR-7 adds `delivered_observed`). Otherwise the UI shows Failed with no Retry and the copy "Delivery report conflicts; not resent".
- Tick display (D23):

| Stored state                                           | WhatsApp                         | Instagram                                        |
| ------------------------------------------------------ | -------------------------------- | ------------------------------------------------ |
| no provider status yet (outbox `pending` or `sending`) | clock                            | clock                                            |
| `sent`                                                 | single grey tick                 | single grey tick                                 |
| `delivered`                                            | double grey tick                 | single grey tick (D23: sent only until verified) |
| `read`                                                 | double blue tick                 | single grey tick (D23)                           |
| `failed`                                               | failed mark and Retry if allowed | failed mark and Retry if allowed                 |
| echo, private note, activity                           | no tick                          | no tick                                          |

### 2.7 Outbox states and client mapping

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> sending : provider call starts
  sending --> sent : provider id stored
  sending --> failed : definitive refusal
  sending --> abandoned : stale and unconfirmed
  abandoned --> sent : window read finds key
  failed --> sending : seller retry
  abandoned --> sending : seller retry
```

- **Definitive refusal** (Chatwoot 4xx, for example the flood guard "Too many messages" [V-note analysis 02 §6.5]) → `failed` with a safe `last_error_code`.
- **Ambiguous outcome** (timeout, network error, 5xx) → the row stays `sending`. There is no automatic re-create (D14). The API answers `202` with `status: sending`, not an error (CR-7).
- **Correlation.** SellerDesk sends `content_attributes.sellerdesk_client_message_id`, which round-trips into `message_created` [V-note 12 claim 6]. A webhook or window read that carries the key links the provider ref and moves the row to `sent`, even when it arrives before the send response.
- **Stale.** A `sending` row older than `INBOX_OUTBOX_STALE_AFTER_SECONDS` (default 120; CR-6) becomes `abandoned` in the outbox loop. A later read that finds the key moves `abandoned` → `sent`.
- **Retry** (seller, explicit): allowed from `failed` and `abandoned` (Q9), subject to §2.6. If a provider message ref exists, the adapter calls Chatwoot's retry endpoint, which resets the same message to `sent` and re-enqueues the send [V-note research 03 §E-extra]. If none exists, the row creates a new message with the same `clientMessageId`. Nothing was created, so this cannot duplicate.

| Server state                                              | Client label  | Action               |
| --------------------------------------------------------- | ------------- | -------------------- |
| no row yet (optimistic)                                   | Sending       | none                 |
| `pending` or `sending`                                    | Sending       | none                 |
| `sent` with delivery status `sent`, `delivered` or `read` | tick per §2.6 | none                 |
| `sent` with delivery status `failed`, or `failed`         | Failed        | Retry if §2.6 allows |
| `abandoned`                                               | Not confirmed | Retry (Q9)           |

The client never computes staleness. The server's `abandoned` is the only "not confirmed" source.

### 2.8 Duplicates and out-of-order arrival

| Situation                                            | Rule                                                                        | Result                                           |
| ---------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------ |
| Same `message_created` delivered twice               | Unique key (`workspace_id, provider, provider_message_ref`)                 | One row; second write is a no-op.                |
| `message_updated` before `message_created`           | Upsert a stub with the provider ref                                         | Completed when `created` arrives; no regression. |
| Status report lower than stored                      | §2.6 transition rule                                                        | Ignored; stored status unchanged.                |
| Conversation snapshot older than stored              | Apply only if `updated_at ≥ stored` (D5 step 7)                             | Older snapshot ignored.                          |
| Webhook before the send response                     | Correlation key match (§2.7)                                                | Same row linked; outbox `sending` → `sent`.      |
| Chatwoot message echoed back to the same provider id | One row per provider ref                                                    | No second bubble.                                |
| `message_created` for an unknown conversation        | Fetch the conversation by REST under the per-conversation lock (D5 step 7)  | Parent created first.                            |
| Equal timestamps                                     | Incoming vs answer: answer wins (§4.2). Timeline: id breaks the tie (§8.2). | Deterministic.                                   |
| `message_updated` with `deleted`                     | §2.3                                                                        | Placeholder; timestamps unchanged.               |

### 2.9 Reply-to (P1)

- Source: `content_attributes.in_reply_to` (internal id) and `in_reply_to_external_id` (WhatsApp wamid) [V-note research 03 §G; research 04 §3c].
- Display: quote the target if it is in the projection for the same conversation. Otherwise show "Replying to an earlier message" with no quote. Never fetch on render.
- No edit or delete in P0 (D23).

## 3. Unread (D8)

### 3.1 Definition

For member `m` and conversation `c`:

- `readCursorAt(m, c) = lastReadAt(m, c) ?? joinedAt(m)`
- `hasUnread(m, c) = forcedUnread(m, c) OR (lastIncomingAt(c) != null AND lastIncomingAt(c) > readCursorAt(m, c))`
- `incomingSinceCursor(m, c)` = count of public incoming messages with `createdAt > readCursorAt`, deleted messages included, capped by a bounded count (`LIMIT 100`) [I].
- `unreadCount(m, c) = min(99, max(incomingSinceCursor, forcedUnread ? 1 : 0))`. A value of 99 is displayed "99+".
- **Tab badge** = the number of conversations with `hasUnread`, not the number of messages. The badge is hidden at 0 (18a §3).

```ts
// projection/unread.ts (proposed, CR-9) — sketch
export function hasUnread(input: {
  forcedUnread: boolean;
  lastIncomingAt: Date | null;
  lastReadAt: Date | null;
  memberJoinedAt: Date;
}): boolean;

export function unreadBadgeCount(input: {
  incomingSinceCursor: number;
  forcedUnread: boolean;
}): number;
```

Inputs come from `inbox_conversation_reads` (`last_read_at`, `forced_unread`), `workspace_members.joined_at` and the conversation's `last_incoming_at`. These are **not** inputs: Chatwoot's `agent_last_seen_at`, `assignee_last_seen_at` and `unread_count` (shared, silent, throttled, capped at 10, and `unread` moves them backwards) [V-note research 02 §2.1–§2.4]. This is D8.

### 3.2 Mark read — exact trigger

Preconditions, all required:

1. The conversation is the selected conversation (desktop) or its thread screen is on top (native).
2. The page is visible and focused (web: `document.visibilityState` and focus; native: app state `active`).
3. The first timeline page has rendered.
4. No suppression flag exists for this selection (§3.3).

When all four hold, start a `MARK_READ_DEBOUNCE_MS = 1000` timer. If any precondition becomes false before it fires, cancel it. When it fires, send `POST …/read` with `throughMessageId`, the newest public incoming message the client has rendered (omit when there is none; CR-1). Restart the timer when a new public incoming message arrives for the selected conversation while the preconditions hold.

The trigger does not fire on list refresh, counts refresh, outgoing messages, or reconnect when nothing new has arrived. On success the server sets `forced_unread = false` and publishes `inbox.conversation.read` and `inbox.counts.changed` (doc 11 F3).

### 3.3 Mark unread

- `POST …/unread` sets `forced_unread = true`. `last_read_at` is unchanged.
- The client sets a suppression flag for the current selection. The conversation can stay selected, but it does not auto-read until the selection changes (leave and reopen).
- Unread with no incoming message: `hasUnread = true` and `unreadCount = 1` (Q13).

### 3.4 Server rule for `last_read_at`

- **With `throughMessageId` m:** `last_read_at = m.createdAt`. Both values come from the provider clock, so there is no SellerDesk-vs-Chatwoot skew. A message that arrives after the render has a later `createdAt` and stays unread.
- **Without it:** `last_read_at = max(serverNow, lastIncomingAt)`, so an opened conversation cannot stay unread because of clock skew [I].
- **Monotonic:** a read never moves `last_read_at` backwards. Repeated or concurrent reads are idempotent.

### 3.5 New-member baseline

- A member who joined at `J` has cursor `J` for every conversation they have never opened. Messages before `J` are read; messages after `J` are unread.
- Needs Action is conversation-level (D9), so a new member sees the same Needs Action set as everyone else, but a different Unread set.

### 3.6 Multi-device

- The cursor belongs to the member, not the device. Opening on device A posts the read. Device B receives `inbox.conversation.read` and refreshes counts and the list (D7).
- A mark-unread on device B does not stop device A's open thread. Device A auto-reads only on its own triggers (selection, foreground, new incoming). A new public incoming message while device A is visible clears the forced flag. This is accepted: the seller is looking at the thread.

### 3.7 Resolved and snoozed interplay

- Unread is status-independent (AGENTS §7). A resolved conversation with a newer customer message is in Resolved and Unread at once. Chatwoot usually reopens it too, so it also appears in All and Needs Action (§4.5 row 10).
- A snoozed conversation can be unread. It is excluded only from Needs Action.
- Outgoing, echo, private and activity messages never create unread.

### 3.8 Examples (`J` = Jan 10 09:00; illustrative 2026 dates)

| #   | Case                                      | `lastIncomingAt`       | `lastReadAt` | forced | cursor       | hasUnread | unreadCount    |
| --- | ----------------------------------------- | ---------------------- | ------------ | ------ | ------------ | --------- | -------------- |
| 1   | Never opened, customer message after `J`  | Jan 12 09:56           | none         | no     | `J`          | yes       | 1              |
| 2   | Never opened, customer message before `J` | Jan 8 09:00            | none         | no     | `J`          | no        | 0              |
| 3   | Read after the last message               | Jan 12 10:24           | Jan 12 10:25 | no     | Jan 12 10:25 | no        | 0              |
| 4   | New message after the read                | Jan 12 15:00           | Jan 12 10:25 | no     | Jan 12 10:25 | yes       | 1              |
| 5   | Forced unread, nothing new                | Jan 8 10:00            | Jan 11 10:00 | yes    | Jan 11 10:00 | yes       | 1              |
| 6   | Forced unread, 150 new messages           | Jan 12 15:00           | Jan 11 10:00 | yes    | Jan 11 10:00 | yes       | 99 ("99+")     |
| 7   | Read at the same instant as the message   | Jan 12 10:24           | Jan 12 10:24 | no     | Jan 12 10:24 | no        | 0 (strict `>`) |
| 8   | Seller-initiated, no incoming             | none                   | none         | no     | `J`          | no        | 0              |
| 9   | Deleted incoming after the read           | Jan 12 11:00 (deleted) | Jan 12 10:25 | no     | Jan 12 10:25 | yes       | 1              |

## 4. Needs Action (D9)

### 4.1 Definition

`isNeedsAction(c) = status ∈ {open, pending} AND (needsActionAuto(c) OR needsActionManual(c))`

- Snoozed and resolved conversations are excluded by status. Status is a single enum, so "NOT snoozed" is implied.
- Needs Action is per conversation, not per member (D9).
- Reason (`NeedsActionReason`): `manual` when the manual flag is set (it takes precedence), otherwise `customer_waiting`. CR-4 adds the field to the list item.

### 4.2 Stored inputs and the automatic rule

Columns (names are proposed in CR-2; the flags keep their D9 names):

- `last_incoming_at`: monotonic max of `createdAt` over public customer messages.
- `last_answered_at`: monotonic max of `createdAt` over public messages that count as answers: seller (including sent templates, Q2), echo, and automation (Q1).
- `last_resolved_at`: time of the most recent transition to `resolved`.
- `needs_action_auto`: derived from the three timestamps and persisted for indexing.
- `needs_action_manual`: §4.4.

```ts
// projection/needsAction.ts — sketch
export function deriveNeedsActionAuto(input: {
  lastIncomingAt: Date | null;
  lastAnsweredAt: Date | null;
  lastResolvedAt: Date | null;
}): boolean;
// true when lastIncomingAt exists and no answer or resolve has a time at or after it.
// A tie counts as answered.

export function isNeedsAction(input: {
  status: ConversationStatus;
  needsActionAuto: boolean;
  needsActionManual: boolean;
}): boolean;
```

Properties: private notes and activity are never inputs. The result is order-independent: each write recomputes from the three timestamps, so any arrival order converges. A resolve after the incoming clears it, and a later incoming sets it again. This is how "cleared on resolve" (D9) and "customer waiting after reopen" both hold without scanning messages.

Policy switches Q1 (bot replies) and Q2 (seller templates) decide which outbound kinds write `last_answered_at`. Changing either policy requires a backfill of `last_answered_at` for affected conversations.

### 4.3 Events and effects

| Event                                                                            | Time columns                                                                             | Manual flag | Status effect                                          |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------ |
| `message_created`, public customer message                                       | `last_incoming_at` = max                                                                 | unchanged   | none (any reopen is a separate event)                  |
| `message_created`, outgoing answer: seller, template (Q2), echo, automation (Q1) | `last_answered_at` = max                                                                 | unchanged   | none                                                   |
| `message_created`, private note or activity (reconcile only)                     | none                                                                                     | unchanged   | none                                                   |
| `message_updated`, deleted                                                       | none                                                                                     | unchanged   | none (content only)                                    |
| `conversation_status_changed` to `resolved`                                      | `last_resolved_at` = event time (only if the event is not stale)                         | cleared     | excluded                                               |
| status to `open` (reopen by seller or customer)                                  | none                                                                                     | unchanged   | included if auto or manual                             |
| status to `snoozed`                                                              | none                                                                                     | unchanged   | excluded                                               |
| snoozed to open (wake)                                                           | none                                                                                     | unchanged   | included if auto or manual; bounded window read (§4.6) |
| `PUT …/needs-action {value:true}`                                                | —                                                                                        | set         | rejected for resolved (422, `fields.status`)           |
| `PUT …/needs-action {value:false}`                                               | —                                                                                        | cleared     | —                                                      |
| Seller resolve (T1)                                                              | `last_resolved_at` from the adapter response                                             | cleared     | excluded                                               |
| Reconcile window read                                                            | recompute from times; read older pages (bounded) when the window has no incoming message | unchanged   | none                                                   |

### 4.4 Manual flag

- Set or cleared only by `PUT …/needs-action`. Resolve clears it (T1; D9).
- Sticky: customer messages, seller replies, reopen and snooze do not clear it. Reply and status changes do not touch it.
- Allowed while `open`, `pending` or `snoozed`. Setting it on a `resolved` conversation is rejected with `validation_failed` (422, `fields.status`).

### 4.5 Scenario matrix

Adapted from research 02 §8.1a and analysis 02 §3.10. Customer = C, seller = S. "in" means the conversation is in Needs Action (default policies Q1 and Q2 applied). Column A is the Chatwoot `waiting_since` cross-check, shown only to explain divergence.

| #   | Sequence                                               | A (`waiting_since`) | SellerDesk       | Rule                                                                                         |
| --- | ------------------------------------------------------ | ------------------- | ---------------- | -------------------------------------------------------------------------------------------- |
| 1   | C message on a new conversation                        | in                  | in               | Incoming, no later answer.                                                                   |
| 2   | C message, then S text reply                           | out                 | out              | Answer after incoming.                                                                       |
| 3   | C message, then bot reply                              | out                 | out (Q1 default) | Automation counts as an answer (⚑). Under the alternative policy it is in.                   |
| 4   | Agent-created conversation, S private note only        | in (false positive) | out              | No public incoming; notes are not answers and not inputs.                                    |
| 5   | Agent-created conversation, S text, no inbound         | out                 | out              | No incoming.                                                                                 |
| 6   | Agent-created conversation, S template only            | in (false positive) | out              | No incoming.                                                                                 |
| 7   | C message, then S template                             | in                  | out (Q2 default) | Sent template is a seller answer (⚑). Under the alternative policy it is in.                 |
| 8   | C message, then S snoozes                              | out                 | out              | Snoozed status gates it; wake re-evaluates (§4.6).                                           |
| 9   | C message, then resolve (manual or auto)               | out (silent clear)  | out              | Resolve time is after the incoming.                                                          |
| 10  | Resolved; C writes again (not blocked)                 | in                  | in               | Reopen (T3); incoming is after `last_resolved_at`.                                           |
| 11  | Resolved; C writes again; contact blocked              | out                 | out              | Blocked contacts produce no inbound; if one is still recorded, status stays resolved (§1.6). |
| 12  | C message, then S replies from the native app (echo)   | out                 | out              | Echo is an answer (origin `native_echo`).                                                    |
| 13  | Two C messages, no reply                               | in                  | in               | `last_incoming_at` is the second message's time.                                             |
| 14  | Pending; C waiting; human assigns and opens            | in                  | in               | Assignment is not an answer; pending is in scope (D9).                                       |
| 15  | C message, then S private note only                    | in                  | in               | Private notes are never answers.                                                             |
| 16  | C message; S resolves; S reopens without replying      | out (silent clear)  | out              | Resolve is after the incoming; reopen does not revive it.                                    |
| 17  | Manual flag on open conversation; S replies afterwards | not represented     | in (manual)      | The flag is sticky; replies do not clear it.                                                 |
| 18  | C message; S template; C writes again                  | in                  | in               | New incoming after the template answer.                                                      |

Rows 3 and 7 flip under the alternative policies (Q1, Q2). Row 9 depends on the silent resolve clear in Chatwoot.

### 4.6 Snooze and wake

- While `snoozed`, the flags are updated by events but the row is excluded by status. On wake (snoozed → open by either path), recompute from the stored times, then run a bounded window read (newest 100 public messages). This repairs any event missed during the snooze. Times update monotonically.

### 4.7 `waiting_since` is a cross-check only

- Metric `drift_found{kind="waiting_since_mismatch"}`: fires when Chatwoot's non-zero `waiting_since` disagrees with `needs_action_auto`, excluding the known expected divergences: rows 4, 6 and 7 of §4.5 under the default policies Q1 and Q2.
- It is never an input, never shown to users, and never filtered on. Chatwoot's `waiting_since` is not filterable [V-note research 02 §0.10] and is set on every conversation at create [V `app/models/conversation.rb:145, 311-313`].
- Reason for the cross-check: Chatwoot's flag is set on create, cleared silently on resolve, and cleared by bot replies. It is a useful drift alarm and a bad source of truth.

## 5. Tabs, counts and search (D10)

### 5.1 Predicates

```ts
// projection/tabs.ts (proposed, CR-9) — sketch
export type InboxTab = 'all' | 'unread' | 'needs_action' | 'resolved';

export type ConversationFacts = {
  status: ConversationStatus;
  needsActionAuto: boolean;
  needsActionManual: boolean;
  lastIncomingAt: Date | null;
  lastReadAt: Date | null; // this member
  forcedUnread: boolean; // this member
};

export function matchesTab(facts: ConversationFacts, tab: InboxTab, memberJoinedAt: Date): boolean;
```

| Tab          | Predicate                                       | Notes                                                   |
| ------------ | ----------------------------------------------- | ------------------------------------------------------- |
| All          | true                                            | Every status, including `resolved` and `snoozed` (D10). |
| Unread       | `hasUnread(member)`                             | Any status.                                             |
| Needs Action | `status ∈ {open, pending} AND (auto OR manual)` | §4.1.                                                   |
| Resolved     | `status = resolved`                             |                                                         |

SQL is built with the ORM and must match `matchesTab` on the §5.3 fixture (SEM-051 to SEM-053). Counts (§5.3) use the same predicates.

### 5.2 Overlap

Tabs are views, not a partition (D10). Examples:

| Conversation                                                 | All | Unread | Needs Action | Resolved |
| ------------------------------------------------------------ | --- | ------ | ------------ | -------- |
| Open, customer waiting, unread                               | yes | yes    | yes          | no       |
| Open, read, seller replied last                              | yes | no     | no           | no       |
| Resolved, customer wrote after resolve, Chatwoot reopened it | yes | yes    | yes          | no       |
| Snoozed, unread from before the snooze                       | yes | yes    | no           | no       |
| Open, manual flag, seller replied last                       | yes | no     | yes          | no       |

### 5.3 Fixture and expected results

Member M joined at `J` = Jan 10 09:00. All dates are 2026 and illustrative. Public message times are shown; private notes are called out where they matter.

| ID  | Customer · channel · status | `lastIncomingAt` | `lastAnsweredAt`        | `lastResolvedAt` | manual | M `lastReadAt` | M forced | Notes                                                   |
| --- | --------------------------- | ---------------- | ----------------------- | ---------------- | ------ | -------------- | -------- | ------------------------------------------------------- |
| C01 | Priya Sharma · IG · open    | Jan 12 10:24     | Jan 12 10:26            | none             | no     | Jan 12 10:25   | no       | Seller replied after the message; read before the reply |
| C02 | Rohit Verma · WA · open     | Jan 12 09:56     | none                    | none             | no     | Jan 11 18:00   | no       | Unanswered; one message since the read                  |
| C03 | Neha Gupta · IG · open      | Jan 12 09:21     | none                    | none             | no     | Jan 12 09:30   | no       | Seller private note at 09:45 is not an answer           |
| C04 | Arjun Mehta · WA · open     | Jan 11 16:00     | Jan 11 16:30 (template) | none             | no     | Jan 11 17:00   | no       | Template clears (Q2)                                    |
| C05 | Sneha Iyer · IG · open      | Jan 11 12:00     | none                    | none             | no     | Jan 11 13:00   | no       | Read but unanswered                                     |
| C06 | Karan Desai · WA · resolved | Jan 11 11:00     | none                    | Jan 11 11:30     | no     | Jan 10 12:00   | no       | Resolved; customer message after the last read          |
| C07 | Meera Nair · IG · snoozed   | Jan 12 08:00     | none                    | none             | no     | Jan 9 10:00    | no       | Snoozed after the message                               |
| C08 | Vikram Rao · WA · pending   | Jan 12 15:00     | none                    | none             | no     | Jan 12 15:05   | no       | Pending, read, unanswered                               |
| C09 | Lakshmi Rao · IG · open     | Jan 8 10:00      | Jan 8 10:05             | none             | no     | Jan 11 10:00   | yes      | Forced unread; nothing new since the read               |
| C10 | Dev Kumar · WA · open       | Jan 8 09:00      | none                    | none             | no     | none           | no       | Message before `J`; new-member baseline                 |
| C11 | Anita Das · WA · open       | none             | Jan 12 18:00            | none             | no     | none           | no       | Seller-initiated; no incoming message                   |
| C12 | Ravi Menon · IG · open      | Jan 12 12:00     | Jan 12 12:30            | none             | yes    | Jan 12 12:30   | no       | Flag set Jan 12 12:40; sticky after the reply           |

Derived outputs for M:

| ID  | auto | manual | status gate | needsAction | hasUnread | unreadCount | Tabs                      | Sort key (`lastMessageAt`) |
| --- | ---- | ------ | ----------- | ----------- | --------- | ----------- | ------------------------- | -------------------------- |
| C01 | no   | no     | open        | no          | no        | 0           | All                       | Jan 12 10:26               |
| C02 | yes  | no     | open        | yes         | yes       | 1           | All, Unread, Needs Action | Jan 12 09:56               |
| C03 | yes  | no     | open        | yes         | no        | 0           | All, Needs Action         | Jan 12 09:21               |
| C04 | no   | no     | open        | no          | no        | 0           | All                       | Jan 11 16:30               |
| C05 | yes  | no     | open        | yes         | no        | 0           | All, Needs Action         | Jan 11 12:00               |
| C06 | no   | no     | resolved    | no          | yes       | 1           | All, Unread, Resolved     | Jan 11 11:00               |
| C07 | yes  | no     | snoozed     | no          | yes       | 1           | All, Unread               | Jan 12 08:00               |
| C08 | yes  | no     | pending     | yes         | no        | 0           | All, Needs Action         | Jan 12 15:00               |
| C09 | no   | no     | open        | no          | yes       | 1           | All, Unread               | Jan 8 10:05                |
| C10 | yes  | no     | open        | yes         | no        | 0           | All, Needs Action         | Jan 8 09:00                |
| C11 | no   | no     | open        | no          | no        | 0           | All                       | Jan 12 18:00               |
| C12 | no   | yes    | open        | yes         | no        | 0           | All, Needs Action         | Jan 12 12:30               |

Expected lists (default sort) and counts:

| Tab          | Count | Conversations in order                                     |
| ------------ | ----- | ---------------------------------------------------------- |
| All          | 12    | C11, C08, C12, C01, C02, C03, C07, C04, C05, C06, C09, C10 |
| Unread       | 4     | C02, C07, C06, C09                                         |
| Needs Action | 6     | C08, C12, C02, C03, C05, C10                               |
| Resolved     | 1     | C06                                                        |

`GET …/counts` returns `{ all: 12, unread: 4, needsAction: 6, resolved: 1 }`. The Unread badge is 4. C07 is in All and Unread, not Needs Action (snoozed). C06 is in All, Unread and Resolved.

### 5.4 Sort and pagination

- Default sort on every tab: `last_message_at desc, id desc` (D10). There is no unread-first sort. Keyset cursor `{ t: lastMessageAt, id }` (contract §7.3). Ties are broken by `id desc`. If two conversations share a sort key, the higher id comes first.

### 5.5 Secondary filters

| Filter (contract §6.4) | Semantics                                                                 | Phase | Server behaviour in P0                    |
| ---------------------- | ------------------------------------------------------------------------- | ----- | ----------------------------------------- |
| `channelId`            | conversation's channel                                                    | P0    | filter                                    |
| `from` / `to`          | `lastMessageAt` within the workspace-timezone day range, inclusive (§9.1) | P0    | filter                                    |
| `assigneeId`, `teamId` | assignment                                                                | P1    | `422 validation_failed` until implemented |
| `label`                | conversation labels, distinct from customer tags                          | P1    | `422 validation_failed`                   |
| `priority`             | priority                                                                  | P1    | `422 validation_failed`                   |

Filters compose with the tab and with search by AND. There is no OR. An unknown or not-yet-implemented filter is rejected, never silently ignored. Counts ignore filters and search (the contract's counts endpoint takes no filter parameters).

### 5.6 Search

- **Searched fields (P0).** The customer display name (§7.5), the channel handle (Instagram `@username`; WhatsApp display phone), the customer's phone digits, and the preview text of the latest public message.
- **Not searched.** Private notes, activity, older messages (P1 adds message-content search through a trigram or full-text index, doc 11 §9), customer notes and customer tags.
- **Normalisation.** Unicode NFKD, combining marks removed (diacritics), case-folded, trimmed, internal whitespace collapsed. The raw input is capped at `SEARCH_MAX_LENGTH = 100` (422 `validation_failed`, `fields.q`).
- **Minimum.** Normalised text needs at least `SEARCH_MIN_TEXT_LENGTH = 2` characters (422 below that). A query with no letters and at least `SEARCH_MIN_DIGITS = 3` digits matches phone digits as a substring. For example, "+91 98765" matches `919876543210`.
- **Matching.** Case-insensitive substring. `%`, `_` and `\` are escaped and matched literally. Parameterised ORM queries only (no raw SQL).
- **Ranking and composition.** Recency, the same as the default sort; no relevance score. Search composes with the tab and filters by AND, and counts are unaffected.
- Chatwoot's `q` is not used. It matches message content (including private notes) with unescaped `ILIKE`, drops the status filter, and duplicates rows through joins [V `app/finders/conversation_finder.rb:64, 126-134`; V-note research 02 §U4].

### 5.7 Empty and no-result states

| Condition                                               | State                  | Copy and action                                                                                        |
| ------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------ |
| No channel connected                                    | Connect empty state    | "Connect WhatsApp or Instagram", with CTA                                                              |
| Channels connected, zero conversations in the workspace | "No conversations yet" | none                                                                                                   |
| Tab empty, no search or filter                          | Tab empty state        | Unread: "Nothing unread". Needs Action: "Nothing needs action". Resolved: "No resolved conversations". |
| Search or filter applied, zero results                  | No results             | "No conversations match" with Clear search and filters; the tab stays                                  |
| No conversation selected (desktop)                      | Placeholder pane       | none                                                                                                   |

## 6. Reply window (D11)

### 6.1 Channel table

| Channel                              | Window basis                                                                                                                     | P0 length                                                                                                                                     | Free-form when open                   | Expired                                            | Server check                                   |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------- | ---------------------------------------------- |
| WhatsApp (Cloud)                     | Newest public customer message in the conversation (echoes and templates excluded) [V-note research 03 §F; analysis 03 §0.2 C12] | 24 h (Chatwoot constant [V `app/services/conversations/message_window_service.rb:27-28`]); verify with current Meta developer documentation   | text, media                           | Approved templates only (§6.5)                     | Before any Chatwoot call: `409 window_expired` |
| Instagram                            | Same                                                                                                                             | 24 h [V `message_window_service.rb:64`]; verify with current Meta developer documentation; the 7-day human-agent tag is out of MVP (D11, D23) | text, image, video, audio, file (D23) | Blocked with explanation (§6.6); no template in P0 | Same                                           |
| Any channel with no incoming message | none                                                                                                                             | none                                                                                                                                          | none                                  | WhatsApp: templates only. Instagram: blocked.      | Same                                           |

The anchor is the conversation, not the contact [V `app/services/conversations/message_window_service.rb:67-68`]. With D21 there is one conversation per contact inbox, so the two coincide in practice. Enterprise overrides `can_reply?` [ENT — do not copy]; SellerDesk does not read `can_reply`.

### 6.2 Basis and clock

- `basisAt` = `createdAt` of the newest public customer message in the conversation.
- In P0 this is Chatwoot's ingestion time. Meta's inbound timestamp is not mapped [V-note analysis 03 §0.2 C12]. The provider's true window end is therefore earlier than SellerDesk's computed end by the ingest lag `L`. The safety margin must cover `L` plus clock skew. Measuring `L` under load is spike S19 [S#] (analysis 03 U11; CR-12).
- Chatwoot's `can_reply` is not an input. It uses the same anchor with no margin, so SellerDesk's stricter check subsumes it [I].

### 6.3 Derivation (`window.ts`, sketch)

- `windowEndsAt = basisAt + 24 h` (raw end).
- `effectiveExpiresAt = windowEndsAt − INBOX_WINDOW_SAFETY_MARGIN_SECONDS` (default 300; contract §6.10). This is the deadline SellerDesk enforces and the value it returns as `WindowInfo.expiresAt` (CR-10).
- `WindowState`:
  - `not_applicable`: the channel type has no window in the table above. Reserved; no P0 channel produces it.
  - `expired`: `basisAt` is null, or `now ≥ effectiveExpiresAt`.
  - `closing_soon`: `now < effectiveExpiresAt` and `effectiveExpiresAt − now ≤ INBOX_WINDOW_CLOSING_SOON_SECONDS` (⚑ Q3; default 7200; CR-6).
  - `open`: otherwise.

```ts
// projection/window.ts — sketch
export type WindowConfig = { safetyMarginSeconds: number; closingSoonSeconds: number };

export function computeWindowInfo(input: {
  channelType: ChannelType;
  lastIncomingAt: Date | null;
  now: Date;
  config: WindowConfig;
}): WindowInfo;

export function allowsFreeFormSend(window: WindowInfo): boolean;
// true for open, closing_soon and not_applicable
```

`WindowInfo.expiresAt` is `effectiveExpiresAt` when a basis exists, otherwise `null`. Clients display it; they never compute window state from clocks (contract §7.4).

### 6.4 Send check order (server)

1. Authorisation and membership (`401`, `403`, `404`).
2. Channel status: `channel_disconnected` (`409`) before the window check.
3. Free-form only: `window_expired` (`409`) when `allowsFreeFormSend` is false. This runs before the outbox row is written, so no row is created.
4. Template only: the template must be in the cached list with status `APPROVED` (compared case-insensitively) and an exact name and language match, otherwise `template_not_approved` (`422`). Parameters must match the template's components, otherwise `template_params_invalid` (`422`).
5. Outbox row, then the provider call (D14).

A template send is allowed in any window state and does not move `basisAt`. Only customer messages do.

### 6.5 WhatsApp expired flow

- The composer switches to the template picker when the state is `expired`.
- The picker lists only `APPROVED` templates from `GET …/templates`. Status is compared case-insensitively [V-note research 03 §N6]. Templates are grouped by name, and each variant shows its language. The selection is an exact name and language pair.
- No conversation-language attribute exists in the projection, so the picker shows all approved variants by default (Q14). D17's "conversation's language" is an open question, not a rule.
- The template cache can be stale or truncated [V-note analysis 03 §0.2, research 03 §K.15]. A template Meta has since rejected fails at the provider with `provider_rejected`.

### 6.6 Instagram expired flow

- The composer is disabled with an explanation (i18n): replies are limited to a time window after the customer's last message. No product copy asserts Meta policy.
- Any free-form send, including attachments, returns `409 window_expired` without a Chatwoot call.

### 6.7 Boundary tests

Basis `B` = Jan 12 10:00:00 (UTC, illustrative). Margin 300 s. Closing band 7200 s. Effective end `E` = `B + 23:55:00` = Jan 13 09:55:00.

| Now            | State        | Free-form allowed | Why                                                               |
| -------------- | ------------ | ----------------- | ----------------------------------------------------------------- |
| `B + 21:54:59` | open         | yes               | `E − now = 7201 s`, outside the band                              |
| `B + 21:55:00` | closing_soon | yes               | `E − now = 7200 s`; band is inclusive                             |
| `B + 23:54:59` | closing_soon | yes               | One second before `E`                                             |
| `B + 23:55:00` | expired      | no                | `now = E`; margin reached                                         |
| `B + 23:59:59` | expired      | no                | Raw window still open for one more second; margin already applied |
| `B + 24:00:00` | expired      | no                | Raw end                                                           |

Skew and lag:

- **Lag within margin.** If the basis is 300 s after Meta's timestamp, the provider closes at `B + 23:55:00`, and `E` equals that. Safe by definition.
- **Lag over margin.** If `L = 330 s`, the provider closes at `B + 23:54:30`, but SellerDesk still allows until `B + 23:55:00`. Sends in that 30 s window fail at the provider. This is why `L` must be measured [S19]. Margin must be at least `L` plus skew.
- **Clock behind.** If SellerDesk's clock runs 30 s behind, it allows sends 30 s past `E`, which is still before the raw end `B + 24:00:00`. Safe.

### 6.8 Other rules

- An echo or a template send never moves `basisAt` (SEM-077).
- A customer message on an expired conversation moves `basisAt`, and the window opens again.
- HUMAN_AGENT (7-day) is out of MVP. The 7-day state is never returned, and any send that would need the tag is refused (D11, D23).
- Meta's window length, template approval rules and policy are verified against current Meta developer documentation (D24). This spec does not assert them.

## 7. Customer linking (D16)

### 7.1 Identity model

| Field         | WhatsApp                                                     | Instagram                             | Rule                                                                 |
| ------------- | ------------------------------------------------------------ | ------------------------------------- | -------------------------------------------------------------------- |
| Identity key  | `provider_contact_inbox_ref` (Chatwoot contact-inbox id)     | same                                  | One identity per contact inbox. Never keyed by `source_id` (D16).    |
| Reply address | `source_id` (phone digits or a BSUID)                        | `source_id` (IGSID)                   | Used only to send. Mutable; never an identifier.                     |
| Phone         | `wa_id` or `from` digits, stored as E.164 with `+`           | none                                  | Provider-supplied. Never taken from Instagram.                       |
| Aliases       | BSUID `user_id` and `parent_user_id` [V-note research 03 §G] | none                                  | Secondary identifiers on the same identity; never a second identity. |
| Display name  | profile name                                                 | profile name [V-note research 04 §3d] | Display only. The seller's name wins (R7).                           |
| Handle        | none                                                         | `@username`                           | Display only; mutable; never a link key.                             |

### 7.2 Rules

- **R1. No auto-created customers.** Ingest creates or updates a customer identity with `customer_id = null`. It does not create a `customers` row. Phone, email and address are seller-entered or explicitly linked (D16).
- **R2. Never link or merge by display name.** Two identities with the same name are two identities.
- **R3. No automatic link in P0.** A WhatsApp identity whose phone exactly equals one customer's phone is shown as a suggestion, not linked (Q8). A handle never links.
- **R4. Aliases.** A BSUID alias arriving on an existing identity updates its alias set. A new contact inbox creates a new identity. A possible duplicate is a hint only. There is no merge in P0.
- **R5. Phone normalisation.** Chatwoot normalises only Brazilian, Argentinian and Mexican numbers [V-note research 03 §G]. SellerDesk prefixes `+` to Meta digits and accepts 8–15 digits (heuristic [I]; library decision Q15). An Indian number (`+91` plus 10 digits) renders as "+91 98765 43210". Other numbers render as `+` and digits.
- **R6. Instagram.** No phone or email comes from Instagram. The IGSID is the identity key. The handle is display-only.
- **R7. Seller-entered data wins.** A provider name never overwrites a seller-entered customer name. Chatwoot overwrites a name only when it equals the phone [V-note research 03 §G]; SellerDesk applies the stricter rule.
- **R8. Placeholders are not data.** `Unknown (IG: …)`, a name equal to the phone, and a missing name count as no name (§1.7).

### 7.3 Unknown-customer state

`customer.id = null` in the list item and in the customer panel payload. The panel shows "Not linked" with the identity's display name and channel, and two actions: **Create customer** and **Link customer**. Phone and email are not shown from the identity. They appear only once a `customers` row is linked.

### 7.4 Actions

| Action                        | Effect                                                                                                    | Error                                                                              |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Create customer from identity | Creates a `customers` row with a seller-entered name (defaulted from the identity) and links the identity | `validation_failed` (422) when the name is missing                                 |
| Link to existing customer     | Sets `customer_id` on the identity                                                                        | `validation_failed` (422, `fields.customerId`) when the identity is already linked |
| Unlink                        | Sets `customer_id = null`. Keeps the identity, conversations and history.                                 | none                                                                               |

Customer edits follow the same role gate as other customer edits (role matrix, doc 19). Merging two customers is out of P0.

### 7.5 Name fallback chain (`customerDisplayName`)

1. The linked customer's name (seller-entered).
2. The identity's provider profile name, unless it is a placeholder (R8).
3. The channel handle (Instagram `@username`).
4. The formatted phone (§9.4), for WhatsApp.
5. The literal "Unknown customer" (i18n). A raw provider id is never shown.

## 8. Timeline composition

### 8.1 Items

- `TimelineItem.kind` is `message` (public messages, private notes, activity rows) or `event` (SellerDesk-owned rows from `conversation_timeline_events`).
- P0 event type: `order_draft_created`. Other commerce events (`invoice_shared`, `payment_recorded`) are P1 names proposed in CR-8.

### 8.2 Ordering

- Sort key: `(occurredAt, id)`. A message's `occurredAt` is its provider `createdAt`. An event's `occurredAt` is its SellerDesk write time. Both clocks are NTP-synced; any skew is [I] and small.
- The API returns newest first with the keyset cursor `{ t: occurredAt, id }` (contract §7.3). The client renders oldest at the top.
- Ties are broken by `id`. A message-before-event rank is a CR-8 option if product sees misordering.

### 8.3 Private notes

- Rendered inline with a distinct style and the label "Private note · not sent to the customer" (i18n). Customer notes live on a different surface (AGENTS §7).
- Never a preview, never unread, never needs-action, never window basis, never searched (§2.1, §5.6).
- No delivery tick. Never sent to a channel [V-note analysis 02 §6.7].

### 8.4 Activity rows

Chatwoot activity messages arrive only through reconciliation (§1.5). They render as centred system rows with the provider text, escaped and capped at 200 characters. They are not counted anywhere.

### 8.5 Order draft card

- A `conversation_timeline_events` row of type `order_draft_created`, written by the orders module through the inbox service (contract §9). It is staff-only.
- Label: "Order draft · not sent to the customer" (i18n). It shows the item count and total (§9.3) and links to the order.
- It never implies a send. It has no delivery tick, is never a preview, does not move `last_message_at`, and has no outbox row. A separate text message is the only customer-visible content. In the mockup the card is the timeline event, and the adjacent text is the message that was sent (18a §2 row 12).

## 9. Formatting

### 9.1 Time zone

- Storage is UTC `timestamptz` (contract §6.1).
- Display uses the workspace timezone, default `Asia/Kolkata` (CR-5). Day boundaries for labels, separators and `from`/`to` filters use it.
- A future timestamp (clock skew) renders as "now", never "Tomorrow".

### 9.2 Relative labels

| Context              | Same day                 | Yesterday   | Same year | Other year    |
| -------------------- | ------------------------ | ----------- | --------- | ------------- |
| List row time        | `h:mm AM/PM`             | "Yesterday" | `MMM d`   | `MMM d, yyyy` |
| Thread day separator | "Today"                  | "Yesterday" | `MMM d`   | `MMM d, yyyy` |
| Customer since       | `MMM yyyy` in every case |             |           |               |

### 9.3 Money (INR)

- Orders store integer minor units (paise) (contract §6.1). The inbox stores no money.
- `formatInrMinor(paise)` rejects non-integers and negatives (fail visibly). It converts to rupees and formats with the `₹` symbol and Indian digit grouping: `₹1,499`, `₹1,00,000`. Decimals appear only when paise are not a multiple of 100: `149950` → `₹1,499.50`.
- The client display uses the same function. The server returns integers.

### 9.4 Names, phones and handles

- Avatar initials (Q16: images are not stored): the first letter of the first two words, uppercase. An empty name shows "?".
- Phone: R5 (§7.2).
- Handle: `@` followed by the username. An Instagram account with no username shows no handle.

### 9.5 Truncation and limits

- List name and preview: one line with an ellipsis. The list name is capped at 60 characters. The stored preview is capped at 120 characters (§2.4).
- Thread text wraps and is not truncated in P0.
- Search input is capped at 100 characters (§5.6).

## 10. Test matrix

Each case is a GIVEN / WHEN / THEN row with an ID (`SEM-nnn`) that tasks reference. Every THEN asserts exact values. The client display functions run the same cases for parity. Projection functions are unit-tested; the API cases and the §5.3 fixture also run against the database.

### 10.1 Status (SEM-001 to SEM-009)

| ID      | GIVEN                                            | WHEN                                   | THEN                                                                                                                     |
| ------- | ------------------------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| SEM-001 | open conversation                                | seller resolves                        | status `resolved`; `last_resolved_at` = adapter response time; manual flag `false`; explicit status sent, not the toggle |
| SEM-002 | resolved conversation                            | resolve sent again                     | HTTP 200 with the same state; no provider call; no event                                                                 |
| SEM-003 | resolved conversation                            | seller reopens                         | status `open`; Chatwoot assignee is the caller's agent identity (Q12 documented)                                         |
| SEM-004 | resolved conversation; lock on                   | customer message arrives               | same conversation id; status `open`; `last_incoming_at` = message time; no new conversation                              |
| SEM-005 | snoozed conversation                             | customer message arrives               | status `open`                                                                                                            |
| SEM-006 | reopen whose three webhooks arrive in any order  | all applied                            | final status, `needs_action_auto` and `last_incoming_at` equal the in-order result                                       |
| SEM-007 | stored snapshot with `updated_at = T`            | snapshot with `updated_at < T` arrives | ignored; stored row unchanged                                                                                            |
| SEM-008 | resolved conversation with no SellerDesk command | reconcile observes it                  | `drift_found{kind="unexpected_resolve"}` recorded; status stays as Chatwoot reports                                      |
| SEM-009 | blocked Chatwoot contact                         | inbound dropped                        | no inbound row; conversation stays `resolved`; no muted state; excluded from Needs Action                                |

### 10.2 Messages (SEM-010 to SEM-026)

| ID      | GIVEN                                                                | WHEN             | THEN                                                                                                                             |
| ------- | -------------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| SEM-010 | Chatwoot incoming public message                                     | mapped           | direction `incoming`; origin `customer`; counts as a customer message                                                            |
| SEM-011 | private seller note is the latest outgoing message                   | list built       | preview, `last_message_at`, unread and needs-action ignore it                                                                    |
| SEM-012 | outgoing message with `external_echo`                                | mapped           | origin `native_echo`; no sender; no tick; counts as an answer                                                                    |
| SEM-013 | activity row from reconcile                                          | rendered         | centred system row; never a preview                                                                                              |
| SEM-014 | `is_unsupported` message                                             | previewed        | kind `unsupported`; preview "Unsupported message"                                                                                |
| SEM-015 | deleted incoming message after the last read                         | thread renders   | "Message deleted" placeholder; attachments hidden; conversation still unread                                                     |
| SEM-016 | WhatsApp image with a caption; image without one                     | previewed        | caption; "Photo"                                                                                                                 |
| SEM-017 | status `failed`, then `read`                                         | applied          | `read`                                                                                                                           |
| SEM-018 | status `delivered`, then a late `sent`                               | applied          | `delivered`                                                                                                                      |
| SEM-019 | status `sent`, then `failed` with an error code                      | applied          | `failed`; code stored; Retry offered only if no `delivered` or `read` was observed                                               |
| SEM-020 | Instagram seller message `delivered`, then `read`                    | ticks render     | single grey tick both times; WhatsApp `delivered` shows double grey and `read` shows double blue                                 |
| SEM-021 | outbox `sending`; webhook carrying the correlation key arrives first | applied          | one message row; provider ref linked; outbox `sent`                                                                              |
| SEM-022 | outbox `sending` older than the stale threshold                      | outbox loop runs | `abandoned` (client "Not confirmed"); a later read finding the key sets `sent`                                                   |
| SEM-023 | provider 5xx on send                                                 | API responds     | HTTP 202 with `status: sending`; no `failed`; no second provider call                                                            |
| SEM-024 | provider 4xx refusal                                                 | recorded         | `failed` with a safe code; Retry reuses the row; with no provider ref, Retry creates one message with the same `clientMessageId` |
| SEM-025 | `message_updated` before `message_created`                           | both applied     | one row; created fields filled; no regression                                                                                    |
| SEM-026 | same `message_created` delivered twice                               | applied          | one row                                                                                                                          |

### 10.3 Unread (SEM-027 to SEM-035)

| ID      | GIVEN                                                               | WHEN                  | THEN                                                  |
| ------- | ------------------------------------------------------------------- | --------------------- | ----------------------------------------------------- |
| SEM-027 | member joined `J`; customer message before `J`; never opened        | computed              | `hasUnread = false`; `unreadCount = 0`                |
| SEM-028 | customer message after `J`; never opened                            | computed              | `hasUnread = true`; count of messages since `J`       |
| SEM-029 | `last_read_at` equals `last_incoming_at`                            | computed              | `hasUnread = false` (strict comparison)               |
| SEM-030 | visible selected conversation; `throughMessageId = m`               | read posted           | `last_read_at = m.createdAt`; `forced_unread = false` |
| SEM-031 | no `throughMessageId`; `last_incoming_at` ahead of the server clock | read posted           | `last_read_at = last_incoming_at`; not unread         |
| SEM-032 | thread deselected 500 ms after opening                              | debounce fires        | no read request                                       |
| SEM-033 | seller marks unread on the open thread                              | thread stays selected | no auto-read until the selection changes              |
| SEM-034 | forced unread; no incoming after the cursor                         | computed              | `hasUnread = true`; `unreadCount = 1`                 |
| SEM-035 | 150 customer messages since the cursor                              | badge computed        | `unreadCount = 99`, displayed "99+"                   |

### 10.4 Needs Action (SEM-036 to SEM-050)

| ID      | GIVEN                                                           | WHEN         | THEN                                                                                                        |
| ------- | --------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------- |
| SEM-036 | customer message, then seller text reply                        | computed     | `needs_action_auto = false`                                                                                 |
| SEM-037 | customer message, then echo                                     | computed     | `needs_action_auto = false`                                                                                 |
| SEM-038 | customer message, then seller template                          | computed     | `needs_action_auto = false` (Q2)                                                                            |
| SEM-039 | customer message, then bot reply                                | computed     | `needs_action_auto = false` (Q1)                                                                            |
| SEM-040 | customer message, then private note only                        | computed     | `needs_action_auto = true`                                                                                  |
| SEM-041 | agent-created conversation with only a private note or template | computed     | `needs_action_auto = false`; no `waiting_since_mismatch` drift (§4.5 rows 4 and 6 are expected divergences) |
| SEM-042 | customer message, then resolve                                  | computed     | `needs_action_auto = false`; manual flag cleared                                                            |
| SEM-043 | customer message, then resolve, then reopen with no reply       | computed     | `needs_action_auto = false` (§4.5 row 16)                                                                   |
| SEM-044 | resolved conversation; customer writes                          | applied      | status `open`; `needs_action_auto = true`                                                                   |
| SEM-045 | snoozed conversation with a waiting customer                    | listed       | not in Needs Action; in it after wake                                                                       |
| SEM-046 | manual flag on an open conversation; seller replies later       | computed     | in Needs Action; reason `manual`; flag still set                                                            |
| SEM-047 | `PUT needs-action {value:true}` on a resolved conversation      | received     | 422 `validation_failed`, `fields.status`                                                                    |
| SEM-048 | two customer messages, no reply                                 | computed     | `needs_action_auto = true`; `last_incoming_at` = second message                                             |
| SEM-049 | customer message and answer with equal provider times           | computed     | `needs_action_auto = false` (tie answered)                                                                  |
| SEM-050 | answer event applied before its incoming event                  | both applied | `needs_action_auto = false`; same as in-order                                                               |

### 10.5 Tabs, counts and filters (SEM-051 to SEM-061)

| ID      | GIVEN                                           | WHEN                | THEN                                                |
| ------- | ----------------------------------------------- | ------------------- | --------------------------------------------------- |
| SEM-051 | §5.3 fixture                                    | counts read for M   | `{all: 12, unread: 4, needsAction: 6, resolved: 1}` |
| SEM-052 | §5.3 fixture                                    | Unread listed       | C02, C07, C06, C09, in that order                   |
| SEM-053 | §5.3 fixture                                    | Needs Action listed | C08, C12, C02, C03, C05, C10, in that order         |
| SEM-054 | §5.3 fixture                                    | All listed          | includes C06 (resolved) and C07 (snoozed)           |
| SEM-055 | search "sharma" on the Unread tab               | listed              | no results; no-results state (C01 is not unread)    |
| SEM-056 | channel = WhatsApp; tab Needs Action            | listed              | C08, C02, C10, in that order                        |
| SEM-057 | search query applied                            | counts read         | counts equal the unfiltered values                  |
| SEM-058 | `assigneeId` in P0                              | requested           | 422 `validation_failed`                             |
| SEM-059 | `lastMessageAt` Jan 12 23:30 IST; `to = Jan 12` | filtered            | included (workspace timezone)                       |
| SEM-060 | two conversations with equal `lastMessageAt`    | sorted              | higher id first                                     |
| SEM-061 | workspace with channels and zero conversations  | All shown           | "No conversations yet", not a no-results state      |

### 10.6 Search (SEM-062 to SEM-067)

| ID      | GIVEN                                            | WHEN            | THEN                                                |
| ------- | ------------------------------------------------ | --------------- | --------------------------------------------------- |
| SEM-062 | customer "Priyá Sharmá"                          | q = "priya"     | match (diacritics folded)                           |
| SEM-063 | phone digits 919876543210                        | q = "+91 98765" | match on digits                                     |
| SEM-064 | q = "a"                                          | submitted       | 422 `validation_failed`, `fields.q`                 |
| SEM-065 | customers "50% Off Store" and "Priya"            | q = "%"         | only "50% Off Store" matches; `%` is not a wildcard |
| SEM-066 | private note contains "refund"                   | q = "refund"    | no match                                            |
| SEM-067 | "refund" appears only in an older public message | q = "refund"    | no match in P0                                      |

### 10.7 Reply window (SEM-068 to SEM-081)

| ID      | GIVEN                                                                | WHEN                         | THEN                                                                               |
| ------- | -------------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------- |
| SEM-068 | WhatsApp basis `B`                                                   | now = `B + 21:54:59`         | `open`; free-form allowed                                                          |
| SEM-069 | basis `B`                                                            | now = `B + 21:55:00`         | `closing_soon`; free-form allowed                                                  |
| SEM-070 | basis `B`                                                            | now = `B + 23:55:00`         | `expired`; free-form returns 409 `window_expired`; no outbox row; no Chatwoot call |
| SEM-071 | basis `B`                                                            | now = `B + 23:59:59`         | `expired`                                                                          |
| SEM-072 | WhatsApp conversation with no incoming message                       | listed                       | `expired`; `expiresAt = null`; template picker offered                             |
| SEM-073 | Instagram conversation, expired                                      | free-form or attachment sent | 409 `window_expired`; no Chatwoot call                                             |
| SEM-074 | WhatsApp, expired; APPROVED template with matching name and language | sent                         | accepted; basis unchanged                                                          |
| SEM-075 | template status "approved" (lower case)                              | validated                    | accepted                                                                           |
| SEM-076 | template status PENDING                                              | sent                         | 422 `template_not_approved`                                                        |
| SEM-077 | echo at `B + 5 h`                                                    | computed                     | basis and expiry unchanged                                                         |
| SEM-078 | expired conversation; customer message at `B + 25 h`                 | applied                      | basis moves; state `open`                                                          |
| SEM-079 | disconnected channel; expired window                                 | sent                         | `channel_disconnected` (409), checked before the window                            |
| SEM-080 | HUMAN_AGENT enabled in configuration                                 | window computed              | the 7-day state is never returned                                                  |
| SEM-081 | measured ingest lag `L = 330 s`; margin 300 s                        | spike check (S19)            | fails: margin must be at least `L` plus skew                                       |

### 10.8 Customer linking (SEM-082 to SEM-090)

| ID      | GIVEN                                                         | WHEN                 | THEN                                                           |
| ------- | ------------------------------------------------------------- | -------------------- | -------------------------------------------------------------- |
| SEM-082 | two identities named "Priya"                                  | ingested             | no automatic link                                              |
| SEM-083 | WhatsApp identity whose phone equals one customer's phone     | ingested             | suggestion only; `customer_id` null (Q8)                       |
| SEM-084 | Instagram handle equal to a customer's handle                 | ingested             | no link                                                        |
| SEM-085 | Chatwoot name "Unknown (IG: 1784…)"; handle "@priya.s"        | displayed            | "@priya.s"; the raw id never appears                           |
| SEM-086 | seller-entered customer name; different provider profile name | profile refresh      | seller's name unchanged                                        |
| SEM-087 | identity linked to customer A                                 | linked to customer B | 422 `validation_failed`; unlink first                          |
| SEM-088 | identity unlinked                                             | done                 | identity, conversations and history kept; `customer_id = null` |
| SEM-089 | WhatsApp BSUID alias on an existing contact inbox             | ingested             | same identity; alias recorded; no second identity              |
| SEM-090 | Instagram identity without a linked customer                  | panel loads          | "Not linked"; no phone or email shown                          |

### 10.9 Formatting and timeline (SEM-091 to SEM-096)

| ID      | GIVEN                                     | WHEN           | THEN                                                |
| ------- | ----------------------------------------- | -------------- | --------------------------------------------------- |
| SEM-091 | message at 23:30 IST yesterday            | list labelled  | "Yesterday"                                         |
| SEM-092 | message from last year                    | labelled       | `MMM d, yyyy`                                       |
| SEM-093 | paise 149900, 149950 and 10000000         | formatted      | "₹1,499", "₹1,499.50", "₹1,00,000"                  |
| SEM-094 | 200-character preview with newlines       | stored         | at most 120 characters; whitespace collapsed        |
| SEM-095 | `order_draft_created` event               | thread renders | staff-only label; no tick; not in `last_message_at` |
| SEM-096 | message and event with equal `occurredAt` | ordered        | deterministic by id                                 |

## 11. Open questions and contract change requests

### 11.1 Open questions

⚑ marks a policy choice that needs product sign-off. Each has a default that this spec applies until it is decided.

| Q    | Question                                                                | Default in this spec                                                                                               | Why this default                                                                                                                                              |
| ---- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1 ⚑ | Does a bot reply count as answered (clears needs action)?               | Yes                                                                                                                | Bots are not in MVP. A bot-only reply should not keep a conversation in the seller's queue. Revisit when automations land.                                    |
| Q2 ⚑ | Does a seller-sent template clear needs action?                         | Yes                                                                                                                | Chatwoot's `waiting_since` does not clear on templates (§4.5 row 7). The seller did respond, and a template is the only way to answer once the window closes. |
| Q3 ⚑ | `closing_soon` threshold                                                | 2 hours before the effective end (7200 s)                                                                          | Long enough to act in one working session, short enough not to fire all day.                                                                                  |
| Q4 ⚑ | Snooze semantics                                                        | P0: no snooze UI. P1: a customer message wakes a snooze (mirrors T4) and the wake time is SellerDesk-owned (§1.4). | Matches the provider's behaviour and avoids a silent wait.                                                                                                    |
| Q5 ⚑ | Are tabs overlapping views or a partition of All?                       | Overlapping views (D10). The mockup's 24 + 16 + 84 = 124 is illustrative.                                          | Unread is status-independent (AGENTS §7).                                                                                                                     |
| Q6   | Does All include resolved and snoozed?                                  | Yes (D10)                                                                                                          | Chatwoot's `status=all` does the same [V-note 12 claim 12].                                                                                                   |
| Q7   | Do counts follow filters and search?                                    | No. Tab badges are workspace-wide.                                                                                 | The counts endpoint takes no filters, and badges stay stable.                                                                                                 |
| Q8 ⚑ | Auto-link an identity whose phone exactly equals one customer's phone?  | No; suggestion only (R3)                                                                                           | D16 permits linking by a reliable identifier, so this is the stricter choice. A wrong link is costly to undo.                                                 |
| Q9 ⚑ | Retry an `abandoned` send, which may already have reached the customer? | Allowed behind a confirmation whose copy says it may already have been sent                                        | The customer may never have received it. The seller decides.                                                                                                  |
| Q10  | Preview word for audio: "Audio" or "Voice message"?                     | "Audio" (no voice flag is available)                                                                               | The mockup copy (18a §3) implies voice notes. A flag needs provider confirmation.                                                                             |
| Q11  | May all members see all conversations in P0?                            | Yes                                                                                                                | There is no assignment or team until P1.                                                                                                                      |
| Q12  | Accept Chatwoot's assignee side effect on reopen (T2)?                  | Accepted and documented. P1 assignment must reconcile it.                                                          | Avoids a second provider call and the race it would create.                                                                                                   |
| Q13  | Does a mark-unread with no new messages show a count of 1?              | Yes                                                                                                                | Keeps the badge truthful for an explicit mark-unread.                                                                                                         |
| Q14  | Does the template picker filter by conversation language (D17)?         | No; show all APPROVED variants                                                                                     | The projection has no conversation-language field.                                                                                                            |
| Q15  | Phone validation: a library, or the 8–15-digit heuristic (R5)?          | Heuristic                                                                                                          | A new dependency needs an explicit architecture decision first (AGENTS §2).                                                                                   |
| Q16  | Avatars: copy to storage, or initials only?                             | Initials only                                                                                                      | Meta CDN URLs expire [V-note research 04 §3h]. Copying is a D13-style decision.                                                                               |

Spikes that gate this spec: **S19** (measure ingest lag `L` and set the margin, §6.2, SEM-081; CR-12), **S7** (past `snoozed_until` through the API, T5, §1.4), **S4** (arrival order versus commit order, §1.5 and SEM-006), **S15** (correlation key round-trip, §2.7 and SEM-021), **S16** (Liquid escaping, doc 10 D14), and **S10** (flood guard, §2.7).

### 11.2 Contract change requests

Each request is a proposal. None renames an existing contract name. Until a request is accepted, this spec uses the proposed name.

| ID    | Proposal                                                                                                                                                                                                                                           | Reason                                                                                                                                        | Affected docs                                        |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| CR-1  | `POST …/conversations/:id/read` accepts an optional body `{ throughMessageId }`. The server sets `last_read_at` to that message's `createdAt`. Without it, the server uses `max(serverNow, lastIncomingAt)`. The value never moves backwards.      | Avoids SellerDesk-vs-Chatwoot clock skew and the race with messages that arrive after the render (§3.2–§3.4). Changes doc 11 F3.              | 11 (F3, §6.4); 14 (contract); 16 (mark-read trigger) |
| CR-2  | Name the Needs Action time columns on `inbox_conversations`: `last_incoming_at`, `last_answered_at`, `last_resolved_at`. The flags `needs_action_auto` and `needs_action_manual` keep their D9 names.                                              | Makes the rule order-independent and recomputable without scanning messages (§4.2).                                                           | 11 (§6.2); 13 (DDL)                                  |
| CR-3  | Add `origin` to `inbox_messages` and `InboxMessage`: `customer · seller · native_echo · automation · system`.                                                                                                                                      | `direction` cannot separate seller messages from echoes. Needed for needs-action, ticks and labels (§2.1).                                    | 11 (§6.3); 13; 14                                    |
| CR-4  | Add `needsActionReason: NeedsActionReason \| null` to `InboxConversationListItem`.                                                                                                                                                                 | The enum exists in §6.3 but no DTO field carries it (§4.1).                                                                                   | 11 (§6.6); 14; 18                                    |
| CR-5  | Add `workspaces.timezone` (IANA name, default `Asia/Kolkata`).                                                                                                                                                                                     | Labels, day separators and date filters need a workspace zone (§9.1).                                                                         | 11 (§6.2); 13; 14                                    |
| CR-6  | Add config names `INBOX_WINDOW_CLOSING_SOON_SECONDS` (default 7200) and `INBOX_OUTBOX_STALE_AFTER_SECONDS` (default 120).                                                                                                                          | Both are behavioural thresholds used in this spec and absent from §6.10 (§2.7, §6.3).                                                         | 11 (§6.10); 14; 17; 18                               |
| CR-7  | Send semantics: an ambiguous outcome returns `202` with `status: sending` rather than an error; `abandoned` means stale and unconfirmed and can return to `sent`; add `delivered_observed` to the message projection; retry rules as in §2.6–§2.7. | Matches D14 (never re-create on timeout). The contract names the states but not their rules.                                                  | 11 (§6.3, §6.5, §8); 14; 16                          |
| CR-8  | Timeline: name the event types (`order_draft_created` in P0; `invoice_shared` and `payment_recorded` in P1). Order `TimelineItem` by `(occurredAt, id)`. Optional: add a message-before-event rank to the cursor if product needs it.              | `conversation_timeline_events` kinds are not enumerated in the contract (§8.1, §8.2).                                                         | 11 (§6.2, §6.6); 13; 14                              |
| CR-9  | Add `projection/unread.ts` and `projection/tabs.ts` to the layout in §5.                                                                                                                                                                           | These pure functions are missing from the contract's file list. They are shared with client parity tests.                                     | 11 (§5); 14                                          |
| CR-10 | State that `WindowInfo.expiresAt` is the effective deadline (basis + 24 h − margin), and that it is `null` when there is no basis.                                                                                                                 | D11 gives the raw formula, and the margin is applied at decision time. The returned value must equal the enforced value.                      | 10 (D11 wording); 11 (§6.6); 14                      |
| CR-11 | Clarify `unreadCount` (§6.6): the API returns `min(99, count)`, and 99 means "99 or more".                                                                                                                                                         | The contract comment says "capped 99" without the display rule (§3.1).                                                                        | 11 (§6.6); 14; 18                                    |
| CR-12 | Record spike S19 in doc 10 §5. Set `INBOX_WINDOW_SAFETY_MARGIN_SECONDS` (contract §6.10, default 300) only after S19 measures the ingest lag `L`. The margin must be at least `L` plus clock skew (§6.2, SEM-081).                                 | The default is a guess until the lag is measured. A margin below `L` lets SellerDesk allow sends that the provider has already closed (§6.7). | 10 (§5); 11 (§6.10)                                  |
