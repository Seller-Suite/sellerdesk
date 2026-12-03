# 02 — Chatwoot conversations, messaging and events

> **Status: ANALYSIS — derived from Chatwoot v4.20.2 @ 1d5c836c8f; nothing executed**

This document analyses how Chatwoot v4.20.2 handles conversation lifecycle, read and waiting state, list and search, assignment, messages, events, outbound webhooks, scheduled jobs and reconciliation primitives. It is an input to the Unified Inbox plan. It makes no decisions. Decisions live in `10-architecture-decisions.md` (the decision register, "D-IDs"), and this file cross-references them by ID.

- **Checkout:** `/Users/p0m072g/Documents/chatwoot`, branch `develop`, HEAD `1d5c836c8f`. All `path:line` references are to that tree.
- **Source precedence:** the corrections in `tmp/sellerdesk-research/12-verification.md` win over research notes 01, 02 and 05. Those notes were used as pointers. Claims re-read in this pass are marked `Y` in the evidence index (Appendix A).
- **Evidence tags:**
  - **[V]** verified in code at `path:line`, either in this pass or by note 12 (see Appendix A).
  - **[I]** inferred from code or Rails semantics; not executed.
  - **[S#]** needs the runtime spike numbered in doc 10 §5. Proposed spikes SP-1 to SP-5 are listed in §12 and are not in doc 10 §5.
- **Enterprise rule:** any reference under `enterprise/` is commercially licensed and is tagged **[ENT — do not copy]**. Such behaviour is recorded for awareness only. The CE-only build (D2) excludes it.

**Contents:** 1 Key findings · 2 Conversation lifecycle · 3 Unread and waiting · 4 List, filter and search · 5 Assignment, priority, labels and participants · 6 Messages · 7 Events and outbound webhooks · 8 ActionCable (comparison) · 9 Scheduled jobs that touch an inbox · 10 Reconciliation primitives and their limits · 11 Implications for SellerDesk · 12 Open items and spikes · Appendix A Evidence index

## 1. Key findings

1. **Conversation identity on the wire is `display_id`**, a per-account integer, not the internal id. Account-scoped routes address conversations by `display_id`, and the unique key is `(account_id, display_id)` [V `app/presenters/conversations/event_data_presenter.rb:8`; V `db/schema.rb:1063`, note 12 claim 13].
2. **Account webhooks have 15 subscribable events, no retry, a 5 s default timeout, no ordering, and no delivery log.** The delivery id is minted per enqueue, so it is not an event id [V `app/models/webhook.rb:33-36`; V `lib/webhooks/trigger.rb:26-37`; V `app/listeners/webhook_listener.rb:140-142`].
3. **Message webhooks embed the whole conversation**, including `conversation.contact_inbox.pubsub_token`. Redaction therefore applies to `message_*` and typing payloads, not only to conversation events [V `app/models/message.rb:216`; V `app/presenters/conversations/event_data_presenter.rb:7`].
4. **`conversation_updated` does not fire for `last_activity_at`, `unread_count`, `updated_at` or the last-seen columns.** A projection built from webhooks alone goes stale on these fields [V `app/models/conversation.rb:363-366`; V `app/models/concerns/conversation_message_activity.rb:22-36`].
5. **Message status has no delta read.** `message_updated` carries no `changed_attributes`, the message routes have no `show`, and `after=` cannot see a status change. The only REST catch-up is re-reading a window [V `config/routes.rb:212`; V `app/listeners/webhook_listener.rb:35-43`].
6. **`waiting_since` is set on every new conversation, including agent-created ones.** It is cleared silently on resolve, is `0` in JSON when unset, and is not filterable [V `app/models/conversation.rb:311-313`; V `app/models/conversation.rb:294-301`; V `app/presenters/conversations/event_data_presenter.rb:19`].
7. **Read state is one shared, silent, throttled cursor per conversation.** The `unread` endpoint can move it backwards for everyone, and the Chatwoot unread count stops at 10 [V `app/controllers/api/v1/accounts/conversations_controller.rb:113-132`; V `app/models/conversation.rb:73`].
8. **Two Chatwoot timers can change state without a SellerDesk action.** Snooze wake-up only reaches snoozes within three days of `snoozed_until`. Auto-resolve, by default, also resolves conversations where the customer is still waiting [V `app/jobs/conversations/reopen_snoozed_conversations_job.rb:5`; V note 12 claim 14].
9. **`source_id` on an outgoing message suppresses the provider send** on WhatsApp, Instagram, Facebook and the other `Base::SendOnChannelService` channels [V `app/services/base/send_on_channel_service.rb:46-51`]. D14 already forbids setting it.
10. **Liquid is rendered on every outgoing and template message at create**, including API sends. Only backtick code spans are protected [V `app/models/concerns/liquidable.rb:5-7, 26-39, 64-68`].
11. **WhatsApp's closed-window send is failed asynchronously, not rejected at the API.** Instagram's window is advertised by `can_reply` but not enforced on send [V `app/services/whatsapp/send_on_whatsapp_service.rb:15-17`; V `app/services/instagram/base_send_service.rb:10-15`].
12. **Agent message reads include private notes and activity messages** unless the caller passes `filter_internal_messages` [V `app/finders/message_finder.rb:19-23`; V `app/controllers/api/v1/accounts/conversations/messages_controller.rb:4-6`].

## 2. Conversation lifecycle

### 2.1 Statuses and creation

| Value      | Int | Set by                                                                   | Tag                                                                                             |
| ---------- | --- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `open`     | 0   | Column default; `toggle_status`; incoming message on snoozed or resolved | [V] `app/models/conversation.rb:92`                                                             |
| `resolved` | 1   | Resolve, auto-resolve, mute; creation when the contact is blocked        | [V] `conversation.rb:92, 328`                                                                   |
| `pending`  | 2   | Creation when the inbox has an active bot; bot-to-open toggles           | [V] `conversation.rb:332, 339-341`                                                              |
| `snoozed`  | 3   | `toggle_status` with `status=snoozed`                                    | [V] `conversation.rb:92`; `app/controllers/api/v1/accounts/conversations_controller.rb:176-179` |

- Priority enum: `low` 0, `medium` 1, `high` 2, `urgent` 3, nullable [V `conversation.rb:93`].
- Creation rule order: blocked contact gives `resolved`; a campaign goes through `handle_campaign_status`; an active-bot inbox gives `pending`; otherwise `open` [V `conversation.rb:327-345`].
- `waiting_since = created_at` is set for every new conversation, whatever its origin [V `conversation.rb:145, 311-313`].

### 2.2 Transitions and side effects

| Trigger                                 | Resulting status                           | Side effects                                                                                                                                                                                                                                                                  | Tag |
| --------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| `POST toggle_status`, no `status` param | open → resolved; pending or snoozed → open | Model toggle [V `conversation.rb:178-183`]. If the result is open and the caller is a `User`, `handle_human_open` sets `assignee = Current.user` (when `Current.user.agent?`) and clears `ai_assignee` [V `conversations_controller.rb:93, 181-187`; `agent?` definition [I]] | [V] |
| `POST toggle_status` with `status=X`    | X                                          | `snoozed_until` parsed from params; `ensure_snooze_until_reset` clears it unless snoozed [V `conversations_controller.rb:176-179`; `conversation.rb:303-305`]. Then `save!` [V `conversations_controller.rb:88-89`]. Same `handle_human_open` check                           | [V] |
| `POST toggle_status` as bot handoff     | open (from pending)                        | `bot_handoff!` sets `waiting_since` if blank [V `conversations_controller.rb:85-86`; note 12 claim 9]                                                                                                                                                                         | [V] |
| Incoming customer message on snoozed    | open                                       | `conversation.open!` [V `app/models/message.rb:464`]                                                                                                                                                                                                                          | [V] |
| Auto-resolve                            | resolved                                   | `ResolutionJob` calls `toggle_status` [V `app/jobs/conversations/resolution_job.rb:12`]                                                                                                                                                                                       | [V] |
| `mute!`                                 | resolved; contact blocked                  | `resolved!`, `contact.update(blocked: true)`, activity message [V `app/models/concerns/conversation_mute_helpers.rb:4-9`]                                                                                                                                                     | [V] |
| Snooze wake-up job                      | open                                       | `open!` on each match [V `app/jobs/conversations/reopen_snoozed_conversations_job.rb:5`]                                                                                                                                                                                      | [V] |

### 2.3 Reopen rules and conversation selection

| Condition                                                                     | Outcome                                                                     | Tag                                                                      |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Incoming message, conversation resolved, inbox has an active bot              | `pending`                                                                   | [V] `message.rb:483-484`                                                 |
| Incoming message, conversation resolved, `Channel::Api` inbox                 | `open`; `Current.executed_by` set to the contact when a contact reopened it | [V] `message.rb:485-487, 493-495`                                        |
| Incoming message, conversation resolved, other channels                       | `open`                                                                      | [V] `message.rb:488-489`                                                 |
| Incoming message, conversation pending                                        | No change; pending is not reopened by messages                              | [V] `message.rb:460-466`                                                 |
| Any message on a muted contact                                                | Incoming messages do not reopen; `reopen_conversation` returns early        | [V] `message.rb:461`                                                     |
| Outgoing message                                                              | Never reopens (`return unless incoming?`)                                   | [V] `message.rb:462`                                                     |
| New conversation for a blocked contact                                        | Created `resolved`                                                          | [V] `conversation.rb:328`                                                |
| API create, inbox `lock_to_single_conversation`                               | Attaches to `contact_inbox.conversations.last` whatever its status          | [V] `app/builders/conversation_builder.rb:10-14`                         |
| Widget send to a resolved conversation, `allow_messages_after_resolved` false | HTTP 403                                                                    | [V] `app/controllers/api/v1/widget/messages_controller.rb:50-55`         |
| Inbox defaults (`lock` false, `allow_messages_after_resolved` true)           | Defaults                                                                    | [I] note 02 §1.2 (`inbox.rb:8, 19` not re-read). D21 pins `lock` to true |
| Captain reopen override                                                       | **[ENT — do not copy]** `enterprise/app/models/enterprise/message.rb:41-47` | [I] note 02 §1.2                                                         |

### 2.4 Snooze

- **Set:** `toggle_status` with `status=snoozed` and `snoozed_until` [V `conversations_controller.rb:87-89, 176-179`].
- **Cadence:** `trigger_scheduled_items_job` runs every 5 minutes (`config/schedule.yml:17-20`) and enqueues `Conversations::ReopenSnoozedConversationsJob` on queue `low` [V `app/jobs/trigger_scheduled_items_job.rb:12`].
- **Selection:** `status = snoozed AND snoozed_until BETWEEN (now − 3 days) AND now`, with `find_each(batch_size: 100, &:open!)` and no batch cap [V `app/jobs/conversations/reopen_snoozed_conversations_job.rb:5`].
- **Consequences:**
  - A snooze within three days of `snoozed_until` wakes on the next 5-minute tick [I].
  - A `snoozed_until` more than three days in the past is never selected, so the conversation stays `snoozed` [V by the query; **[S7]** for the API path].
  - A `snoozed_until` of `NULL` is never selected [I, SQL semantics].
  - Whether the API accepts a past `snoozed_until` is not confirmed; `parse_date_time` was not inspected [S7].
  - Snooze does not clear `waiting_since`; there is no clear path [I].
- **Projection note:** a snoozed conversation re-enters Needs Action only when it wakes (D9, D10).

### 2.5 Auto-resolve

- **Scheduler:** `Account::ConversationsResolutionSchedulerJob` runs on `AUTO_RESOLVE_CRON`, default `*/5 * * * *`, queue `scheduled_jobs` [V `config/schedule.yml:23-26`; V `app/jobs/account/conversations_resolution_scheduler_job.rb:2, 5-6`].
- **Eligible accounts:** `Account.with_auto_resolve`, that is `auto_resolve_after` set [V `app/models/account.rb:57, 118`; note 12 claim 14].
- **Per account:** one `ResolutionJob` on queue `low` [V `resolution_job.rb:2`].
- **Scope:**
  - Default: `open` AND `last_activity_at < now − auto_resolve_after` (`resolvable_all`) [V `app/models/conversation.rb:107-111`].
  - With `auto_resolve_ignore_waiting` true: also `waiting_since IS NULL` (`resolvable_not_waiting`) [V `conversation.rb:102-106`; V `resolution_job.rb:19-23`].
  - The setting has no default, so unset means the default scope, which resolves waiting conversations too [V note 12 claim 14]; every candidate also needs `contact_id IS NOT NULL` [V `resolution_job.rb:25`].
- **Cap:** `.limit(Limits::BULK_ACTIONS_LIMIT)` = 100 per account per run, with no `ORDER BY` [V `resolution_job.rb:6`; V `lib/limits.rb:2`].
- **Per conversation:** optional auto-resolve message, optional label appended with `add_labels`, then `toggle_status` [V `resolution_job.rb:7-12`].
- **Minimum delay:** `AUTO_RESOLVE_MIN_MINUTES`, default 10 [V `lib/limits.rb:22-25`].
- **Enterprise:** a Captain pending-resolution overlay joins the same scheduler **[ENT — do not copy]** `enterprise/app/jobs/enterprise/account/conversations_resolution_scheduler_job.rb:2-14` [V note 12 claim 14].

### 2.6 Mute

- `mute!` resolves the conversation, blocks the contact and writes an activity message [V `conversation_mute_helpers.rb:4-9`].
- Effects: incoming messages do not reopen (`message.rb:461`); new conversations for the contact are created resolved (`conversation.rb:328`) [V].
- WhatsApp inbound from a blocked contact is dropped before message creation [V `app/services/whatsapp/incoming_message_base_service.rb:43`].
- Mute is not a notification mute [I, note 02 §5.8]. D21 excludes mute from the pinned settings.

### 2.7 Status-change events

`notify_status_change` (`conversation.rb:397-407`) dispatches the following, each conditioned on the saved change [V]:

| Event                          | Condition                    | Webhook-subscribable                  | Tag |
| ------------------------------ | ---------------------------- | ------------------------------------- | --- |
| `conversation.opened`          | status saved as open         | No                                    | [V] |
| `conversation.resolved`        | status saved as resolved     | No                                    | [V] |
| `conversation.status_changed`  | any status save              | Yes, as `conversation_status_changed` | [V] |
| `conversation.read`            | `contact_last_seen_at` saved | No                                    | [V] |
| `conversation.contact_changed` | `contact_id` saved           | No                                    | [V] |

- The `changed_attributes` argument is `status_change`. No method of that name exists in `app/`, `lib/` or the Enterprise overlay [V grep], so it resolves to ActiveModel's `_change` accessor. That accessor should read `nil` once changes are applied [I]. The spec at `spec/models/conversation_spec.rb:192-197` compares against the same accessor, so it does not establish the payload value [V]. Proposed spike SP-2 (§12) checks the live value.
- `conversation_updated` fires alongside a status change because `status` is a listed key and `previous_changes` is passed [V `conversation.rb:357-360, 363-366`]. Its `changed_attributes` therefore probably carries the previous and current status [I; SP-2, §12].

## 3. Unread and waiting

### 3.1 Read-state and clock columns

| Column                   | Written by                                                       | Silent?                                                                             | Webhook value when unset                                                                                     | Tag                                                                                            |
| ------------------------ | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `agent_last_seen_at`     | `update_last_seen`; `unread`                                     | Yes (`update_columns`); one value shared by all agents                              | `0` [V `event_data_presenter.rb:71`]                                                                         | [V] `conversations_controller.rb:153-163`                                                      |
| `assignee_last_seen_at`  | `update_last_seen` (assignee branch); `unread`                   | Yes; one value shared by the assignee                                               | Not in the webhook payload [V `event_data_presenter.rb:69-78`]                                               | [V]                                                                                            |
| `contact_last_seen_at`   | Widget and public inbox read paths                               | Event only on save (`conversation.read`)                                            | `0` [V `event_data_presenter.rb:72`]                                                                         | [V] presenter; [I] writers (note 02 §2.1)                                                      |
| `last_activity_at`       | Every message, in `record_message_activity!`                     | Yes (`update_columns`)                                                              | `0` if nil, via `.to_i` [V `event_data_presenter.rb:73`]                                                     | [V] `conversation_message_activity.rb:22-32`                                                   |
| `last_message_at`        | Public chat messages only (not private, not activity); monotonic | Yes                                                                                 | `null` [V `event_data_presenter.rb:74`]                                                                      | [V] `conversation_message_activity.rb:24-30`                                                   |
| `updated_at`             | `record_message_activity!` sets `Time.current`; also any save    | Yes for message activity (not in the listed keys)                                   | Float seconds [V `event_data_presenter.rb:77`]                                                               | [V] `conversation_message_activity.rb:23`; [I] app-server clock, so not monotonic across hosts |
| `first_reply_created_at` | First valid human reply                                          | Fires `conversation_updated` (listed key)                                           | Raw `null` in the webhook [V `event_data_presenter.rb:17`]; `0` in REST [V `_conversation.json.jbuilder:60`] | [V]                                                                                            |
| `waiting_since`          | See 3.6                                                          | Fires `conversation_updated` on normal updates; resolve's `update_column` is silent | `0` [V `event_data_presenter.rb:19`; V `_conversation.json.jbuilder:66`]                                     | [V]                                                                                            |

`record_message_activity!` runs in a `before_commit` on create [V `app/models/message.rb:147`]. It writes `last_activity_at` for every message, including private notes and activity messages. It writes `last_message_at` only for public chat messages [V `conversation_message_activity.rb:20-36`].

### 3.2 `update_last_seen` (`POST /conversations/:id/update_last_seen`)

Order of evaluation [V `conversations_controller.rb:113-126`]:

1. `Notification::MarkConversationReadService` clears this user's notifications for the conversation (line 118).
2. If the caller is the assignee and `assignee_unread_messages.any?`, write `agent_last_seen_at` and `assignee_last_seen_at` = now (line 119).
3. If the caller is not the assignee and `unread_messages.any?`, write `agent_last_seen_at` = now (line 120).
4. Otherwise throttle: write only if `agent_last_seen_at` is blank or older than one hour, and for the assignee, `assignee_last_seen_at` too (lines 123, 165-174).

The write is `update_columns` with no callbacks and no `conversation_updated`. It then calls the unread-count notifier and the filtered-count invalidator [V lines 153-163]. "Seen" can lag by up to one hour when nothing is unread [V by code]. Any agent who views a conversation marks it seen for every non-assignee agent [V].

### 3.3 `unread` (`POST /conversations/:id/unread`)

- Takes the newest incoming message and sets `last_seen_at = created_at − 1 s`. If there is no incoming message, `last_seen_at` is `nil` [V `conversations_controller.rb:128-131`].
- Writes both `agent_last_seen_at` and `assignee_last_seen_at` [V `conversations_controller.rb:131, 153-163`].
- Effect: the newest incoming message becomes unread for everyone who can see the conversation. The cursor moves backwards. There is no ownership check beyond the controller's authorization [I].

### 3.4 Unread counts and cap

- `unread_messages` = messages after `agent_last_seen_at` (or all, if nil) [V `app/models/conversation.rb:205-207`].
- `unread_incoming_messages` = those, incoming only, `.last(10)` [V `conversation.rb:213-215`; `UNREAD_INCOMING_MESSAGES_LIMIT = 10`, `conversation.rb:73`].
- Webhook and REST `unread_count` = that count, so the value is capped at 10 [V `event_data_presenter.rb:16`; V `conversation.rb:213-215`].
- Outgoing, private and activity messages are not counted [V by the `incoming` filter]. Sorting by unread uses an uncapped count [I, note 02 §2.4].

### 3.5 Native unread-count API

- Route `GET /conversations/unread_counts` [V `config/routes.rb:207`]. Gated by the feature flag `conversation_unread_counts`, default `false` [V `config/features.yml:28-31`].
- Sidebar counts track only open conversations; the code comment says so [V `app/services/conversations/unread_counts/refresher.rb:103-105`].
- Folder (custom filter) counts are not open-only [I, note 02 §2.5; `filter_query_counter.rb:139-145` not re-read].
- First request per account builds a Redis cache with a scan of unread open conversations in batches of 1000 [I, note 02 §2.5].

### 3.6 `waiting_since` set and clear rules

Set:

| Event                                    | Effect                                                      | Tag                                                         |
| ---------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------- |
| Conversation created, any origin         | `created_at`                                                | [V] `conversation.rb:145, 311-313`                          |
| Incoming customer message, field blank   | Set to the message's `created_at`; unchanged if already set | [V] `message.rb:412-415`                                    |
| Bot handoff, field blank                 | Set to now                                                  | [V] `conversation.rb:190-196` (note 12 claim 9)             |
| Pending conversation assigned to a human | Set to now only if blank                                    | [I] note 02 §3.1; `assignment_service.rb:17-21` not re-read |

Clear:

| Event                                           | Effect                                                                                                                        | Tag                               |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Human outgoing, non-private (`human_response?`) | `REPLY_CREATED` dispatched, then cleared                                                                                      | [V] `message.rb:399-405, 417-428` |
| First valid human reply                         | `first_reply_created_at` set and `waiting_since` cleared in one update; `FIRST_REPLY_CREATED` dispatched, `REPLY_CREATED` not | [V] `message.rb:279-289, 438-441` |
| Bot or Captain outgoing                         | Cleared unless `preserve_waiting_since`                                                                                       | [V] `message.rb:408-409`          |
| Resolve, any path                               | `update_column`, silent                                                                                                       | [V] `conversation.rb:294-301`     |

Not cleared: private notes (`!private` guard, [V] `message.rb:395`); activity messages (neither incoming nor outgoing, [V] `message.rb:394-397`); template sends (`template` is not `outgoing?`, enum value 3, [V] `message.rb:89, 417-423`); campaign sends (`campaign_id` excluded from `human_response?`, [V] `message.rb:426`); snooze (no clear path) [I].

Consequence: a conversation shows "waiting" after an outbound-only template send, and a bot reply can hide a human-needed state [V by the rules above]. Set-only-if-blank means `waiting_since` marks the first unanswered customer message of an episode, not the latest.

### 3.7 `first_reply_created_at`

- Set once, by the first `valid_first_reply?`: `human_response?`, not private, not already set, and no earlier human outgoing, non-private, non-forwarded, non-campaign message [V `message.rb:279-289`].
- Never cleared by application code [I].

### 3.8 `unattended` scope

- `where(first_reply_created_at: nil).or(where.not(waiting_since: nil))` [V `app/models/conversation.rb:101`], used by `conversation_type=unattended` [V `app/finders/conversation_finder.rb:120-121`].

### 3.9 Chatwoot read-state fields versus D8

| Chatwoot field          | Status for SellerDesk           | Reason                                                                                   | Tag |
| ----------------------- | ------------------------------- | ---------------------------------------------------------------------------------------- | --- |
| `agent_last_seen_at`    | Not an input (D8)               | Shared, silent, throttled, moved backwards by `unread`                                   | [V] |
| `assignee_last_seen_at` | Not an input (D8)               | Shared by the assignee, silent                                                           | [V] |
| `unread_count`          | Not an input (D8)               | Capped at 10 and not an event                                                            | [V] |
| `last_activity_at`      | Derive from events, do not copy | Written silently (`update_columns`) on every message, so no `conversation_updated` fires | [V] |
| `waiting_since`         | Cross-check only (D9)           | False positives and silent resolve                                                       | [V] |

### 3.10 Needs Action scenario table (15 cases)

Column **B** is the governing rule. It is taken from D9: a non-private outgoing message from a SellerDesk member or a native-app echo clears the state. D9 treats a seller-sent template as clearing (⚑), and a bot reply counts as answered by default (⚑). Column **B-alt** shows the outcome only if the ⚑ bot rule is changed. Doc 15 owns the matrix under D9. This table is analysis input and must be reconciled with doc 15. The manual flag (`needs_action_manual`) sits on top of every row and is not shown. Note 02's flag-only candidate (its column C) was not chosen and is omitted. Scope of the rule: `needs_action = status ∈ {open, pending} AND NOT snoozed AND (auto OR manual)`, per D9.

| #   | Event sequence                                                      | A: Chatwoot `waiting_since` cross-check        | B: D9 governing                         | B-alt: bot rule changed | Basis                                                |
| --- | ------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------- | ----------------------- | ---------------------------------------------------- |
| 1   | Customer message on a new conversation                              | in                                             | in                                      | in                      | `conversation.rb:145, 311-313`; `message.rb:412-415` |
| 2   | Customer message, then agent human reply                            | out                                            | out                                     | out                     | `message.rb:399-405, 417-428`                        |
| 3   | Customer message, then bot reply (AgentBot or Captain)              | out                                            | out (bot counts as answered, ⚑ default) | in                      | `message.rb:408-409`                                 |
| 4   | Agent-created conversation, private note only                       | **in (false positive)**                        | out                                     | out                     | `conversation.rb:145`; `message.rb:395`              |
| 5   | Agent-created conversation, agent's first human message, no inbound | out                                            | out                                     | out                     | `message.rb:279-289, 438-441`                        |
| 6   | Agent-created conversation, WhatsApp template only                  | **in (false positive)**                        | out (⚑ seller template clears, D9)      | out (⚑)                 | `message.rb:423-427`                                 |
| 7   | Customer message, then seller template send                         | in (template does not clear)                   | out (⚑ D9; note 02 showed in)           | out (⚑)                 | `message.rb:423-427`; D9                             |
| 8   | Customer message, then agent snoozes                                | out only if the status filter excludes snoozed | out (snoozed excluded, D9)              | out                     | D9; no clear path [I]                                |
| 9   | Customer message, then resolve (manual or auto)                     | out (resolve clears silently)                  | out                                     | out                     | `conversation.rb:294-301`                            |
| 10  | Resolved conversation, customer writes again, not muted             | in                                             | in                                      | in                      | `message.rb:481-491`                                 |
| 11  | Resolved conversation, customer writes again, contact muted         | out (stays resolved)                           | out                                     | out                     | `message.rb:461`                                     |
| 12  | Agent replies from the native app (external echo)                   | out                                            | out (echo counts as human, D9)          | out                     | `message.rb:427`                                     |
| 13  | Two customer messages, no reply                                     | in (timestamp is the first message)            | in                                      | in                      | `message.rb:414`                                     |
| 14  | Pending bot conversation; human assigns and opens                   | in                                             | in                                      | in                      | [I] note 02 §8.1a; `assignment_service.rb:17-21`     |
| 15  | Customer message, then private note only                            | in                                             | in                                      | in                      | `message.rb:395`                                     |

Reading the table: rows 4 and 6 are where column A is wrong (false positives). Row 3 is where the bot rule matters. Rows 6 and 7 depend on the ⚑ template rule. Row 9 depends on the silent resolve clear.

## 4. List, filter and search

### 4.1 Endpoints

| Route                                                                                      | Purpose                  | Notes                                                          | Tag                                                        |
| ------------------------------------------------------------------------------------------ | ------------------------ | -------------------------------------------------------------- | ---------------------------------------------------------- |
| `GET /api/v1/accounts/:id/conversations`                                                   | `index`                  | Offset-paged, 25 per page; `meta` counts in the body           | [V] `config/routes.rb:203`; `conversation_finder.rb:22-39` |
| `GET .../conversations/meta`                                                               | Counts only              | Same filters, including the default `open` status              | [V] `routes.rb:205`; `conversation_finder.rb:41-55`        |
| `GET .../conversations/search`                                                             | Search                   | Uses `ConversationFinder` with `q`                             | [I] note 02 §4.1                                           |
| `POST .../conversations/filter`                                                            | Attribute filter         | 422 on invalid payload                                         | [I] note 02 §4.4                                           |
| `GET .../conversations/unread_counts`                                                      | Native counts            | Flag-gated, see 3.5                                            | [V] `routes.rb:207`                                        |
| `GET .../conversations/:display_id`                                                        | `show`                   | Addressed by `display_id`                                      | [V] `routes.rb:203`; note 12 claim 13                      |
| `POST .../conversations/:id/toggle_status`, `update_last_seen`, `unread`, `mute`, `unmute` | State commands           | See section 2 and 3                                            | [V] `routes.rb:231-238`                                    |
| `GET/POST/PUT/DELETE .../conversations/:id/messages`                                       | Messages                 | No `show`                                                      | [V] `routes.rb:212`                                        |
| `POST .../messages/:id/retry`                                                              | Re-enqueue a failed send | See 6.4                                                        | [V] `routes.rb:216`; `messages_controller.rb:30-34`        |
| `GET/POST/PUT/DELETE .../webhooks`                                                         | Webhook management       | No `show`; account-scoped                                      | [V] `routes.rb:463`                                        |
| `GET .../contacts`, `.../contacts/search`, `.../contacts/:id`                              | Contacts                 | Index filters identifier-less contacts; search and show do not | [V] `routes.rb:279-282`; note 12 claim 15                  |

### 4.2 `ConversationFinder` parameters

| Parameter           | Behaviour                                                                                                                            | Tag                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `status`            | Default `open` (`DEFAULT_STATUS`); `all` removes the filter; applied only when `q` is absent                                         | [V] `conversation_finder.rb:4, 64, 136-140`                            |
| `assignee_type`     | `me`, `unassigned` or `assigned`; any other value means all. Applied after counts                                                    | [V] `conversation_finder.rb:28, 100-110`                               |
| `inbox_id`          | Intersected with the user's assigned inboxes; a non-member inbox returns no rows                                                     | [V] `conversation_finder.rb:84-85`                                     |
| `team_id`           | `find`, so a missing team raises                                                                                                     | [V] `conversation_finder.rb:76`                                        |
| `labels`            | `tagged_with(labels, any: true)`: OR across labels                                                                                   | [V] `conversation_finder.rb:151`                                       |
| `conversation_type` | `mention`, `participating` or `unattended`                                                                                           | [V] `conversation_finder.rb:112-124`                                   |
| `q`                 | `joins(:messages)` with `ILIKE '%q%'` on content, incoming and outgoing only. The `where` is written twice. Clears the status filter | [V] `conversation_finder.rb:126-134`                                   |
| `source_id`         | Matches `contact_inboxes.source_id`                                                                                                  | [V] `conversation_finder.rb:154-159`                                   |
| `updated_within`    | Returns an **unpaginated** relation                                                                                                  | [V] `conversation_finder.rb:194-195`                                   |
| `page`              | Kaminari offset page                                                                                                                 | [V] `conversation_finder.rb:180-182, 197`                              |
| Permissions         | `Conversations::PermissionFilterService`; OSS is inbox membership unless admin                                                       | [V] `conversation_finder.rb:91-95`; [I] permission service not re-read |

### 4.3 Counts

- `perform` computes counts before `assignee_type` is applied [V `conversation_finder.rb:25-28`]. One aggregate `pick` with `COUNT(*) FILTER` for mine, unassigned and all. Falls back to three separate counts when `limit`, `offset` or `eager_loading?` is set [V `conversation_finder.rb:161-178`].
- `assigned_count = all − unassigned`. Bot-assigned conversations count as assigned [V `conversation_finder.rb:26, 165-166`]. There is no cache in the finder. Each `index` and `meta` call recomputes the counts over the whole filtered set [V by absence].
- Proposed spike SP-3 (§12): on the `q` path the aggregate runs over a `joins(:messages)` relation. If that relation is not the eager-loading path, `COUNT(*)` may count matching message rows, not conversations [I].

### 4.4 Sort options

Default `last_activity_at_desc`. Unknown values fall back to the default [V `app/services/conversations/sort_service.rb:2, 24-30`].

| `sort_by`                                                | Behaviour                                      | Tag                                                      |
| -------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------- |
| `last_activity_at_asc` / `_desc`                         | Default is `_desc`; no id tie-break            | [V] `sort_service.rb:4-5`; [I] tie-break                 |
| `last_message_at_asc` / `_desc`                          | Gated by `last_message_sort` (default enabled) | [V] `sort_service.rb:6-7`; `config/features.yml:332-334` |
| `created_at_asc` / `_desc`                               | Id tie-break                                   | [I] note 02 §4.5                                         |
| `priority_asc` / `_desc`, `priority_desc_created_at_asc` | Nulls last                                     | [I] note 02 §5.4                                         |
| `waiting_since_asc` / `_desc`                            | Nulls last, then `created_at`                  | [V] `sort_service.rb:12-13`; [I] ordering                |
| `unread`                                                 | Uncapped unread count, descending              | [V] `sort_service.rb:15`; [I] count                      |

### 4.5 Pagination

- Conversation list: offset pagination, `CONVERSATION_RESULTS_PER_PAGE` default 25 [V `conversation_finder.rb:197`]. There is no keyset cursor.
- `updated_within` bypasses pagination [V `conversation_finder.rb:194-195`]. Do not use it for reconciliation (section 10). Messages use id cursors, not offsets (6.8).

### 4.6 Filter attributes (`POST /conversations/filter`)

- **Standard keys** [V `lib/filters/filter_keys.yml:16-123`]: `status`, `assignee_id`, `inbox_id`, `team_id`, `contact_id`, `priority`, `display_id`, `campaign_id`, `created_at`, `last_activity_at`, `labels`.
- **`additional_attributes` keys** [V same file]: `mail_subject`, `browser_language`, `conversation_language`, `referer`.

- **Not filterable** [V by absence in `filter_keys.yml`]: `waiting_since`, `first_reply_created_at`, `snoozed_until`, `unread`, `agent_last_seen_at`, `assignee_last_seen_at`, `unattended`, `updated_at`, `conversation_type`.
- Operators per type (`equal_to`, `contains`, `is_present`, `days_before`, and so on) and the 422 error mapping are [I] from note 02 §4.4 (`filter_helper.rb` not re-read).

### 4.7 Search

- **Conversation list `q`:** `ILIKE` on message content, incoming and outgoing only. It clears the status filter, so `q` searches all statuses [V `conversation_finder.rb:64, 126-134`]. The trigram GIN index on `messages.content` exists [V `db/schema.rb:1537`].
- **Global search (`SearchService`):** conversations by `display_id::text`, contact name, email, phone and identifier, and `mail_subject`, ordered by `created_at` desc, 15 per page [I, note 02 §4.6]. Messages use `ILIKE`, or the trigram path when `search_with_gin` is on (default `false`) [V `config/features.yml:168-171`; I `search_service.rb`].
- **OpenSearch:** available only when `ChatwootApp.advanced_search_allowed?` and the `advanced_search` flag is on (default `false`, premium) [V `config/features.yml:209-212`]. **[ENT — do not copy]** `enterprise/app/services/enterprise/search_service.rb` [I].

## 5. Assignment, priority, labels and participants

### 5.1 Assignee and auto-assignment

| Mechanism                 | Edition                                                             | Trigger                                                                    | Tag                                                        |
| ------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Legacy V1 auto-assignment | OSS                                                                 | `before_save`, status to open, inbox not V2, no assignee                   | [V] `app/models/concerns/auto_assignment_handler.rb:15-17` |
| V2 auto-assignment        | OSS                                                                 | `after_save` on open transition; on resolved or snoozed transition when V2 | [V] `auto_assignment_handler.rb:24-34, 49`                 |
| V2 flag `assignment_v2`   | OSS                                                                 | Default `enabled: true`                                                    | [V] `config/features.yml:202-204`                          |
| Periodic assignment       | OSS                                                                 | Every 30 minutes, for accounts with the policy                             | [V] `config/schedule.yml:77-80`; [I] job behaviour         |
| Capacity-aware selection  | **[ENT — do not copy]** `enterprise/app/models/enterprise/inbox.rb` | Capacity limits on assignment                                              | [I] note 02 §5.3                                           |

- Manual assignment goes through `Conversations::AssignmentService` [I, note 02 §5.1]. D21 disables auto-assignment for the SellerDesk inboxes.
- Human `toggle_status` to open reassigns the conversation to the token's user (2.2). With per-member identities (D3), a status change made with a member's token therefore changes the assignee.

### 5.2 Priority

- Enum `low`, `medium`, `high`, `urgent` [V `conversation.rb:93`].
- API: an unknown value raises `ParameterMissing` [V `conversations_controller.rb:142-147`].
- Sorting: see 4.4.

### 5.3 Labels

- **Replace-all:** `POST .../labels` calls `update_labels`, which does `update!(label_list: labels)` [V `app/controllers/concerns/label_concern.rb:2-5`; V `app/models/concerns/labelable.rb:9-11`]. A client that posts a partial list drops labels added between its read and its write [I].
- **Shared namespace:** `Contact` and `Conversation` both include `Labelable` with `acts_as_taggable_on :labels`, so they share one tag context [V `app/models/contact.rb:47`; V `app/models/conversation.rb:62`; V `app/models/concerns/labelable.rb:5`]. This is the basis of D16.
- **Append:** `add_labels` appends. Auto-resolve uses it [V `labelable.rb`; V `resolution_job.rb:11`].
- **Race:** `Labelable::Persistence` documents a stale-worker overwrite and compares against the original list [I, note 02 §5.5].

### 5.4 Participants and mentions

- **Participants:** `conversation_participants`; `conversation_type=participating` filters on them [V `conversation_finder.rb:117-119`]. Participant changes dispatch unread-count changes [I, note 02 §5.6].
- **Mentions:** `conversation_type=mention` returns conversations with a mention row for the user, regardless of read state [V `conversation_finder.rb:112-116`]. Mentions are created by `Conversations::UserMentionJob` [I].

## 6. Messages

### 6.1 Enums

| Enum           | Values                                                                                                                                                                                                  | Tag                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `message_type` | `incoming` 0, `outgoing` 1, `activity` 2, `template` 3                                                                                                                                                  | [V] `app/models/message.rb:89` |
| `status`       | `sent` 0, `delivered` 1, `read` 2, `failed` 3                                                                                                                                                           | [V] `message.rb:105`           |
| `content_type` | `text` 0, `input_text` 1, `input_textarea` 2, `input_email` 3, `input_select` 4, `cards` 5, `form` 6, `article` 7, `incoming_email` 8, `input_csat` 9, `integrations` 10, `sticker` 11, `voice_call` 12 | [V] `message.rb:90-104`        |

- `template` is a system message type (for example greeting or auto-resolve). WhatsApp template sends are `outgoing` [I, note 01 §3].
- `status` defaults to `sent` in the schema [V note 12 claim 12].

### 6.2 Creating a message: request keys

`POST /api/v1/accounts/:id/conversations/:display_id/messages` passes raw params to `Messages::MessageBuilder` (no strong-params permit list) [V `app/controllers/api/v1/accounts/conversations/messages_controller.rb:8-11`; V note 12 claim 6].

| Key                              | Behaviour                                                                                                                                       | Tag                                                                                                         |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `content`                        | Stored after Liquid (6.6)                                                                                                                       | [V] `app/builders/messages/message_builder.rb:168` (note 12)                                                |
| `message_type`                   | Default `outgoing`; unknown values raise; `incoming` only on `Channel::Api`                                                                     | [V] `messages/message_builder.rb:14, 127-135`                                                               |
| `private`                        | Boolean cast                                                                                                                                    | [V] `message_builder.rb:10`                                                                                 |
| `content_attributes`             | Whole hash, **any top-level key** persists. `ContentAttributeValidator` checks only the `items` shape for input_select, cards, form and article | [V] `message_builder.rb:41-49`; `app/models/concerns/content_attribute_validator.rb:1-30` (note 12 claim 6) |
| `additional_attributes`          | **Ignored**; only `campaign_id` and `template_params` are mapped                                                                                | [V] `message_builder.rb:146-154, 163-177` (note 12)                                                         |
| `echo_id`                        | Accepted; `attr_accessor` only, never persisted                                                                                                 | [V] `message.rb:85`; `message_builder.rb:175`                                                               |
| `source_id`                      | Persisted; suppresses provider send (6.4)                                                                                                       | [V] `message_builder.rb:176`; `base/send_on_channel_service.rb:46-51`                                       |
| `campaign_id`, `template_params` | Mapped into `additional_attributes`                                                                                                             | [V] `message_builder.rb:149-154`                                                                            |
| `sender_type=AgentBot`           | Changes sender to the bot path                                                                                                                  | [I] `message_builder.rb:156-159`; D14 forbids overrides                                                     |

- Reserved `content_attributes` keys that change behaviour: `automation_rule_id` (excludes from human response), `external_echo` (treated as human), `in_reply_to` (threading), `translation_pending` (Captain translation before send), `forwarded_message_id` (forwarded, excluded from first-reply logic), `external_error` and `deleted` (store accessors) [V `message.rb:425-427`; V `app/jobs/send_reply_job.rb:22`; note 12 claim 6].
- A SellerDesk correlation key must be namespaced. D14 specifies `content_attributes.sellerdesk_client_message_id`. It round-trips into `message_created` (`message.rb:213`) and the POST response [V note 12 claim 6; S15].
- Errors: any `StandardError` in create renders HTTP 422 with the message [V `messages_controller.rb:12-13`; V `app/controllers/concerns/request_exception_handler.rb:46-48`].

### 6.3 Message callback pipeline (create)

Ordered [V `app/models/message.rb`]:

1. `before_validation`: content type default and the flood guard (6.5). Callback registration lines [I, note 01 §3].
2. `before_create`: Liquid processing for outgoing and template messages (6.6) [V `app/models/concerns/liquidable.rb:5-7`].
3. `before_commit` on create: `record_message_activity!` (3.1) [V `message.rb:147`].
4. `after_create_commit` `execute_after_create_commit_callbacks` [V `message.rb:148, 380-388`]:
   a. `reopen_conversation` (2.3) [V `message.rb:460-467`]; Captain pending hook, always false in OSS [V `message.rb:469-479`].
   b. `dispatch_create_events`: dispatches `message.created` first, then either `first.reply.created` and the first-reply update, or `update_waiting_since` [V `message.rb:435-444`].
   c. `send_reply`: enqueues `SendReplyJob`, delayed 2 s when the message has attachments [V `message.rb:454-458`].
   d. Template hooks [V `message.rb:497-499`]; `update_contact_activity`: `sender.update(last_activity_at:)` when the sender is a `Contact` [V `message.rb:390-392`].
5. `after_update_commit`: `dispatch_update_event` dispatches `message.updated` only when `previous_changes` is non-empty [V `message.rb:150, 446-452`].

### 6.4 Send path and failure surfaces

- `SendReplyJob` (queue `high`) maps the channel class to a service [V `app/jobs/send_reply_job.rb:2, 4-16`]. Channels not in the map return without sending [V `send_reply_job.rb:26-27`].
- `Channel::Api` and `Channel::WebWidget` map to `Messages::SendEmailNotificationService`. That is an email notification, not a call to the integrator [V `send_reply_job.rb:14-15`; V note 12 claim 7].
- `Base::SendOnChannelService#perform`: returns unless outgoing or template, then returns if `invalid_message?` (private, `source_id` present, or `voice_call`) [V `app/services/base/send_on_channel_service.rb:13-19, 42-51`].

| Failure surface                       | Result                                                                                                                                                 | Tag                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| Window closed on WhatsApp (free-form) | `failed` with `message_outside_messaging_window`, via `update!`, no Meta call                                                                          | [V] `app/services/whatsapp/send_on_whatsapp_service.rb:15-17` |
| WhatsApp unexpected exception         | Only `WhatsappContactInfoRequestError` is rescued (`:18-19`). Anything else escapes `perform`, so `SendReplyJob` fails and Sidekiq retries (see below) | [V] `send_on_whatsapp_service.rb:18-19`; [I] retry            |
| Provider error response, Instagram    | `Messages::StatusUpdateService` → `failed` with `external_error`; error code 190 also calls `channel.authorization_error!`                             | [V] `app/services/instagram/base_send_service.rb:58-69, 78`   |
| Raised exception, Instagram           | Caught by `perform_reply`'s rescue and sent only to the exception tracker. The message stays in its previous status (`sent`) with no `failed`          | [V] `base_send_service.rb:10-15, 27-29`                       |
| Success, Instagram                    | `source_id` set via `update!`, which fires `message.updated`                                                                                           | [V] `base_send_service.rb:61`                                 |
| Meta-side error on WhatsApp send      | Provider `handle_error` sets `failed` (not re-read)                                                                                                    | [I] note 05 §H.6                                              |
| Retry                                 | `POST .../messages/:id/retry` re-enqueues `SendReplyJob` for failed messages only                                                                      | [V] `messages_controller.rb:30-34` (claim guard [I])          |

- **Retry semantics:** `SendReplyJob` has no `retry_on`. An exception that escapes `perform` falls under Sidekiq's global `max_retries: 3` [V `config/sidekiq.yml:9`]. That the global default applies to ActiveJob jobs is [I]. A retry after a provider call may send twice, because the provider has no idempotency key here [I]. This is why D14 forbids automatic re-create on timeout.

### 6.5 Status state machine and flood guard

**Status guard** [V `app/services/messages/status_update_service.rb:10-18, 29-45`]:

- Runs under `with_lock` and re-checks the transition inside the lock.
- Allowed when the new status is `failed`, or the current status is `failed`, or the new status ranks at or above the current one (`sent` 0 < `delivered` 1 < `read` 2).
- Consequence: a late `delivered` overwrites `failed`. Because `external_error` is set to `nil` unless the new status is `failed`, the error text is cleared at the same time.
- `PUT .../messages/:id` (status update) is restricted to API inboxes and returns 403 otherwise [V `messages_controller.rb:2, 101-104`].

**Flood guard** [V `app/models/message.rb:344-354`; V `lib/limits.rb:13-15`]:

- Counts all messages in the conversation created in the last minute, including private and activity messages.
- Default limit 200 (`CONVERSATION_MESSAGE_PER_MINUTE_LIMIT`). At or above the limit, the error is `Too many messages` and create returns 422.
- Relevant to bulk writes into one conversation (S10).

### 6.6 Outbound Liquid

- `Liquidable` runs `Liquid::Template.parse(...).render(message_drops)` in `before_create` for outgoing and template messages with content, and template parameters the same way [V `app/models/concerns/liquidable.rb:5-7, 22-24, 26-39, 70-71`].
- Drops: `contact`, `agent`, `conversation`, `inbox`, `account` [V `liquidable.rb:12-20`].
- The only protection is backtick code spans, wrapped in `{% raw %}`. Any other `{{ … }}` or `{% … %}` in seller text is evaluated [V `liquidable.rb:64-68`].
- **Consequence:** stored `content` can differ from what was sent. A reconciler that matches on content is unsafe. D14 and S16 cover escaping.

### 6.7 Private notes and activity messages

- **Private notes:** `private = true`, `message_type` outgoing, never sent to a channel (`invalid_message?`). Included in `message_created` and `message_updated` webhooks with `private: true` [V `message_filter_helpers.rb:8-10` (outgoing included); V `webhook_listener.rb:25-43`].
- **Activity messages:** `message_type` 2. Not webhook-sendable, so no `message_created` or `message_updated` [V `message_filter_helpers.rb:8-10`; V `webhook_listener.rb:29, 39`]. They do bump `last_activity_at` (3.1).
- **Chat scope:** `chat` = not activity and not private. Used for the single message embedded in conversation payloads [V `app/models/message.rb:123`].

### 6.8 Message read API and cursors

`MessageFinder` [V `app/finders/message_finder.rb`]:

| Request                                          | Result                                                                       | Tag                     |
| ------------------------------------------------ | ---------------------------------------------------------------------------- | ----------------------- |
| No cursor                                        | Latest 20, ascending                                                         | [V] lines 56-58         |
| `before=<id>`                                    | Up to 20 older, ascending (`id < before`)                                    | [V] lines 43-48         |
| `after=<id>`                                     | Up to 100 newer, ascending by `created_at` (`id > after`)                    | [V] lines 39-41         |
| `before` and `after`                             | Up to 1000, `id >= after AND id < before`, ascending (inclusive lower bound) | [V] lines 50-54         |
| Oversized id                                     | Clamped; `before` falls back to latest; `after` returns none                 | [V] lines 26, 44, 64-66 |
| `filter_internal_messages` (any non-blank value) | Excludes private and activity messages                                       | [V] lines 19-23         |

- The agent index does not set `filter_internal_messages`, so agent reads include private notes and activity [V `messages_controller.rb:4-6, 73-75`].
- No page parameter, no `since` parameter, no `show` route [V `routes.rb:212`].
- Cursor caveat: rows are ordered by `created_at`, but the cursor is `id`. If ids and `created_at` disagree (back-dated or imported rows), an `after` read can skip or repeat rows [I].
- Each row carries its current `status` [V note 12 claim 12]. A status change does not move a row in cursor order, so catching it needs a re-read of the window (section 10).

### 6.9 Reply windows

`Conversations::MessageWindowService` [V `app/services/conversations/message_window_service.rb:2-3, 17-30, 40-68`]:

| Channel                 | Window                                              | Tag                                      |
| ----------------------- | --------------------------------------------------- | ---------------------------------------- |
| WhatsApp                | 24 h                                                | [V] `message_window_service.rb:2, 27-28` |
| Instagram and Messenger | 24 h, or 7 days when the human-agent flag is on     | [V] `message_window_service.rb:3, 51-56` |
| TikTok                  | 48 h                                                | [V] `message_window_service.rb:59-60`    |
| `Channel::Api`          | `agent_reply_time_window` hours; no window if unset | [V] `message_window_service.rb:40-43`    |

- Basis: the `created_at` of the latest incoming message, as stored by Chatwoot at ingest [V note 12 claim 8].
- **WhatsApp:** enforced at send, with the asynchronous `failed` described in 6.4 [V].
- **Instagram:** not enforced by Chatwoot on send. `Instagram::BaseSendService#perform_reply` sends without checking the window [V `base_send_service.rb:10-15`]. Meta's own rejections are outside this analysis and are not asserted here.
- **Enterprise:** `can_reply?` is also false for anonymous callers **[ENT — do not copy]** `enterprise/app/models/enterprise/conversation.rb:22-26` [V note 12 claim 8].

## 7. Events and outbound webhooks

### 7.1 Dispatch plumbing

| Path               | Mechanism                                                                                                                            | Tag                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| Sync (in request)  | `SyncDispatcher`: `ActionCableListener`, `AgentBotListener`                                                                          | [V] `app/dispatchers/sync_dispatcher.rb:7-9`                                         |
| Async enqueue      | `AsyncDispatcher#dispatch` enqueues `EventDispatcherJob` with the raw event data                                                     | [V] `app/dispatchers/async_dispatcher.rb:2-4`                                        |
| Async publish      | `EventDispatcherJob` (queue `critical`) calls `publish_event` → Wisper to ten async listeners; `WebhookListener` is the last of them | [V] `event_dispatcher_job.rb:2-5`; `async_dispatcher.rb:6-9, 13-22`; note 12 claim 4 |
| Webhook hop        | `WebhookListener` enqueues `WebhookJob` (queue `medium`) per matching endpoint                                                       | [V] `webhook_listener.rb:134-144`; `webhook_job.rb:2-6`                              |
| Dispatcher wrapper | `Dispatcher#dispatch` calls both sync and async                                                                                      | [I] note 05 §A (`dispatcher.rb` not re-read)                                         |
| Payload time       | Hash payloads are built inside the listener, which runs in `EventDispatcherJob`. Only `changed_attributes` is captured at enqueue    | [V] `conversation.rb:409-412`; note 12 claim 4                                       |
| Deserialization    | `ApplicationJob` discards `ActiveJob::DeserializationError`, so a record deleted before its job runs drops that event silently       | [V] `app/jobs/application_job.rb:3-7`; `app/models/contact.rb:243-251`               |
| Queue order        | Strict priority, no weights: `critical` > `high` > `medium` > `low` > `scheduled_jobs`                                               | [V] `config/sidekiq.yml:15-26` (comment and list)                                    |

[I] Proposed spike SP-1 (§12). The webhook payload contains `contact_inbox` and `channel` as ActiveRecord objects. ActiveJob probably serializes them as GlobalIDs in the `WebhookJob` arguments and re-reads them when `WebhookJob` runs. That would be a third read point after `EventDispatcherJob`, and a deleted row would be dropped through `discard_on` [I]. Tie to S1 and S3.

### 7.2 Webhook-subscribable events (all 15)

The allowlist is `app/models/webhook.rb:33-36` [V]. Subscriptions are validated against it [V `webhook.rb:51-55`]. "Recommended" means D5 step 8.

| Event (`event` value)                                   | Payload root and extra keys                                                                        | Fires when                                   | Recommended (D5) | Notes                                                                                                |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------- |
| `conversation_created`                                  | Conversation payload (7.4)                                                                         | After create commit                          | Yes              | `waiting_since` set; no `changed_attributes` [V `webhook_listener.rb:18-23`]                         |
| `conversation_updated`                                  | Conversation payload + `changed_attributes`                                                        | Listed key changes (7.7)                     | Yes              | Built at job time [V]                                                                                |
| `conversation_status_changed`                           | Conversation payload + `changed_attributes` (probably null, see 2.7)                               | Any status save                              | Yes              | Use the snapshot status, not the diff [I; SP-2, §12]                                                 |
| `message_created`                                       | Message payload (7.4), with full conversation                                                      | After create commit, if sendable             | Yes              | Includes private outgoing [V `webhook_listener.rb:25-33`]                                            |
| `message_updated`                                       | Message payload, **no** `changed_attributes`                                                       | Any committed update with `previous_changes` | Yes              | Status transitions, `source_id`, content edits [V `webhook_listener.rb:35-43`; `message.rb:446-452`] |
| `contact_created`                                       | Contact payload                                                                                    | Contact create                               | Yes              | No timestamps in payload [I, note 05 §D]                                                             |
| `contact_updated`                                       | Contact payload + `changed_attributes`                                                             | Every committed contact update               | Yes (volume)     | See 7.10 [V `webhook_listener.rb:60-66`]                                                             |
| `webwidget_triggered`                                   | Contact-inbox payload + `event_info`                                                               | Widget session events                        | No               | Reaches account webhooks too [V `webhook_listener.rb:45-51, 154-157`]                                |
| `inbox_created`, `inbox_updated`                        | Inbox payload with raw `channel`; `inbox_updated` adds `changed_attributes`                        | Only if `ENABLE_INBOX_EVENTS` is set         | No (D15)         | [V `inbox.rb:215-217, 247-256`; `webhook_listener.rb:69-74`]                                         |
| `conversation_typing_on`, `conversation_typing_off`     | `user`, `conversation` (full), `is_private`                                                        | Typing endpoints                             | No               | [V `webhook_listener.rb:110-132`]                                                                    |
| `article_created`, `article_updated`, `article_deleted` | Article payload; `article_updated` adds `changed_attributes`; `article_deleted` sends article data | Article events                               | No               | [V `webhook_listener.rb:86-108`]                                                                     |

Subscription scope: webhooks are account-scoped. `webhook.inbox_id` is accepted by the API but does not scope delivery, and `inbox_type` webhooks are never fired by `WebhookListener` [V `webhook_listener.rb:137`; V `app/controllers/api/v1/accounts/webhooks_controller.rb:25-27`].

### 7.3 Events that are not webhook-subscribable

Not in the allowlist [V `webhook.rb:33-36`]. Emitters, for awareness:

- `conversation.opened`, `conversation.resolved` (`notify_status_change`, 2.7); `conversation.read` (contact last-seen saved) [V].
- `conversation.contact_changed`, `conversation.deleted` (contact change; conversation destroy, unread listener only) [V `conversation.rb:351-355, 397-407`].
- `conversation.bot_handoff`, `conversation.mentioned`, `conversation.unread_count_changed`, `assignee.changed`, `team.changed` [I note 05 §P].
- `reply.created`, `first.reply.created` (`message.rb:401-403, 438-439`) [V].
- `contact.merged`, `contact.deleted` [V `contact.rb:243-251`; merge path [I]]; `notification.*`, `agent.added`, `agent.removed` [I note 05 §P].

### 7.4 Payload shapes

Built from `Conversations::EventDataPresenter#push_data` (`app/presenters/conversations/event_data_presenter.rb:2-22`) and `webhook_data` (`:25-30`), with `account` and a `messages` array of the webhook-normalised last public message [V].

**Conversation payload** (`conversation_*`, and the nested `conversation` in message and typing payloads):

| Group          | Keys and wire types                                                                                                                                                                                                                                                               | Tag                                         |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Identity       | `id` (int, display_id), `inbox_id` (int), `channel` (string channel type), `account` {id, name} (webhook only)                                                                                                                                                                    | [V] presenter lines 6, 8-9, 27              |
| State          | `status` (string), `priority` (string or null), `snoozed_until` (raw timestamp or null), `labels` (array), `custom_attributes`, `additional_attributes`, `can_reply` (bool), `anonymous_caller` (bool)                                                                            | [V] presenter lines 4, 11, 13-15, 18, 54-55 |
| Read and clock | `waiting_since` (int, `0` when unset), `first_reply_created_at` (raw, null when unset), `agent_last_seen_at`, `contact_last_seen_at` (int, `0` when unset), `last_activity_at` and `timestamp` (int), `last_message_at` (float or null), `created_at` (int), `updated_at` (float) | [V] presenter lines 17, 19, 71-77           |
| Derived        | `unread_count` (int, capped at 10)                                                                                                                                                                                                                                                | [V] presenter line 16                       |
| People         | `meta` {`sender` (contact push data), `assignee`, `assignee_type`, `team`, `hmac_verified`}                                                                                                                                                                                       | [V] presenter lines 59-67                   |
| Embedded       | `contact_inbox` (raw ActiveRecord object, JSON includes `pubsub_token`); `messages` (at most one, the last public message)                                                                                                                                                        | [V] presenter lines 7, 44-50                |
| Event          | `event` (snake_case); `changed_attributes` on update events                                                                                                                                                                                                                       | [V] `webhook_listener.rb:10-16`             |

**Message payload** (`message_created`, `message_updated`, from `Message#webhook_data`, `app/models/message.rb:209-228`):

| Key                                           | Wire form                                                                                                                                             | Tag                                          |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `id`, `conversation`, `inbox`, `account`      | Global message id (not display_id); full conversation webhook payload (includes `contact_inbox.pubsub_token`); `{id, name}` for `inbox` and `account` | [V] lines 211, 216, 218-219; note 12 claim 5 |
| `message_type`, `content_type`, `status`      | **String labels**, for example `"incoming"` (`message_type` enum at 89)                                                                               | [V] lines 214, 220, 224                      |
| `content`, `private`, `source_id`             | Normalised text; boolean; string or null                                                                                                              | [V] lines 215, 221, 223                      |
| `content_attributes`, `additional_attributes` | Full hashes                                                                                                                                           | [V] lines 212-213                            |
| `sender`, `attachments`                       | Contact or user webhook data, or null; attachment push data only when present                                                                         | [V] lines 222, 226                           |
| `created_at`                                  | Time, serialised as an ISO 8601 string                                                                                                                | [V] line 217; [I] format                     |

- Not present: `updated_at`, `echo_id`, `uuid`, any `changed_attributes`, and any `conversation_id` at the top level (use `conversation.id`, which is the display_id).

**Contact payload** (`Contact#webhook_data`, `app/models/contact.rb:164`): `account`, `additional_attributes`, `avatar`, `custom_attributes`, `email`, `id`, `identifier`, `name`, `phone_number`, `thumbnail`, `blocked`, `contact_type`; no timestamps [I, note 01 §7.9].

**Typing payload:** `event`, `user` (user webhook data), `conversation` (full conversation payload), `is_private` [V `webhook_listener.rb:120-131`].

### 7.5 Encoding differences for `message_type` and timestamps

| Context                                                                    | `message_type`                                | `created_at`          | `status`     | Tag                                                                                                     |
| -------------------------------------------------------------------------- | --------------------------------------------- | --------------------- | ------------ | ------------------------------------------------------------------------------------------------------- |
| `message_created` / `message_updated` root                                 | String label                                  | ISO 8601 string       | String label | [V] `message.rb:217, 220, 224`                                                                          |
| Nested `conversation.messages[]` (inside any conversation-bearing payload) | **Integer** (`message_type_before_type_cast`) | Integer epoch seconds | String label | [V] `message.rb:157-165` (`created_at.to_i`, before-type-cast); [I] Rails `_before_type_cast` semantics |
| ActionCable push                                                           | Integer                                       | Integer epoch seconds | String label | [V] `message.rb:157-167`                                                                                |
| REST create and list responses                                             | Integer                                       | Integer epoch seconds | String label | [V] note 12 claim 6 (`_message.json.jbuilder`)                                                          |

Consumers must map the integer form (0 to 3) and the string form separately. The same field name carries both types across payloads.

### 7.6 Signing and headers

| Header or behaviour      | Value                                                                                                                                                | Tag                                                               |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Method, body             | `POST`, body = `payload.to_json`, computed when `WebhookJob` runs                                                                                    | [V] `lib/webhooks/trigger.rb:41-47`                               |
| `Content-Type`, `Accept` | `application/json`                                                                                                                                   | [V] `trigger.rb:55`                                               |
| `X-Chatwoot-Delivery`    | UUID minted per listener enqueue, per endpoint, per event; not stable across retries                                                                 | [V] `webhook_listener.rb:142`; `trigger.rb:56`                    |
| `X-Chatwoot-Timestamp`   | `Time.now.to_i` at request time; only if a secret exists                                                                                             | [V] `trigger.rb:57-59`                                            |
| `X-Chatwoot-Signature`   | `sha256=` + HMAC-SHA256(secret, `"<ts>.<raw body>"`)                                                                                                 | [V] `trigger.rb:60`                                               |
| Secret                   | Per endpoint, `has_secure_token`, encrypted when encryption is configured                                                                            | [V] `app/models/concerns/webhook_secretable.rb:5-6`               |
| Secret exposure          | Returned in webhook JSON on create and update                                                                                                        | [V] `app/views/api/v1/accounts/webhooks/_webhook.json.jbuilder:6` |
| Rotation and replay      | No API route rotates a webhook secret (delete and recreate); the replay window is not enforced by Chatwoot, so the receiver must check the timestamp | [I] note 05 §F (routes not re-read)                               |

Receivers verify `sha256=HMAC-SHA256(secret, ts + "." + raw_body)` over the exact bytes before parsing [V `trigger.rb:60`].

### 7.7 Delivery semantics

| Behaviour                      | Evidence                                                                                                                                                                | Tag                                                                                             |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Timeout                        | `WEBHOOK_TIMEOUT`, default 5 s, applied to open and read; configurable                                                                                                  | [V] `trigger.rb:118-122`; `config/installation_config.yml:82-85`                                |
| Success                        | Any 2xx. Non-2xx raises `SafeFetch::HttpError`                                                                                                                          | [V] note 12 claim 4                                                                             |
| Failure                        | Any exception: logged at warn; no retry; no dead-letter                                                                                                                 | [V] `trigger.rb:26-37`; `webhook_job.rb` (no `retry_on`)                                        |
| Redirects and private networks | Redirects followed by `SafeFetch`; private networks blocked unless `SAFE_FETCH_ALLOW_PRIVATE_NETWORK` is set (global)                                                   | [V] note 12 claim 4 (`lib/safe_fetch/private_network_request.rb:21`; `lib/safe_fetch.rb:36-38`) |
| Concurrency                    | Sidekiq concurrency default 10                                                                                                                                          | [V] `config/sidekiq.yml:7`                                                                      |
| Ordering                       | None. Enqueue order is not delivery order                                                                                                                               | [I] (S4 to confirm)                                                                             |
| Duplicates                     | Possible: repeated commits dispatch repeatedly, and an earlier listener raising causes `EventDispatcherJob` to retry and re-run `WebhookListener` with new delivery ids | [V] `webhook_listener.rb:142`; [I] retry path, **[S14]** for Wisper                             |
| Delivery log, replay           | None found in the paths searched                                                                                                                                        | [I] note 05 §F                                                                                  |
| Inbox-scoped delivery          | `inbox_id` does not scope delivery                                                                                                                                      | [V] `webhook_listener.rb:137`                                                                   |

### 7.8 When `conversation_updated` fires

It fires only when `previous_changes` intersects the key list, or a listed additional attribute changed [V `app/models/conversation.rb:357-371`].

| Change                                                                                                                                                                                                                                                                                                                              | Fires?                                                                                                   | Tag                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `status`, `assignee_id`, `assignee_agent_bot_id`, `ai_assignee_type`, `team_id`, `priority`, labels (`label_list`), `custom_attributes`, `snoozed_until`, `waiting_since` (normal update; resolve's `update_column` does not), `first_reply_created_at`, `conversation_language`, `auto_translate_disabled` (additional attributes) | Yes                                                                                                      | [V] `conversation.rb:74, 364-371`                                                                              |
| `last_activity_at`, `last_message_at`, `agent_last_seen_at`, `assignee_last_seen_at`, `contact_last_seen_at`, `unread_count`                                                                                                                                                                                                        | **No**                                                                                                   | [V] `conversation.rb:363-371`; `conversation_message_activity.rb:22-36`; `conversations_controller.rb:157-159` |
| `updated_at` alone                                                                                                                                                                                                                                                                                                                  | **No**                                                                                                   | [V] same                                                                                                       |
| Enterprise: `sla_policy_id`, call attributes                                                                                                                                                                                                                                                                                        | Yes, in Enterprise only **[ENT — do not copy]** `enterprise/app/models/enterprise/conversation.rb:28-37` | [V] note 12 claim 9                                                                                            |

Consequence: a status change in a resolve clears `waiting_since` silently after the status event. The `conversation_updated` payload is rebuilt later, so it shows `waiting_since` as `0` [V note 12 claim 9].

### 7.9 `changed_attributes` semantics

Shape: an array of single-key hashes `{attr: {previous_value, current_value}}`, built from the hash passed by the dispatcher [V `app/listeners/base_listener.rb:37-43`].

| Event                         | `changed_attributes`                                                                                           | Tag                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `conversation_created`        | Absent                                                                                                         | [V `webhook_listener.rb:18-23`]                                                 |
| `conversation_updated`        | All of that save's `previous_changes`, not only listed keys. A status save therefore includes `updated_at` too | [V `conversation.rb:358-360`; `base_listener.rb:42`]                            |
| `conversation_status_changed` | Probably `null` (`status_change` accessor)                                                                     | [I]; SP-2 (§12); spec `conversation_spec.rb:192-200` compares the same accessor |
| `contact_updated`             | `previous_changes` of the save; always includes `updated_at`, so never blank                                   | [V] `contact.rb:239-241`; `webhook_listener.rb:60-66`                           |
| `message_updated`             | None                                                                                                           | [V] `webhook_listener.rb:35-43`                                                 |
| `inbox_updated`               | `previous_changes` or the reauthorization hash; gated                                                          | [V] `inbox.rb:215-217, 253-256`                                                 |

### 7.10 Volume

- `contact_updated` fires on every committed contact update [V `contact.rb:67, 239-241`].
- Each inbound message from a `Contact` sender runs `sender.update(last_activity_at:)`, which fires `contact_updated` [V `message.rb:390-392`]. That is roughly one `contact_updated` per inbound message, before other contact edits [I].
- Outbound messages sent by a `User` do not update the contact [V `message.rb:390-392`].

### 7.11 Sensitive data in payloads

| Data                                                                                                                          | Where it appears                                                                     | Gate                       | Tag                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `contact_inbox.pubsub_token`                                                                                                  | Conversation payload, and the nested conversation in `message_*` and typing payloads | None (always)              | [V] `presenter:7`; `message.rb:216`; `webhook_listener.rb:120-131`; schema `db/schema.rb:836, 841`. **[S1]** |
| Inbox `channel` raw (WhatsApp `provider_config` such as `api_key` and `app_secret`; `Channel::Api` `secret` and `hmac_token`) | `inbox_created` and `inbox_updated`                                                  | `ENABLE_INBOX_EVENTS` only | [V] `inbox.rb:215, 247, 253`; [I] channel columns (note 05 §D). **[S2]**                                     |
| Webhook secret                                                                                                                | Webhook JSON on create and update; held in Sidekiq job arguments while queued        | None                       | [V] `_webhook.json.jbuilder:6`; `webhook_listener.rb:140-142`; [I]; SP-4 (§12)                               |
| Contact PII (email, phone, custom attributes)                                                                                 | `sender` in `message_*`; `contact` in `contact_*`                                    | None                       | [V] `message.rb:222`                                                                                         |
| Attachment `data_url`                                                                                                         | Attachment push data                                                                 | None                       | [I] note 01 §7.11 (redirect URL)                                                                             |

Implication: redact before persistence (D5 step 4, D15) and do not subscribe to `inbox_*` (D15).

## 8. ActionCable (comparison)

| Dimension            | ActionCable (`RoomChannel`)                                                                                                                                     | Account webhooks                                   | Relevance                                                        |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------- |
| Transport            | Redis adapter; sync listener for conversation and message events                                                                                                | HTTP POST from `WebhookJob`, asynchronous          | [I] note 05 §M                                                   |
| Auth                 | Subscription by `pubsub_token` and `user_id`; the connection itself has no auth                                                                                 | HMAC per endpoint                                  | [I] note 05 §M                                                   |
| Payload              | `push_data` and `push_event_data` (not the webhook shape); no `account` or nested messages                                                                      | Webhook shape (7.4)                                | [V] `action_cable_listener.rb:139, 168`                          |
| Private and activity | Not sent to contact sessions                                                                                                                                    | Private sent; activity not sent                    | [I] note 05 §M; `app/listeners/action_cable_listener.rb:206-210` |
| Role filtering       | OSS sends to all inbox members. Custom-role filtering is Enterprise only **[ENT — do not copy]** `enterprise/app/listeners/enterprise/action_cable_listener.rb` | Not filtered                                       | [I] note 05 §M                                                   |
| Stability            | Unversioned internal Rails protocol                                                                                                                             | Documented headers and payloads, still unversioned | [I]                                                              |
| SellerDesk stance    | Not consumed (D7)                                                                                                                                               | Consumed only as hints (D5, D7)                    | D7                                                               |

## 9. Scheduled jobs that touch an inbox

| Job                                                      | Cadence                            | Queue                        | Effect on conversations                                                                                        | Emits webhook?                                                     | Tag                                                                                                    |
| -------------------------------------------------------- | ---------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `TriggerScheduledItemsJob`                               | `*/5 * * * *`                      | `scheduled_jobs`             | Enqueues snooze wake-up, WhatsApp template sync and automation jobs                                            | Indirectly                                                         | [V] `config/schedule.yml:17-20`; `app/jobs/trigger_scheduled_items_job.rb:4-21`                        |
| `ReopenSnoozedConversationsJob`                          | Enqueued every 5 minutes           | `low`                        | Snoozed → open, within the 3-day window (2.4)                                                                  | Yes: status and updated events (via `open!`)                       | [V] `reopen_snoozed_conversations_job.rb:5`                                                            |
| `trigger_conversations_resolution_job` → `ResolutionJob` | `AUTO_RESOLVE_CRON`, default `*/5` | `scheduled_jobs`, then `low` | Open → resolved, up to 100 per account per run (2.5)                                                           | Yes: status and updated events                                     | [V] `schedule.yml:23-26`; `resolution_job.rb:6`                                                        |
| `periodic_assignment_job`                                | `*/30 * * * *`                     | `scheduled_jobs`             | Assigns open unassigned conversations for inboxes with a policy (OSS, V2)                                      | Yes: assignee changes                                              | [V] `schedule.yml:77-80`; [I] behaviour                                                                |
| `remove_orphan_conversations_job`                        | `0 */12 * * *`                     | `scheduled_jobs`             | `destroy_all` in batches of 1000 for conversations with a missing contact or inbox, active within the last day | No subscribable event (`conversation.deleted` is not subscribable) | [V] `schedule.yml:91-93`; `app/services/internal/remove_orphan_conversations_service.rb:13-15, 28, 32` |
| `Channels::Whatsapp::TemplatesSyncSchedulerJob`          | Enqueued every 5 minutes           | `scheduled_jobs`             | Syncs templates for channels whose list is older than 3 h, capped at 25 per run                                | No                                                                 | [V] `app/jobs/channels/whatsapp/templates_sync_scheduler_job.rb:8-9`; `lib/limits.rb:3`                |
| `trigger_hourly_scheduled_items_job`                     | `0 * * * *`                        | `scheduled_jobs`             | WhatsApp channel health sync                                                                                   | No                                                                 | [I] note 05 §L; [V] `schedule.yml:28-32`                                                               |
| `dispatch_conversation_monitors_job`                     | `* * * * *`                        | `scheduled_jobs`             | Enterprise only **[ENT — do not copy]**                                                                        | Not applicable to CE                                               | [V] `schedule.yml:5-9`; [I] note 05 §L                                                                 |
| `Internal::RemoveStaleContactInboxesJob`                 | `30 22 * * *`                      | `scheduled_jobs`             | Removes contact inboxes with no conversations older than three months                                          | No                                                                 | [I] note 05 §L                                                                                         |

Enterprise adds SLA, campaign and Copilot recovery jobs to `TriggerScheduledItemsJob` **[ENT — do not copy]** `enterprise/app/jobs/enterprise/trigger_scheduled_items_job.rb:2-15` [V note 12 claim 14].

## 10. Reconciliation primitives and their limits

| Need                                                                             | Primitive                                                              | Limit or caveat                                                                                                                                                 | Tag                                                              |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Recently active conversations                                                    | `GET conversations?sort_by=last_activity_at_desc&status=all`, paged 25 | `status` defaults to `open`; `last_activity_at` moves on message creation only, so assignee, label, priority and snooze changes without a message can be missed | [V] `conversation_finder.rb:64, 137, 197`; [I] activity coverage |
| Changed since time T                                                             | `updated_within`                                                       | **Unpaginated**, undocumented; do not use                                                                                                                       | [V] `conversation_finder.rb:194-195`; note 05 §N                 |
| One conversation, with labels and assignee                                       | `GET conversations/:display_id`                                        | Includes `updated_at` float and `waiting_since`; labels are replace-all on write (5.3)                                                                          | [V] `routes.rb:203`; `label_concern.rb:2-5`; note 12 claim 13    |
| Messages after a cursor                                                          | `GET messages?after=<id>`                                              | At most 100 per call; cursor is id, ordered by created_at                                                                                                       | [V] `message_finder.rb:39-41`                                    |
| Window around a known message                                                    | `GET messages?before=&after=`                                          | Up to 1000; inclusive lower bound                                                                                                                               | [V] `message_finder.rb:50-54`                                    |
| Message status                                                                   | Re-read the window (no `show`, no delta)                               | O(conversation length) per conversation                                                                                                                         | [V] `routes.rb:212`                                              |
| Contacts                                                                         | `GET contacts`, `GET contacts/:id`                                     | Index hides contacts with no email, phone or identifier; search and show do not                                                                                 | [V] note 12 claim 15 (`contact.rb:181-185`)                      |
| Native unread                                                                    | `GET unread_counts`                                                    | Flag off by default; open-only sidebar                                                                                                                          | [V] `features.yml:28-31`; `refresher.rb:103-105`                 |
| Counts                                                                           | `GET conversations/meta`                                               | Full aggregate per call                                                                                                                                         | [V] `conversation_finder.rb:41-55, 161-170`                      |
| Subscriptions                                                                    | `GET webhooks`                                                         | Confirms endpoint and subscription list                                                                                                                         | [V] `routes.rb:463`                                              |
| Account event feed, delivery log, replay, changed-since for messages or contacts | None                                                                   | Absent in the code paths searched                                                                                                                               | [I]                                                              |

## 11. Implications for SellerDesk

Factual consequences of the analysis above. Each cites the decision it affects. None of them is a new decision.

### 11.1 Consequences

| #   | Consequence                                                                                                                                                                                                                                                                                                                         | Affects        | Evidence                              |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------- |
| 1   | Chatwoot's conversation key is `(account_id, display_id)`. Store that pair as the provider key, not the internal id                                                                                                                                                                                                                 | D1, D4         | 1.1; [V] `db/schema.rb:1063`          |
| 2   | Redaction must cover `contact_inbox.pubsub_token` in every payload that embeds a conversation: conversation, `message_*`, and typing. Channel secrets appear only in `inbox_*` events, which exist only when `ENABLE_INBOX_EVENTS` is set (S2)                                                                                      | D5 step 4, D15 | 7.11; [V] `message.rb:216`            |
| 3   | Message webhooks carry the conversation state read at job time, so `message_created` is not a conversation source of truth. Conversation state needs a version rule                                                                                                                                                                 | D5 step 7      | 7.4; [V] `message.rb:216`             |
| 4   | Unread, last-activity and last-seen cannot be built from webhooks alone                                                                                                                                                                                                                                                             | D6, D8         | 3.1, 7.8                              |
| 5   | Status changes (`sent`, `delivered`, `read`, `failed`) arrive only as `message_updated` or in a window re-read. A status sweep must re-read windows                                                                                                                                                                                 | D6 mode 2, D14 | 6.8, 10                               |
| 6   | Never set `source_id` on outbound messages. The correlation key `sellerdesk_client_message_id` round-trips into `message_created`; `echo_id` does not                                                                                                                                                                               | D14            | 6.2; S15                              |
| 7   | Escape `{{` and `{%` in seller text before send. Stored content can differ from sent content, so content matching is not a correlation method                                                                                                                                                                                       | D14            | 6.6; S16                              |
| 8   | Instagram provider error responses set `failed` with `external_error`, and a raised Instagram exception can leave `sent` (proposed spike SP-5, §12). The WhatsApp closed-window case sets `failed`. Other WhatsApp exceptions escape to Sidekiq retry [I], so duplicate provider sends are possible. Never auto-recreate on timeout | D14            | 6.4                                   |
| 9   | Chatwoot enforces the WhatsApp window asynchronously, with an ingest-time clock. It does not enforce Instagram's window on send                                                                                                                                                                                                     | D11            | 6.9                                   |
| 10  | Needs Action comes from message events. Chatwoot's `waiting_since` is a cross-check, and `0` means unset                                                                                                                                                                                                                            | D9             | 3.6, 3.10                             |
| 11  | Chatwoot read state is shared, silent and capped. The unread endpoint can move it backwards                                                                                                                                                                                                                                         | D8             | 3.2, 3.3                              |
| 12  | Snooze wake-up is bounded to three days, and auto-resolve resolves waiting conversations by default. D21 names `auto_resolve_duration`, but the live setting key is `auto_resolve_after`; `auto_resolve_duration` survives only in a stale annotation                                                                               | D10, D21       | 2.4, 2.5; [V] `account.rb:6, 57, 118` |
| 13  | A human-token `toggle_status` to open reassigns the conversation to that token's user                                                                                                                                                                                                                                               | D3, D16        | 2.2                                   |
| 14  | Labels are replace-all, and Contact and Conversation share one tag namespace. A SellerDesk tag mirror must read-modify-write with a race guard                                                                                                                                                                                      | D16            | 5.3                                   |
| 15  | Agent reads include private notes and activity unless `filter_internal_messages` is sent. SellerDesk reads should always pass it                                                                                                                                                                                                    | D16            | 6.8                                   |
| 16  | Webhook secrets are returned in JSON and are not rotatable by API. Store them encrypted and plan delete-and-recreate                                                                                                                                                                                                                | D15            | 7.6                                   |
| 17  | The conversation list is offset-paged, and `updated_within` is unbounded. Keep reconciliation on bounded windows                                                                                                                                                                                                                    | D6             | 4.5, 10                               |
| 18  | The flood guard counts all message types, including private notes and activity, and returns 422                                                                                                                                                                                                                                     | D14            | 6.5; S10                              |
| 19  | D21 pins mute out; Chatwoot mute also drops WhatsApp inbound from the blocked contact                                                                                                                                                                                                                                               | D21            | 2.6                                   |
| 20  | Under CE-only (D2), the Enterprise behaviour in 7.8, 2.3, 6.9, 4.7 and 5.1 does not exist. CE webhook gating is always on                                                                                                                                                                                                           | D2             | [V] `app/models/account.rb:171-173`   |

### 11.2 Receiver checklist (derived; inputs to D5 and D6)

1. Subscribe to the seven recommended events only. Never subscribe to `inbox_*`, and keep `ENABLE_INBOX_EVENTS` unset (D5 step 8, D15).
2. Verify `sha256=HMAC-SHA256(secret, ts + "." + raw_body)` over the raw bytes, using a constant-time compare, before parsing. Apply a timestamp age window of SellerDesk's choosing; Chatwoot does not enforce one (D5 step 2).
3. Check that the payload's account id matches the workspace's stored account id (D5 step 3).
4. Redact `pubsub_token` from every nested conversation object, and any channel secret, before persisting (D5 step 4; S1, S2).
5. Persist a durable receipt, then return 2xx well inside 5 s (D5 step 5).
6. Do not dedupe on `X-Chatwoot-Delivery`. Dedupe on the logical event: conversation events on `(account, display_id)` with the payload `updated_at` as a version, and message events on message `id` (D5 step 7).
7. Treat `waiting_since` and `first_reply_created_at` of `0` or null as unset. Do not treat `changed_attributes` on status events as authoritative (7.9).
8. Use the status rank `sent` < `delivered` < `read`. Treat `failed` as non-absorbing (D5 step 7; 6.5).
9. A `message_updated` before its `message_created` creates a stub. A missing parent conversation is fetched by REST under a per-conversation lock (D5 step 7).
10. Route private notes (`private: true`) away from customer-facing logic (D5 step 9).
11. Activity messages never arrive, so `last_activity_at` must come from reconciliation (D5 step 9; D6).
12. Coalesce `contact_updated`, which is high volume (D5 step 10; 7.10).
13. Run tail, status and daily deep sweeps within the call budget. Do not use `updated_within` (D6).
14. After any outage, widen the lookback. Webhooks are not replayable (D6 mode 4).
15. Key every Chatwoot entity on `(account, display_id)` or the message id, never on a bare display id (1.1).
16. Correlate outbound sends on `content_attributes.sellerdesk_client_message_id` and the returned message id. Never set `source_id`, and do not rely on `echo_id` in webhooks (D14).

## 12. Open items and spikes

| ID   | Question                                                                                                                                                                                               | Relevance         | Source                     |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- | -------------------------- |
| S1   | `pubsub_token` present in conversation payloads (and nested in message and typing payloads)                                                                                                            | 7.11; D15         | doc 10 §5                  |
| S2   | Channel secrets present in `inbox_*` events when `ENABLE_INBOX_EVENTS=1`                                                                                                                               | 7.11; D15         | doc 10 §5                  |
| S3   | Exactly one POST per event, no retry on 5xx, headers as stated                                                                                                                                         | 7.6, 7.7          | doc 10 §5                  |
| S4   | Arrival order versus commit order under concurrency                                                                                                                                                    | 7.7               | doc 10 §5                  |
| S7   | Snooze with a past `snoozed_until` never wakes; the API accepts it                                                                                                                                     | 2.4               | doc 10 §5                  |
| S10  | 201st message per minute per conversation returns 422                                                                                                                                                  | 6.5               | doc 10 §5                  |
| S13  | `EXPLAIN` of the messages cursor and the conversation list on production-sized data                                                                                                                    | 4.5, 10           | doc 10 §5                  |
| S14  | Listener exception causes retry of `EventDispatcherJob` and new delivery ids (Wisper semantics)                                                                                                        | 7.1, 7.7          | doc 10 §5                  |
| S15  | `content_attributes.sellerdesk_client_message_id` round-trips into `message_created`                                                                                                                   | 6.2; D14          | doc 10 §5                  |
| S16  | Liquid escaping of `{{` and `{%` on WhatsApp and Instagram                                                                                                                                             | 6.6; D14          | doc 10 §5                  |
| S18  | Reconciler recovers from a 30-minute outage within budget                                                                                                                                              | 10; D6            | doc 10 §5                  |
| SP-1 | Are `contact_inbox` and `channel` in the webhook arguments serialised as GlobalIDs and re-read when `WebhookJob` runs? If a row is deleted in between, is the delivery discarded through `discard_on`? | 7.1               | proposed, not in doc 10 §5 |
| SP-2 | What is the `changed_attributes` of `conversation_status_changed`? Does `conversation_updated` carry the previous and current status for a resolve?                                                    | 2.7, 7.9          | proposed                   |
| SP-3 | On `conversations?q=…`, when one conversation has two matching messages, does `meta.all_count` match the number of distinct conversations, and does the list length match?                             | 4.3               | proposed                   |
| SP-4 | While queued, do Sidekiq job arguments hold the webhook secret and payload in Redis?                                                                                                                   | 11.1 row 16; 7.11 | proposed                   |
| SP-5 | When Instagram raises a non-HTTP exception in `perform_reply`, does the message stay `sent` with no `external_error`?                                                                                  | 6.4               | proposed                   |

## Appendix A. Evidence index

"Checked this pass" is `Y` when this document's author read the cited line in this pass. `N` means the fact is carried from note 12 (which verified it in code) or from research notes 01, 02 or 05 (not re-read here). Claims marked `N` and not in note 12 are tagged [I] in the text.

| #   | Claim                                                                                                         | Path:line                                                                                                                                                                                                                                                                                                                                                                   | Tag                 | Checked this pass                       |
| --- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | --------------------------------------- |
| A01 | Status and priority enums; creation rules (blocked, campaign, bot)                                            | `app/models/conversation.rb:92-93, 327-345`                                                                                                                                                                                                                                                                                                                                 | [V]                 | Y                                       |
| A02 | `waiting_since` set on create; silent clear on resolve; snooze reset                                          | `app/models/conversation.rb:145, 294-305, 311-313`                                                                                                                                                                                                                                                                                                                          | [V]                 | Y (294-305, 311-313)                    |
| A03 | Unread scopes and cap; `resolvable_all` and `resolvable_not_waiting`                                          | `app/models/conversation.rb:73, 102-111, 205-215`                                                                                                                                                                                                                                                                                                                           | [V]                 | Y (107-111)                             |
| A04 | `conversation_updated` key list; `notify_status_change` and `status_change` argument                          | `app/models/conversation.rb:357-371, 397-407`                                                                                                                                                                                                                                                                                                                               | [V]                 | Y                                       |
| A05 | Toggle status and priority                                                                                    | `app/models/conversation.rb:178-188`                                                                                                                                                                                                                                                                                                                                        | [V]                 | Y                                       |
| A06 | Controller: `toggle_status` (snooze parse, human open); `update_last_seen`, `unread`, throttle, silent write  | `app/controllers/api/v1/accounts/conversations_controller.rb:83-93, 113-187`                                                                                                                                                                                                                                                                                                | [V]                 | Y                                       |
| A07 | Activity bump and `updated_at`, `last_message_at`                                                             | `app/models/concerns/conversation_message_activity.rb:20-36`                                                                                                                                                                                                                                                                                                                | [V]                 | Y                                       |
| B01 | Message enums; `echo_id` accessor and push data; public chat message and chat scope                           | `app/models/message.rb:85, 89-105, 123, 157-171`                                                                                                                                                                                                                                                                                                                            | [V]                 | Y (89, 105; content types from note 12) |
| B02 | Webhook data (message)                                                                                        | `app/models/message.rb:209-228`                                                                                                                                                                                                                                                                                                                                             | [V]                 | Y                                       |
| B03 | First-reply and waiting rules                                                                                 | `app/models/message.rb:279-289, 394-428, 435-444`                                                                                                                                                                                                                                                                                                                           | [V]                 | Y                                       |
| B04 | Reopen rules; callback order (create and update)                                                              | `app/models/message.rb:147-151, 380-388, 446-452, 460-495`                                                                                                                                                                                                                                                                                                                  | [V]                 | Y                                       |
| B05 | Flood guard                                                                                                   | `app/models/message.rb:344-354`; `lib/limits.rb:13-15`                                                                                                                                                                                                                                                                                                                      | [V]                 | Y                                       |
| B06 | Liquid processing                                                                                             | `app/models/concerns/liquidable.rb:5-7, 22-68`                                                                                                                                                                                                                                                                                                                              | [V]                 | Y                                       |
| B07 | `message_created` sendable filter                                                                             | `app/models/concerns/message_filter_helpers.rb:8-10`                                                                                                                                                                                                                                                                                                                        | [V]                 | Y                                       |
| C01 | Message builder keys                                                                                          | `app/builders/messages/message_builder.rb:10-21, 127-177`                                                                                                                                                                                                                                                                                                                   | [V]                 | Y (partial); 41-49 from note 12         |
| C02 | Send suppression; send job mapping                                                                            | `app/services/base/send_on_channel_service.rb:13-19, 42-51`; `app/jobs/send_reply_job.rb:2-30`                                                                                                                                                                                                                                                                              | [V]                 | Y                                       |
| C03 | Status guard                                                                                                  | `app/services/messages/status_update_service.rb:10-45`                                                                                                                                                                                                                                                                                                                      | [V]                 | Y                                       |
| C04 | WhatsApp window failure and rescue; Instagram send and error paths                                            | `app/services/whatsapp/send_on_whatsapp_service.rb:8-20`; `app/services/instagram/base_send_service.rb:10-29, 58-69, 78`                                                                                                                                                                                                                                                    | [V]                 | Y                                       |
| C05 | Message finder cursors                                                                                        | `app/finders/message_finder.rb:19-66`                                                                                                                                                                                                                                                                                                                                       | [V]                 | Y                                       |
| C06 | Agent message index, retry and update                                                                         | `app/controllers/api/v1/accounts/conversations/messages_controller.rb:2, 4-34, 73-75, 101-104`                                                                                                                                                                                                                                                                              | [V]                 | Y                                       |
| D01 | Conversation finder; sort options                                                                             | `app/finders/conversation_finder.rb:1-200`; `app/services/conversations/sort_service.rb:2-30`                                                                                                                                                                                                                                                                               | [V]                 | Y                                       |
| D02 | Filter keys (conversations)                                                                                   | `lib/filters/filter_keys.yml:16-123`                                                                                                                                                                                                                                                                                                                                        | [V]                 | Y (partial)                             |
| D03 | Snooze wake-up job; auto-resolve job and scheduler                                                            | `app/jobs/conversations/reopen_snoozed_conversations_job.rb:4-7`; `app/jobs/trigger_scheduled_items_job.rb:12`; `app/jobs/conversations/resolution_job.rb:4-27`; `app/jobs/account/conversations_resolution_scheduler_job.rb:4-8`                                                                                                                                           | [V]                 | Y                                       |
| D04 | Schedule entries; limits                                                                                      | `config/schedule.yml:5-32, 77-93`; `lib/limits.rb:2-3, 22-25`                                                                                                                                                                                                                                                                                                               | [V]                 | Y (schedule partial)                    |
| E01 | Auto-resolve setting key and stale annotation                                                                 | `app/models/account.rb:6, 52-57, 118`                                                                                                                                                                                                                                                                                                                                       | [V]                 | Y                                       |
| E02 | Mute; widget reply gate; conversation builder lookup                                                          | `app/models/concerns/conversation_mute_helpers.rb:4-9`; `app/controllers/api/v1/widget/messages_controller.rb:50-55`; `app/builders/conversation_builder.rb:10-14`                                                                                                                                                                                                          | [V]                 | Y                                       |
| C07 | WhatsApp inbound from blocked contact; message window service                                                 | `app/services/whatsapp/incoming_message_base_service.rb:43`; `app/services/conversations/message_window_service.rb:2-3, 17-68`                                                                                                                                                                                                                                              | [V]                 | Y (window partial)                      |
| F01 | Webhook allowlist and validation; listener handlers and fan-out                                               | `app/models/webhook.rb:31, 33-36, 51-55`; `app/listeners/webhook_listener.rb:1-158`                                                                                                                                                                                                                                                                                         | [V]                 | Y                                       |
| F02 | Dispatcher lists; event and webhook jobs, discard                                                             | `app/dispatchers/sync_dispatcher.rb:7-9`; `app/dispatchers/async_dispatcher.rb:2-22` (13-19 read; 20-22 from note 12); `app/jobs/event_dispatcher_job.rb`; `app/jobs/webhook_job.rb`; `app/jobs/application_job.rb`                                                                                                                                                         | [V]                 | Y (partial)                             |
| F03 | Trigger: headers, signing, timeout, failure                                                                   | `lib/webhooks/trigger.rb:26-37, 41-63, 118-122`                                                                                                                                                                                                                                                                                                                             | [V]                 | Y                                       |
| F04 | Presenter (conversation payload)                                                                              | `app/presenters/conversations/event_data_presenter.rb:2-80`                                                                                                                                                                                                                                                                                                                 | [V]                 | Y                                       |
| F05 | Contact update dispatch; changed-attribute shape; inbox events gate                                           | `app/models/contact.rb:67, 235-251`; `app/listeners/base_listener.rb:37-43`; `app/models/inbox.rb:215, 247, 253`                                                                                                                                                                                                                                                            | [V]                 | Y                                       |
| F06 | Webhook secret JSON and token; webhook timeout default                                                        | `app/views/api/v1/accounts/webhooks/_webhook.json.jbuilder:6`; `app/models/concerns/webhook_secretable.rb:5-6`; `config/installation_config.yml:82-85`                                                                                                                                                                                                                      | [V]                 | Y (partial)                             |
| F07 | Sidekiq queues and retries                                                                                    | `config/sidekiq.yml:7, 9, 15-35`                                                                                                                                                                                                                                                                                                                                            | [V]                 | Y                                       |
| G01 | Contact-inbox `pubsub_token` column; trigram GIN index on messages content                                    | `db/schema.rb:836, 841, 1537`                                                                                                                                                                                                                                                                                                                                               | [V]                 | Y                                       |
| E03 | Feature flags and defaults (unread counts, search trigram, advanced search, assignment V2, last-message sort) | `config/features.yml:28-31, 168-171, 202-204, 209-212, 332-334`                                                                                                                                                                                                                                                                                                             | [V]                 | Y (partial)                             |
| E04 | Auto-assignment triggers                                                                                      | `app/models/concerns/auto_assignment_handler.rb:15-34, 49`                                                                                                                                                                                                                                                                                                                  | [V]                 | Y (partial)                             |
| E05 | Label replace-all and shared tagging                                                                          | `app/controllers/concerns/label_concern.rb:2-5`; `app/models/concerns/labelable.rb:5, 9-11`; `app/models/contact.rb:47`; `app/models/conversation.rb:62`                                                                                                                                                                                                                    | [V]                 | Y                                       |
| F08 | Routes for conversation, message, webhook                                                                     | `config/routes.rb:203-238, 463`                                                                                                                                                                                                                                                                                                                                             | [V]                 | Y (partial)                             |
| F09 | OSS webhook gate; enterprise gate                                                                             | `app/models/account.rb:171-173`; **[ENT — do not copy]** `enterprise/app/models/enterprise/account.rb:92-96`                                                                                                                                                                                                                                                                | [V]                 | Y (OSS); ENT from note 12               |
| G02 | Orphan cleanup scope; template sync cap and window                                                            | `app/services/internal/remove_orphan_conversations_service.rb:13-32`; `app/jobs/channels/whatsapp/templates_sync_scheduler_job.rb:8-9`; `lib/limits.rb:3`                                                                                                                                                                                                                   | [V]                 | Y                                       |
| G03 | Claims carried from note 12 (claims 1-16)                                                                     | `tmp/sellerdesk-research/12-verification.md`                                                                                                                                                                                                                                                                                                                                | [V]                 | N                                       |
| G04 | Research claims not re-read (assignment, toggle internals, webhook routes, operators, search service)         | `tmp/sellerdesk-research/02-conversation-lifecycle.md`; `01-domain-model.md`; `05-events-webhooks-realtime.md`                                                                                                                                                                                                                                                              | [I]                 | N                                       |
| G05 | Enterprise overlays (listed, not copied)                                                                      | **[ENT — do not copy]** `enterprise/app/models/enterprise/message.rb:41-47`; `enterprise/app/models/enterprise/conversation.rb:22-37`; `enterprise/app/services/enterprise/search_service.rb`; `enterprise/app/models/enterprise/inbox.rb`; `enterprise/app/listeners/enterprise/action_cable_listener.rb`; `enterprise/app/jobs/enterprise/trigger_scheduled_items_job.rb` | [I] / [V] (note 12) | N                                       |
