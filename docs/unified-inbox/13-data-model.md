# 13 — Data model: Drizzle schema for the inbox projection and SellerDesk-owned inbox state

> **Status: PLAN — specification; nothing implemented.** No migration was generated, no drizzle-kit command was run and no database was touched.
> **Binding inputs:** `10-architecture-decisions.md` (D1–D24, Gate G0) and `11-target-architecture-and-naming-contract.md` §6. Names in doc 11 §6 are used verbatim. Additions are listed in §11 (Contract change requests); doc 10 wins on conflicts.
> **Evidence tags:** [V] verified in source (`path:line`); [I] inferred; [S#] depends on Gate G0 spike S#; [NR] not run. Chatwoot facts cite docs 01–02 in this folder or research note 12 (`/Users/p0m072g/Documents/chatwoot/tmp/sellerdesk-research/12-verification.md`), which outranks the raw research notes. Nothing from Chatwoot `enterprise/` is used.

## Contents

0. Decisions taken here · 1. Conventions · 2. Table specifications · 3. Projection derivation · 4. Query shapes, indexes, capacity · 5. Tenancy and security · 6. Migration plan · 7. Data lifecycle · 8. Drizzle sketches · 9. Acceptance criteria and schema tests · 10. Open questions · 11. Contract change requests

---

## 0. Decisions taken here

These refine doc 10. Where doc 10 or 11 must change, the matching change request is in §11.

| ID   | Decision                                                                                                                                          | Why                                                                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| DM-1 | Read cursor and needs-action ordering use **Chatwoot message ids**, not timestamps                                                                | Message ids are a global serial assigned at insert [V doc 01 §4.1]. Provider timestamps are second-granular on WhatsApp and can arrive late |
| DM-2 | For never-opened conversations, unread baseline = `greatest(member.joined_at, channel.connected_at)`                                              | An onboarding import must not flood unread for members who already joined                                                                   |
| DM-3 | Provider contact fields are **mirrored on `inbox_conversations`**; no `customers` row is created or linked automatically                          | The list needs a name for unlinked customers; D16 forbids auto-linking                                                                      |
| DM-4 | Webhook payloads are stored as an **allowlisted subset** (§3.8)                                                                                   | Message events embed the whole conversation [V doc 02 §7.4]; an allowlist is safer than a redaction denylist                                |
| DM-5 | Enumerations are `text` + `check`, not `pgEnum`                                                                                                   | The repo has no `pgEnum` and uses checks [V `users.ts:14`]; enum changes need `ALTER TYPE`                                                  |
| DM-6 | Tenancy by composite FKs `(workspace_id, x_id)`; CASCADE only for workspace-owned children; NO ACTION for member, customer and channel references | `SET NULL` on a composite key would also null `workspace_id` (§5.4)                                                                         |
| DM-7 | `needs_action` is **stored**, written by one function, and guarded by a row check                                                                 | A stored generated column would rewrite the table when a D9 policy changes [I]                                                              |
| DM-8 | Window state is **computed** from `last_incoming_at`; `window_expires_at` is not stored                                                           | Doc 11 §6.3 `WindowState` and §7.4                                                                                                          |
| DM-9 | Pending and failed outbound sends appear in the timeline from `inbox_outbox`, not from projection rows                                            | A send has no provider message id until Chatwoot accepts it [V doc 02 §6.4]                                                                 |

---

## 1. Conventions

### 1.1 Schema and tooling

| Topic             | Rule                                                                                                                                                                                                                                                                                                                                                                                         | Evidence                                                          |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Layout            | One file per aggregate in `packages/database/src/schema/`, camelCase (`inboxConversations.ts`). `schema/index.ts` and `src/index.ts` re-export every table and type; today both export only `users`. `drizzle.config.ts` reads `./src/schema/index.ts`                                                                                                                                       | `src/schema/index.ts:1`; `src/index.ts:2`; `drizzle.config.ts:5`  |
| Names             | SQL `snake_case`; TS properties `camelCase` with explicit SQL names                                                                                                                                                                                                                                                                                                                          | `users.ts:10`                                                     |
| Keys              | `uuid('id').primaryKey().defaultRandom()`. `gen_random_uuid()` needs no extension on PostgreSQL 13+ and the existing migration uses it without `pgcrypto`                                                                                                                                                                                                                                    | `users.ts:7`; `drizzle/0000_yummy_sabra.sql:2`                    |
| Time              | `timestamp(…, { withTimezone: true })`; `created_at` and `updated_at` `not null default now()`; the repository sets `updated_at` (no ORM hook) [I]                                                                                                                                                                                                                                           | `users.ts:10`                                                     |
| Constraint names  | `<table>_<cols>_unique`, `<table>_<rule>_check`, `<table>_<purpose>_idx`, `<table>_<cols>_fk`                                                                                                                                                                                                                                                                                                | `users.ts:13-14` (`users_email_unique`, `users_email_normalized`) |
| Enums             | `text` + `check` with the values of doc 11 §6.3 exactly                                                                                                                                                                                                                                                                                                                                      | DM-5                                                              |
| Tenancy           | `workspace_id uuid not null` on every tenant row; parents expose unique `(workspace_id, id)` as composite-FK target                                                                                                                                                                                                                                                                          | doc 11 §6.1, §7.1                                                 |
| Provider refs     | `provider text not null default 'chatwoot'` plus `provider_*_ref`. `provider_conversation_ref` is Chatwoot's `display_id` (per-account int), never the global id [V doc 01 §4.2]. `provider_message_ref` is a global id, int4 in Chatwoot today [V doc 01 §4.1]. Mapped with `bigint(…, { mode: 'number' })` (safe below 2^53). Refs never appear in DTOs                                    | doc 11 §6.1                                                       |
| Versions          | `version integer not null default 1` on conversations, messages, attachments, channels, provider accounts, customers. Incremented only when a stored value changes (`IS DISTINCT FROM` guard) so realtime hints are not spurious [I]                                                                                                                                                         | doc 11 §6.7                                                       |
| Engine neutrality | Above the port: SellerDesk names and enums only. Chatwoot appears only in `provider` and `provider_*_ref` columns and in the adapter. Forbidden as schema names: `display_id` as a column, `pubsub_token`, `source_id` as a key, Chatwoot integer enums, Chatwoot secrets. Exception: `inbox_webhook_events.event_type` stores the normalised `ProviderEventType`, never a raw Chatwoot name | doc 11 §5, §6.1                                                   |

Scripts (exact names):

- Root `pnpm db:generate` → `pnpm --filter @repo/database db:generate` [V `package.json:22`] → `drizzle-kit generate` [V `packages/database/package.json:15`].
- Root `pnpm db:migrate` → `pnpm --filter @repo/database db:migrate` [V `package.json:23`] → `node --env-file-if-exists=../../apps/api/.env …drizzle-kit/bin.cjs migrate` [V `packages/database/package.json:16`]. The migrate script reads `DATABASE_URL` from `apps/api/.env`; this plan does not open that file. CI should inject the variable [I].
- drizzle-kit 0.31.11 `generate` accepts `--name=<tag>` and `--custom` (empty file for hand SQL) [V `node_modules/.pnpm/drizzle-kit@0.31.11/node_modules/drizzle-kit/bin.cjs:10849,10852`]. Forwarding through pnpm, e.g. `pnpm --filter @repo/database db:generate --name=inbox_projection`, is [I].
- Drizzle 0.45.4 builds RLS enablement (`pgTable(…).enableRLS()` [V `drizzle-orm/pg-core/table.d.ts:22`]) and policies (`pgPolicy` [V `pg-core/policies.d.ts:24`]). Supabase-managed schemas (`realtime`, `storage`) still need custom SQL (§5.3).

### 1.2 Sensitivity classes

| Class | Meaning                | Examples                                                                                                                                                                         | Handling                                                                   |
| ----- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| S     | Secret                 | `token_enc`, `webhook_secret_enc`, `webhook_key`                                                                                                                                 | Encrypted or treated as secret; never returned, logged or put in a payload |
| P     | Personal data          | `customers.*`, `contact_*` mirrors, `handle`, `provider_source_ref`, `customer_notes.body`, message `content`, `file_name`, `payload_redacted`, `search_text`, `request_payload` | Not logged; retention and erasure in §7                                    |
| B     | Business configuration | workspace name, channel `display_name` and `handle`                                                                                                                              | Membership-gated                                                           |
| I     | Internal ids and state | refs, statuses, versions, watermarks                                                                                                                                             | Ids may be logged; no P or S values                                        |

---

## 2. Table specifications

Every table has `workspace_id uuid not null` referencing `workspaces` with CASCADE, except `workspaces` and `users`. Timestamps `created_at`/`updated_at` are `timestamptz not null default now()` unless noted. Each index lists the query it serves (§4).

### 2.1 `workspaces` — FND

Tenancy root. Columns: `name text not null` (1–120, B); `status text not null default 'active'`, check `active` · `deleting` (CR-2). Key: primary key. Retention: teardown (§7.2b).

### 2.2 `workspace_members` — FND (minimum)

Membership and role; the only source of workspace authorisation (doc 11 §7.2).

| Column         | Type        | Null / default         | Notes                                                         |
| -------------- | ----------- | ---------------------- | ------------------------------------------------------------- |
| `user_id`      | uuid        | not null               | Supabase Auth user id; no FK in P0 (OQ-7)                     |
| `role`         | text        | not null               | check `owner` · `admin` · `agent` (`MemberRole`)              |
| `display_name` | text        | not null               | Assignee and sender label; copied from profile at join (CR-2) |
| `joined_at`    | timestamptz | not null default now() | Unread baseline (D8, DM-2)                                    |
| `removed_at`   | timestamptz | null                   | Soft removal (DM-6). Active when null                         |

Keys: unique `(workspace_id, id)`; partial unique `(workspace_id, user_id)` WHERE `removed_at is null` (re-invite creates a new row). Index `(user_id)` serves the workspace switcher. Invariant: at least one active owner per workspace (application rule, tested). Class P. Rows referenced by messages, reads, outbox or notes are never hard-deleted (§7.3).

### 2.3 `inbox_provider_accounts`

One Chatwoot account per workspace (D3); webhook routing; provisioning state (F7).

| Column                 | Type        | Null / default                  | Notes                                                         |
| ---------------------- | ----------- | ------------------------------- | ------------------------------------------------------------- |
| `provider`             | text        | not null default `chatwoot`     | check `chatwoot`                                              |
| `provider_account_ref` | bigint      | null                            | Set once the account exists                                   |
| `webhook_key`          | text        | not null                        | Opaque route selector for `/webhooks/chatwoot/:webhookKey`. S |
| `webhook_id`           | bigint      | null                            | Chatwoot webhook id                                           |
| `webhook_secret_enc`   | text        | null                            | Envelope (§5.6). S                                            |
| `key_id`               | text        | null                            | Key id of the envelope, for rotation (CR-3)                   |
| `status`               | text        | not null default `provisioning` | check `provisioning` · `ready` · `failed` · `disabled` (CR-2) |
| `provisioning_steps`   | jsonb       | not null default `'{}'`         | Step → completed_at; Zod-validated; no secrets                |
| `provisioned_at`       | timestamptz | null                            |                                                               |
| `version`              | integer     | not null default 1              |                                                               |

Keys: unique `(workspace_id, provider)` (D3); partial unique `(provider, provider_account_ref)` WHERE not null (one workspace per account); unique `(webhook_key)` (the route is unscoped). Check: `status <> 'ready' or (provider_account_ref is not null and webhook_secret_enc is not null and provisioned_at is not null)`. Class S/I.

### 2.4 `inbox_agent_identities`

Chatwoot users for reads and provisioning (`service`) and for member-attributed sends (`member`) (D3).

| Column                | Type   | Null / default | Notes                                                                              |
| --------------------- | ------ | -------------- | ---------------------------------------------------------------------------------- |
| `provider_account_id` | uuid   | not null       | Composite FK → `inbox_provider_accounts(workspace_id, id)` CASCADE                 |
| `member_id`           | uuid   | null           | Composite FK → `workspace_members(workspace_id, id)` NO ACTION; null for `service` |
| `kind`                | text   | not null       | check `service` · `member` (CR-2)                                                  |
| `provider_user_ref`   | bigint | not null       | Chatwoot `users.id`                                                                |
| `token_enc`           | text   | not null       | Envelope (§5.6). S                                                                 |
| `key_id`              | text   | not null       |                                                                                    |

Check: `(kind = 'service' and member_id is null) or (kind = 'member' and member_id is not null)`. Keys: unique `(provider_user_ref)` (D3); partial unique `(workspace_id)` WHERE `kind = 'service'`; partial unique `(workspace_id, member_id)` WHERE `kind = 'member'` (the send path finds the sender's token). Revocation deletes the row, destroying the token. Class S.

### 2.5 `inbox_channels`

Connected WhatsApp and Instagram channels (D12, F4, F5).

| Column                  | Type        | Null / default                | Notes                                                                                                                          |
| ----------------------- | ----------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `provider_account_id`   | uuid        | not null                      | Composite FK → `inbox_provider_accounts` CASCADE                                                                               |
| `provider`              | text        | not null default `chatwoot`   | check                                                                                                                          |
| `type`                  | text        | not null                      | check `whatsapp` · `instagram` (`ChannelType`)                                                                                 |
| `provider_inbox_ref`    | bigint      | not null                      | Chatwoot inbox id                                                                                                              |
| `provider_identity_ref` | text        | null                          | Installation-wide business identity: WhatsApp `phone_number`, globally unique [V doc 04 §5.2]; Instagram account id [I] (CR-4) |
| `display_name`          | text        | not null                      | B                                                                                                                              |
| `handle`                | text        | null                          | B: WhatsApp display number; Instagram username, source to confirm [S11]                                                        |
| `status`                | text        | not null default `connecting` | check `connecting` · `connected` · `reauthorization_required` · `disconnected` · `error` (`ChannelStatus`)                     |
| `status_reason`         | text        | null                          | Safe short text, ≤ 200 chars; never provider bodies                                                                            |
| `connected_at`          | timestamptz | null                          | Unread baseline (DM-2); null is ignored by `greatest`                                                                          |
| `last_health_at`        | timestamptz | null                          | Written by `channelHealth`                                                                                                     |
| `version`               | integer     | not null default 1            |                                                                                                                                |

Keys: unique `(workspace_id, id)`; unique `(provider, provider_inbox_ref)`; partial unique `(provider, type, provider_identity_ref)` WHERE not null (blocks two workspaces claiming one number). Index `(workspace_id, status)` serves the channel list and `channelHealth`. Class B. Disconnect sets `status`; rows are kept.

### 2.6 `inbox_conversations` — canonical projection

Lists, tabs, search, window and needs-action inputs. Derivation in §3.

**Links.** `channel_id` not null, composite FK → `inbox_channels` CASCADE. `provider` default `chatwoot`. `provider_conversation_ref` bigint not null (display_id). `provider_contact_ref` bigint null. `provider_contact_inbox_ref` bigint null (identity key, D16). `customer_id` uuid null, composite FK → `customers` NO ACTION (erasure anonymises, §7.2a). `provider_missing_at` timestamptz null (upstream removal; hidden, CR-4). `last_provider_read_at` timestamptz null (rate-limits on-open refresh, D6 mode 5, CR-4).

**Lifecycle and assignment.** `status` not null default `open` (`ConversationStatus`). `snoozed_until` timestamptz null. `priority` text null (`Priority`). `assignee_member_id` uuid null, composite FK → `workspace_members` NO ACTION. `provider_assignee_ref` bigint null (human assignees only; AgentBot leaves both null [V doc 01 §4.4]). `labels` text[] not null default `'{}'` (Chatwoot labels; separate from customer tags, D16).

**Provider clocks (mirror).** `provider_created_at` timestamptz not null. `provider_updated_at` timestamptz not null (monotonic guard, D5 step 7). `provider_waiting_since` timestamptz null (cross-check only, D9).

**Derived clocks and window inputs (§3.4).** `last_message_at` timestamptz not null (initial value `provider_created_at`; public messages only; sort key). `last_activity_at` timestamptz not null (any message; tail-sweep watermark). `last_incoming_at` timestamptz null and `last_incoming_message_ref` bigint null (newest public incoming; window, unread and ordering). `last_human_reply_at` timestamptz null and `last_human_reply_message_ref` bigint null (newest counted answer; a resolve does not change it, §3.4e).

**Needs Action (D9).** `needs_action_auto` boolean not null default false; `needs_action_manual` boolean not null default false; `needs_action` boolean not null default false; `needs_action_reason` text null (`NeedsActionReason`, null when not needs-action). `needs_action_cleared_through_ref` bigint null (state, not derived; written only on a transition to `resolved`, §3.4e).

**Last-message snapshot and contact mirror (class P).** `last_message_id` uuid null (no FK: circular with `inbox_messages`; repository-enforced); `last_message_kind`, `last_message_direction` text null; `last_message_preview` text null (≤ 280). `contact_name`, `contact_handle`, `contact_phone_e164` text null (DM-3). `search_text` text not null default `''` (≤ 600; §4.4).

Keys: unique `(workspace_id, provider, provider_conversation_ref)` — canonical; unique `(workspace_id, id)`.
Checks: value sets for `status`, `priority`, `needs_action_reason`; `inbox_conversations_needs_action_check`: `needs_action = ((needs_action_auto or needs_action_manual) and status in ('open','pending'))` (D9 as a row invariant); `needs_action_reason is null or needs_action`; length checks on preview and `search_text`.

| Index                                                                                | Columns / predicate                                                                                                  | Serves                                        |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `inbox_conversations_workspace_sort_idx`                                             | `(workspace_id, last_message_at desc, id desc)`                                                                      | All tab, default sort, keyset                 |
| `inbox_conversations_workspace_status_sort_idx`                                      | `(workspace_id, status, last_message_at desc, id desc)`                                                              | Resolved tab, status filter, resolved count   |
| `inbox_conversations_needs_action_idx`                                               | `(workspace_id, last_message_at desc, id desc)` WHERE `needs_action` (partial; no `status` column)                   | Needs Action tab and count                    |
| `inbox_conversations_channel_sort_idx`, `…_assignee_sort_idx`, `…_priority_sort_idx` | `(workspace_id, <col>, last_message_at desc, id desc)` with `<col>` = `channel_id`, `assignee_member_id`, `priority` | `channelId`, `assigneeId`, `priority` filters |
| `inbox_conversations_labels_gin`                                                     | `GIN (labels)`                                                                                                       | `label` filter                                |
| `inbox_conversations_incoming_idx`                                                   | `(workspace_id, last_incoming_at desc)`                                                                              | Unread arm B (§4.2)                           |
| `inbox_conversations_search_trgm_idx`                                                | `GIN (search_text gin_trgm_ops)`                                                                                     | Search (§4.4)                                 |
| `inbox_conversations_customer_idx`                                                   | `(workspace_id, customer_id)`                                                                                        | Customer panel; erasure fan-out               |
| `inbox_conversations_contact_inbox_idx`                                              | `(workspace_id, provider_contact_inbox_ref)`                                                                         | Contact-event fan-out; identity linking       |

Class P and I. Retention: §7.1. Write cost: one public message updates `last_message_at`, preview, `search_text` and `version`, touching several indexes per update (not HOT) [I]; S13 measures it.

### 2.7 `inbox_messages` — canonical projection

One row per Chatwoot message: public messages, private notes and activity lines. A send is projected only after the provider returns an id (DM-9).

**Columns.** `conversation_id` uuid not null, composite FK → `inbox_conversations` CASCADE. `provider` default `chatwoot`. `provider_message_ref` bigint not null (global). `provider_source_ref` text null (`source_id`; not unique; never a key). `direction` not null (`MessageDirection`). `kind` not null (`MessageKind`). `is_private` boolean not null default false. `delivery_status` text null (`DeliveryStatus`; outgoing only). `sender_kind` text null (check `member` · `contact` · `bot` · `native_echo` · `unknown`, CR-2). `sender_member_id` uuid null, composite FK → `workspace_members` NO ACTION (attribution, D3). `provider_sender_ref` bigint null. `is_echo` boolean not null default false (`external_echo`). `client_message_id` uuid null (`sellerdesk_client_message_id`, D14/S15). `content` text not null default `''` (≤ 10,000 chars; P). `content_truncated` boolean not null default false (CR-4). `provider_error_code` text null (≤ 64; mapped code). `is_deleted` boolean not null default false (CR-4; content cleared). `provider_created_at` timestamptz not null. `ingested_at` timestamptz not null default now() (lag metric). `version` integer not null default 1.

Keys: unique `(workspace_id, provider, provider_message_ref)` — canonical; unique `(workspace_id, id)`; partial unique `(workspace_id, client_message_id)` WHERE not null (webhook-beats-response, D14).
Checks: value sets; `inbox_messages_activity_direction_check`: `(kind = 'activity') = (direction = 'system')`; `inbox_messages_private_outgoing_check`: `not is_private or direction = 'outgoing'`; `inbox_messages_delivery_direction_check`: `direction = 'outgoing' or delivery_status is null`; `char_length(content) <= 10000`.

| Index                                 | Columns / predicate                                                                                     | Serves                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `inbox_messages_timeline_idx`         | `(workspace_id, conversation_id, provider_created_at desc, id desc)`                                    | Timeline keyset (§4.5)                            |
| `inbox_messages_conversation_ref_idx` | `(conversation_id, provider_message_ref desc)`                                                          | Reconciler `messages?after=`; unread badge (§4.2) |
| `inbox_messages_public_idx`           | `(conversation_id, provider_created_at desc)` WHERE `is_private = false and direction <> 'system'`      | Rebuild of derived fields (§3.9); preview         |
| `inbox_messages_status_sweep_idx`     | `(workspace_id, provider_created_at desc)` WHERE `direction = 'outgoing' and delivery_status <> 'read'` | Status sweep, 48 h (D6 mode 2)                    |

Class P (content). Retention: OQ-2; until conversation deletion or erasure (§7.2).

### 2.8 `inbox_message_attachments`

Metadata and the Storage copy of media (D13).

**Columns.** `message_id` uuid not null, composite FK → `inbox_messages` CASCADE. `provider_attachment_ref` bigint null. `kind` not null (`AttachmentKind`). `content_type` text null (MIME, allowlisted per channel). `file_name` text null (sanitised, ≤ 255; P). `byte_size` bigint null. `storage_path` text null (`{workspaceId}/{conversationId}/{messageId}/{attachmentId}.{ext}`; ids only). `copy_status` not null default `pending` (`CopyStatus`). `copy_attempts` integer not null default 0. `copy_next_attempt_at` timestamptz not null default now(). `copy_locked_until` timestamptz null (copier lease). `version` integer not null default 1.

**Not stored (D13, DM-4):** `data_url`, `download_url`, `external_url`, `thumb_url`, CDN URLs, location coordinates, `transcribed_text`. The copier re-reads the message to obtain a fresh source URL, so no expiring URL is persisted.

Keys: unique `(workspace_id, id)`; partial unique `(message_id, provider_attachment_ref)` WHERE not null; unique `(storage_path)` WHERE not null. Checks: value sets; `copy_status <> 'copied' or storage_path is not null`; `copy_attempts >= 0`. Indexes: `(message_id)` (thread join); partial `(copy_next_attempt_at, id)` WHERE `copy_status = 'pending'` (copier queue). Class P. Retention: follows the message (§7.1).

### 2.9 `inbox_conversation_reads`

Per-member read cursor and forced unread (D8). Written only by the API. No `version`: not a projection row.

**Columns.** `id` uuid pk. `member_id` uuid not null, composite FK → `workspace_members` NO ACTION. `conversation_id` uuid not null, composite FK → `inbox_conversations` CASCADE. `last_read_at` timestamptz null (display and audit). `last_read_message_ref` bigint null (read cursor; DM-1; `coalesce(…, 0)` when none). `forced_unread` boolean not null default false.

Key: unique `(workspace_id, member_id, conversation_id)` — canonical. Index: partial `(workspace_id, member_id)` WHERE `forced_unread` (arm A and counts, §4.2). Class I. Deleted with the conversation; kept when the member is removed.

### 2.10 `inbox_webhook_events`

Durable, allowlisted receipts of verified events, written before processing (D5).

**Columns.** `provider` default `chatwoot`. `event_type` not null (check `ProviderEventType`, including `contact.created`, CR-1). `provider_account_ref` bigint not null (must equal the workspace's account, D5 step 3). `provider_conversation_ref` bigint null (per-conversation lock). `event_occurred_at` timestamptz null (payload time; lag). `idempotency_key` text not null (doc 11 §6.9 formats). `payload_redacted` jsonb null (§3.8; set to null at `done`, DM-4). `status` not null default `pending` (`WebhookEventStatus`). `attempts` integer not null default 0. `next_attempt_at` timestamptz not null default now(). `locked_until` timestamptz null (drain lease). `last_error_code` text null (≤ 64). `received_at` timestamptz not null default now(). `processed_at` timestamptz null.

Keys: unique `(workspace_id, idempotency_key)` — canonical. Checks: value sets; `attempts >= 0`; `status <> 'done' or processed_at is not null`; payload size ≤ 64 KB (`pg_column_size`, sketch). Class P until nulled, then I.

| Index                            | Columns / predicate                                            | Serves                                  |
| -------------------------------- | -------------------------------------------------------------- | --------------------------------------- |
| `inbox_webhook_events_drain_idx` | `(next_attempt_at, id)` WHERE `status in ('pending','failed')` | `webhookDrain` claim with `SKIP LOCKED` |
| `inbox_webhook_events_lease_idx` | `(locked_until)` WHERE `status = 'processing'`                 | Stale-lease recovery                    |
| `inbox_webhook_events_done_idx`  | `(processed_at)` WHERE `status = 'done'`                       | Retention purge (§7.1)                  |

### 2.11 `inbox_outbox`

Outbound command ledger: idempotency, correlation, explicit retries (D14).

**Columns.** `conversation_id` uuid not null, composite FK → `inbox_conversations` CASCADE. `member_id` uuid not null, composite FK → `workspace_members` NO ACTION (the sending identity). `client_message_id` uuid not null. `request_hash` text not null (SHA-256 of the normalised request). `kind` not null (check `text` · `media` · `template`). `request_payload` jsonb null (text, template parameters, attachment ids; needed for explicit retry; null once `sent` or `abandoned`; P). `status` not null default `pending` (`OutboxStatus`). `attempts` integer not null default 0. `locked_until` timestamptz null. `last_error_code` text null (doc 11 §6.5 codes). `provider_message_ref` bigint null. `inbox_message_id` uuid null, composite FK → `inbox_messages` NO ACTION. `sent_at` timestamptz null.

Keys: unique `(workspace_id, client_message_id)` — canonical; partial unique `(workspace_id, provider_message_ref)` WHERE not null; unique `(workspace_id, id)`. Checks: value sets; `status <> 'sent' or (provider_message_ref is not null and request_payload is null)`.

| Index                      | Columns / predicate                                                                                 | Serves                                                 |
| -------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `inbox_outbox_pending_idx` | `(created_at, id)` WHERE `status = 'pending'`                                                       | `outboxSender` queue; `inbox.outbox.pending_age_s`     |
| `inbox_outbox_lease_idx`   | `(locked_until)` WHERE `status = 'sending'`                                                         | Stale `sending` recovery (no automatic re-create, D14) |
| `inbox_outbox_thread_idx`  | `(workspace_id, conversation_id, created_at desc)` WHERE `status in ('pending','sending','failed')` | Timeline arm for unprojected sends (§4.5)              |

Class P then I. Retention §7.1. A failed send is retried only by an explicit user action (D14); the send route for a failed send uses the outbox id (CR-6).

### 2.12 `inbox_sync_state`

Reconciler watermarks, leases and gaps (D6). One row per workspace and kind.

Columns: `sync_kind` text not null (check `tail` · `status` · `deep`); `watermark_last_activity_at` timestamptz null (tail position); `gap_from` timestamptz null (widened lookback after outage or gap, D6 mode 4); `last_run_at`; `last_full_sweep_at` (deep sweep and backfill completion, §6.5); `lease_holder` text null; `lease_until` timestamptz null (per-workspace work lease); `last_result_code` text null.

Key: unique `(workspace_id, sync_kind)`. The leader is the advisory lock `inbox:reconciler:leader` (doc 11 §6.9), not a row. Class I.

### 2.13 `customers` — customers module (minimal slice)

Seller-owned record for the panel (D16). **Owner: customers module;** the inbox only reads it. Columns: `display_name` text not null (1–120; seller truth, never copied from a provider name; P); `phone_e164` text null (seller-entered or explicitly linked; check `^\+[1-9][0-9]{6,14}$`; P); `email` text null (lower-cased; P); `location_label` text null (free text, e.g. city and state; P); `erased_at` timestamptz null (anonymisation marker, §7.2a); `version` integer not null default 1. Keys: unique `(workspace_id, id)`; partial unique `(workspace_id, phone_e164)` WHERE not null (email policy: OQ-10). Not stored: order count, total spent, "customer since" (orders module; OQ-1). No money column.

### 2.14 `customer_channel_identities`

Explicit link from a customer to a Chatwoot `contact_inbox` (D16). Written only by a seller action or a reliable-identifier match, never by name. **Owner: customers module.**

Columns: `customer_id` uuid not null, composite FK → `customers` CASCADE. `channel_id` uuid not null, composite FK → `inbox_channels` NO ACTION. `provider` default `chatwoot`. `provider_contact_inbox_ref` bigint not null (D16 key; never `source_id`). `provider_contact_ref` bigint null (merge handling, D5 step 10, D6). `handle` text null (normalised: no `@`, lower case; P). `provider_source_ref` text null (reply-address mirror; P; never a key, OQ-6). `link_method` not null (check `explicit` · `reliable_identifier`, CR-2). `linked_at` timestamptz not null default now().

Keys: unique `(provider, provider_contact_inbox_ref)`; unique `(workspace_id, id)`. Indexes: `(workspace_id, customer_id)` (panel, erasure); `(provider, provider_contact_ref)` (contact merges are not webhook events, D6). Class P.

### 2.15 `tags` and 2.16 `customer_tags`

`tags`: `name` text not null (1–40, trimmed); `name_key` text not null (lower-cased, NFKC). Keys: unique `(workspace_id, name_key)`; unique `(workspace_id, id)`. Distinct from Chatwoot labels (D16).
`customer_tags`: `customer_id` (composite FK → `customers` CASCADE), `tag_id` (composite FK → `tags` CASCADE), `created_by_member_id` (composite FK → `workspace_members` NO ACTION, null allowed), `created_at`. Primary key `(customer_id, tag_id)`. Index `(workspace_id, tag_id)` serves "customers with tag" (P1 filter).

### 2.17 `customer_notes`

Seller notes on the customer profile (AGENTS.md §7). Distinct from conversation private notes (Chatwoot private messages).
Columns: `customer_id` (composite FK → `customers` CASCADE); `author_member_id` not null (composite FK → `workspace_members` NO ACTION; the author survives removal); `body` text not null (1–4,000; P); `created_at`, `updated_at`. Key: unique `(workspace_id, id)`. Index `(workspace_id, customer_id, created_at desc, id desc)` serves the panel list. Hard-deleted on customer erasure.

### 2.18 `conversation_timeline_events`

Staff-only items written by commerce modules through the inbox service (D4, doc 11 §9). Never sent to a channel.

Columns: `conversation_id` (composite FK → `inbox_conversations` CASCADE); `event_type` text not null (check `^[a-z][a-z0-9_]{2,63}$`; registry in `@repo/contracts`); `subject_type` text not null (registry: `order`, `invoice`, `payment` …); `subject_id` uuid null (no FK: owned by another module; the writer validates it [I]); `summary` jsonb not null (Zod-validated per `event_type`; money as integer minor units plus currency); `source_key` text not null (writer idempotency, e.g. `order_draft:{orderId}:created`); `actor_member_id` (composite FK → `workspace_members` NO ACTION, null allowed); `occurred_at` timestamptz not null; `created_at`.

Keys: unique `(workspace_id, source_key)`; unique `(workspace_id, id)`. Index `(workspace_id, conversation_id, occurred_at desc, id desc)` serves the timeline arm (§4.5). Class P. The Order Draft card of doc 18a is an event here, not a message (doc 18a §2 row 12).

---

## 3. Projection derivation

### 3.1 Payload facts the mapper must respect

| Fact                                                                                                                                  | Consequence                                           | Source                              |
| ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------- |
| `message_type` is an int in REST and push and a string label at webhook root                                                          | Accept both forms; unknown values fail the event      | doc 02 §7.5                         |
| Unset timestamps: `waiting_since` 0; `contact_last_seen_at` 0; `first_reply_created_at` null in webhooks but 0 in REST                | Map 0 and null to SQL null for every stored timestamp | doc 02 §3.9, §7.4                   |
| Conversation `updated_at` is a float (seconds); `created_at` an int                                                                   | Convert with millisecond precision                    | doc 02 §7.4                         |
| Conversation webhooks embed `contact_inbox` (with `pubsub_token`) and the last message; message webhooks embed the whole conversation | Map ids only; never persist embedded objects          | doc 02 §7.4; research 12 claim 5(f) |
| Conversation REST carries no `contact_inbox`                                                                                          | Identity ref comes from events or a contact read      | doc 01 §4.4                         |
| Messages have no `updated_at` in webhooks and no `show` route                                                                         | Messages are ordered by status rank and provider time | doc 02 §3.9, §7.4                   |

### 3.2 Conversation mapping

| Column                                        | Chatwoot source                                                                                                                                                                                                                                                                                        | Rule                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspace_id`                                | Route key                                                                                                                                                                                                                                                                                              | Never from the body. Body `account.id` must equal `provider_account_ref` (D5 step 3)                                                                                                                                                                                                                                 |
| `channel_id`                                  | `inbox_id` → `inbox_channels(provider, provider_inbox_ref)`                                                                                                                                                                                                                                            | Unknown inbox: acknowledged, not stored, metric `inbox.webhook.rejected{reason="unknown_inbox"}`                                                                                                                                                                                                                     |
| `provider_conversation_ref`                   | `id` (display_id)                                                                                                                                                                                                                                                                                      | Key                                                                                                                                                                                                                                                                                                                  |
| `provider_contact_ref`                        | `meta.sender.id`                                                                                                                                                                                                                                                                                       |                                                                                                                                                                                                                                                                                                                      |
| `provider_contact_inbox_ref`                  | `contact_inbox.id` (events)                                                                                                                                                                                                                                                                            | Null until a contact read on REST-only paths                                                                                                                                                                                                                                                                         |
| `status`                                      | `status`                                                                                                                                                                                                                                                                                               | Must be a ConversationStatus value (§3.10)                                                                                                                                                                                                                                                                           |
| `snoozed_until`, `priority`                   | `snoozed_until`, `priority`                                                                                                                                                                                                                                                                            | 0 or absent → null                                                                                                                                                                                                                                                                                                   |
| `assignee_member_id`, `provider_assignee_ref` | `meta.assignee` with `assignee_type`                                                                                                                                                                                                                                                                   | `User` → member via `inbox_agent_identities.provider_user_ref`; AgentBot or unmapped user → both null                                                                                                                                                                                                                |
| `labels`                                      | `labels`                                                                                                                                                                                                                                                                                               | Trim, de-duplicate, sort                                                                                                                                                                                                                                                                                             |
| `provider_created_at`, `provider_updated_at`  | `created_at` (int), `updated_at` (float)                                                                                                                                                                                                                                                               | Monotonic guard on provider-mirror fields (§3.6)                                                                                                                                                                                                                                                                     |
| `provider_waiting_since`                      | `waiting_since`                                                                                                                                                                                                                                                                                        | 0 → null; cross-check only                                                                                                                                                                                                                                                                                           |
| `last_message_at`                             | `last_message_at` and public message events                                                                                                                                                                                                                                                            | `greatest` of stored, provider and events; initial `provider_created_at`                                                                                                                                                                                                                                             |
| `last_activity_at`                            | `last_activity_at` and every observed message                                                                                                                                                                                                                                                          | `greatest`                                                                                                                                                                                                                                                                                                           |
| `contact_name`                                | `meta.sender.name`                                                                                                                                                                                                                                                                                     | Mirror; refreshed by contact events (§3.4m)                                                                                                                                                                                                                                                                          |
| `contact_handle`                              | `meta.sender.additional_attributes.social_instagram_user_name` or `social_profiles.instagram`                                                                                                                                                                                                          | Normalised; source [V doc 01 §4.6]                                                                                                                                                                                                                                                                                   |
| `contact_phone_e164`                          | `meta.sender.phone_number`                                                                                                                                                                                                                                                                             | Stored only if E.164                                                                                                                                                                                                                                                                                                 |
| Ignored                                       | `uuid`, `account` (except verification), `unread_count`, `*_last_seen_at`, `first_reply_created_at`, `can_reply`, `muted`, `anonymous_caller`, `hmac_verified`, `custom_attributes`, other `additional_attributes`, `timestamp`, `messages[]`, `contact_inbox.source_id`, `contact_inbox.pubsub_token` | Not stored (D15). `can_reply` is advertised but not enforced on Instagram [research 12 claim 8]; the window is computed (D11). `sla_policy_id` is enterprise-only **[ENT — do not copy]** and is never read. `messages[]` is never read: a message is projected only from its message event or a message-window read |

### 3.3 Message mapping

| Column                                                   | Chatwoot source                                                                                                                                                                                                                                                                                             | Rule                                                                                                                                                                       |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider_message_ref`                                   | `id`                                                                                                                                                                                                                                                                                                        | Global id                                                                                                                                                                  |
| `conversation_id`                                        | `conversation.id` (webhook) or `conversation_id` (push, REST)                                                                                                                                                                                                                                               | Display id → conversation, under the per-conversation lock                                                                                                                 |
| `direction`, `kind`                                      | `message_type`, `content_type`, attachments                                                                                                                                                                                                                                                                 | §3.3a                                                                                                                                                                      |
| `is_private`                                             | `private`                                                                                                                                                                                                                                                                                                   | Private notes arrive as outgoing (D5 step 9)                                                                                                                               |
| `delivery_status`                                        | `status`                                                                                                                                                                                                                                                                                                    | Outgoing only; rank rule §3.5                                                                                                                                              |
| `provider_source_ref`                                    | `source_id`                                                                                                                                                                                                                                                                                                 | Stored, never a key                                                                                                                                                        |
| `sender_kind`, `sender_member_id`, `provider_sender_ref` | `sender` (`type`, `id`), `is_echo`                                                                                                                                                                                                                                                                          | `User` → member via identity (no match → `unknown`); `Contact` → `contact`; `AgentBot` → `bot`; outgoing with `external_echo` and no User → `native_echo`                  |
| `is_echo`                                                | `content_attributes.external_echo`                                                                                                                                                                                                                                                                          | Set by the WhatsApp and Instagram builders [V `app/services/whatsapp/incoming_message_base_service.rb:179`; `app/builders/messages/instagram/base_message_builder.rb:170`] |
| `client_message_id`                                      | `content_attributes.sellerdesk_client_message_id`                                                                                                                                                                                                                                                           | UUID-validated; round trip to be proven [S15]                                                                                                                              |
| `provider_error_code`                                    | `content_attributes.external_error`                                                                                                                                                                                                                                                                         | Mapped to a safe code set; raw text discarded                                                                                                                              |
| `is_deleted`, `content`                                  | `content_attributes.deleted`, `content`                                                                                                                                                                                                                                                                     | Deleted: content `''`, `is_deleted = true`                                                                                                                                 |
| `content_truncated`                                      | length of `content`                                                                                                                                                                                                                                                                                         | Truncate at 10,000 characters                                                                                                                                              |
| `provider_created_at`                                    | `created_at`                                                                                                                                                                                                                                                                                                | ISO or epoch                                                                                                                                                               |
| Attachments                                              | `attachments[]`                                                                                                                                                                                                                                                                                             | §3.7                                                                                                                                                                       |
| Ignored                                                  | `content_attributes.in_reply_to` and `in_reply_to_external_id` (reply-to is P1; keys set by Twilio, Telegram and Facebook builders), other `additional_attributes` keys (`template_params` presence is read, §3.3a), `echo_id` (not persisted [V doc 02 §4.5]), `inbox`, `account`, `conversation.messages` |                                                                                                                                                                            |

#### 3.3a Direction and kind

| `message_type` | `direction` | Kind                                                                                                                                                               |
| -------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| incoming (0)   | incoming    | per rules below                                                                                                                                                    |
| outgoing (1)   | outgoing    | per rules below                                                                                                                                                    |
| template (3)   | outgoing    | System-generated template message; not a WhatsApp send. WhatsApp template sends arrive as `outgoing` with `additional_attributes.template_params` [I; doc 01 §4.5] |
| activity (2)   | system      | `activity`; not webhook-delivered, arrives through reconciliation only (D5 step 9)                                                                                 |

Kind, first match wins: activity → `activity`; `is_unsupported`, or an unhandled content type without attachments → `unsupported`; attachment `location` → `location`; `contact` → `contact_card`; other attachment → `media`; `additional_attributes.template_params` present → `template`; otherwise `text`.

### 3.4 Derived fields

Definitions. A **public chat message** has `is_private = false` and direction `incoming` or `outgoing`. An **answer** is an outgoing public message whose `sender_kind` is `member`, `native_echo` or `bot` (D9 default), or whose kind is `template` (⚑, pending product sign-off). Ref comparisons never tie, because refs are unique.

a. `last_message_at = greatest(…, m.provider_created_at)` for every public chat message. Private notes and activity do not move it (D10).
b. `last_activity_at = greatest(…, m.provider_created_at)` for every message.
c. `last_incoming_message_ref` and `last_incoming_at`: the newest public incoming message (`greatest` on the ref; time follows that message).
d. `last_human_reply_message_ref` and `last_human_reply_at`: the newest answer, same rule.
e. **Resolve marker (D9 "cleared on resolve").** On any transition to `resolved` (SellerDesk action or provider webhook): `needs_action_cleared_through_ref = coalesce(last_incoming_message_ref, 0)` and `needs_action_manual = false`. This is a state write, not a derived value: `last_human_reply_*` stay pure and §3.9 never recomputes the marker. A reopen with no new inbound keeps the auto flag false; a later inbound (higher ref) sets it true.
f. `needs_action_auto = coalesce(last_incoming_message_ref, 0) > greatest(coalesce(last_human_reply_message_ref, 0), coalesce(needs_action_cleared_through_ref, 0))`. The 15-case matrix of D9 (research note 02 §8.1a) is the test oracle.
g. `needs_action = (needs_action_auto or needs_action_manual) and status in ('open','pending')`. Snoozed conversations are excluded; a wake-up re-evaluates (D9).
h. `needs_action_reason`: null if not needs-action; `manual` if the manual flag is set; else `customer_waiting`.
i. Manual flag: set or cleared by `PUT …/needs-action`, cleared on resolve (e). Persistence across reopen: OQ-3.
j. **Window (computed, DM-8).** Input `last_incoming_at` (provider time when available, else ingestion time; doc 11 §7.4). `expires_at = last_incoming_at + 24 h` (D11 constant `WINDOW_HOURS`; not a statement of Meta policy). State: `expired` when there is no incoming or `now ≥ expires_at`; `closing_soon` inside the threshold of OQ-5; otherwise `open`. Sends are blocked when `now ≥ expires_at − INBOX_WINDOW_SAFETY_MARGIN_SECONDS` (default 300). `not_applicable` is only for channels without a window.
k. **Unread (per member; D8 with DM-1, DM-2).** `has_unread = forced_unread or (read row and last_incoming_message_ref > coalesce(last_read_message_ref, 0)) or (no read row and last_incoming_at > greatest(member.joined_at, channel.connected_at))`. Mark read sets `last_read_message_ref = coalesce(last_incoming_message_ref, 0)`, `last_read_at = now()`, `forced_unread = false`, and never moves the cursor backwards. Mark unread sets `forced_unread = true`. Residual risk: concurrent inserts can commit with ids out of order within a few milliseconds; the reconciler does not repair read state [I].
l. **Preview** (`last_message_id`, `last_message_kind`, `last_message_direction`, `last_message_preview`): the newest public chat message. Text: control characters removed, whitespace collapsed, ≤ 140 characters plus an ellipsis. Media: `Photo`, `Video`, `Audio`, `Document`, `Location`, `Contact`, `Sticker`; unsupported: `Unsupported message` (doc 18a). Template: `Template message` (OQ-4). Deleted: `Message deleted`. Recomputed when that message changes.
m. **`search_text`** = NFKC, lower case, whitespace collapsed, of: `contact_name`, `contact_handle`, digits of `contact_phone_e164`, linked `customers.display_name`, `last_message_preview`; truncated at 600. Refreshed when an input changes: contact events (fan-out over `(workspace_id, provider_contact_inbox_ref)`), customer rename or erasure (fan-out over `(workspace_id, customer_id)`), preview change.
n. **Cross-check only.** If `provider_waiting_since` is set and `needs_action` is false, or the reverse, increment `inbox.reconcile.drift_found{kind="waiting_since"}` (D9). It is never an input.

### 3.5 Delivery status rank

Ranks: `sent` 0, `delivered` 1, `read` 2; `failed` is special. Applying new status `s` to stored `t` (outgoing messages only):

| Case                        | Result                              | Basis                                                                                                             |
| --------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `t` is null                 | Accept `s`                          |                                                                                                                   |
| `s = failed` and `t = read` | **Reject**                          | SellerDesk tightening. Chatwoot accepts a late `failed` after `read` [V doc 02 §6.5]; we keep the stronger status |
| `s = failed`, `t ≠ read`    | Accept; set `provider_error_code`   | Chatwoot-compatible                                                                                               |
| `t = failed`, `s ≠ failed`  | Accept; clear `provider_error_code` | `failed` is non-absorbing [V doc 02 §6.5]                                                                         |
| otherwise                   | Accept iff rank(s) ≥ rank(t)        | Monotonic                                                                                                         |

Equal values are a no-op with no version bump. The rule is in the `WHERE` clause of the conditional update, so concurrent writers cannot regress a status. Instagram shows `sent` only until verified (D23, UI rule).

### 3.6 Writes, versions and hints

- Provider-mirror fields (`status`, `labels`, `priority`, assignee, `snoozed_until`, `provider_waiting_since`, `contact_*`) apply only when the incoming `provider_updated_at` is ≥ the stored value (D5 step 7). Derived refs and clocks use `greatest`, so they tolerate reordering. Derivation is idempotent. `version` increments once per transaction in which a column actually changes. Hints (doc 11 §6.7) publish after commit with the new version.

### 3.7 Attachments

| Chatwoot `file_type` (int) [V doc 01 §4.3]                           | `kind`                                                   |
| -------------------------------------------------------------------- | -------------------------------------------------------- |
| image (0), audio (1), video (2), file (3), location (4), contact (8) | `image`, `audio`, `video`, `file`, `location`, `contact` |
| share (6), ig_reel (9), ig_post (10)                                 | `share`                                                  |
| story_mention (7), ig_story (11)                                     | `story`                                                  |
| fallback (5), embed (12)                                             | `unsupported`                                            |
| message `content_type` sticker (11)                                  | `sticker`                                                |

Stored: `provider_attachment_ref`, `content_type`, `file_size` → `byte_size`, `copy_status = 'pending'`. Not stored: URLs, coordinates, fallback title, transcript. A `pending` row enqueues a copy that re-reads the message for a fresh URL (§2.8).

### 3.8 Redacted payload allowlist (DM-4; amends D5 step 4)

| Event        | Keep                                                                                                                                                                                                                                                                                                                                                                    | Drop                                                                                                                                       |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Conversation | `id`, `inbox_id`, `account.id`, `status`, `priority`, `labels`, `snoozed_until`, `waiting_since`, `created_at`, `updated_at`, `last_activity_at`, `last_message_at`, `meta.assignee.id`, `meta.assignee_type`, `meta.sender` (`id`, `name`, `phone_number`, social handle), `contact_inbox.id`, `changed_attributes` for §3.2 fields                                    | `contact_inbox.pubsub_token`, `contact_inbox.source_id`, `custom_attributes`, other `additional_attributes`, `messages[]`, `hmac_verified` |
| Message      | `id`, `conversation.id`, `inbox.id`, `account.id`, `message_type`, `content_type`, `status`, `private`, `content` (≤ 10 KB), `source_id`, `created_at`, `sender` (`id`, `type`), the 7 mapped `content_attributes` keys, `additional_attributes.template_params` as a presence flag only, `attachments[]` (`id`, `file_type`, `content_type`, `file_size`, `extension`) | embedded `conversation`; every `*_url`; `echo_id`; coordinates                                                                             |
| Contact      | `id`, `name`, `phone_number`, social handle, `updated_at`                                                                                                                                                                                                                                                                                                               | `email`, `identifier`, `thumbnail`, `custom_attributes`, `blocked`, `contact_type`                                                         |

Size: a message event embeds the conversation object [V doc 02 §7.4]. Estimate 2–6 KB raw against 0.5–1 KB allowlisted [I; measure in S3/S4]. At a pilot peak of 5 events/s: ~1.7 GB/day raw against ~0.4 GB/day allowlisted before purge [I]. Payloads are nulled at `done` (§7.1).

### 3.9 Rebuild and repair

`rebuildConversationDerived(workspaceId, conversationId)` recomputes §3.4 from that conversation's messages (partial indexes of §2.7) and its read rows. The incremental path and the rebuild must agree (ST-07). The reconciler and the "resync conversation" admin action (doc 11 §8) use it. Its input is bounded to one conversation. It does not touch `needs_action_cleared_through_ref` or `forced_unread` (state writes).

### 3.10 Validation and failure

Unknown enum labels, unknown `event_type`, `account.id` mismatch or a missing parent conversation never become silent defaults. The drain marks the event `failed` with `last_error_code`, retries with backoff, and after the limit marks it `dead` and raises `inbox.webhook.dead`. A missing parent is fetched through the adapter under the per-conversation lock before the message is applied (D5 step 7).

---

## 4. Query shapes, indexes and capacity

Every query starts with `workspace_id = $1`. Pagination is keyset only, on `(sort_key, id)`, with the opaque cursor of doc 11 §7.3. Default `limit` 30, max 100 (doc 11 §6.4). Tab predicates are chosen in code, not by a SQL parameter branch (`$tab = 'x' or …`), because the planner cannot use a partial index under an OR with a parameter.

### 4.1 Tab lists

```sql
-- sketch: All. Resolved and Needs Action add one literal predicate each.
SELECT c.* FROM inbox_conversations c
WHERE c.workspace_id = $1
  AND (c.last_message_at, c.id) < ($cursorAt, $cursorId)     -- omitted on page 1
ORDER BY c.last_message_at DESC, c.id DESC
LIMIT $limitPlusOne;
-- Resolved:     AND c.status = 'resolved'         -> workspace_status_sort_idx
-- Needs Action: AND c.needs_action                -> needs_action_idx (partial)
```

### 4.2 Unread tab and counts

Unread is derived per member, so no single index serves it. Two disjoint arms cover it:

```sql
-- sketch. Arm A: conversations this member has opened.
SELECT c.* FROM inbox_conversation_reads r
JOIN inbox_conversations c ON c.workspace_id = r.workspace_id AND c.id = r.conversation_id
WHERE r.workspace_id = $1 AND r.member_id = $memberId
  AND (r.forced_unread OR c.last_incoming_message_ref > coalesce(r.last_read_message_ref, 0))
  AND <keyset on c> ORDER BY c.last_message_at DESC, c.id DESC LIMIT $limitPlusOne;

-- Arm B: never opened by this member. Baseline per DM-2.
SELECT c.* FROM inbox_conversations c
JOIN inbox_channels ch ON ch.workspace_id = c.workspace_id AND ch.id = c.channel_id
JOIN workspace_members m ON m.workspace_id = c.workspace_id AND m.id = $memberId
WHERE c.workspace_id = $1
  AND c.last_incoming_at > greatest(m.joined_at, ch.connected_at)
  AND NOT EXISTS (SELECT 1 FROM inbox_conversation_reads r
                  WHERE r.workspace_id = c.workspace_id AND r.conversation_id = c.id AND r.member_id = $memberId)
  AND <keyset on c> ORDER BY c.last_message_at DESC, c.id DESC LIMIT $limitPlusOne;
```

Index honesty: arm A is driven by the member's read rows (canonical unique index, forced-unread partial index). Arm B has a range index on `last_incoming_at` but must sort its matches by `last_message_at`; a large never-opened set makes it the cost driver. S13 measures this first.

Row badge (`unreadCount`, capped at 99): one lateral count per visible row, bounded to 100 rows. The sketch shows the read-row case; the no-row case uses `provider_created_at > baseline`.

```sql
LEFT JOIN LATERAL (
  SELECT count(*) AS unread_count
  FROM (SELECT 1 FROM inbox_messages m
        WHERE m.workspace_id = c.workspace_id AND m.conversation_id = c.id
          AND m.is_private = false AND m.direction = 'incoming'
          AND m.provider_message_ref > coalesce(r.last_read_message_ref, 0)
        LIMIT 100) x
) u ON true
```

Counts come from one SELECT with four subqueries: `all`, `resolved` and `needs_action` are indexed counts (§2.6); `unread_count_capped` counts the rows of arm A `LIMIT 100` plus arm B `LIMIT 100`, so it is bounded at 200 and displayed as 99+.

### 4.3 Secondary filters

| Filter        | Predicate                           | Index                 | Note                               |
| ------------- | ----------------------------------- | --------------------- | ---------------------------------- |
| `channelId`   | `c.channel_id = $`                  | channel sort index    | Selective                          |
| `assigneeId`  | `c.assignee_member_id = $`          | assignee sort index   |                                    |
| `label`       | `c.labels @> array[$label]::text[]` | labels GIN, then sort | Bitmap plus sort of matches        |
| `from` / `to` | range on `c.last_message_at`        | sort index            | Which timestamp "date" means: OQ-9 |

### 4.4 Search

Normalisation at the request boundary:

1. NFKC, lower case, trim, collapse whitespace, strip one leading `@`.
2. If only digits, spaces, `+`, `-`, `(`, `)` remain, keep the digits (phone search).
3. Reject with `422 validation_failed` when shorter than **3** or longer than 100 characters. Trigrams cannot use the index for shorter input.
4. Escape `\`, `%` and `_`; match `%…%` with `ESCAPE '\'`.

```sql
-- sketch
SELECT c.* FROM inbox_conversations c
WHERE c.workspace_id = $1 AND c.search_text ILIKE $pattern ESCAPE '\'
  AND <tab and filter predicates> AND <keyset>
ORDER BY c.last_message_at DESC, c.id DESC LIMIT $limitPlusOne;
```

Why one denormalised column: searching name, handle, phone and preview directly would OR across `customers`, `customer_channel_identities` and `inbox_conversations`, and an OR across tables cannot use three trigram indexes together. The cost is the refresh rule of §3.4m. The GIN index is per table, not per workspace; S13 tests a `btree_gin` composite with `workspace_id` [I]. Message-content search is P1 (doc 11 §9) with its own index.

### 4.5 Timeline

```sql
-- sketch: each arm carries n+1 rows, so the outer sort handles at most 3(n+1)
(SELECT 'message' AS item_kind, m.id, m.provider_created_at AS at FROM inbox_messages m
  WHERE m.workspace_id = $1 AND m.conversation_id = $2 AND (m.provider_created_at, m.id) < ($t, $id)
  ORDER BY m.provider_created_at DESC, m.id DESC LIMIT $n1)
UNION ALL
(SELECT 'event', e.id, e.occurred_at FROM conversation_timeline_events e
  WHERE e.workspace_id = $1 AND e.conversation_id = $2 AND (e.occurred_at, e.id) < ($t, $id)
  ORDER BY e.occurred_at DESC, e.id DESC LIMIT $n1)
UNION ALL
(SELECT 'pending_send', o.id, o.created_at FROM inbox_outbox o            -- newest page only
  WHERE o.workspace_id = $1 AND o.conversation_id = $2 AND o.status IN ('pending','sending','failed')
    AND NOT EXISTS (SELECT 1 FROM inbox_messages m2                          -- echo arrived first
                    WHERE m2.workspace_id = o.workspace_id AND m2.client_message_id = o.client_message_id)
  ORDER BY o.created_at DESC LIMIT $n1)
ORDER BY at DESC, id DESC LIMIT $n1;     -- $n1 = limit + 1
```

Three limited index range scans and a trivial outer sort. `id` is unique across arms (uuid). A `sent` outbox row is excluded by status, and a send whose echo was projected first is excluded by the `NOT EXISTS` on `client_message_id` (partial unique index, §2.7); neither duplicates its message. Cursor = `{t, id}` (doc 11 §7.3). For `pending_send` and `failed` items the retry route uses the outbox id (CR-6).

### 4.6 Customer panel

Primary-key reads on `customers`; `(workspace_id, customer_id)` on identities and tags; the notes keyset index. Order count, total spent and "customer since" come from the orders module (OQ-1).

### 4.7 Capacity model and S13

Planning assumptions (not measured): a large workspace has **50,000 conversations** and **5,000,000 messages** (brief); pilot installation about 1,000 workspaces [I]. Targets are goals to be measured [NR].

| Query                  | Expected plan                           | Bounded by                             | Risk                      | S13 check                                                        |
| ---------------------- | --------------------------------------- | -------------------------------------- | ------------------------- | ---------------------------------------------------------------- |
| Tab pages              | Sort or partial index range, `LIMIT`    | page size                              | Index write amplification | `EXPLAIN (ANALYZE, BUFFERS)` at 50k conversations; page 2 keyset |
| Unread arm A           | Member read rows, join                  | rows the member opened                 | Heavy members             | Rows per member at scale                                         |
| Unread arm B           | Range on `last_incoming_at`, sort       | matches                                | Large unopened sets       | Top-30 latency with 10k unopened                                 |
| Counts                 | Four aggregates; `all_count` index-only | O(conversations); unread capped at 100 | Refresh frequency         | p95 ≤ 100 ms at 50k [goal]                                       |
| Search                 | Trigram bitmap, sort                    | matches                                | Common trigrams           | Common-word queries                                              |
| Timeline               | Three limited range scans               | n+1 per arm                            | Long threads              | 50k messages in one conversation                                 |
| Drain and outbox claim | Partial index with `SKIP LOCKED`        | batch                                  | Hot partial index         | Claim with three replicas                                        |

Triggers for later work (not MVP; owner: inbox): materialised counters when counts p95 exceeds 100 ms at 50k conversations or `all_count` exceeds 200,000 per workspace; per-member unread flags when arm B regularly exceeds 1,000 rows; monthly partitions on `inbox_messages` when messages exceed ~50M or retention needs partition drops; partitions on `inbox_webhook_events` above ~10M retained rows.

---

## 5. Tenancy and security

### 5.1 Enforcement layers

Layers, outermost first: Supabase JWT verified on the server (`requireAuth`); membership and role resolved per request (`requireWorkspace`); repository functions that take `workspaceId` and filter on it, with no lookup by id alone (doc 11 §7.1); composite FKs (§5.4); RLS with no client policy (§5.2); private Realtime and Storage (§5.3). If the API role bypasses RLS, the repository layer is the only tenant boundary (doc 10 D18(5); AGENTS.md §4). Whether the Supabase `postgres` role bypasses RLS is spike S19(a) [S19].

### 5.2 RLS stance

| Group     | Tables                                                                                | RLS                        | Client policy | Path                      |
| --------- | ------------------------------------------------------------------------------------- | -------------------------- | ------------- | ------------------------- |
| Tenancy   | `workspaces`, `workspace_members`                                                     | enabled                    | none in P0    | Hono resolves membership  |
| Inbox     | every `inbox_*` table, `conversation_timeline_events`                                 | enabled                    | none          | Hono only                 |
| Customers | `customers`, `customer_channel_identities`, `tags`, `customer_tags`, `customer_notes` | enabled                    | none          | Hono only                 |
| Legacy    | `users`                                                                               | **enabled in 0002** (§6.6) | none          | Demo route removed in FND |

The Data API exposes `public` by default [I; S19]. `users` holds emails in `public` [V `users.ts:4`]. AGENTS.md §3 forbids client writes to business tables, so no business table needs a client policy.

**RLS invariant.** RLS is enabled with no client policy, so `anon` and `authenticated` see no rows. Table owners bypass RLS unless `FORCE ROW LEVEL SECURITY` is set. The API uses `DATABASE_URL`, the same role that runs migrations and therefore owns the tables, so it bypasses RLS. **FORCE is never used:** it would make the API's own queries return nothing and break the demo `/auth` that stays working during FND (§6.6). If `DATABASE_URL` is neither owner nor BYPASSRLS, the API cannot read these tables; S19(a) must decide this before FND.

### 5.3 Realtime policy (custom migration)

```sql
-- sketch: drizzle-kit generate --custom --name=inbox_realtime_policy. Unverified until S19.
CREATE POLICY inbox_hints_select_members ON realtime.messages
FOR SELECT TO authenticated
USING (
  (SELECT realtime.topic()) LIKE 'workspace:%:inbox'
  AND EXISTS (
    SELECT 1 FROM public.workspace_members wm
    WHERE wm.user_id = (SELECT auth.uid())
      AND wm.removed_at IS NULL
      AND wm.workspace_id::text = split_part((SELECT realtime.topic()), ':', 2)
  )
);
```

No INSERT policy for clients: the server publishes with the service role, which bypasses RLS. The comparison is text-to-text so a malformed topic cannot raise a cast error. Clients use private channels (doc 11 §6.7, doc 16). Behaviour of `realtime.topic()` and the default RLS state of `realtime.messages`: S19.

### 5.4 Composite foreign keys and delete actions

| Child (columns)                                                                                                                                                                                                                                 | Parent                    | On delete | Reason                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | --------- | ---------------------------------------------------------------------- |
| `workspace_id` on all workspace-owned tables                                                                                                                                                                                                    | `workspaces`              | CASCADE   | Tenancy root; teardown §7.2b                                           |
| `inbox_agent_identities(workspace_id, provider_account_id)`; `inbox_channels(…, provider_account_id)`                                                                                                                                           | `inbox_provider_accounts` | CASCADE   |                                                                        |
| `inbox_conversations(…, channel_id)`                                                                                                                                                                                                            | `inbox_channels`          | CASCADE   | Channels are soft-disconnected; cascade only at teardown               |
| `inbox_messages`, `inbox_outbox`, `inbox_conversation_reads`, `conversation_timeline_events` (`conversation_id`)                                                                                                                                | `inbox_conversations`     | CASCADE   |                                                                        |
| `inbox_message_attachments(…, message_id)`                                                                                                                                                                                                      | `inbox_messages`          | CASCADE   |                                                                        |
| `customer_channel_identities`, `customer_tags`, `customer_notes` (`customer_id`); `customer_tags(…, tag_id)`                                                                                                                                    | `customers`; `tags`       | CASCADE   | Erasure also deletes explicitly                                        |
| `inbox_agent_identities(…, member_id)`                                                                                                                                                                                                          | `workspace_members`       | NO ACTION | Identity deleted on removal (D3)                                       |
| `inbox_conversations(…, customer_id)`                                                                                                                                                                                                           | `customers`               | NO ACTION | Erasure anonymises (§7.2a)                                             |
| `inbox_conversations(…, assignee_member_id)`; `inbox_messages(…, sender_member_id)`; `inbox_conversation_reads(…, member_id)`; `inbox_outbox(…, member_id)`; `customer_notes`, `customer_tags`, `conversation_timeline_events` (member columns) | `workspace_members`       | NO ACTION | Members are soft-removed (§7.3)                                        |
| `customer_channel_identities(…, channel_id)`                                                                                                                                                                                                    | `inbox_channels`          | NO ACTION |                                                                        |
| `inbox_outbox(…, inbox_message_id)`                                                                                                                                                                                                             | `inbox_messages`          | NO ACTION | Checked at statement end, so cascades from the same delete succeed [I] |

Rule: `ON DELETE SET NULL` is not used on composite keys. It would null `workspace_id` (NOT NULL). PostgreSQL 15+ accepts a column list, but Drizzle's `onDelete` cannot express it [I]; the design does not need it.

### 5.5 Repository rule and access paths

- `workspaceId` comes from the verified path and membership, never from the body (doc 11 §6.4). Repository signatures take `workspaceId` first; a cross-workspace id returns `*_not_found` (404), not 403 (doc 11 §6.5).
- Optional hardening (OQ-8): a dedicated API role without BYPASSRLS, with `set_config('app.workspace_id', $1, true)` per transaction and tenant policies. Decide after S19; check transaction pooling.

### 5.6 Encrypted columns (`*_enc`)

Format (sketch): standard base64 of `version (1 byte, 0x01) | keyIdLength (1) | keyId (UTF-8) | iv (12) | ciphertext | tag (16)`, AES-256-GCM. AAD = UTF-8 of `workspaceId|table|column|rowId`, so a value copied to another row fails authentication. `key_id` duplicates the envelope key id for rotation queries. Key material: `INBOX_SECRETS_ENCRYPTION_KEY`; current id `INBOX_SECRETS_KEY_ID` (doc 11 §6.10); keyring format for rotation is doc 14/19 [I]. Decryption happens only inside the Chatwoot adapter (doc 11 §7.8). Unknown key id fails closed with `internal_error`, and no key material reaches logs.

### 5.7 Logging

Log fields are whitelisted (doc 11 §6.11). ST-19 asserts that no `content`, contact field, handle, email, phone, `*_enc`, `webhook_key` or raw payload reaches a logger.

---

## 6. Migration plan

### 6.1 Verified migrator behaviour (these facts drive the rules)

| Fact                                                                                      | Evidence                                                                                              | Consequence                                                                                                       |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| All pending migrations run inside **one transaction**                                     | `node_modules/.pnpm/drizzle-orm@0.45.4_postgres@4.2.0/node_modules/drizzle-orm/pg-core/dialect.js:60` | `CREATE INDEX CONCURRENTLY` cannot run through `db:migrate`; locks are held across the whole batch                |
| A migration runs only if its journal `when` is greater than the last applied `created_at` | `dialect.js:57-62`                                                                                    | A rebased branch with an older `when` is **silently skipped** on databases that already applied a newer migration |
| The hash is read but **never compared**                                                   | `dialect.js:57-62`                                                                                    | Editing an applied migration silently drifts from environments that applied the old SQL                           |
| Bookkeeping in schema `drizzle`, table `__drizzle_migrations`                             | `dialect.js:45-46`                                                                                    | Outside `public`, so not in the Data API [I]                                                                      |
| `folderMillis` is the journal `when`                                                      | `drizzle-orm/migrator.js:22`                                                                          | Regenerate after a rebase; never hand-edit `_journal.json`                                                        |

### 6.2 Ordered migrations

Schema-driven migrations come from `pnpm --filter @repo/database db:generate --name=<tag>`; `--custom` files hold hand SQL. Each table's indexes are created in the migration that creates the table, while it is empty.

| Order               | Tag                                 | Creates or changes                                                                                                               | Notes                                                   |
| ------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 0000                | `yummy_sabra` (exists)              | `users`                                                                                                                          | Not edited                                              |
| 0001                | `pg_trgm_extension` (`--custom`)    | `CREATE SCHEMA IF NOT EXISTS extensions`; `CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions`                        | Precedes the trigram index in 0005; see the notes below |
| 0002                | `fnd_tenancy`                       | `workspaces`, `workspace_members`; `users.ts` gains `.enableRLS()` (generated `ALTER TABLE`)                                     | Legacy table protected now (§6.6)                       |
| 0003                | `inbox_provider_tenancy`            | `inbox_provider_accounts`, `inbox_agent_identities`, `inbox_channels`                                                            |                                                         |
| 0004                | `customers_slice`                   | `customers`, `customer_channel_identities`, `tags`, `customer_tags`, `customer_notes`                                            | Owner: customers module                                 |
| 0005                | `inbox_projection`                  | `inbox_conversations`, `inbox_messages`, `inbox_message_attachments`, `inbox_conversation_reads`, `conversation_timeline_events` | Needs 0001 and 0004                                     |
| 0006                | `inbox_queues`                      | `inbox_webhook_events`, `inbox_outbox`, `inbox_sync_state`                                                                       |                                                         |
| 0007                | `inbox_rls_realtime` (`--custom`)   | Realtime policy (§5.3); private `inbox-attachments` bucket policy or config [S19]                                                | Supabase-managed objects only in custom SQL             |
| later (FND-2)       | `retire_users`                      | Drops `users`                                                                                                                    | After `/auth` and `@repo/auth` demo removal (§6.6)      |
| ops, not in journal | Index additions on populated tables | `CREATE INDEX CONCURRENTLY` via an operational script                                                                            | Never inside `db:migrate` (§6.1)                        |

Each migration is reviewed as SQL, including custom files. Snapshot and journal are committed with it. Extensions and Supabase: `gen_random_uuid()` needs no extension on PostgreSQL 13+ [V `0000_yummy_sabra.sql:2`]. Drizzle emits `gin_trgm_ops` unqualified, so `extensions` must be on the connection `search_path` (Supabase default for its roles [I]); CI (CR-7) uses a Postgres image that ships pg_trgm and sets `search_path` explicitly [I]. `btree_gin` only if S13 shows a benefit (§4.4). Supabase-managed schemas (`auth`, `storage`, `realtime`) are touched only in `--custom` migrations and never dropped.

### 6.3 Rules

- **Forward-only.** Never edit an applied migration (§6.1). Fix forward with a new migration.
- **Monotonic journal.** After a rebase, regenerate with `db:generate`; do not edit `_journal.json`. CI should assert strictly increasing `when` values [I]. Confirm that drizzle-kit 0.31.11 provides a `check` command before adding it to CI [NR].
- **Non-destructive.** No `DROP` of populated objects in the release that stops using them. Expand, migrate, then contract across at least two releases.
- **No resets of shared databases.** Never `drizzle-kit push`, `drop schema` or a re-run against a shared environment. Experiments use a disposable local database.
- **Lock safety.** Set `lock_timeout` in the migration session [I]. New tables only; later index builds out of band (§6.1).
- **Rollback.** Forward-fix. Before the pilot, a bad migration on a disposable environment is undone by dropping the new tables or restoring a backup. After data exists, rollback is a corrective migration, never a drop.

### 6.4 Seeding

No seed script exists: no `db:seed` in the root or package scripts [V `packages/database/package.json:9-16`]. Fixtures live in tests (`packages/database/__tests__/fixtures/` [I]) or API test helpers. No demo or fake data in any non-test environment; legacy demo rows are not migrated.

### 6.5 Initial sync when connecting an existing Chatwoot account

1. Provisioning (F7) reaches `ready` only after the webhook is registered and its secret stored. Start `inbox_sync_state(sync_kind = 'deep')` with `gap_from = now − lookback` (OQ-12); the UI shows "syncing".
2. Page the list 25 per page [V doc 02 §4.1, §4.5]; never `updated_within`, which is unpaginated [V doc 02 §4.2].
3. Read each conversation's window (research 12 claim 12: 20 latest, 20 before, 100 after) through the **same mappers and rank rules** as webhooks, by insert-or-merge so a status improvement is kept. Webhooks during the sync are safe (§3.4, §3.5); rebuild derived fields per conversation (§3.9) once loaded.
4. Budget: at 600 provider calls per minute (D6), 50,000 conversations need ~52,000 calls (2,000 pages plus one window each), about 90 minutes of the shared budget [I]. Pilot workspaces only. Set `last_full_sweep_at` on completion. Imported history predates `connected_at`, so it is never unread (DM-2).

### 6.6 The legacy `users` table

- A demo table: `name`, `email`, `created_at`, unique normalised email [V `users.ts:4-16`]. `apps/api/src/modules/auth/usersRepository.ts:19` lists it with no workspace.
- **Keep it working and protect it now.** `0000` is not edited, and the table stays until its routes are removed. `0002` enables RLS, because `users` is in `public` and holds emails [I; S19].
- **Retire under FND-2:** after `GET /auth` and `POST /auth` are closed (doc 10 D18(2); doc 06 lines 241-242) and `@repo/auth` is renamed (doc 10 R4), a later migration drops `users`. A CI grep gate proves no remaining import of `usersRepository`.
- Do not reuse the name `users` or the `users_email_unique` index.

---

## 7. Data lifecycle

### 7.1 Retention

| Data                                       | Class     | Retention                                                                                                                                                              | Mechanism                                                                                   |
| ------------------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `inbox_webhook_events` (payload, then row) | P, then I | Payload nulled at `done` in the same transaction, or after 14 days when failed or dead; row purged 30 days after `processed_at` (or `received_at` when failed or dead) | Bounded batch jobs (LIMIT 500); purge on `done_idx`                                         |
| `inbox_outbox` (payload, then row)         | P, then I | Payload nulled at `sent` or `abandoned`, same transaction; rows: `sent` 30 days, `abandoned` 90 days, `failed` until the user acts                                     | Batch purge                                                                                 |
| Attachments and Storage objects            | P         | Follow the message                                                                                                                                                     | Removed with message, conversation or erasure; `failed` and `expired` rows kept as metadata |
| `inbox_messages`, `inbox_conversations`    | P         | OQ-2; default until workspace deletion or erasure                                                                                                                      | Partition trigger, §4.7                                                                     |
| `inbox_sync_state`                         | I         | Current row only                                                                                                                                                       | Upsert                                                                                      |
| Customers, identities, tags, notes         | P         | Until erasure or workspace deletion                                                                                                                                    | §7.2                                                                                        |
| Logs and metrics                           | I         | Platform retention                                                                                                                                                     | Whitelisted fields (§5.7)                                                                   |

### 7.2 Deletion flows (ordered; each step is retryable)

**(a) Customer erasure (data-subject request).**

1. Record the request; set `customers.erased_at` and anonymise (`display_name` a fixed placeholder; `phone_e164`, `email`, `location_label` null).
2. Delete the customer's `customer_channel_identities`, `customer_notes` and `customer_tags`.
3. Provider: the adapter calls Chatwoot contact deletion with the service identity, admin-only in Chatwoot [V doc 04 line 122]; needs `deleteContact` (CR-5). Whether provider-side message deletion is required is OQ-2; Chatwoot's message delete is soft [V doc 04 line 425].
4. Conversations: null `contact_name`, `contact_handle`, `contact_phone_e164`; keep `customer_id` (NO ACTION); recompute `search_text`.
5. Messages and attachments of those conversations: scope per OQ-2 (default: clear `content`, set `is_deleted`, delete Storage objects).
6. Timeline events referencing the customer: reduce `summary` to non-personal fields; null pending webhook payloads for that contact.

**(b) Workspace deletion.**

1. `workspaces.status = 'deleting'`; the webhook route returns 404 for the workspace; `inbox_provider_accounts.status = 'disabled'`.
2. Delete Storage objects under `{workspaceId}/` in pages.
3. Provider: remove member identities (their tokens deleted after Chatwoot membership removal, D3), then delete the Chatwoot account (asynchronous [V doc 04 line 353]).
4. Delete rows in batches, each after its dependents (the NO ACTION keys of §5.4 force this order): outbox; messages (attachments cascade); timeline events, reads, customer notes, customer tags and customer channel identities; conversations; customers and tags; agent identities; channels; workspace members. Then delete the `workspaces` row, which cascades the rest.
5. Every step is idempotent; status stays `deleting` until the final delete.

**(c) Member removal.** Set `removed_at`; delete the member's identity row; remove the Chatwoot membership (`DELETE account_users`, safe to repeat [V doc 04 lines 178, 366]). Reads, outbox rows, messages and notes keep their attribution.

**(d) Channel disconnect.** `status = 'disconnected'` with `status_reason`; sends blocked; projection kept. Whether the Chatwoot inbox is deleted is decided in doc 17.

**(e) Conversation removed upstream** (deleted or merged): set `provider_missing_at`; hide from lists; keep the rows for audit (CR-4). A sweep never deletes messages.

### 7.3 Soft versus hard deletion

Soft (row kept, state changed) where other rows reference the object: members (`removed_at`, so messages, reads, outbox and notes keep attribution), channels (`status`), conversations removed upstream (`provider_missing_at`), customers (`erased_at`). Hard: agent identities on revoke (the token is destroyed, D3); payloads, request bodies and Storage bytes once no longer needed (D15, DM-4); everything at workspace teardown.

### 7.4 Audit fields

`created_at` and `updated_at` everywhere; `version` on projection rows. Actor columns: `member_id` (outbox), `sender_member_id` (messages), `author_member_id` (notes), `created_by_member_id` (customer tags), `actor_member_id` (timeline). A separate audit-event table for connect, disconnect, revoke and erasure is OQ-11.

---

## 8. Drizzle sketches

> **Sketch only.** Abridged, not compiled. Final code lives in `packages/database/src/schema/*.ts` and must follow §2 names exactly.

```ts
// sketch: packages/database/src/schema/inboxConversations.ts (abridged)
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { customers } from './customers';
import { inboxChannels } from './inboxChannels';
import { workspaceMembers, workspaces } from './workspaces';

export const inboxConversations = pgTable(
  'inbox_conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id').notNull(),
    customerId: uuid('customer_id'),
    assigneeMemberId: uuid('assignee_member_id'),
    provider: text('provider').notNull().default('chatwoot'),
    providerConversationRef: bigint('provider_conversation_ref', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('open'),
    labels: text('labels')
      .array()
      .notNull()
      .default(sql`'{}'`),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }).notNull(),
    lastIncomingMessageRef: bigint('last_incoming_message_ref', { mode: 'number' }),
    lastHumanReplyMessageRef: bigint('last_human_reply_message_ref', { mode: 'number' }),
    needsActionClearedThroughRef: bigint('needs_action_cleared_through_ref', { mode: 'number' }),
    needsActionAuto: boolean('needs_action_auto').notNull().default(false),
    needsActionManual: boolean('needs_action_manual').notNull().default(false),
    needsAction: boolean('needs_action').notNull().default(false),
    searchText: text('search_text').notNull().default(''),
    version: integer('version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    // remaining columns per §2.6
  },
  (t) => [
    foreignKey({
      name: 'inbox_conversations_channel_fk',
      columns: [t.workspaceId, t.channelId],
      foreignColumns: [inboxChannels.workspaceId, inboxChannels.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'inbox_conversations_customer_fk',
      columns: [t.workspaceId, t.customerId],
      foreignColumns: [customers.workspaceId, customers.id],
    }),
    foreignKey({
      name: 'inbox_conversations_assignee_fk',
      columns: [t.workspaceId, t.assigneeMemberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    uniqueIndex('inbox_conversations_provider_ref_unique').on(
      t.workspaceId,
      t.provider,
      t.providerConversationRef
    ),
    uniqueIndex('inbox_conversations_workspace_id_unique').on(t.workspaceId, t.id),
    index('inbox_conversations_workspace_sort_idx').on(
      t.workspaceId,
      t.lastMessageAt.desc(),
      t.id.desc()
    ),
    index('inbox_conversations_needs_action_idx')
      .on(t.workspaceId, t.lastMessageAt.desc(), t.id.desc())
      .where(sql`${t.needsAction}`),
    index('inbox_conversations_labels_gin').using('gin', t.labels),
    index('inbox_conversations_search_trgm_idx').using('gin', sql`${t.searchText} gin_trgm_ops`),
    check(
      'inbox_conversations_status_check',
      sql`${t.status} in ('open','pending','snoozed','resolved')`
    ),
    check(
      'inbox_conversations_needs_action_check',
      sql`${t.needsAction} = ((${t.needsActionAuto} or ${t.needsActionManual}) and ${t.status} in ('open','pending'))`
    ),
  ]
);
```

```ts
// sketch: packages/database/src/schema/inboxMessages.ts (abridged; imports as above plus inboxConversations)
export const inboxMessages = pgTable(
  'inbox_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id').notNull(),
    senderMemberId: uuid('sender_member_id'),
    clientMessageId: uuid('client_message_id'),
    provider: text('provider').notNull().default('chatwoot'),
    providerMessageRef: bigint('provider_message_ref', { mode: 'number' }).notNull(),
    direction: text('direction').notNull(),
    kind: text('kind').notNull(),
    isPrivate: boolean('is_private').notNull().default(false),
    deliveryStatus: text('delivery_status'),
    content: text('content').notNull().default(''),
    providerCreatedAt: timestamp('provider_created_at', { withTimezone: true }).notNull(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    foreignKey({
      name: 'inbox_messages_conversation_fk',
      columns: [t.workspaceId, t.conversationId],
      foreignColumns: [inboxConversations.workspaceId, inboxConversations.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'inbox_messages_sender_fk',
      columns: [t.workspaceId, t.senderMemberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    uniqueIndex('inbox_messages_provider_ref_unique').on(
      t.workspaceId,
      t.provider,
      t.providerMessageRef
    ),
    uniqueIndex('inbox_messages_client_message_unique')
      .on(t.workspaceId, t.clientMessageId)
      .where(sql`${t.clientMessageId} is not null`),
    index('inbox_messages_timeline_idx').on(
      t.workspaceId,
      t.conversationId,
      t.providerCreatedAt.desc(),
      t.id.desc()
    ),
    index('inbox_messages_public_idx')
      .on(t.conversationId, t.providerCreatedAt.desc())
      .where(sql`${t.isPrivate} = false and ${t.direction} <> 'system'`),
    check(
      'inbox_messages_activity_direction_check',
      sql`(${t.kind} = 'activity') = (${t.direction} = 'system')`
    ),
    check(
      'inbox_messages_private_outgoing_check',
      sql`not ${t.isPrivate} or ${t.direction} = 'outgoing'`
    ),
    check('inbox_messages_content_length_check', sql`char_length(${t.content}) <= 10000`),
  ]
);
```

```ts
// sketch: packages/database/src/schema/inboxConversationReads.ts (abridged)
export const inboxConversationReads = pgTable(
  'inbox_conversation_reads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    lastReadAt: timestamp('last_read_at', { withTimezone: true }),
    lastReadMessageRef: bigint('last_read_message_ref', { mode: 'number' }),
    forcedUnread: boolean('forced_unread').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'inbox_conversation_reads_member_fk',
      columns: [t.workspaceId, t.memberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    foreignKey({
      name: 'inbox_conversation_reads_conversation_fk',
      columns: [t.workspaceId, t.conversationId],
      foreignColumns: [inboxConversations.workspaceId, inboxConversations.id],
    }).onDelete('cascade'),
    uniqueIndex('inbox_conversation_reads_member_unique').on(
      t.workspaceId,
      t.memberId,
      t.conversationId
    ),
    index('inbox_conversation_reads_forced_idx')
      .on(t.workspaceId, t.memberId)
      .where(sql`${t.forcedUnread}`),
  ]
);
```

```ts
// sketch: packages/database/src/schema/inboxWebhookEvents.ts (abridged)
export const inboxWebhookEvents = pgTable(
  'inbox_webhook_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull().default('chatwoot'),
    eventType: text('event_type').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    payloadRedacted: jsonb('payload_redacted'),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('inbox_webhook_events_idempotency_unique').on(t.workspaceId, t.idempotencyKey),
    index('inbox_webhook_events_drain_idx')
      .on(t.nextAttemptAt, t.id)
      .where(sql`${t.status} in ('pending','failed')`),
    check('inbox_webhook_events_attempts_check', sql`${t.attempts} >= 0`),
  ]
);
```

```ts
// sketch: packages/database/src/schema/inboxOutbox.ts (abridged)
export const inboxOutbox = pgTable(
  'inbox_outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id').notNull(),
    memberId: uuid('member_id').notNull(),
    clientMessageId: uuid('client_message_id').notNull(),
    requestHash: text('request_hash').notNull(),
    kind: text('kind').notNull(),
    requestPayload: jsonb('request_payload'),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    providerMessageRef: bigint('provider_message_ref', { mode: 'number' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'inbox_outbox_conversation_fk',
      columns: [t.workspaceId, t.conversationId],
      foreignColumns: [inboxConversations.workspaceId, inboxConversations.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'inbox_outbox_member_fk',
      columns: [t.workspaceId, t.memberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    uniqueIndex('inbox_outbox_client_message_unique').on(t.workspaceId, t.clientMessageId),
    uniqueIndex('inbox_outbox_provider_ref_unique')
      .on(t.workspaceId, t.providerMessageRef)
      .where(sql`${t.providerMessageRef} is not null`),
    index('inbox_outbox_pending_idx')
      .on(t.createdAt, t.id)
      .where(sql`${t.status} = 'pending'`),
    check(
      'inbox_outbox_sent_check',
      sql`${t.status} <> 'sent' or (${t.providerMessageRef} is not null and ${t.requestPayload} is null)`
    ),
  ]
);
```

Abridged; omitted columns are listed in §2. `jsonb` must be imported in the webhook and outbox files.

---

## 9. Acceptance criteria and schema tests

**Done when:** every table in doc 11 §6.2 exists under its exact name and each canonical unique key of §6.2 is exact; every enum value set matches doc 11 §6.3 (plus accepted §11 additions); each §2 index is traceable to a §4 query; a fresh database migrates from empty and an existing `0000` database upgrades without touching `users`; cross-workspace writes fail at the database; projection behaviour matches §3 and the D8, D9, D11 and D14 rules.

| ID    | Test                                                                                                                                            | Location                                                          | Passes when                                                              |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------ |
| ST-01 | Table, column, unique-key and check-name contract (`getTableConfig`, pattern of `client.test.ts:17-28`)                                         | `packages/database/__tests__/schema/*.test.ts`                    | Names match §2 and doc 11 §6.2                                           |
| ST-02 | Composite FK rejects a child whose workspace differs from its parent (each §5.4 relation)                                                       | DB integration suite (CR-7)                                       | FK violation on insert                                                   |
| ST-03 | RLS enabled on every public table; no `anon` or `authenticated` policy on business tables                                                       | Integration                                                       | `relrowsecurity` true; no client policies                                |
| ST-04 | Realtime policy: member of A receives `workspace:A:inbox`; non-member and member of B denied; malformed topic denied                            | Supabase local or staging (S19)                                   | Matches §5.3                                                             |
| ST-05 | Migrations: fresh apply; upgrade from `0000`; journal `when` strictly increasing                                                                | CI                                                                | Pass; `users` unchanged                                                  |
| ST-06 | Needs-action: the D9 15-case matrix including resolve then reopen without inbound, and snooze wake-up                                           | `apps/api/__tests__/modules/inbox/projection/needsAction.test.ts` | Each case returns the expected flag; the DB check rejects an invalid row |
| ST-07 | Incremental derivation equals `rebuildConversationDerived` for permuted event orders                                                            | Property-style test                                               | Identical rows for every permutation of a fixed event set                |
| ST-08 | Delivery rank per §3.5 table; equal is a no-op with no version bump                                                                             | Unit                                                              | Table holds                                                              |
| ST-09 | Unread: forced, cursor after mark-read, provider time earlier than read time, import before connect, arm B                                      | Unit and integration                                              | Matches §3.4k and §4.2                                                   |
| ST-10 | Keyset stable under concurrent inserts; equal `last_message_at` broken by `id`                                                                  | Integration                                                       | No duplicate or gap across pages                                         |
| ST-11 | Tab counts equal list lengths; unread capped at 100 in the query                                                                                | Integration                                                       | Equal on seeded fixture                                                  |
| ST-12 | Search normalisation: `%`, `_`, `\` escaped; under 3 characters rejected with 422; phone digits matched                                         | Unit and integration                                              | Matches §4.4                                                             |
| ST-13 | Outbox: same key and hash returns the original; different hash returns `idempotency_conflict` (409, a new code; CR-6); payload nulled at `sent` | Integration                                                       | Doc 11 §6.5 plus CR-6                                                    |
| ST-14 | Webhook idempotency: duplicate key in one workspace suppressed; same key in another workspace allowed                                           | Integration                                                       | Unique key per workspace                                                 |
| ST-15 | Envelope round trip; altered AAD fails; unknown key id fails closed                                                                             | Unit                                                              | §5.6                                                                     |
| ST-16 | Allowlist: fixture from S1 yields no `pubsub_token`, contact `source_id`, channel secret or `email`                                             | Unit                                                              | Output keys equal §3.8                                                   |
| ST-17 | Erasure per §7.2a: anonymised, identities/notes/tags removed, mirrors null, `search_text` refreshed                                             | Integration with fake provider port                               | Each step holds                                                          |
| ST-18 | Teardown order and resumability with a failure injected at each step                                                                            | Integration                                                       | Re-run completes; no orphan rows                                         |
| ST-19 | Logger whitelist: no P or S field reaches a logger in mapper, drain or reconciler                                                               | Unit                                                              | Fails on any added field                                                 |
| ST-20 | Timeline union: keyset across three arms; `sent` outbox excluded                                                                                | Integration                                                       | Exact `(at, id)` order                                                   |
| ST-21 | Soft-removed member keeps attribution and reads; re-invite creates a new membership row                                                         | Integration                                                       | §2.2 partial unique                                                      |
| ST-22 | Mapper fixtures for webhook and REST forms (`message_type`, `created_at`, zero timestamps)                                                      | Unit                                                              | §3.1                                                                     |
| ST-23 | `EXPLAIN` of §4 queries on a production-sized replica                                                                                           | Manual, S13                                                       | Named indexes used; §4.7 goals met [NR]                                  |

Coverage: `packages/database/jest.config.cjs` requires 100% (branches, functions, lines, statements) over `src/**/*.ts`, excluding `src/index.ts` [V `jest.config.cjs`]. Schema modules are covered by ST-01 imports. The projection code lives in `apps/api` (threshold 90% [V doc 06 line 335]).

---

## 10. Open questions

| ID    | Question                                                                                                                                          | Owner            | Affects                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ----------------------- |
| OQ-1  | Panel stats (orders, total spent, "customer since"): orders-module aggregates? Is "since" customer creation or first order?                       | Product, orders  | §2.13, §4.6             |
| OQ-2  | Retention and erasure scope for message content and attachments; whether Chatwoot-side deletion is required, given it is soft [V doc 04 line 425] | Product, legal   | §2.7, §7.1, §7.2        |
| OQ-3  | Does the manual Needs Action flag survive reopen (D9 says cleared on resolve only)?                                                               | Product          | §3.4i                   |
| OQ-4  | Template and bot as answers (⚑ defaults: both count); preview text for template messages                                                          | Product          | §3.4                    |
| OQ-5  | `closing_soon` threshold before window expiry (not in D11)                                                                                        | Product          | §3.4j                   |
| OQ-6  | Is `provider_source_ref` needed (WhatsApp phone digits)? Alternative: keyed HMAC for matching only                                                | Security, legal  | §2.14                   |
| OQ-7  | `workspace_members.user_id` → `auth.users(id)`: cross-schema FK or plain uuid                                                                     | FND              | §2.2                    |
| OQ-8  | Dedicated API role without BYPASSRLS plus `app.workspace_id` policies, versus repository-only enforcement                                         | Security, FND    | §5.5                    |
| OQ-9  | Date filter `from`/`to`: activity (`last_message_at`) or creation (`provider_created_at`)?                                                        | Product          | §4.3                    |
| OQ-10 | Customer duplicate policy: phone only per workspace, or email too; merge UX                                                                       | Customers module | §2.13                   |
| OQ-11 | Audit-event table for connect, disconnect, revoke, erasure: P0 or P1?                                                                             | Security         | §7.4                    |
| OQ-12 | Initial sync lookback (proposed 90 days) and whether backfill is in pilot scope                                                                   | Product          | §6.5                    |
| OQ-13 | Acceptance of the provider contact mirror on conversations as personal data (DM-3)                                                                | Security, legal  | §2.6, §3.2              |
| OQ-14 | Customer avatars: none in P0 (initials), or copy into Storage like attachments?                                                                   | Product          | doc 11 §6.6 `avatarUrl` |

---

## 11. Contract change requests

| ID    | Proposal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Reason                                                                                             | Affected docs                     |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------- |
| CR-1  | Add `contact.created` to `ProviderEventType` (doc 11 §6.3), or drop `contact_created` from D5 step 8                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | D5 step 8 subscribes to `contact_created`; §6.3 has no matching value                              | 10 (D5), 11 §6.3, 14, 16, 20      |
| CR-2  | Name the new enums and columns: `WorkspaceStatus` (`active`, `deleting`); `ProviderAccountStatus` (`provisioning`, `ready`, `failed`, `disabled`); `AgentIdentityKind` (`service`, `member`); `MessageSenderKind` (`member`, `contact`, `bot`, `native_echo`, `unknown`); `IdentityLinkMethod` (`explicit`, `reliable_identifier`); `workspace_members.display_name` and `removed_at`; `workspaces.status`                                                                                                                                                                                                                                                                                                                                                                                           | §6.3 is silent; the list DTO needs `assignee.displayName`; soft removal needs its column (DM-6)    | 11 §6.2, §6.3; 14; 19             |
| CR-3  | `inbox_provider_accounts.key_id` and `provisioning_steps`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Rotation of `webhook_secret_enc` needs a key id; F7 is resumable only if steps are recorded        | 11 §6.2, F7; 21                   |
| CR-4  | Columns outside §6.2: conversations `provider_created_at`, `provider_updated_at`, `provider_waiting_since`, `last_provider_read_at`, `provider_missing_at`, `last_incoming_message_ref`, `last_human_reply_message_ref`, `needs_action_cleared_through_ref`, `last_message_preview`, `last_message_kind`, `last_message_direction`, `contact_name`, `contact_handle`, `contact_phone_e164`, `search_text`, `labels`, `priority`, `snoozed_until`, `customer_id`, `assignee_member_id`; messages `provider_source_ref`, `sender_kind`, `sender_member_id`, `provider_sender_ref`, `is_echo`, `client_message_id`, `content_truncated`, `provider_error_code`, `is_deleted`, `ingested_at`; attachments `copy_attempts`, `copy_next_attempt_at`, `copy_locked_until`; channels `provider_identity_ref` | Needed by the mapper, ordering, search, needs-action and erasure; §6.2 gives purposes, not columns | 11 §6.2; 14 (DTOs); 16            |
| CR-5  | Provider port (§6.12): add `deleteContact` (erasure, §7.2a) and `getConversationByRef` (missing parent, D5 step 7), unless doc 14 already has them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Erasure needs a provider call; the parent fetch needs a single-conversation read                   | 11 §6.12; 14; 15                  |
| CR-6  | Clarify `POST …/messages/:messageId/retry`: for a send not yet projected, `messageId` is the **outbox id**, carried by `pending_send` timeline items. Add `idempotency_conflict` (409) to §6.5 for a reused `client_message_id` with a different request hash                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | §6.4 is ambiguous; §4.5 relies on it; §6.5 has no idempotency code (ST-13)                         | 11 §6.4, §6.5; 14; 16             |
| CR-7  | CI PostgreSQL service for integration tests (ST-02 to ST-04, ST-13, ST-14, ST-17, ST-18); today the database package tests need no database [V `client.test.ts`]                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Composite FKs and RLS cannot be verified without a database                                        | 20; 06                            |
| CR-8  | New spike **S19**: (a) whether the Supabase `DATABASE_URL` role is the table owner or has BYPASSRLS (the §5.2 invariant; `FORCE` is never used); (b) default RLS on `realtime.messages` and `realtime.topic()` behaviour; (c) Data API exposure of `public` (`users`); (d) creating a private `inbox-attachments` bucket                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | §5 depends on these; D18(5) asks for the decision but no spike proves it                           | 10 §5 (G0 table); 19; 20          |
| CR-9  | Amend D8: unread compares **message refs** (`last_read_message_ref`) and uses the baseline `greatest(member.joined_at, channel.connected_at)`; mark-read sets `coalesce(last_incoming_message_ref, 0)` and never moves backwards                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Time comparison is skew-sensitive and floods unread after an import (DM-1, DM-2)                   | 10 (D8); 16; 18                   |
| CR-10 | Amend D9: refs replace times for ordering; a transition to `resolved` writes `needs_action_cleared_through_ref` (the last incoming ref), a state write that rebuild never recomputes; auto is true only for an incoming ref above both the last answer and that marker                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | "Cleared on resolve" must hold when the conversation is reopened without new inbound (DM-1, §3.4e) | 10 (D9); 15 (scenario matrix); 16 |
| CR-11 | Amend D5 step 4: store an **allowlisted** payload subset (§3.8) instead of a redacted full body                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Full message events embed the conversation; an allowlist is safer and much smaller [I]             | 10 (D5); 14; 20                   |
| CR-12 | Amend D11: define the `closing_soon` threshold (OQ-5); the 24-hour window stays a configured constant, not a Meta-policy claim                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | The closing state is undefined                                                                     | 10 (D11); 14                      |
| CR-13 | If OQ-2 confirms erasure: add an erasure route and error contract to doc 11 §6.4/§6.5, and name an owner                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Personal-data erasure has no route or error contract yet                                           | 11; 19                            |
| CR-14 | Retire `last_customer_message_at` (doc 02 §8.4) in favour of `last_incoming_at`; the meaning is the same because Chatwoot "incoming" is contact-originated [V doc 02 §4.5]                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | One fact, one column; the naming contract already has `last_incoming_at`                           | doc 02 (note); 11 §6.1            |

---

_Only this file was written. Other unified-inbox docs are cited, not edited._
