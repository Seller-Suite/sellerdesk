# 11 — Target Architecture and Naming Contract

> Status: PLAN. Follows `10-architecture-decisions.md` (the register wins on any conflict).
> **§6 is a binding naming contract**: docs 12–31, the Drizzle schema, Zod contracts, routes, realtime events, query keys, metrics and tasks all use these exact names. A different name in another doc is a bug in that doc.
> Names are _proposals to implement_, not claims about files that exist (AGENTS.md §1).

## Contents

1. Scope · 2. System context · 3. Component responsibilities · 4. Key flows · 5. Repository layout and dependency rules · **6. Naming contract** · 7. Cross-cutting rules · 8. Failure modes and degradation · 9. Extension points

---

## 1. Scope

The Unified Inbox for SellerDesk: Instagram and WhatsApp conversations for a workspace, four tabs (All · Unread · Needs Action · Resolved), search and secondary filters, a chat thread with composer, a customer panel, realtime updates, channel connection and health — on web, Android and iOS from the one Expo app (AGENTS.md §7).

Out of scope here: orders/invoices/payments internals (the inbox only _links_ to them), automations, AI, campaigns (doc 10 §4).

**Layering principle.** Everything above the `InboxProvider` port (projection, semantics, API, realtime, UI, commerce links) is **engine-independent SellerDesk code**. Everything below it is the **engine lane** (Chatwoot adapter today; native Meta adapter possible later — doc 12 Appendix B).

---

## 2. System context

```mermaid
flowchart LR
  subgraph Clients["Expo app (web · iOS · Android)"]
    UI["@repo/inbox UI"]
  end
  subgraph SD["SellerDesk API (Hono) — one deployable"]
    RT["HTTP routes: /workspaces/:id/inbox/*"]
    WH["Webhook receiver: /webhooks/chatwoot/:key"]
    LOOPS["In-process loops: drain · outbox sender · attachment copier · reconciler(leader)"]
    ADP["integrations/chatwoot adapter (InboxProvider impl)"]
  end
  subgraph SB["Supabase"]
    AUTH["Auth (JWT)"]
    PG[("Postgres: inbox_* · customers · workspaces")]
    ST["Storage (private bucket)"]
    RLT["Realtime (private broadcast)"]
  end
  subgraph CWX["Chatwoot CE (headless, pinned tag)"]
    CWW["Rails web + API"]
    CWK["Sidekiq worker"]
    CWD[("Postgres + Redis + blob store")]
  end
  EDGE["Edge proxy / WAF (rewrites IG landing, blocks dashboard)"]
  META["Meta: WhatsApp Cloud API · Instagram API"]

  UI -->|"HTTPS + JWT"| RT
  UI <-->|"private channel"| RLT
  UI -->|"signed URLs"| ST
  RT --> PG
  RT --> ADP
  ADP -->|"REST (service/member tokens)"| EDGE
  EDGE --> CWW
  CWW --- CWK
  CWW --- CWD
  META <-->|"signed webhooks / send"| EDGE
  CWW -->|"signed account webhook"| WH
  WH --> PG
  LOOPS --> PG
  LOOPS --> ADP
  LOOPS --> ST
  LOOPS --> RLT
  RT --> AUTH
```

**Trust boundaries.** (1) Client ⇄ API: user JWT only; the client never sees Chatwoot URLs, tokens or ids it can use. (2) API ⇄ Chatwoot: server-side tokens, allowlisted egress IP, rate budget. (3) Meta ⇄ Chatwoot: Chatwoot verifies Meta signatures; SellerDesk is not a Meta webhook target. (4) Chatwoot → API: HMAC-signed webhook, verified on raw bytes before parsing.

---

## 3. Component responsibilities

| Component                                      | Owns                                                                                                                                                                                                           | Must not                                                                                             |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **Expo app / `@repo/inbox`**                   | Screens, local drafts and UI state, optimistic send states, TanStack Query cache, realtime subscription                                                                                                        | Hold secrets; call Chatwoot/Meta; compute window/needs-action authoritatively; write commerce tables |
| **Hono inbox module**                          | Authz (JWT → membership → role), request validation (Zod), list/detail/message queries over the projection, commands (validated → provider → write-through), tab counts, signed URL issuance, realtime publish | Trust a client-supplied workspace id; return provider tokens/URLs; log message content/PII           |
| **`integrations/chatwoot` adapter**            | The only code that knows Chatwoot REST/webhook shapes: client, schemas, mappers, webhook verification+redaction, provisioning, reconciliation primitives                                                       | Be imported by routes directly (DI via the `InboxProvider` port); persist un-redacted payloads       |
| **Drain / outbox / copier / reconciler loops** | Durable, idempotent background work over Postgres rows (`SKIP LOCKED`); leader-only reconciliation (advisory lock)                                                                                             | Run unbounded; hold DB rows across network calls                                                     |
| **Postgres (Supabase)**                        | Canonical read model, SellerDesk-owned state, durable receipts/outbox, RLS                                                                                                                                     | Store provider secrets in plaintext; be written by clients                                           |
| **Supabase Auth**                              | Identity (JWT), session                                                                                                                                                                                        | Hold workspace authorisation (that is `workspace_members`)                                           |
| **Supabase Storage**                           | Private attachment bytes                                                                                                                                                                                       | Public buckets                                                                                       |
| **Supabase Realtime**                          | Workspace-authorised **hints**                                                                                                                                                                                 | Be the source of history or truth                                                                    |
| **Chatwoot CE**                                | Meta I/O, channel threads, message content/status, assignment/labels/canned responses                                                                                                                          | Be reachable by sellers; be the system of record for customers/commerce                              |
| **Edge proxy**                                 | TLS, allowlists, IG landing rewrite, blocking dashboard/super-admin/onboarding                                                                                                                                 | Rewrite API/webhook paths                                                                            |

---

## 4. Key flows

### F1 — Inbound message

```mermaid
sequenceDiagram
  participant Cu as Customer
  participant Me as Meta
  participant CW as Chatwoot
  participant API as SellerDesk API
  participant DB as Postgres
  participant RT as Realtime
  participant UI as Expo app
  Cu->>Me: sends message
  Me->>CW: webhook (Meta-signed)
  CW->>CW: contact · contact_inbox · conversation · message
  CW-->>API: POST /webhooks/chatwoot/:key (X-Chatwoot-Signature)
  API->>API: verify HMAC on raw bytes · replay window · account match
  API->>API: redact secrets · insert inbox_webhook_events
  API-->>CW: 200 (fast)
  API->>DB: drain: idempotent upsert conversation + message
  API->>DB: recompute needs_action · window · last_incoming_at
  API->>API: enqueue attachment copy (Storage)
  API->>RT: broadcast inbox.message.upserted (after commit)
  RT-->>UI: hint
  UI->>API: GET thread/list (targeted refetch)
```

### F2 — Outbound send

```mermaid
sequenceDiagram
  participant UI as Expo app
  participant API as SellerDesk API
  participant DB as Postgres
  participant CW as Chatwoot
  participant Me as Meta
  UI->>API: POST …/messages {clientMessageId, text|attachments|template}
  API->>API: authz · window check (D11) · template approved check
  API->>DB: insert inbox_outbox (unique clientMessageId) → pending
  API->>CW: POST message (member token, content_attributes.sellerdesk_client_message_id)
  CW-->>API: 200 {id}
  API->>DB: outbox → sent · upsert message (write-through)
  API-->>UI: 202/200 {messageId, status}
  CW->>Me: SendReplyJob (no retry)
  CW-->>API: webhook message_updated (status / source_id / failed)
  API->>DB: status rank upsert (failed is non-absorbing)
  Note over API,CW: Timeout/5xx → never re-create; reconcile by reading the window; explicit user retry only
```

### F3 — Open conversation and mark read

`UI → GET …/conversations/:id` (+ `GET …/messages?cursor`) → `POST …/read` → `inbox_conversation_reads.last_read_at = now()`, `forced_unread = false` → publish `inbox.conversation.read` + `inbox.counts.changed`. Chatwoot `update_last_seen` is **not** called (D8).

### F4 — Connect WhatsApp (path A; path B in doc 17)

`UI → POST …/channels/whatsapp/connect` → API returns signup config (app id, configuration id, state nonce) → UI opens the **SellerDesk-hosted Embedded Signup page** (web route; native via auth session) → Meta flow returns `code`, `waba_id`, `phone_number_id` → page `POST …/channels/whatsapp/complete` → API validates the nonce → `POST /api/v1/accounts/:id/whatsapp/authorization` → Chatwoot creates the `whatsapp_cloud` inbox and registers webhooks/templates → API inserts `inbox_channels`, **adds every member identity to the inbox (`inbox_members`)**, applies D21 settings → publishes `inbox.channel.status_changed`.

### F5 — Connect Instagram

`UI → POST …/channels/instagram/connect` → API: `POST /api/v1/accounts/:id/instagram/authorization` → returns Meta authorize URL → browser OAuth → Meta → **Chatwoot callback creates the channel + inbox** → redirect to the Chatwoot dashboard landing path → **edge rewrite 302 → SellerDesk landing** (`/integrations/chatwoot/instagram/landing`) → API lists inboxes, finds the new Instagram inbox, inserts `inbox_channels`, adds member identities, applies D21 → deep link/redirect back into the app. _(Gated by S11; fallbacks in D12.)_

### F6 — Reconciliation and outage recovery

Leader (advisory lock `inbox:reconciler:leader`) → per-workspace queue with global budget → **tail sweep** (conversations by `last_activity_at desc` to watermark − overlap → `messages?after=` for changed ones) → **status sweep** (re-read newest window for non-terminal outbound statuses, last 48 h) → **daily deep sweep** (open/recent; merges/deletes) → upsert through the _same_ idempotent mappers as webhooks → publish hints. After any receiver/deploy gap or detected event gap: widen lookback; record in `inbox_sync_state`.

### F7 — Workspace provisioning (first inbox use)

`POST …/inbox/setup` (owner/admin) → Platform API `POST /accounts` → create **service user** → `account_users` (administrator) → fetch token → `POST /webhooks` (url `…/webhooks/chatwoot/:webhookKey`, 7 subscriptions) → store `webhook secret`, tokens (encrypted) in `inbox_provider_accounts` / `inbox_agent_identities` → ensure **member identities** (user + `account_users` agent + disable email notifications) → `inbox_provider_accounts.status = 'ready'`. Idempotent and resumable (each step recorded).

---

## 5. Repository layout and dependency rules

Target layout, **mapped to the real repo** (routes live in `apps/expo/src/app/`; Unistyles; pnpm). New items are marked **+**.

```text
sellerdesk/
├── apps/
│   ├── api/src/
│   │   ├── app.ts                         # createApp(): composes modules; DI of InboxProvider
│   │   ├── env.ts                         # + CHATWOOT_*, SUPABASE_*, INBOX_* names (doc 14 §Env)
│   │   ├── middleware/                    # + requireAuth.ts, requireWorkspace.ts, rawBody.ts
│   │   ├── webhooks/                      # + chatwootWebhook.ts   (mounted outside auth)
│   │   └── modules/
│   │       ├── workspaces/                # + FND: workspaces, members, roles
│   │       ├── inbox/                     # + routes · service · repository · queries · loops
│   │       │   ├── provider/              #   inboxProvider.ts (PORT) · providerEvents.ts (normalised events)
│   │       │   ├── projection/            #   mappers.ts · needsAction.ts · window.ts · statusRank.ts
│   │       │   └── loops/                 #   webhookDrain.ts · outboxSender.ts · attachmentCopier.ts · reconciler.ts
│   │       ├── customers/                 # + minimal slice (customer summary for the panel)
│   │       └── integrations/
│   │           └── chatwoot/              # + client.ts · schemas.ts · mappers.ts · webhookVerifier.ts ·
│   │                                      #   provisioning.ts · chatwootProvider.ts · redact.ts
│   └── expo/src/app/(workspace)/inbox/    # + thin route adapters: _layout.tsx · index.tsx · [conversationId].tsx
├── packages/
│   ├── inbox/                             # + @repo/inbox  (screens · components · hooks · api · realtime)
│   ├── supabase/                          # + @repo/supabase (platform-safe client; session storage; realtime helper)
│   ├── contracts/                         #   + inbox DTOs (Zod) — single source for API and UI
│   ├── database/src/schema/               #   + inbox*.ts · workspaces.ts · customers.ts
│   ├── api-client/                        #   auth header · workspace-scoped keys · error mapping
│   ├── ui/ · theme/                       #   + inbox primitives · lavender tokens
│   └── utils/
└── docs/unified-inbox/
```

**Dependency rules (enforced by lint/CI — doc 20):**

- `@repo/inbox` may import `@repo/ui`, `@repo/theme`, `@repo/contracts`, `@repo/api-client`, `@repo/supabase`, `@repo/utils`. It must **not** import `@repo/orders`, `@repo/customers`, or any server package. Create-Order and customer-profile navigation are **callbacks/slots supplied by the route layer**.
- `apps/api/src/modules/inbox/**` depends on the **port** (`provider/inboxProvider.ts`), never on `integrations/chatwoot/**`. `app.ts` wires the implementation.
- `integrations/chatwoot/**` depends on `@repo/contracts` (normalised event types) and `@repo/database` only through the inbox repository interfaces handed to it.
- `@repo/contracts` has no runtime dependency on server or React code (type-only Hono contract imports on the client — AGENTS.md §3).
- Deep imports across packages are already blocked by ESLint; keep it that way.
- Source files and folders in `src/` and `__tests__/` are camelCase; tests mirror `src/` under the package root `__tests__/` (AGENTS.md §3; the package generator output must be corrected first — doc 06).

---

## 6. NAMING CONTRACT (binding)

### 6.1 Conventions

- **DB:** snake_case, plural table names, `uuid` primary keys (`gen_random_uuid()`), `timestamptz` everywhere (UTC), every tenant row has `workspace_id uuid not null`, optimistic `version int not null default 1` on projection rows (incremented on every write; used as the realtime/cache version).
- **Provider references** (engine ids) use the suffix `_ref` and a `provider text not null default 'chatwoot'` column: `provider_account_ref`, `provider_inbox_ref`, `provider_conversation_ref` (**Chatwoot `display_id`**, never the global `conversations.id`), `provider_message_ref` (global message id, stored `bigint`), `provider_contact_ref`, `provider_contact_inbox_ref` (key for channel identity, never `source_id`), `provider_source_ref` (`source_id`; not unique).
- **JSON/TS:** camelCase. IDs are strings (uuid). Timestamps are ISO-8601 UTC strings. Money is not used by the inbox (orders use integer minor units).
- **Files:** camelCase (`inboxService.ts`, `useConversations.ts`, `conversationRow.tsx`); required-by-tool names unchanged (`index.ts`, `_layout.tsx`, `[conversationId].tsx`).

### 6.2 Database tables (details and DDL intent in doc 13)

| Table                                                                                 | Purpose                                                                                                                                 | Owner module                                                                        |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `workspaces`, `workspace_members`                                                     | tenancy and roles (`owner`/`admin`/`agent`), `joined_at`                                                                                | workspaces (FND)                                                                    |
| `inbox_provider_accounts`                                                             | per-workspace engine account: `provider_account_ref`, `webhook_key`, `webhook_id`, `webhook_secret_enc`, `status`, `provisioned_at`     | inbox                                                                               |
| `inbox_agent_identities`                                                              | (workspace, member                                                                                                                      | service) → `provider_user_ref`, `token_enc`, `kind` (`service`\|`member`), `key_id` | inbox |
| `inbox_channels`                                                                      | connected channels: `type`, `provider_inbox_ref`, `display_name`, `handle`, `status`, `status_reason`, `last_health_at`, `connected_at` | inbox                                                                               |
| `inbox_conversations`                                                                 | **canonical projection** of conversations (+ `needs_action*`, `last_*_at`, `window` inputs, `version`)                                  | inbox                                                                               |
| `inbox_messages`                                                                      | **canonical projection** of messages (public, private notes, system); `delivery_status`, `kind`, `is_private`, `direction`              | inbox                                                                               |
| `inbox_message_attachments`                                                           | metadata + `storage_path`, `copy_status`                                                                                                | inbox                                                                               |
| `inbox_conversation_reads`                                                            | per-member `last_read_at`, `forced_unread`                                                                                              | inbox                                                                               |
| `inbox_webhook_events`                                                                | redacted durable receipts: `idempotency_key`, `status`, `attempts`, `locked_until`, `next_attempt_at`                                   | inbox                                                                               |
| `inbox_outbox`                                                                        | outbound command ledger: `client_message_id`, `status`, `attempts`, `provider_message_ref`, `last_error_code`                           | inbox                                                                               |
| `inbox_sync_state`                                                                    | reconciliation watermarks, leases, last full sweep, gaps                                                                                | inbox                                                                               |
| `customers`, `customer_channel_identities`, `tags`, `customer_tags`, `customer_notes` | SellerDesk-native customer slice used by the panel                                                                                      | customers                                                                           |
| `conversation_timeline_events`                                                        | SellerDesk-owned timeline items (order draft created, invoice shared, payment recorded…)                                                | inbox (written by commerce modules through a service)                               |

Canonical unique keys: `inbox_conversations (workspace_id, provider, provider_conversation_ref)`; `inbox_messages (workspace_id, provider, provider_message_ref)`; `inbox_outbox (workspace_id, client_message_id)`; `inbox_webhook_events (workspace_id, idempotency_key)`; `inbox_conversation_reads (workspace_id, member_id, conversation_id)`.

### 6.3 Enumerations (exact string values)

| Name                             | Values                                                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `ConversationStatus`             | `open` · `pending` · `snoozed` · `resolved`                                                                                                 |
| `InboxTab`                       | `all` · `unread` · `needs_action` · `resolved`                                                                                              |
| `ChannelType`                    | `whatsapp` · `instagram`                                                                                                                    |
| `ChannelStatus`                  | `connecting` · `connected` · `reauthorization_required` · `disconnected` · `error`                                                          |
| `MessageDirection`               | `incoming` · `outgoing` · `system`                                                                                                          |
| `MessageKind`                    | `text` · `media` · `template` · `location` · `contact_card` · `unsupported` · `activity`                                                    |
| `DeliveryStatus`                 | `sent` · `delivered` · `read` · `failed` (rank 0 < 1 < 2; `failed` is non-absorbing)                                                        |
| `AttachmentKind`                 | `image` · `video` · `audio` · `file` · `location` · `contact` · `sticker` · `story` · `share` · `unsupported`                               |
| `CopyStatus`                     | `pending` · `copied` · `failed` · `expired`                                                                                                 |
| `OutboxStatus`                   | `pending` · `sending` · `sent` · `failed` · `abandoned`                                                                                     |
| `WindowState`                    | `open` · `closing_soon` · `expired` · `not_applicable`                                                                                      |
| `NeedsActionReason`              | `customer_waiting` · `manual`                                                                                                               |
| `WebhookEventStatus`             | `pending` · `processing` · `done` · `failed` · `dead`                                                                                       |
| `MemberRole`                     | `owner` · `admin` · `agent`                                                                                                                 |
| `ProviderEventType` (normalised) | `conversation.created` · `conversation.updated` · `conversation.status_changed` · `message.created` · `message.updated` · `contact.updated` |
| `Priority`                       | `low` · `medium` · `high` · `urgent`                                                                                                        |

### 6.4 HTTP routes (Hono; all under an authenticated workspace scope unless noted)

Workspace is a **path** parameter that is _verified against membership server-side_ (never trusted).

| Method & path                                                                                                       | Purpose                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `GET /workspaces/:workspaceId/inbox/conversations`                                                                  | List. Query: `tab`, `q`, `channelId`, `assigneeId`, `label`, `priority`, `from`, `to`, `cursor`, `limit` (default 30, max 100) |
| `GET /workspaces/:workspaceId/inbox/counts`                                                                         | `{ all, unread, needsAction, resolved }` for the current member                                                                |
| `GET /workspaces/:workspaceId/inbox/conversations/:conversationId`                                                  | Detail (`InboxConversationDetail`)                                                                                             |
| `GET /workspaces/:workspaceId/inbox/conversations/:conversationId/timeline`                                         | Messages + timeline events, keyset cursor, newest first                                                                        |
| `POST …/conversations/:conversationId/messages`                                                                     | Send (`SendMessageInput`)                                                                                                      |
| `POST …/conversations/:conversationId/messages/:messageId/retry`                                                    | Explicit retry of a failed send                                                                                                |
| `POST …/conversations/:conversationId/read` · `POST …/unread`                                                       | Read cursor                                                                                                                    |
| `POST …/conversations/:conversationId/status`                                                                       | `{ status }` (resolve/reopen; snooze P1)                                                                                       |
| `PUT …/conversations/:conversationId/needs-action`                                                                  | `{ value: boolean }` (manual flag)                                                                                             |
| `PUT …/conversations/:conversationId/assignee` · `…/priority` · `…/labels`                                          | P1                                                                                                                             |
| `GET …/conversations/:conversationId/customer`                                                                      | Customer panel payload (`CustomerSummary`)                                                                                     |
| `GET /workspaces/:workspaceId/inbox/channels` · `DELETE …/channels/:channelId` · `GET …/channels/:channelId/health` | Channel list/disconnect/health                                                                                                 |
| `POST …/channels/whatsapp/connect` · `POST …/channels/whatsapp/complete`                                            | Embedded signup (F4)                                                                                                           |
| `POST …/channels/instagram/connect`                                                                                 | Returns authorize URL (F5)                                                                                                     |
| `GET …/channels/:channelId/templates`                                                                               | Approved WhatsApp templates (language-filtered)                                                                                |
| `GET …/quick-replies` · `POST/PATCH/DELETE …/quick-replies[/:id]`                                                   | Canned responses pass-through (admin-gated writes)                                                                             |
| `POST …/attachments/uploads`                                                                                        | Signed upload URL (size/type validated)                                                                                        |
| `GET …/attachments/:attachmentId/url`                                                                               | Short-lived signed download URL                                                                                                |
| `POST /workspaces/:workspaceId/inbox/setup`                                                                         | Provision engine account (owner/admin; idempotent)                                                                             |
| **Unscoped:** `POST /webhooks/chatwoot/:webhookKey`                                                                 | HMAC-verified receiver                                                                                                         |
| **Unscoped:** `GET /integrations/chatwoot/instagram/landing`                                                        | Post-OAuth landing (from the edge rewrite)                                                                                     |

### 6.5 Typed error codes (envelope stays `{ error: { code, message, fields? } }`)

| `code`                                                                                          | HTTP          | Meaning                                                                     |
| ----------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------- |
| `unauthorized` · `forbidden`                                                                    | 401 · 403     | No/invalid JWT · not a member / role too low                                |
| `workspace_not_found` · `conversation_not_found` · `channel_not_found` · `attachment_not_found` | 404           | Cross-workspace access returns 404, not 403                                 |
| `validation_failed`                                                                             | 422           | Zod failure with `fields`                                                   |
| `window_expired`                                                                                | 409           | Free-form send blocked (WhatsApp may offer templates)                       |
| `template_not_approved` · `template_params_invalid`                                             | 422           |                                                                             |
| `channel_disconnected`                                                                          | 409           | Reconnect required                                                          |
| `duplicate_client_message`                                                                      | 200/409       | Idempotent replay of the same `clientMessageId` returns the original result |
| `attachment_too_large` · `attachment_type_unsupported`                                          | 413 · 415     | Per-channel limits                                                          |
| `rate_limited`                                                                                  | 429           | SellerDesk or provider limit (incl. Chatwoot flood guard)                   |
| `provider_unavailable` · `provider_rejected`                                                    | 502/503 · 422 | Engine down/timeout · engine refused (message carries a safe reason)        |
| `internal_error`                                                                                | 500           | No internals exposed                                                        |

### 6.6 Core DTO names (Zod in `@repo/contracts`; field-level detail in doc 14)

`InboxConversationListItem` · `InboxConversationDetail` · `InboxMessage` · `InboxMessageAttachment` · `TimelineItem` (`{ kind:'message'|'event', … }`) · `InboxCounts` · `InboxChannel` · `WindowInfo` (`{ state, expiresAt }`) · `SendMessageInput` · `SendMessageResult` · `ChannelConnectStart` · `CustomerSummary` · `QuickReply` · `WhatsAppTemplate` · `InboxRealtimeEvent` · `Cursor` (opaque base64url).

```ts
// Shape sketch only (final in @repo/contracts)
type InboxConversationListItem = {
  id: string;
  channel: {
    id: string;
    type: 'whatsapp' | 'instagram';
    handle: string | null;
    displayName: string;
  };
  customer: {
    id: string | null;
    displayName: string;
    avatarUrl: string | null;
    handle: string | null;
  };
  status: ConversationStatus;
  lastMessage: {
    id: string;
    preview: string;
    direction: MessageDirection;
    kind: MessageKind;
    at: string;
  } | null;
  unreadCount: number; // per current member, capped 99
  hasUnread: boolean;
  needsAction: boolean;
  priority: Priority | null;
  assignee: { memberId: string; displayName: string } | null;
  labels: string[];
  window: { state: WindowState; expiresAt: string | null };
  version: number;
};
```

### 6.7 Realtime

- **Topic:** `workspace:{workspaceId}:inbox` (private; RLS on `realtime.messages` checks `workspace_members`).
- **Events (hints, never history):** `inbox.message.upserted {conversationId, messageId, version}` · `inbox.conversation.upserted {conversationId, version}` · `inbox.conversation.read {conversationId, memberId}` · `inbox.counts.changed {}` · `inbox.channel.status_changed {channelId, status}`.
- Clients ignore any event whose `version` ≤ the cached row's version; on reconnect/focus/online they refetch (doc 16).

### 6.8 Client query keys (workspace first — AGENTS.md §5)

```
['inbox','conversations', workspaceId, { tab, q, filters }]     // infinite
['inbox','counts', workspaceId]
['inbox','conversation', workspaceId, conversationId]
['inbox','timeline', workspaceId, conversationId]                // infinite
['inbox','channels', workspaceId]
['inbox','templates', workspaceId, channelId]
['inbox','quickReplies', workspaceId]
['customers','summary', workspaceId, customerId]
```

Cleared on logout and on workspace switch (single QueryClient per session).

### 6.9 Idempotency, locks, jobs

- Webhook `idempotency_key`: `conv:{provider_conversation_ref}:{updatedAt}` · `msg:{provider_message_ref}:{event}:{payloadHash}` · `contact:{provider_contact_ref}:{payloadHash}`. Duplicate suppression is an optimisation; handlers are idempotent regardless.
- Outbox: `(workspace_id, client_message_id)` unique; `content_attributes.sellerdesk_client_message_id` = same value.
- Advisory locks: `inbox:reconciler:leader` (global) · `inbox:conv:{workspaceId}:{provider_conversation_ref}` (per-conversation parent fetch/merge).
- Loop names (metrics/log `loop` field): `webhookDrain` · `outboxSender` · `attachmentCopier` · `reconciler` · `channelHealth`.

### 6.10 Environment variables (SellerDesk side; Chatwoot-side names in doc 21)

`CHATWOOT_BASE_URL` · `CHATWOOT_PLATFORM_APP_TOKEN` · `PUBLIC_API_URL` · `INBOX_SECRETS_ENCRYPTION_KEY` · `INBOX_SECRETS_KEY_ID` · `INBOX_ATTACHMENTS_BUCKET` (default `inbox-attachments`) · `INBOX_ENABLED_WORKSPACES` (`*` or ids; pilot gate) · `INBOX_RECONCILE_BUDGET_PER_MIN` · `INBOX_WEBHOOK_REPLAY_WINDOW_SECONDS` (default 300) · `INBOX_WINDOW_SAFETY_MARGIN_SECONDS` (default 300) · `SUPABASE_URL` · `SUPABASE_SERVICE_ROLE_KEY` (server only) · `SUPABASE_JWKS_URL` (or derived from `SUPABASE_URL`) · client-safe: `EXPO_PUBLIC_API_URL` · `EXPO_PUBLIC_SUPABASE_URL` · `EXPO_PUBLIC_SUPABASE_ANON_KEY` · `EXPO_PUBLIC_META_APP_ID` · `EXPO_PUBLIC_WHATSAPP_CONFIG_ID`. Names go into `.env.example` and `turbo.json` `globalEnv`; **values never** in docs or commits.

### 6.11 Metrics and log fields (no PII, no message content)

Counters/gauges: `inbox.webhook.received` · `inbox.webhook.rejected{reason}` · `inbox.webhook.lag_ms` · `inbox.webhook.dead` · `inbox.drain.processed` · `inbox.reconcile.runs{mode}` · `inbox.reconcile.drift_found{kind}` · `inbox.send.attempted` · `inbox.send.failed{code}` · `inbox.outbox.pending_age_s` · `inbox.provider.calls{endpoint,status}` · `inbox.provider.budget_used` · `inbox.channel.status{type,status}` · `inbox.realtime.published`. Log fields: `workspaceId`, `conversationId`, `eventType`, `loop`, `requestId`, `durationMs`, `errorCode` — **never** message text, phone, email, handle, token, signature or raw payload.

### 6.12 Provider port — method names (signatures in doc 14)

`provisionWorkspace` · `ensureMemberIdentity` · `revokeMemberIdentity` · `startChannelConnect` · `completeWhatsAppConnect` · `listChannels` · `getChannelHealth` · `disconnectChannel` · `listConversations` · `getConversation` · `listMessages` · `sendMessage` · `retryMessage` · `setConversationStatus` · `assignConversation` · `setPriority` · `setLabels` · `listTemplates` · `listCannedResponses` · `upsertCannedResponse` · `deleteCannedResponse` · `verifyAndParseWebhook` · `registerWebhook`.

---

## 7. Cross-cutting rules

1. **Tenancy.** Every repository function takes `workspaceId` and every SQL predicate includes it; there is no "get by id" without it. Cross-workspace access returns `*_not_found`. Cross-tenant tests are release-blocking. If `DATABASE_URL` uses a role that bypasses RLS, authorisation is enforced in code regardless (AGENTS.md §4).
2. **Authn/authz.** `requireAuth` validates the Supabase JWT; `requireWorkspace` loads membership + role from `workspace_members`. Role matrix in doc 19 (writes to quick replies, channel connect/disconnect and provisioning require `owner`/`admin`).
3. **Pagination.** Keyset only. Cursor = opaque base64url of `{ t: lastMessageAt, id }` (timeline: `{ t: occurredAt, id }`). Stable under inserts. No offset paging in our API even though Chatwoot's conversations API is offset-based.
4. **Time.** Server clocks are authoritative for windows (`last_incoming_at` from the provider message time when available, else ingestion time, with the safety margin); never compute authoritative windows on the client.
5. **Idempotency.** Every command is idempotent by `clientMessageId` or natural key; every projection write is a monotonic upsert.
6. **Errors.** Typed codes (§6.5); never leak provider bodies, tokens or stack traces.
7. **Privacy.** No message content, phone numbers, emails, handles, tokens or raw webhook payloads in logs, metrics or error reports. Private notes never leave the staff surface (never mapped to a customer-visible channel path).
8. **Secrets.** Provider tokens and webhook secrets are AES-GCM encrypted at rest with a `key_id`; decrypted only inside the adapter; never in responses.
9. **Backpressure.** All loops are bounded (batch size, time slice, per-workspace and global call budgets). No unbounded scans; every reconcile query has a limit and a watermark.
10. **Naming.** Anything not named here is named in the owning doc and then added here by PR.

---

## 8. Failure modes and degradation

| Failure                           | Detection                                                     | User-visible behaviour                                                                                                                                              | Recovery                                                                          |
| --------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Chatwoot down/slow                | provider call errors/timeouts; `inbox.provider.calls`         | Inbox **reads still work** (projection). Sends fail fast with `provider_unavailable` and the draft is preserved; channel banner "Messaging temporarily unavailable" | Auto-recover; reconciler catches up; outbox rows stay `failed` until user retries |
| SellerDesk API/receiver down      | Chatwoot logs show non-2xx; event gap; `inbox.webhook.lag_ms` | None while down; after recovery list/thread are stale until sweep                                                                                                   | **Post-outage recovery** sweep (F6) with widened lookback                         |
| Webhook storm / slow drain        | `inbox.webhook.lag_ms`, pending count                         | Slight delay in updates                                                                                                                                             | `SKIP LOCKED` multi-replica drain; coalesce `contact_updated`                     |
| Realtime down                     | client channel state                                          | Banner-free fallback: polling every 15–30 s while visible; refetch on focus                                                                                         | Auto-reconnect; refetch                                                           |
| Meta/channel outage               | outbound `failed` with provider error                         | Failed bubble + retry action; no fake ticks                                                                                                                         | Explicit retry                                                                    |
| WhatsApp/IG token invalid         | `reauthorization_required` poll; send errors                  | Channel "Reconnect" state; sends blocked with `channel_disconnected`                                                                                                | Reconnect flow (F4/F5)                                                            |
| Window expired                    | server `WindowInfo`                                           | Composer swaps to template picker (WhatsApp) or explanation (Instagram)                                                                                             | Customer messages again                                                           |
| Stuck outbox (`sending` too long) | `inbox.outbox.pending_age_s`                                  | Message shows pending → failed after timeout                                                                                                                        | Reconcile by reading window; user retry                                           |
| Projection drift                  | `inbox.reconcile.drift_found`                                 | Self-heals after sweep                                                                                                                                              | Deep sweep; manual `resync conversation` admin action                             |
| Chatwoot upgrade breaks contract  | contract tests in CI/staging                                  | None (blocked pre-prod)                                                                                                                                             | Pin tag; fix adapter; roll back image                                             |
| Attachment copy fails/expires     | `copy_status`                                                 | Placeholder "Media unavailable" with retry                                                                                                                          | Retry from Chatwoot blob; Instagram CDN may have expired → `expired`              |

---

## 9. Extension points

- **Engine swap per channel:** `inbox_channels.provider` (default `chatwoot`) selects the adapter; a native Meta adapter implements the same port (doc 12 Appendix B).
- **Assignment/teams, snooze, priority, labels, push, business hours, voice notes, reply-to** attach to existing columns/endpoints marked P1 in §6.4.
- **Commerce events** enter the thread through `conversation_timeline_events` written by the orders/billing modules via the inbox service (no inbox → orders import).
- **Search** upgrades from name/handle/preview (P0) to message-content search by adding a trigram/FTS index on `inbox_messages` (P1) without API changes.
