# 01 — Architecture, flows and API contract

> Status: PLAN. Nothing implemented or run. This is the entry document; the rest of the set is `02` (database and semantics), `03` (Meta integration), `04` (frontend), `05` (implementation tasks), `06` (open questions).
> Names in this file are the binding contract for routes, enums, error codes, env names, events and metrics. A different name in another file is a bug in that file.

---

## 1. Decisions

| ID     | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Why                                                                                                   |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| DEC-1  | **Build the inbox natively** in SellerDesk (Expo + Hono/TypeScript + Postgres/Drizzle), talking **directly to Meta** (WhatsApp Cloud API, Instagram messaging). Chatwoot is **not deployed**. Its Rails/Vue code is a _reference for logic only_ (identity handling, 24h window, status ordering, media/template/token behaviour).                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | User decision. Removes a second system to host, upgrade and patch, and the Chatwoot licence question. |
| DEC-2  | **Postgres is the system of record** for conversations, messages, read state, channels.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | No upstream to mirror.                                                                                |
| DEC-3  | **Identity is Better Auth** (cookie sessions, `users` table). Workspaces and membership are new SellerDesk tables; `workspace_members.user_id` references `users.id`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | The repo already uses Better Auth.                                                                    |
| DEC-4  | **One conversation per `(workspace, channel, contact)`.** A new customer message **reopens** a resolved or snoozed conversation. A seller reply on a resolved thread also reopens it (default; Q-1).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | User decision: no new chat after resolve.                                                             |
| DEC-5  | Message ordering and cursors use a **local monotonic `seq`**, never Meta ids (Meta ids are text). Every writer takes the per-conversation row lock **before** `nextval`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Makes `seq` a safe cursor within one conversation.                                                    |
| DEC-6  | **Unread is per member**; **Needs Action** is derived ("customer spoke last") plus a manual flag; the **24h window is enforced on the server** for both channels.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Product semantics from AGENTS.md; Chatwoot's versions are shared per account and don't fit.           |
| DEC-7  | **Customers, tags and notes are SellerDesk-native.** A customer is never auto-created or auto-linked from a provider name.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | AGENTS.md: never merge by display name.                                                               |
| DEC-8  | **Realtime is a later enhancement.** P0 uses refetch-on-focus plus polling; the design is hints-only so push can be added without touching screens. Transport is an API-hosted SSE stream fed by Redis pub/sub; SP-07 confirms the native client can carry the session.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Supabase is not used (Q-3); auth is cookie-based.                                                     |
| DEC-9  | Attachments are copied into **private storage** behind an `AttachmentStorage` interface; no provider media URLs are stored. The default adapter is **S3-compatible** (Cloudflare R2 today; any S3 bucket by environment variables), using presigned PUT and GET URLs. The database stores object keys, never URLs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Q-3 answer; AGENTS.md: private storage with signed URLs; pattern from the Ebat repo.                  |
| DEC-10 | **Reliability by design, not by upstream**: signed webhooks verified on raw bytes (fail-closed) → redacted durable receipt → fast ack → drain with `SKIP LOCKED`; outbound through an outbox; no automatic re-send after an ambiguous outcome.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Meta gives no reconciliation read for live traffic.                                                   |
| DEC-11 | Graph-call budgets **fail closed**. The existing auth rate limiter fails open on Redis errors; that behaviour must not be reused for provider budgets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Prevents runaway sends during an outage.                                                              |
| DEC-12 | **Plans and entitlements** (Basic, Growth, Pro) are a first-class mechanism: a billing account holds a plan; limits (workspaces, members, products, orders) are enforced on the server at creation time, inside the creating transaction. Existing data is never removed on downgrade. **Superseded in part by D-64 (2026-12-07):** every user gets a Basic billing account and subscription when they create their first workspace (there is no sign-up hook), in the billing currency of the first workspace (INR or USD; `07` A25); users cannot choose or change plans in the app; only `workspaces.max` is enforced in P0; a purchase is gateway-only, for owners and admins (DEFERRED); platform admins keep manual assignment and suspension (DEFERRED). Razorpay comes later. Full design in `07`. | User answer to Q-34.                                                                                  |
| DEC-13 | **Roles are GitHub-style** (`owner`, `admin`, `moderator`, `agent`) and routes check **permissions**, not role names. Defaults and the assignment rules are in `08` §1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | User answer to Q-39.                                                                                  |

**Update AGENTS.md** (it still names Chatwoot as the inbox engine, §2 and §7): task `T-001`.

**Terms.** Seller-facing copy says **Business** for the tenant these docs call a _workspace_. Identifiers do not change: `workspace_id`, `workspaces`, `workspace_members`, `/api/workspaces`, the `(workspace)` route group, `workspaceId` and the `inboxKeys` names. Copy only; no table, route or code rename.

---

## 2. Scope

**P0 (the mockup):** Instagram and WhatsApp conversations for a workspace; four tabs (All · Unread · Needs Action · Resolved) with server counts; search and channel/date filters; thread with text/media/template messages; composer with quick replies, attachments, approved-template picker when the WhatsApp window is closed, private notes; per-member unread; resolve/reopen; mark unread; Needs Action flag; customer panel (contact, stats, tags, recent order, notes) with the divider-handle behaviour; channel connect (WhatsApp Embedded Signup, Instagram login), health and reconnect; web, iOS and Android from the one Expo app.

**Not now (P1):** assignment, priority, snooze, labels, push notifications, voice notes, reply-to, message-content search, automations, reports, campaigns, SMS/email, bots, typing indicators, presence. **Messenger/Facebook** is planned after Instagram and WhatsApp (post-launch; not part of M0–M6): Facebook Login for Business, a Page access token and a Page webhook subscription, direct to Meta (no Chatwoot). History import is post-launch too (§4, F7).

**Never:** a Chatwoot dashboard, enterprise code, fake presence/read receipts/data, customer outstanding balance, auto-sent order confirmations.

---

## 3. Architecture

```mermaid
flowchart LR
  subgraph App["Expo app (web · iOS · Android)"]
    UI["@repo/inbox screens"]
  end
  subgraph API["SellerDesk API (Hono on Bun)"]
    R["Routes /api/workspaces/:id/inbox/*"]
    W["Webhooks /webhooks/meta/whatsapp · /instagram"]
    CB["Callbacks /integrations/meta/instagram/callback"]
    L["Loops: webhookDrain · outboxSender · attachmentCopier · profileFetch · templateSync · channelHealth · instagramTokenRefresh"]
    M["integrations/metaNative (Graph client · parsers · mappers)"]
  end
  subgraph Data["Data"]
    PG[("Postgres: workspaces · inbox_* · customers")]
    ST["Private object storage (AttachmentStorage)"]
    RD[("Redis: rate limits, Graph budgets")]
  end
  META["Meta: WhatsApp Cloud API · Instagram"]
  UI -->|cookie session| R
  UI -->|signed URLs| ST
  R --> PG
  META -->|signed webhook| W --> PG
  CB --> PG
  L --> PG
  L --> M -->|Graph API| META
  L --> ST
  L --> RD
```

**Trust boundaries.** (1) Client → API: session cookie only; the client never sees Meta tokens, provider ids it can act on, or secrets. (2) Meta → API: HMAC-signed webhooks, verified on raw bytes before parsing. (3) API → Meta: server-side tokens, one pinned Graph version, per-channel budgets. (4) API → storage: server keys; clients get short-lived signed URLs only after a membership check.

**Layering rule.** Everything above the `InboxProvider` port (projection rules, unread/needs-action, API, UI, commerce links) is engine-independent. `integrations/metaNative` is the only code that knows Meta's payloads. That keeps Meta specifics isolated, testable with fixtures, and replaceable.

### 3.1 Component responsibilities

| Component                 | Owns                                                                                                    | Must not                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Expo app / `@repo/inbox`  | Screens, drafts, optimistic send states, TanStack Query cache                                           | Hold secrets; call Meta; compute the window or Needs Action authoritatively  |
| Hono inbox module         | Authz (session → membership → role), Zod validation, queries over the DB, commands, signed URL issuance | Trust a client workspace id; return tokens/provider URLs; log content or PII |
| `integrations/metaNative` | Graph client, payload parsing/mapping, identity rules, send payloads, connect flows                     | Be imported by routes (DI via the port); persist un-redacted payloads        |
| Loops                     | Durable, idempotent, bounded work over Postgres rows                                                    | Run unbounded; hold row locks across network calls                           |
| Postgres                  | System of record, uniqueness, receipts, outbox                                                          | Store secrets unencrypted                                                    |
| Object storage            | Private attachment bytes                                                                                | Public buckets                                                               |

### 3.2 Repository layout (additions marked +)

```text
apps/api/src/
  app.ts                          # composes modules; DI of InboxProvider
  env/                            # + META_*, INBOX_* names (also add to turbo.json globalEnv)
  middleware/                     # + requireAuth.ts, requireWorkspace.ts, rawBody.ts
  webhooks/                       # + metaWebhook.ts (mounted outside auth)
  modules/
    workspaces/                   # + workspaces, members, roles
    inbox/                        # + routes · service · repository · queries
      provider/                   #   inboxProvider.ts (PORT) · providerEvents.ts (normalised events)
      projection/                 #   statusRank.ts · window.ts · needsAction.ts · unread.ts · preview.ts · searchText.ts
      loops/                      #   webhookDrain · outboxSender · attachmentCopier · profileFetch · templateSync · channelHealth · instagramTokenRefresh
      observability/              #   logAllowlist.ts
    customers/                    # + minimal slice: customers · tags · notes · summary
    integrations/metaNative/      # + metaGraphClient · metaWebhookVerifier · constants · types · whatsapp/* · instagram/*
packages/
  database/src/schema/            # + workspaces.ts · inbox*.ts · customers.ts
  contracts/src/                  # + inbox DTOs, enums, error codes (Zod)
  inbox/                          # + @repo/inbox (screens · components · hooks · api · send · drafts · realtime)
  ui/ · theme/                    #   + primitives and tokens (see 04)
apps/expo/src/app/
  (workspace)/_layout.tsx         # + workspace context and shell
  (workspace)/inbox/              # + _layout · index · [conversationId]   (thin route adapters)
  connect/whatsapp.tsx            # + Embedded Signup setup page (web route; native opens it in the system browser and returns with an opaque attempt reference; no auth session, 04 §5.9)
```

**Dependency rules (enforce with lint):** `@repo/inbox` may import `@repo/ui`, `@repo/theme`, `@repo/contracts`, `@repo/api-client`, `@repo/utils` only; never `@repo/database`, `@repo/api`, orders/customers packages (Create Order and profile navigation are callbacks from the route layer). `modules/inbox/**` depends on the port, never on `integrations/metaNative/**`. `@repo/contracts` has no server or React dependency. Tests live in `__tests__/` mirroring `src/`. Source files are camelCase.

---

## 4. Flows

### F1 — Inbound message

```mermaid
sequenceDiagram
  participant Cu as Customer
  participant Me as Meta
  participant API as SellerDesk API
  participant DB as Postgres
  participant ST as Storage
  participant UI as Expo app
  Cu->>Me: message
  Me->>API: POST /webhooks/meta/whatsapp|instagram (signed)
  API->>API: raw body ≤ cap · verify HMAC (fail-closed) · parse · route by phone_number_id / IG account id
  API->>DB: insert one redacted receipt per change (idempotency key)
  API-->>Me: 200 (fast)
  Note over API,DB: webhookDrain (SKIP LOCKED)
  API->>DB: ONE tx: contact(+aliases) · conversation · lock · seq · message · recompute last_incoming / needs_action / reopen
  API->>ST: enqueue media copy (bearer download, size/type checks)
  UI->>API: refetch on focus / poll (push later)
```

Instagram only: the sender profile (name/avatar) is fetched asynchronously by `profileFetch`; the message is stored immediately with a placeholder name.

### F2 — Outbound send

1. UI posts `…/messages { clientMessageId, text | attachments | template, isPrivate? }`.
2. API: authorize and validate the request. In the write transaction, check the existing `clientMessageId` against the stored message request hash (see `02` §2.1). A match replays the result without sending; a mismatch returns 409 `idempotency_conflict`. Apply route rate limits before writing a new message. Only a new provider send checks channel connection, the reply window and approved templates (WhatsApp).
3. Insert `inbox_messages` with its `seq` and request hash. A private note is stored locally with no delivery status, outbox row or provider call, even if the channel is disconnected or the window expired. For a provider send, set `delivery_status = pending` and insert `inbox_outbox` in the same transaction.
4. `outboxSender` calls Graph (text/template, or upload media then send by media id; **upload failure fails the send**). Never auto-retried.
5. Success → store the provider message id, outbox `sent`, message `sent`, `last_human_reply_seq` updated, reopen if resolved.
6. Meta status webhooks advance `delivered/read/failed` by rank (see `02`).
7. **Timeout/5xx after the request left → `unknown_outcome`:** outbox stays `sending` until its lease expires, then `abandoned`; the UI shows "Delivery unconfirmed" with a note that the first attempt may have gone through. A later status or echo can resolve the abandoned send only if Meta confirms a correlation key (`03` G15) and the webhook or echo matches it reliably. Otherwise the label stays. Only an eligible explicit user retry re-sends (see `02` §2.7 for Instagram).

### F3 — Open conversation and mark read

`GET conversation` + `GET timeline` → `POST read { throughMessageId?, source: 'open'|'arrival' }` → `last_read_seq = greatest(current, target)`; `forced_unread` cleared unless `source = 'arrival'`. Per member only.

### F4 — Connect WhatsApp (Embedded Signup)

`POST …/channels/whatsapp/connect` → signup config + single-use ticket → SellerDesk-hosted signup page (`connect/whatsapp`) → Meta returns `code`, `waba_id`, `phone_number_id` → `POST …/channels/whatsapp/complete` (ticket-authenticated) → server exchanges the code (never retried), discovers the number, subscribes the app to WABA webhooks and reads the subscription back, encrypts and stores the token, health-checks, creates `inbox_channels` as `connected`, starts a template sync.

### F5 — Connect Instagram (own OAuth)

`POST …/channels/instagram/connect` → authorize URL with a server-stored single-use `state` → Instagram login → `GET /integrations/meta/instagram/callback` validates `state`, exchanges code → long-lived token, reads account id/handle, encrypts and stores token + expiry, creates the channel, subscribes webhook fields → redirects to the app (deep link / web URL). No code or token ever appears in a persistent URL or log.

### F6 — Background loops

All loops are bounded, idempotent and Postgres-driven: `webhookDrain` (receipts, bounded retries → `dead` + metric), `outboxSender` (stale `sending` → `abandoned`, never re-created), `attachmentCopier`, `profileFetch` (Instagram, fail-soft), `templateSync` (complete-or-fail), `channelHealth` (quality/status; Meta auth errors → `reauthorization_required`), `instagramTokenRefresh` (scheduled, before expiry). Loops run in the API process behind `INBOX_LOOPS_ENABLED` and can move to an `apps/worker` later without code changes (Q-4).

**No upstream reconciliation for live traffic.** Meta gives no reconciliation read for sends or statuses, so correctness relies on durable receipts, bounded retries, hold-and-replay for out-of-order statuses, the outbox, and alerting on webhook lag/gaps. Webhook downtime is the main residual risk (see `03`).

### F7 — History import (post-launch; not part of M0–M6)

Live echoes and historical import are separate capabilities. Nothing here is built. The numbers below are tracked as Q-46 (`03` G32).

- **Instagram (Instagram Login).** Existing DM conversations, with details for the 20 most recent messages per conversation. Requests-folder threads inactive for 30 days are excluded. Runs as a background job after connect. UNVERIFIED — confirm against Meta docs before relying on the number.
- **Facebook Messenger (Page connection).** Existing Page conversations, with details for the 20 most recent messages per conversation, using the Page access token. Runs as a background job after connect. UNVERIFIED — confirm against Meta docs before relying on the number.
- **WhatsApp via Coexistence.** Up to 6 months of eligible one-to-one chats from the WhatsApp Business app, only with the seller's consent. Group chats are excluded. SellerDesk must initiate the sync within 24 hours of onboarding and process the history webhooks, so it cannot be a later background job; it belongs to the connect workflow (META-09). UNVERIFIED — confirm against Meta docs before relying on the number. **Decision gate:** before META-09 is built, decide whether WhatsApp history is offered (Q-45). The 24 h window opens only at onboarding.
- **WhatsApp Cloud API (standard).** No import before connection; the inbox starts with new messages.

An imported message carries an `imported` marker and MUST NOT:

- set unread;
- set or auto-compute Needs Action;
- reopen a resolved or snoozed conversation;
- trigger notifications;
- move the 24 h window anchor, unless it is the newest customer message by provider timestamp;
- consume send or Graph budgets meant for live traffic.

**Live receipt that matches an imported row (decision: promote).** A live receipt whose dedupe key matches an imported row clears the `imported` marker on that row and applies the unread, Needs Action and reopen effects (`02` §2.3, §2.4, §2.5) exactly once, as if it had arrived first. Imports never apply those effects. A repeated live receipt after promotion is a no-op. Both arrival orders then reach the same unread, Needs Action and status state (IMP-01).

Ordering of imported messages uses provider timestamp, not `seq`. `seq` is assigned at write time and would sort history after live messages and wrongly trip `last_incoming_seq > last_read_seq` (`02` §2.4). Dedupe against live messages uses the existing unique inbound key `(workspace_id, channel_id, provider_message_id, provider_part_index)`. Import progress is tracked in a planned table, `inbox_history_imports` (per connection: status, counts, cursor, error; resumable and idempotent). Planned, post-launch; not yet in `02`.

Open design points, for IMP-01: how imported rows sit in the seq-ordered timeline (`02` §2.2, §2.11); the window anchor and the unread baseline both read `last_incoming_at` (`02` §2.4, §2.6); preview and `sort_at` (`02` §2.8).

---

## 5. API contract

### 5.1 Conventions

- Base `/api`. Workspace is a **path** parameter that is verified against membership on every request; the client value is never trusted.
- Status rules: a non-member, unknown workspace, or deleting workspace returns **404 `workspace_not_found`**; a member whose role is too low returns **403 `forbidden`**. A plan limit returns **403 `plan_limit_reached`**, and a write gated by a feature missing from the plan returns **403 `feature_not_in_plan`** (`07` §5.3). Reads are not gated by the plan flag. Beyond membership and permissions, the plan flag `inbox.enabled` is the only per-workspace access control for the inbox; there is no separate allowlist (`07` §5.3). The flag is DEFERRED: no feature flag is in `PLAN_CATALOGUE` yet (D-64).
- Error envelope everywhere: `{ "error": { "code", "message", "fields"?, "details"? } }`, where `details` holds non-sensitive values such as a plan limit's `limitKey`, `limit` and `current`. Validation with Zod at every boundary; no internal detail in responses.
- Pagination is **keyset only**: opaque base64url cursor; default limit 30, max 100. No offset.
- JSON is camelCase; ids are uuid strings; times are ISO-8601 UTC; money (orders) is integer minor units. Provider ids and `seq` never appear in DTOs.
- Roles: `owner` / `admin` / `moderator` / `agent` (GitHub-style). Routes check **permissions** (`inbox.reply`, `channels.manage`, `quickReplies.manage`, …), never role names; the role → permission table is one file in `@repo/contracts` (`08` §1). Platform admins make manual plan assignments and suspensions only (`07` §6.2, DEFERRED) and have no access to workspace content; support is done with the user, for example by a screen-share call.
- Session: `requireAuth` accepts any valid Better Auth session, verified email or not, because social sign-in can return an unverified or missing email (D-65). Platform-admin routes still require a verified email and the `admin` role (`07` §6.2). Invitation accept checks verification in its own route (`05` FND-17).

### 5.2 Routes

| Method & path                                                                                                                                                                                                        | Purpose                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/workspaces` · `POST /api/workspaces`                                                                                                                                                                       | Selector; self-serve create (creator becomes owner; flat body with business details, D-61; no plan field, D-64)                                |
| `GET /api/workspaces/:workspaceId/members` · `PATCH /api/workspaces/:workspaceId/members/:memberId` · `DELETE /api/workspaces/:workspaceId/members/:memberId` · `POST /api/workspaces/:workspaceId/members/me/leave` | Members: list; role change; soft removal; leave (owner/admin for changes; last-owner rule)                                                     |
| `PATCH /api/workspaces/:workspaceId`                                                                                                                                                                                 | Name, timezone (`workspace.settings`)                                                                                                          |
| `GET /api/workspaces/:workspaceId/plan`                                                                                                                                                                              | DEFERRED (D-64). Effective plan entitlements and live usage (any member; `07` §6.1). Platform-admin billing routes are in `07` §6.2 (DEFERRED) |
| `GET/POST /api/workspaces/:workspaceId/invitations` · `DELETE /api/workspaces/:workspaceId/invitations/:invitationId`                                                                                                | Pending invites; create (emails a link); revoke (`members.invite`)                                                                             |
| `POST /api/workspaces/invitations/accept`                                                                                                                                                                            | `{ token }`; verified session whose email matches the invite                                                                                   |
| `GET …/conversations`                                                                                                                                                                                                | List. Query `tab`, `q`, `channelId`, `from`, `to`, `cursor`, `limit` (unknown filters → 422)                                                   |
| `GET …/counts`                                                                                                                                                                                                       | `{ all, unread, needsAction, resolved }` for the current member (unread/needs-action capped at 100)                                            |
| `GET …/conversations/:conversationId`                                                                                                                                                                                | Detail with read cursor, forced-unread, needs-action reason, window info                                                                       |
| `GET …/conversations/:conversationId/timeline`                                                                                                                                                                       | Messages + timeline events ordered by `seq`, newest first, keyset                                                                              |
| `POST …/conversations/:conversationId/messages`                                                                                                                                                                      | Send (`SendMessageInput`): text, media (uploaded attachment ids), template; private note via `isPrivate`                                       |
| `POST …/conversations/:conversationId/messages/:messageId/retry`                                                                                                                                                     | Explicit retry of a failed send (id = message id)                                                                                              |
| `POST …/conversations/:conversationId/read` · `…/unread`                                                                                                                                                             | Read cursor; forced unread                                                                                                                     |
| `POST …/conversations/:conversationId/status`                                                                                                                                                                        | `{ status: 'open' \| 'resolved' }`                                                                                                             |
| `PUT …/conversations/:conversationId/needs-action`                                                                                                                                                                   | `{ value: boolean }` (422 when resolved)                                                                                                       |
| `GET …/conversations/:conversationId/customer` · `POST …`                                                                                                                                                            | Panel payload (`CustomerSummary \| null`); create or link a customer for this contact                                                          |
| `PATCH …/customers/:customerId` · `DELETE …/customers/:customerId`                                                                                                                                                   | Edit (`customers.write`); erase (`customers.erase`)                                                                                            |
| `GET …/customer-tags` · `POST …/customers/:customerId/tags` · `DELETE …/customers/:customerId/tags/:tagId`                                                                                                           | Tags                                                                                                                                           |
| `GET/POST …/customers/:customerId/notes` · `PATCH/DELETE …/notes/:noteId`                                                                                                                                            | Notes                                                                                                                                          |
| `GET …/channels` · `DELETE …/channels/:channelId` · `GET …/channels/:channelId/health`                                                                                                                               | Channels                                                                                                                                       |
| `POST …/channels/whatsapp/connect` · `POST …/channels/whatsapp/complete`                                                                                                                                             | Embedded Signup (complete is ticket-authenticated; expired/consumed ticket → 409 `connect_attempt_invalid`)                                    |
| `POST …/channels/instagram/connect`                                                                                                                                                                                  | Returns `authorizeUrl`                                                                                                                         |
| `GET …/channels/:channelId/templates`                                                                                                                                                                                | APPROVED templates (optional `language`)                                                                                                       |
| `GET/POST/PATCH/DELETE …/quick-replies[/:id]`                                                                                                                                                                        | Quick replies (writes need `quickReplies.manage`)                                                                                              |
| `POST …/attachments/uploads` · `GET …/attachments/:attachmentId/url` · `POST …/attachments/:attachmentId/copy`                                                                                                       | Signed upload; short-lived signed download URL; manual copy retry                                                                              |
| **Unscoped** `GET/POST /webhooks/meta/whatsapp`, `GET/POST /webhooks/meta/instagram`                                                                                                                                 | Handshake + signed receiver (reasons in §5.6)                                                                                                  |
| **Unscoped** `GET /integrations/meta/instagram/callback`                                                                                                                                                             | OAuth callback; writes only against a pending `state`                                                                                          |
| **Unscoped** `GET /health`, `GET /health/ready`                                                                                                                                                                      | Liveness; readiness                                                                                                                            |

`…` = `/api/workspaces/:workspaceId/inbox` in every row that starts with `…/` or lists a `…/` path under the inbox. The workspace and invitation rows above spell out their full paths. Additional routes (decided by the tasks that need them): `GET …/setup` (setup readiness: Meta app, webhooks, token), `GET …/customers/:customerId/summary` (panel summary for a linked customer), `POST …/conversations/:conversationId/messages/:outboxId/retry` is **not** used (retry takes the message id, because every send has a message row), and `GET …/stream` (Phase 2 SSE hints).

### 5.3 Error codes

| code                                                                                                                                | HTTP                | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unauthorized` · `forbidden`                                                                                                        | 401 · 403           | No/invalid session · role too low                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `plan_limit_reached`                                                                                                                | 403                 | The plan's limit for this key is used up; `details` carries `limitKey`, `limit`, `current` (`07`)                                                                                                                                                                                                                                                                                                                                                              |
| `feature_not_in_plan`                                                                                                               | 403                 | The plan does not include this feature or provider; `fields.key` (`07`)                                                                                                                                                                                                                                                                                                                                                                                        |
| `invitation_invalid`                                                                                                                | 404                 | Unknown, expired, revoked, used or wrong-email invitation token (one code, so tokens cannot be probed)                                                                                                                                                                                                                                                                                                                                                         |
| `workspace_not_found` · `conversation_not_found` · `channel_not_found` · `attachment_not_found` · `message_not_found` · `not_found` | 404                 | Cross-workspace access and non-membership return 404, not 403                                                                                                                                                                                                                                                                                                                                                                                                  |
| `malformed_request`                                                                                                                 | 400                 | Unparseable body                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `validation_failed`                                                                                                                 | 422                 | Zod failure with `fields`, or a WhatsApp recipient blocked by an unresolved identity change or missing validated destination (`fields.recipient`)                                                                                                                                                                                                                                                                                                              |
| `payload_too_large`                                                                                                                 | 413                 | Body over its cap                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `idempotency_conflict`                                                                                                              | 409                 | Same `clientMessageId`, different request hash                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `sku_conflict`                                                                                                                      | 409                 | A catalog write names a SKU already used in the workspace; `fields` keys the variant (`variants.<i>.sku`) and nothing is saved                                                                                                                                                                                                                                                                                                                                 |
| `connect_attempt_invalid`                                                                                                           | 409                 | Expired/consumed/cross-workspace connect ticket                                                                                                                                                                                                                                                                                                                                                                                                                |
| `window_expired`                                                                                                                    | 409                 | Free-form send blocked (WhatsApp may offer templates)                                                                                                                                                                                                                                                                                                                                                                                                          |
| `template_not_approved` · `template_params_invalid`                                                                                 | 422                 | Template gate                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `channel_disconnected`                                                                                                              | 409                 | Reconnect required                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `attachment_too_large` · `attachment_type_unsupported`                                                                              | 413 · 415           | Per-channel limits                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `rate_limited`                                                                                                                      | 429                 | Checked **before** any outbox row                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `provider_unavailable` · `provider_rejected` · `unknown_outcome`                                                                    | 502/503 · 422 · 502 | **Message-level failure codes.** The send route returns `202` once the message and outbox rows are written, before any Graph call, so these normally appear as `deliveryError.code` on the message after the sender runs, not as the HTTP response of the send. HTTP use is limited to synchronous provider routes (channel health, connect, template reads). Meanings: failed before the request left · Meta refused · outcome unknown after the request left |
| `service_unavailable`                                                                                                               | 503                 | A dependency needed to accept the request is down (for example the Graph budget store, so the request fails closed). Refused before any outbox row                                                                                                                                                                                                                                                                                                             |
| `internal_error`                                                                                                                    | 500                 | Nothing exposed                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| _(replay)_                                                                                                                          | 200                 | Same `clientMessageId` + same hash returns the original `SendMessageResult` (or current outbox status)                                                                                                                                                                                                                                                                                                                                                         |

### 5.4 DTOs (Zod in `@repo/contracts`)

`InboxConversationListItem` · `InboxConversationDetail` · `InboxMessage` (`version`, `clientMessageId`, `origin`, `deliveryError`, `retryEligible`, `partialDelivery`) · `InboxMessageAttachment` · `TimelineItem` (`kind: 'message' | 'event'`) · `InboxCounts` (`currentMemberId`) · `InboxChannel` (`maxTextLength`, `attachmentLimits`, `version`) · `WindowInfo` (`state`, `expiresAt` = effective deadline) · `SendMessageInput` · `SendMessageResult` · `ChannelConnectStart` · `CustomerSummary` (no balance field) · `QuickReply` · `WhatsAppTemplate` · `Workspace` (`timezone`, `role`) · `AttachmentUpload` · `AttachmentSignedUrl` · `Cursor`. Field-level shapes are fixed when each route task is implemented (`05`), starting from the sketch in `04` and `02`.

### 5.5 Enumerations (exact values)

`WorkspaceRole` owner · admin · moderator · agent · `ConversationStatus` open · pending · snoozed · resolved · `InboxTab` all · unread · needs_action · resolved · `ChannelType` whatsapp · instagram · `ChannelStatus` connecting · connected · reauthorization_required · disconnected · error · `MessageDirection` incoming · outgoing · `MessageKind` text · media · template · location · contact_card · unsupported · `MessageOrigin` customer · seller · native_echo · `DeliveryStatus` pending · sent · delivered · read · failed · `OutboxStatus` pending · sending · sent · failed · abandoned · `WindowState` open · closing_soon · expired · `NeedsActionReason` customer_waiting · manual · `WebhookEventStatus` pending · processing · done · failed · dead · `MemberRole` owner · admin · moderator · agent · `CopyStatus` pending · copied · failed · expired · `AttachmentKind` image · video · audio · file · location · contact · sticker · story · share · unsupported · `TimelineEventType` order_draft_created.

### 5.6 Webhook receiver rejection reasons (metric `inbox.webhook.rejected{reason}`)

`unknown_channel` · `too_large` · `bad_signature` · `invalid_json` · `unsupported_event` · `persist_failed`. Response codes are decided with spike SP-01 (whether a 200 for an unknown channel stops Meta retries).

### 5.7 Environment variable names (values never in docs or commits; add each to `turbo.json` `globalEnv` and `.env.example`)

- Meta: `META_APP_ID` · `META_APP_SECRET` · `META_WEBHOOK_VERIFY_TOKEN` · `META_GRAPH_API_VERSION` · `INSTAGRAM_APP_ID` / `INSTAGRAM_APP_SECRET` (only if Instagram needs a separate app, Q-6).
- Secrets: `INBOX_SECRETS_ENCRYPTION_KEY` · `INBOX_SECRETS_KEY_ID` · `INBOX_SECRETS_PREVIOUS_KEYS`.
- Behaviour: `INBOX_LOOPS_ENABLED` · `INBOX_WINDOW_SAFETY_MARGIN_SECONDS` (300) · `INBOX_WINDOW_CLOSING_SOON_SECONDS` (7200) · `INBOX_OUTBOX_STALE_AFTER_SECONDS` (120) · `INBOX_WEBHOOK_MAX_BYTES` · `INBOX_SEND_LIMIT_PER_MEMBER_PER_MINUTE` · `INBOX_SEND_LIMIT_PER_WORKSPACE_PER_MINUTE`.
- Storage (S3-compatible; endpoint set means R2/MinIO, unset means AWS S3): `STORAGE_BUCKET` · `STORAGE_ENDPOINT` (optional) · `STORAGE_REGION` (`auto` for R2) · `STORAGE_ACCESS_KEY_ID` · `STORAGE_SECRET_ACCESS_KEY` (secret) · `STORAGE_FORCE_PATH_STYLE` (optional) · `INBOX_ATTACHMENT_LIMITS` · `INBOX_SIGNED_URL_TTL_SECONDS` (300) · `INBOX_SIGNED_UPLOAD_URL_TTL_SECONDS` (600).
- URLs: `PUBLIC_API_URL` · `SELLERDESK_WEB_URL` · `APP_SCHEME` (exists; the template value must be replaced).
- Client-safe: `EXPO_PUBLIC_API_URL` (exists) · `EXPO_PUBLIC_META_APP_ID` · `EXPO_PUBLIC_WHATSAPP_CONFIG_ID`.

### 5.8 Metrics and log fields (no PII, no message content)

Metrics: `inbox.webhook.received` · `inbox.webhook.rejected{reason}` · `inbox.webhook.lag_ms` · `inbox.webhook.dead` · `inbox.drain.processed` · `inbox.send.attempted` · `inbox.send.failed{code}` · `inbox.outbox.pending_age_s` · `inbox.provider.calls{endpoint,status}` · `inbox.provider.budget_used{scope}` · `inbox.channel.status{type,status}` · `inbox.attachment.copy_failed`. No workspace id as a metric label.
Log fields allowlist: `workspaceId`, `conversationId`, `eventType`, `loop`, `requestId`, `durationMs`, `errorCode`, `endpoint` (name, never URL). **Never** message text, phone, email, handle, name, token, signature, raw payload, webhook path/query, signed URL.

---

## 6. Cross-cutting rules

1. **Tenancy.** Every repository function takes `workspaceId` first and every query filters on it; no "get by id" without it. If the API database role bypasses RLS (expected; verify in SP-05), authorization in code is the real control. Cross-tenant tests are release-blocking.
2. **Authn/authz.** `requireAuth` validates the Better Auth session server-side; `requireWorkspace` loads membership and role from `workspace_members` independently of any client value.
3. **Idempotency.** Commands use a natural key or, for sends and notes, `clientMessageId` within the replay retention period; every projection write is a monotonic upsert; receipts are unique per change.
4. **Time.** Server clocks are authoritative; the window is anchored on the provider timestamp of the latest customer message, minus a safety margin.
5. **Privacy.** No content/PII in logs, metrics, errors or realtime payloads. Private notes never leave the staff surface and are never sent to a provider.
6. **Secrets.** Channel tokens are AES-256-GCM encrypted with a key id (rotation supported), decrypted only inside `metaNative`, never returned.
7. **Backpressure.** Every loop is bounded (batch size, time slice, budgets). Every query is bounded and indexed.
8. **No silent failure.** Unknown message types become placeholders; unknown statuses are held and retried, then `dead` with a metric; every send ends `sent` or `failed`/`abandoned` with a safe code.

---

## 7. Failure modes

| Failure                   | Detection                                                   | User-visible                                                                                                           | Recovery                                                                             |
| ------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Meta send fails/times out | outbox status, `inbox.send.failed`                          | Failed, or "Delivery unconfirmed" bubble; draft preserved; explicit Retry                                              | Never auto-resend                                                                    |
| Webhook endpoint down     | Meta stops delivering; `inbox.webhook.lag_ms`, gap detector | Stale thread until messages arrive                                                                                     | Alert; follow Meta's retry behaviour (SP-01); manual follow-up if messages were lost |
| Bad/missing signature     | `inbox.webhook.rejected{bad_signature}`                     | None                                                                                                                   | Investigate secret configuration                                                     |
| Token expired/revoked     | health loop, send errors                                    | Channel "Reconnect"; sends blocked (`channel_disconnected`)                                                            | Reconnect flow                                                                       |
| Window expired            | server `WindowInfo`                                         | WhatsApp: template picker; Instagram: explanation                                                                      | Customer writes again                                                                |
| Media copy fails/expires  | `copy_status`                                               | "Media unavailable" with retry                                                                                         | Retry copier; Meta URLs expire quickly                                               |
| Redis down                | limiter errors                                              | Auth limiter fails open (existing); **Graph budget fails closed** → sends return `rate_limited`/`provider_unavailable` | Restore Redis                                                                        |
| Storage down              | copier/upload errors                                        | Uploads fail; thread still works                                                                                       | Retry                                                                                |
| Duplicate webhook         | unique receipt key and unique message key                   | None                                                                                                                   | No-op                                                                                |
| Out-of-order status       | rank rule, hold-and-replay                                  | None                                                                                                                   | Self-heals                                                                           |

---

## 8. Chatwoot as reference (what to read, what not to copy)

Read for behaviour (never copy enterprise code; adapted files need Chatwoot's MIT notice — `T-002`): `app/services/whatsapp/*`, `app/services/instagram/*`, `app/builders/messages/instagram/*`, `app/services/conversations/message_window_service.rb`, `app/services/messages/status_update_service.rb`, `app/services/whatsapp/providers/whatsapp_cloud_service.rb`, `app/javascript/dashboard/routes/dashboard/settings/inbox/channels/whatsapp/utils.js`. Details, line references and the **22 defects not to copy** (fail-open signatures, an unscoped cross-tenant test hook, dedupe keys never released, swallowed send errors, mixed Graph versions, token in query string, …) are in `03`.

## 9. Sizing (estimates, engineer-weeks)

Native Meta lane: WhatsApp 8–12.5, Instagram 4–6.5, shared pieces 2.5–3.5 (14.5–22.5 total) plus the engine-independent work (workspaces, schema, API, UI, customers), which any approach needs. Largest items: WhatsApp outbound (2–2.5), WhatsApp identity aliasing (1.5–2). The critical path is non-engineering: Meta App Review and Business Verification.
