# 14 — Backend and Integration Spec (Hono API + Chatwoot adapter)

> **Status: PLAN — specification; nothing implemented.**
> Binding inputs: `10-architecture-decisions.md` (D1–D24, Gate G0) and `11-target-architecture-and-naming-contract.md` (§6 naming contract). Names are used exactly as §6 defines them. Anything new is listed in **Contract change requests** (CCR). Docs 12–19 are referenced by ID only; this document does not depend on their content beyond the ownership split in §0.

**Evidence tags.** [V] verified in code (`path:line`); [I] inferred; [S#] depends on spike S# (doc 10 §5, doc 03 §14.2, doc 04 §13); [NR] not run or needs upstream verification before relying on it; **[ENT — do not copy]** Enterprise code. Chatwoot paths are relative to `/Users/p0m072g/Documents/chatwoot`; SellerDesk paths are relative to the repository root.

## Contents

0. Scope and conventions · 1. Module layout, DI, middleware, env · 2. Route specifications · 3. Provider port · 4. Chatwoot adapter · 5. Webhook receiver · 6. Drain loop and handlers · 7. Outbox and send pipeline · 8. Attachment copier · 9. Reconciler and channel-health interface · 10. Observability · 11. Test plan · 12. Acceptance criteria · Open questions · Contract change requests

---

## 0. Scope and conventions

- **Owned here:** the server side of flows F1–F7 (doc 11 §4), the route contracts of §6.4, the provider port (§6.12), the Chatwoot adapter, the webhook receiver, the background loops' mechanics, and the test plan.
- **Owned elsewhere:** window, needs-action and tab predicates (doc 15 — this doc only calls them); the reconciliation algorithm (doc 16); column-level DDL (doc 13); role matrix (doc 19); WhatsApp path B and template rules (doc 17); UI (doc 18).
- **Source-of-truth rule (D4).** Commands go to Chatwoot first; the projection is written from the provider response (write-through) or a later webhook/reconcile. Reads come only from the projection.
- **Transactions and locks (production-reliability §3).** No database transaction and no advisory lock is held across a Chatwoot or Meta call. Each loop claims rows in a short transaction, releases it, performs network work, then opens a short write transaction.
- **Bounded work (doc 11 §7.9).** Every loop has a batch size, a time slice and a budget (§4.2). Disabled features do no work: when `INBOX_ENABLED_WORKSPACES` is empty, no loop starts.
- **Reference convention.** `§N` means a section of this document. A bare `§6.n` naming a route, DTO, key, env name, metric, enum or port method means doc 11 §6.n. Where this document's own drain section (§6) is meant, the text says `drain §6.n`.
- **Raw SQL.** None in production paths. Drizzle query-builder calls are used throughout, including `select(...).for('update', { skipLocked: true })` (verified: `apps/api/node_modules/drizzle-orm/pg-core/dialect.js:301`). Drizzle `sql` fragments are limited to two uses: the transaction-scoped advisory lock call (drain §6.5) and counter increments (`attempts` in drain §6.1, budget `used` in §4.2). Rank comparisons use the Drizzle `case` helper.

---

## 1. Module layout, DI, middleware and env

### 1.1 Files (`+` = new; mapped to doc 11 §5)

```text
apps/api/src/
  app.ts                          createApp(deps) composes routes; export type AppType
  index.ts                        wires DB, auth verifier, Chatwoot adapter, services; starts loops only if enabled
  env.ts                          parseEnv (base) + parseInboxEnv (conditional required, §1.5)
  errors/domainError.ts       +   DomainError(status, code, fields?, retryAfter?) and provider-error mapping
  middleware/cors.ts              methods and headers (§1.4)
  middleware/errorHandler.ts      maps DomainError, HTTPException (auth only), unknown -> 500
  middleware/requireAuth.ts   +   bearer JWT verification (§1.3)
  middleware/requireWorkspace.ts+ membership, feature gate, role guard
  middleware/rawBody.ts       +   bounded raw bytes for the webhook route
  webhooks/chatwootWebhook.ts +   receiver route (§5), mounted without requireAuth
  modules/inbox/
    routes/ service/ repository/ queries/        createInboxRoutes(service), createInboxService(deps)
    provider/inboxProvider.ts   PORT (§3); providerEvents.ts (normalised events)
    projection/                 mappers.ts · needsAction.ts · window.ts · statusRank.ts
    loops/                      webhookDrain.ts · outboxSender.ts · attachmentCopier.ts · reconciler.ts · channelHealth.ts
  modules/integrations/chatwoot/
    client.ts · schemas.ts · mappers.ts · webhookVerifier.ts · redact.ts · provisioning.ts · budget.ts · chatwootProvider.ts
  modules/customers/
    customerSummary.ts          read slice for the panel (§2.2); CustomerOrdersSource port (zero-state default)
```

Rule (doc 11 §5): `modules/inbox/**` imports the port in `provider/inboxProvider.ts`; only `app.ts`/`index.ts` import `integrations/chatwoot/**`.

### 1.2 Composition and DI (sketch)

```ts
// sketch — app.ts
export type AppDependencies = {
  corsOrigins: string[];
  users: UserRepository; // /auth stays until FND closes it (D18.2)
  accessTokens: AccessTokenVerifier; // requireAuth
  memberships: WorkspaceMembershipReader; // requireWorkspace
  inbox: InboxRoutesDependencies; // service + feature gate
  chatwootWebhook: ChatwootWebhookHandler; // unscoped receiver
  instagramLanding: InstagramLandingHandler; // unscoped landing (§2.6)
};

export function createApp(deps: AppDependencies) {
  return new Hono()
    .use('*', requestId(), corsMiddleware(deps.corsOrigins))
    .onError(errorHandler)
    .get('/health', (c) => c.json({ status: 'ok' }))
    .route('/webhooks/chatwoot', createChatwootWebhookRoutes(deps.chatwootWebhook))
    .route('/integrations/chatwoot', createInstagramLandingRoutes(deps.instagramLanding))
    .route('/workspaces/:workspaceId/inbox', createInboxRoutes(deps.inbox, deps))
    .route('/auth', createAuthRoutes(createAuthService(deps.users)));
}

export type AppType = ReturnType<typeof createApp>;
```

- `createInboxRoutes` attaches `requireAuth` and `requireWorkspace` on its own sub-app with `use('*', …)`, so neither runs for `/health`, the webhook or the landing. A test asserts this (§11).
- Path-parameter access (`c.req.param('workspaceId')`) inside sub-app middleware is assumed to work with `.route(path, sub)` [NR]; confirm with a route test before merge.
- `index.ts` builds `createInboxService({ provider, repository, realtime, budget, clock, config })`. The provider is `createChatwootProvider(...)`, which is the only place the port is implemented.

### 1.3 Middleware

| Middleware           | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                       | Errors                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `requestId`          | `hono/request-id` (present in the installed Hono, `apps/api/node_modules/hono/package.json` exports); value added to every log line.                                                                                                                                                                                                                                                                                            | —                              |
| `requireAuth`        | Reads `Authorization: Bearer <jwt>` (scheme case-insensitive). Verifies with `jose` `jwtVerify` against a **module-level cached** `createRemoteJWKSet(SUPABASE_JWKS_URL)`. Algorithm allowlist: asymmetric only (`ES256`, `RS256`) [NR — confirm Supabase signing keys for the project]. `issuer` and `audience` derived from `SUPABASE_URL` [NR]. `sub` must be a UUID. Sets `c.var.user = { id }`. The token is never logged. | 401 `unauthorized` (no detail) |
| `requireWorkspace`   | `:workspaceId` must be a UUID (422 `validation_failed`, `fields.workspaceId`). Loads `workspace_members` for `(workspaceId, user.id)` and sets `c.var.membership = { workspaceId, memberId, role }`. Non-member or unknown workspace: 404 `workspace_not_found`. Feature gate: workspace must match `INBOX_ENABLED_WORKSPACES`, else 403 `forbidden` ("Unified Inbox is not enabled for this workspace").                       | 422, 404, 403                  |
| `requireRole(roles)` | Per-route guard listed in §2.                                                                                                                                                                                                                                                                                                                                                                                                   | 403 `forbidden`                |
| `bodyLimit`          | Per route: 64 KiB default; quick replies 16 KiB; `/auth` keeps its 10 KiB limit. `onError` returns 413 `payload_too_large` (the existing auth pattern, `apps/api/src/modules/auth/authRoutes.ts:14-21` [V]).                                                                                                                                                                                                                    | 413                            |
| `rawBody`            | Webhook only: checks `Content-Length` first, then reads at most 512 KiB of bytes as `Uint8Array`. The body is not parsed before signature verification.                                                                                                                                                                                                                                                                         | 413                            |

**Why `jose` and not `hono/jwk`.** Hono's `jwks_uri` path calls `fetch` for the JWKS on every verification (`apps/api/node_modules/hono/dist/utils/jwt/jwt.js:94-96` [V]). `jose` is already in the lockfile, but only as a transitive dependency (`pnpm-lock.yaml:12317` [V]; doc 06 §4). Promoting it to a direct dependency needs the AGENTS.md dependency review (upstream maintenance, advisories) before merge [NR]. Justification: it is an authentication primitive (key caching, rotation, algorithm checks), which the dependency rule says to take from a maintained library. Rejected alternative: a hand-written JWKS cache feeding Hono's `keys` option.

### 1.4 CORS and error envelope

- `corsMiddleware`: `allowMethods` becomes `GET, POST, PUT, PATCH, DELETE, OPTIONS`; `allowHeaders` becomes `Content-Type, Authorization` (today: `GET, POST, OPTIONS` and `Content-Type` only, `apps/api/src/middleware/cors.ts:6-7` [V]). Origins remain env-driven. No credentialed cookies are used.
- `errorHandler`: a `DomainError` renders `{ error: { code, message, fields? } }` with its status, plus `Retry-After` when set. `HTTPException` keeps `http_error` only until CCR-E1 aligns auth (`errorHandler.ts:6` [V]). Unknown errors: 500 `internal_error`, logging `error.name` only (existing, `errorHandler.ts:9-11` [V]).
- Validation hook for inbox routes returns **422** `validation_failed` with `fields` from `z.flattenError` (the auth hook returns 400 today, `authRoutes.ts:27-35` [V]; CCR-E1). Malformed JSON on inbox routes is also 422 `validation_failed` (no `fields`), which avoids a new code.
- Provider error classes map as in §3.3.

### 1.5 Environment (Zod; names from doc 11 §6.10 plus the CCR items)

`parseEnv` keeps today's `DATABASE_URL`, `API_PORT`, `CORS_ORIGIN` (`apps/api/src/env.ts:3-7` [V]). `parseInboxEnv` adds the rows below. Boot **fails** (process exits with the list of missing or invalid _names_, never values) when any "required when enabled" name is missing and `INBOX_ENABLED_WORKSPACES` is non-empty. This is the "fail visibly" rule (doc 11 §7 / AGENTS.md §4).

| Name                                                                                                                                            | Required when | Rule                                                       | Default                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------- | ---------------------------------------------------- |
| `SUPABASE_URL`                                                                                                                                  | always (auth) | URL                                                        | —                                                    |
| `SUPABASE_JWKS_URL`                                                                                                                             | optional      | URL                                                        | `${SUPABASE_URL}/auth/v1/.well-known/jwks.json` [NR] |
| `SUPABASE_SERVICE_ROLE_KEY`                                                                                                                     | inbox enabled | non-empty; server only; never in `EXPO_PUBLIC_*`           | —                                                    |
| `PUBLIC_API_URL`                                                                                                                                | inbox enabled | https URL; base of the webhook URL (§4.6 S5)               | —                                                    |
| `CHATWOOT_BASE_URL`                                                                                                                             | inbox enabled | URL; https outside development; trailing slash removed     | —                                                    |
| `CHATWOOT_PLATFORM_APP_TOKEN`                                                                                                                   | inbox enabled | min length 20; never logged                                | —                                                    |
| `INBOX_SECRETS_ENCRYPTION_KEY`                                                                                                                  | inbox enabled | base64 of 32 bytes (AES-256-GCM)                           | —                                                    |
| `INBOX_SECRETS_KEY_ID`                                                                                                                          | inbox enabled | `^[a-z0-9-]{1,32}$`; stored with each ciphertext           | —                                                    |
| `INBOX_ENABLED_WORKSPACES`                                                                                                                      | —             | `""` (disabled), `*`, or comma-separated UUIDs             | `""`                                                 |
| `INBOX_ATTACHMENTS_BUCKET`                                                                                                                      | —             | non-empty                                                  | `inbox-attachments`                                  |
| `INBOX_RECONCILE_BUDGET_PER_MIN`                                                                                                                | —             | int 1–3000 (3000 is the Rack::Attack ceiling, doc 04 §7.1) | `600` (doc 10 D6)                                    |
| `INBOX_WEBHOOK_REPLAY_WINDOW_SECONDS`                                                                                                           | —             | int 30–3600                                                | `300` (doc 10 D5.2)                                  |
| `INBOX_WINDOW_SAFETY_MARGIN_SECONDS`                                                                                                            | —             | int 0–3600                                                 | `300` (doc 10 D11)                                   |
| `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY`, `EXPO_PUBLIC_META_APP_ID`, `EXPO_PUBLIC_WHATSAPP_CONFIG_ID` | —             | client-safe; not read by the API except per CCR-E4         | —                                                    |

Rules: every name is added to `turbo.json` `globalEnv` before code reads it (doc 06 §4.6 records that none of the names are declared there today); `.env.example` gets names and placeholders only. The existing `env.test.ts` `toEqual` on three keys (`apps/api/__tests__/env.test.ts:7-11` [V]) must be updated when the schema grows.

### 1.6 Database client

`createDatabase` is unchanged, including `prepare: false` (`packages/database/src/client.ts:7` [V]). Two constraints follow: no session-scoped advisory locks, `SET`, or `LISTEN` (they break under transaction pooling [I]; whether `DATABASE_URL` is a pooler is open, doc 06 §7 Q4). All locks in this spec are transaction-scoped or lease rows (CCR-L1).

---

## 2. Route specifications

**Common rules (every row unless stated).** Order: `requireAuth` → `requireWorkspace` → `requireRole` (if listed) → Zod on params, query and body → service. Cross-workspace access returns the `*_not_found` code for the resource (never 403). Roles, pending doc 19: **all three roles** (owner, admin, agent) read, send and triage; **owner or admin** only where stated. Responses use DTO names from §6.6; field detail is in §2.1–§2.6 and §3.

| #   | Route (prefix `/workspaces/:workspaceId/inbox` unless stated)                   | Authz                   | Input (Zod)                                                                                                                                                                                                    | Output                                                                                                                                   | Errors                                                                                                                         | Idempotency · pagination · limits                                                                                                                                                                                                                                                                                                                                                                                       | Side effects                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `GET /conversations`                                                            | any                     | `tab` (`all`\|`unread`\|`needs_action`\|`resolved`; default `all`), `q` (1–100), `channelId`, `assigneeId`, `label`, `priority`, `from`, `to` (ISO date, `from ≤ to`), `cursor`, `limit` (1–100; default 30)   | `{ items: InboxConversationListItem[], nextCursor: Cursor \| null }`                                                                     | 422, 404                                                                                                                       | Keyset on `(sort_at desc, id desc)`; no offset, no `COUNT`. `q` matches customer name, handle and last preview only (P0; doc 11 §9 "name/handle/preview"). Tab predicates per D9/D10 (doc 15).                                                                                                                                                                                                                          | none                                                                                                                                                             |
| 2   | `GET /counts`                                                                   | any                     | —                                                                                                                                                                                                              | `InboxCounts { all, unread, needsAction, resolved }` for the caller                                                                      | 404                                                                                                                            | Four aggregates over the workspace's conversations with `FILTER`. Cached 10 s per (workspace, member) in-process; invalidated by `inbox.counts.changed`. S13 `EXPLAIN` before enabling.                                                                                                                                                                                                                                 | none                                                                                                                                                             |
| 3   | `GET /conversations/:conversationId`                                            | any                     | uuid                                                                                                                                                                                                           | `InboxConversationDetail` = list item + `createdAt`, `lastIncomingAt`, `sendability { canSendFreeForm, canSendTemplate, blockedReason }` | 404 `conversation_not_found`                                                                                                   | —                                                                                                                                                                                                                                                                                                                                                                                                                       | none                                                                                                                                                             |
| 4   | `GET /conversations/:conversationId/timeline`                                   | any                     | `cursor`, `limit` (1–100; default 50)                                                                                                                                                                          | `{ items: TimelineItem[], nextCursor }`, newest first                                                                                    | 404, 422                                                                                                                       | Keyset `(occurredAt desc, id desc)`. Merges hydrated `inbox_messages` with `conversation_timeline_events`: each source is read with the cursor bound, the two lists are merged, and the top `limit` is kept (correct for keyset). Includes private notes and activity: this is the staff surface. We deliberately do **not** send `filter_internal_messages` (doc 02 §11 row 15 applies to customer-facing reads only). | none                                                                                                                                                             |
| 5   | `POST /conversations/:conversationId/messages`                                  | any                     | `SendMessageInput` (§2.1)                                                                                                                                                                                      | 201 `SendMessageResult` (sent), 202 (sending), 200 (replay)                                                                              | §2.1                                                                                                                           | Idempotent by `(workspace, clientMessageId)` (§7.6). Per-conversation and per-workspace limits (§7.4). 64 KiB body.                                                                                                                                                                                                                                                                                                     | outbox row; Chatwoot send; write-through; publish                                                                                                                |
| 6   | `POST /conversations/:conversationId/messages/:messageId/retry`                 | any                     | —                                                                                                                                                                                                              | 200 or 202 `SendMessageResult`                                                                                                           | 404 `message_not_found`, 409 `window_expired` / `channel_disconnected`, 422 `provider_rejected` (original error repeated), 429 | Compare-and-set `failed → sending`; a replay returns the current state and makes no provider call (§7.5).                                                                                                                                                                                                                                                                                                               | Chatwoot `POST …/messages/:id/retry` (M9) or reconcile then create                                                                                               |
| 7   | `POST /conversations/:conversationId/read`                                      | any                     | —                                                                                                                                                                                                              | `ReadState { conversationId, lastReadAt, forcedUnread: false }`                                                                          | 404                                                                                                                            | Idempotent: `last_read_at = greatest(existing, now)`; clears `forced_unread`.                                                                                                                                                                                                                                                                                                                                           | `inbox_conversation_reads` upsert; publish `inbox.conversation.read`, `inbox.counts.changed` after commit. **No** Chatwoot `update_last_seen` (D8; doc 02 §3.2). |
| 8   | `POST /conversations/:conversationId/unread`                                    | any                     | —                                                                                                                                                                                                              | `ReadState` with `forcedUnread: true`                                                                                                    | 404                                                                                                                            | Idempotent.                                                                                                                                                                                                                                                                                                                                                                                                             | as row 7                                                                                                                                                         |
| 9   | `POST /conversations/:conversationId/status`                                    | any                     | `{ status: 'open' \| 'resolved' }` (`pending` and `snoozed` are P1: 422 if sent)                                                                                                                               | `InboxConversationListItem`                                                                                                              | 404, 503 `provider_unavailable` (no local change on failure)                                                                   | Provider first, then write-through from the response. Explicit status (no toggle). Re-read after `open` because Chatwoot overwrites the assignee with the caller (N5, doc 04 §2.7/§8.9).                                                                                                                                                                                                                                | Chatwoot `toggle_status` (CV10); `needs_action` recompute on resolve (D9); publish                                                                               |
| 10  | `PUT /conversations/:conversationId/needs-action`                               | any                     | `{ value: boolean }`                                                                                                                                                                                           | `InboxConversationListItem`                                                                                                              | 404, 422                                                                                                                       | Idempotent set. Local only (D4).                                                                                                                                                                                                                                                                                                                                                                                        | `needs_action_manual`; recompute; publish                                                                                                                        |
| 11  | `PUT …/assignee` · `PUT …/priority` · `PUT …/labels`                            | owner, admin, agent     | P1 — **not mounted in P0**. Shapes reserved: assignee validated against workspace membership (doc 04 CV9 has no inbox check); labels replace-all with a read-modify-write and one compare retry (doc 02 §5.3). | —                                                                                                                                        | —                                                                                                                              | —                                                                                                                                                                                                                                                                                                                                                                                                                       | —                                                                                                                                                                |
| 12  | `GET /conversations/:conversationId/customer`                                   | any                     | —                                                                                                                                                                                                              | `CustomerSummary` (§2.2)                                                                                                                 | 404                                                                                                                            | Zero-state rules in §2.2.                                                                                                                                                                                                                                                                                                                                                                                               | none                                                                                                                                                             |
| 13  | `GET /channels`                                                                 | any                     | —                                                                                                                                                                                                              | `InboxChannel[]`                                                                                                                         | —                                                                                                                              | Not paginated; bounded by connected channels (expected single digits [I]).                                                                                                                                                                                                                                                                                                                                              | none                                                                                                                                                             |
| 14  | `DELETE /channels/:channelId`                                                   | owner, admin            | —                                                                                                                                                                                                              | 204                                                                                                                                      | 404 `channel_not_found`, 503                                                                                                   | Idempotent: already disconnected returns 204. Provider first (CV K7 `DELETE /inboxes/:id`, asynchronous on Chatwoot [V doc 04 K7]), then status `disconnected`. Conversations are kept.                                                                                                                                                                                                                                 | publish `inbox.channel.status_changed`                                                                                                                           |
| 15  | `GET /channels/:channelId/health`                                               | any                     | —                                                                                                                                                                                                              | `ChannelHealth { status, statusReason, checkedAt, source: 'live' \| 'cached' }`                                                          | 404                                                                                                                            | WhatsApp: live health at most once per 30 s per channel. On provider failure, returns the cached value with `source: 'cached'` (200, not an error).                                                                                                                                                                                                                                                                     | updates the mirror; publish on change                                                                                                                            |
| 16  | `POST /channels/whatsapp/connect`                                               | owner, admin            | `{}`                                                                                                                                                                                                           | 201 `ChannelConnectStart { mode: 'embedded_signup', appId, configurationId, state, expiresAt }`                                          | 403                                                                                                                            | Creates a `connecting` channel row holding `sha256(state)`, TTL 15 min (proposal). Rate limit 5 per minute per member.                                                                                                                                                                                                                                                                                                  | pending row only; no Chatwoot call                                                                                                                               |
| 17  | `POST /channels/whatsapp/complete`                                              | owner, admin            | `{ state, code (1–512), wabaId (digits), phoneNumberId (digits) }`                                                                                                                                             | 201 `InboxChannel`; 200 if the same channel is already connected                                                                         | 422 `validation_failed` (`fields.state`), 422 `provider_rejected` (reasons §3.3), 503                                          | §2.3. Idempotent by provider inbox ref.                                                                                                                                                                                                                                                                                                                                                                                 | Chatwoot `whatsapp/authorization`; channel row; member identities; D21 settings; publish                                                                         |
| 18  | `POST /channels/instagram/connect`                                              | owner, admin            | `{}`                                                                                                                                                                                                           | 201 `ChannelConnectStart { mode: 'oauth_redirect', authorizeUrl, state, expiresAt }`                                                     | 503                                                                                                                            | Chatwoot `POST /instagram/authorization` with the service token (doc 04 §4.4). Pending row as row 16. Callback and landing: §2.6.                                                                                                                                                                                                                                                                                       | Chatwoot; pending row                                                                                                                                            |
| 19  | `GET /channels/:channelId/templates`                                            | any                     | `language?` (`^[A-Za-z_-]{2,12}$`)                                                                                                                                                                             | `WhatsAppTemplate[]` (APPROVED only, language-filtered)                                                                                  | 404, 422 (not a WhatsApp channel)                                                                                              | Cached 60 s per channel. Chatwoot caches templates itself (K12, doc 03 §7.1). Template sync is not exposed in P0.                                                                                                                                                                                                                                                                                                       | none                                                                                                                                                             |
| 20  | `GET /quick-replies`                                                            | any                     | `q?` (≤ 100)                                                                                                                                                                                                   | `QuickReply[]` (unpaginated, cached 60 s)                                                                                                | —                                                                                                                              | `id` = `shortCode` (§2.4; CCR-R2)                                                                                                                                                                                                                                                                                                                                                                                       | none                                                                                                                                                             |
| 21  | `POST /quick-replies`                                                           | owner, admin            | `{ shortCode, content }` (`shortCode` `^[a-z0-9_-]{1,25}$`; `content` 1–4000)                                                                                                                                  | 201 `QuickReply`                                                                                                                         | 422 (duplicate code in `fields.shortCode`)                                                                                     | —                                                                                                                                                                                                                                                                                                                                                                                                                       | Chatwoot `POST /canned_responses` (G1); cache invalidated                                                                                                        |
| 22  | `PATCH /quick-replies/:quickReplyId`                                            | owner, admin            | partial as row 21                                                                                                                                                                                              | 200 `QuickReply`                                                                                                                         | 404 `not_found`, 422                                                                                                           | —                                                                                                                                                                                                                                                                                                                                                                                                                       | Chatwoot `PATCH`                                                                                                                                                 |
| 23  | `DELETE /quick-replies/:quickReplyId`                                           | owner, admin            | —                                                                                                                                                                                                              | 204                                                                                                                                      | —                                                                                                                              | Idempotent (absent returns 204).                                                                                                                                                                                                                                                                                                                                                                                        | Chatwoot `DELETE`                                                                                                                                                |
| 24  | `POST /attachments/uploads`                                                     | any                     | `{ uploadId (uuid, client-generated), channelId, fileName (1–255), mimeType, sizeBytes }`                                                                                                                      | 201 `AttachmentUpload { uploadId, uploadUrl, method: 'PUT', headers, expiresAt }`                                                        | 413 `attachment_too_large`, 415 `attachment_type_unsupported`, 404 `channel_not_found`, 422                                    | Client `uploadId` makes the call idempotent (upsert). TTL 15 min.                                                                                                                                                                                                                                                                                                                                                       | staging row (`inbox_attachment_uploads`, CCR-T1); signed upload URL (§2.5)                                                                                       |
| 25  | `GET /attachments/:attachmentId/url`                                            | any                     | —                                                                                                                                                                                                              | `AttachmentSignedUrl { url \| null, expiresAt \| null, copyStatus }`                                                                     | 404 `attachment_not_found`                                                                                                     | `url` is non-null only when `copyStatus = copied`. Download TTL 5 min [NR].                                                                                                                                                                                                                                                                                                                                             | none                                                                                                                                                             |
| 26  | `POST /setup` and `GET /setup`                                                  | owner, admin (GET: any) | `{}`                                                                                                                                                                                                           | `InboxSetupState { status, step, failureCode, updatedAt }`: 200 when ready, 202 while provisioning                                       | 403, 503                                                                                                                       | Single-flight lease; resumable; §2.7                                                                                                                                                                                                                                                                                                                                                                                    | Chatwoot provisioning steps (§4.6)                                                                                                                               |
| 27  | `POST /webhooks/chatwoot/:webhookKey` (unscoped)                                | HMAC                    | raw bytes                                                                                                                                                                                                      | 200 `{}`                                                                                                                                 | 401, 404, 400, 403, 413, 503                                                                                                   | §5                                                                                                                                                                                                                                                                                                                                                                                                                      | receipt insert only                                                                                                                                              |
| 28  | `GET /integrations/chatwoot/instagram/landing` (unscoped; edge redirect target) | bound connect attempt   | `account_id` (int, required), `inbox_id` (int, optional), `error_type` (≤ 64, optional)                                                                                                                        | 302 to `APP_PUBLIC_URL` (CCR-E3) with `?connected=instagram` or `?connectError=<code>`                                                   | never JSON                                                                                                                     | §2.6                                                                                                                                                                                                                                                                                                                                                                                                                    | channel row (once)                                                                                                                                               |

**Not in §6.4 (proposed; CCR-R1):** `GET /workspaces` (shell workspace selector, FND), `GET /workspaces/:workspaceId/customers/:customerId/summary` (the §6.8 query key is keyed by customer), customer tag and note writes (doc 11 §6.2 tables have no routes), `POST …/attachments/:attachmentId/copy` (manual copy retry), and unscoped `GET /health/ready`.

### 2.1 Send (row 5)

```ts
// sketch — @repo/contracts (discriminated union; ids are uuids; limits are constants)
export const sendMessageInputSchema = z.discriminatedUnion('kind', [
  z.object({
    clientMessageId: z.uuid(),
    kind: z.literal('text'),
    text: z.string().min(1).max(MAX_TEXT_LENGTH),
  }),
  z.object({
    clientMessageId: z.uuid(),
    kind: z.literal('media'),
    uploadId: z.uuid(),
    caption: z.string().max(MAX_CAPTION_LENGTH).optional(),
  }),
  z.object({
    clientMessageId: z.uuid(),
    kind: z.literal('template'),
    templateName: z.string().min(1).max(512),
    language: z.string().min(2).max(12),
    bodyParams: z.array(z.string().max(1024)).max(10),
    headerUploadId: z.uuid().optional(),
  }),
]);
```

`MAX_TEXT_LENGTH = 4000`, `MAX_CAPTION_LENGTH = 1024`: **[NR]** SellerDesk policy placeholders; the channel limits must be checked against current Meta documentation before release (doc 03 §5.3 records that Chatwoot enforces none of them for WhatsApp or Instagram). One attachment per send in P0 (proposal; product to confirm).

Stored `abandoned` rows are shown to clients as `outboxStatus: 'failed'` with `failureCode: 'provider_unavailable'`, and `sending` rows that exceed the reconcile window are `failed` with `unknown_outcome` (§7). The retry route (§7.5) accepts both.

Request-path order (each step fails closed before the next):

1. Load the conversation scoped to the workspace (404). Load the channel status; `reauthorization_required` or `disconnected` gives 409 `channel_disconnected`.
2. Idempotency: look up `inbox_outbox (workspace_id, client_message_id)`. If found, compare `payloadHash` (SHA-256 of the canonical input). Same hash returns 200 with the stored result. Different hash returns 409 `duplicate_client_message`. No provider call either way.
3. Content checks. Text containing `{{` or `{%` is rejected with 422 `validation_failed` (`fields.text`) — **interim default** until S16 proves an escape that renders identically on both channels (§4.5). Media: channel and type checks (§2.5). Template: approved and language match, and parameter count (`template_not_approved` / `template_params_invalid`, doc 17).
4. Window (text and media only): `evaluateWindow(conversation, now, marginSeconds)` from doc 15. `expired` gives 409 `window_expired` with no outbox row. Template sends are not window-gated (doc 03 §5.2).
5. Rate limits (§7.4): 429 `rate_limited` with `Retry-After`, no row.
6. Insert the outbox row in state `pending` (unique key; on conflict re-read and apply step 2). Record `baseline_message_ref` = the conversation's highest known provider message id.
7. Compare-and-set `pending → sending`, then `sendMessage` through the port with an 8 s budget (§4.1).
8. Outcome (§7.2): `sent` → 201; ambiguous → 202 with `outboxStatus: 'sending'`; definitive failure → outbox `failed`, placeholder message `failed`, and the error envelope.

```ts
// sketch — SendMessageResult
type SendMessageResult = {
  clientMessageId: string;
  outboxStatus: 'pending' | 'sending' | 'sent' | 'failed' | 'abandoned';
  failureCode:
    | 'provider_unavailable'
    | 'provider_rejected'
    | 'channel_disconnected'
    | 'rate_limited'
    | 'window_expired'
    | 'unknown_outcome'
    | null;
  message: InboxMessage | null;
};
```

### 2.2 Customer summary (row 12) and zero-state

```ts
// sketch — CustomerSummary (field sources in brackets)
type CustomerSummary = {
  customerId: string | null; // [customers] null = not linked: UI shows "Add customer details"
  displayName: string; // [customers.display_name] else conversation contact name else channel handle
  handle: string | null; // [channel] Instagram username; never a phone number
  avatarUrl: string | null; // [SellerDesk-copied avatar only; open question]
  contact: { phone: string | null; email: string | null; location: string | null }; // [customers only]
  customerSince: string | null; // [customers.created_at] proposal; product to confirm (doc 18a §1)
  stats: { orderCount: number; totalSpentMinor: number; currency: 'INR' }; // [CustomerOrdersSource]; zero: 0, 0
  tags: { id: string; name: string }[]; // [customer_tags]; zero: []
  recentOrders: {
    id: string;
    number: string;
    status: string;
    totalMinor: number;
    placedAt: string;
  }[]; // ≤ 3; zero: []
  notes: { id: string; body: string; authorName: string; createdAt: string }[]; // latest 20; zero: []
};
```

- Contact phone and email come **only** from `customers` (D16). Chatwoot contact email and phone are never read into the projection (§6.4).
- `CustomerOrdersSource` is a port injected by `app.ts`. Until the orders module exists, its default returns zero orders. The inbox module never imports orders (doc 11 §5).
- No customer-level outstanding-balance field (doc 18a §2 row 17; AGENTS.md §8).
- A conversation with no `customer_channel_identities` row returns `customerId: null` and a derived `displayName`; it never auto-creates a customer (D16).

### 2.3 WhatsApp connect, complete (rows 16–17; path A, doc 10 D12, doc 11 F4)

- **Start.** Generate `state` (32 random bytes, base64url); persist `sha256(state)` with `expires_at = now + 15 min` on a `connecting` channel row (`inbox_channels`, CCR-T1 notes). Return the public app and configuration ids (CCR-E4).
- **Complete.** Verify `sha256(state)` and expiry. Call the port `completeWhatsAppConnect` → Chatwoot `POST /api/v1/accounts/:acc/whatsapp/authorization` with `code`, `waba_id`, `phone_number_id` (doc 04 §4.3; doc 03 §2.2). Consume the state **only on success**, so a 503 can be retried with the same state until TTL.
- **Result.** Upsert `inbox_channels` (status `connected`, or `reauthorization_required` when inbox JSON reports it). Chatwoot can return success while webhook registration failed (doc 03 §2.2 step 4; S6), so the status is re-read from the inbox JSON. Then add every active member identity to the inbox with K8 (add-only, §4.7), apply the D21 settings with PATCH, and publish `inbox.channel.status_changed`.
- **Path B.** `POST …/whatsapp/manual/preview` and `…/manual/connect` belong to doc 17. Never set `provider_config.source = embedded_signup` on manual creates (doc 10 D12; doc 03 G4).
- **Reasons.** Chatwoot 422 mapped to `provider_rejected` with `reason`: `number_in_use` (global phone uniqueness, doc 04 §5.2; S25), `code_exchange_failed`, `waba_mismatch`; anything else is `validation`.

### 2.4 Quick replies (rows 20–23)

Canned responses are Chatwoot-owned with no table (D4). `QuickReply.id` is set to `shortCode` so no Chatwoot numeric id reaches the client (doc 11 §2 trust boundary). Assumption to verify: Chatwoot short codes are unique per account [NR]. If not, a conflict on write returns 422 `validation_failed`. Alternative (SellerDesk id table) is CCR-R2. RBAC: reads are any member; writes are owner or admin (D17). Variable expansion is done in SellerDesk before send, never by Chatwoot Liquid (D17).

### 2.5 Attachments (rows 24–25)

- **Upload.** The API stages `inbox_attachment_uploads` (CCR-T1) and returns a Supabase Storage signed upload URL under `{workspaceId}/outbound/{uploadId}` (private bucket, `INBOX_ATTACHMENTS_BUCKET`). The client PUTs bytes directly.
- **Verify at send, not trusted at upload.** The send step reads the object's metadata (size) and the first 16 bytes (magic number). Size above the declared or channel limit gives 413 `attachment_too_large`; a magic-number mismatch gives 415 `attachment_type_unsupported`. Verified rows are marked `verified` and consumed on send.
- **Channel limits.** Per-channel constants, all **[NR]** placeholders until checked against current Meta documentation (doc 03 §5.3 says Chatwoot does not enforce them for these channels):

| Kind     | WhatsApp types (P0)                    | Instagram types (P0)                          | Max bytes (placeholder) |
| -------- | -------------------------------------- | --------------------------------------------- | ----------------------- |
| image    | `image/jpeg`, `image/png`              | same                                          | 5 MiB WA · 8 MiB IG     |
| video    | `video/mp4`                            | same                                          | 16 MiB WA · 25 MiB IG   |
| audio    | `audio/mpeg`, `audio/ogg`, `audio/mp4` | same                                          | 16 MiB WA · 25 MiB IG   |
| document | `application/pdf` (WhatsApp only)      | not supported in P0 (product decision; OQ-15) | 100 MiB WA              |

- **Read.** `GET …/url` checks membership, then returns a Storage signed read URL (TTL 5 min [NR]) built from the stored `storage_path` only. Client-supplied paths are never used.

### 2.6 Instagram landing (row 28)

Preconditions: the edge rewrite (doc 10 D12, D15; doc 03 §12 option 1) maps the four Chatwoot landing path shapes (doc 03 §12 table) to this route and keeps the rest of `/app/*` blocked. **[S11]** must prove the redirect returns to SellerDesk with the query parameters intact.

1. Parse `account_id`, optional `inbox_id`, optional `error_type`. Any malformed value gives 302 `?connectError=invalid_request`.
2. Map `account_id` to a workspace through `inbox_provider_accounts.provider_account_ref` (unique). Unknown account gives 302 `?connectError=unknown_account` (no detail).
3. If `error_type` is present or `inbox_id` is missing, give 302 `?connectError=instagram_failed`. No state change.
4. Find the workspace's pending Instagram connect attempt (`connecting`, unexpired). None gives 302 `?connectError=no_pending_attempt`.
5. Through the port (`listChannels`, service token), find the inbox with `inbox_id`. It must be an Instagram inbox; otherwise 302 `?connectError=not_instagram`.
6. Upsert the channel as `connected` (once, keyed by provider inbox ref), add member identities (K8), apply D21, consume the attempt, publish. Replays return the same redirect.
7. 302 to `APP_PUBLIC_URL` with `?connected=instagram`.

Trust model: no session exists on this route. Authority comes from a Chatwoot-created inbox id under a mapped account id plus an open attempt. An attacker can only link an inbox that Chatwoot already created for that account. **Open:** two concurrent Instagram connects in one workspace are ambiguous (step 4 picks the newest attempt) — see open questions.

### 2.7 Setup (row 26)

- Gate: the feature gate (§1.3) and owner or admin for POST. `GET` returns the state to any member.
- Single-flight: a lease on the `inbox_provider_accounts` row (`provisioning_lease_until`, 60 s, renewed per step). A concurrent POST returns 202 with the current step.
- Idempotent: `status = ready` returns 200 with no provider call. Otherwise it resumes from the persisted step (§4.6). A failure persists `failureCode` and returns 503 (provider) or 422 (`provider_rejected`).

### 2.8 Cursors and the `sort_at` basis

`Cursor` is `base64url(JSON)` of `{ t, id }`. `t` is an ISO timestamp and `id` a UUID. Invalid input gives 422 `validation_failed` (`fields.cursor`). Conversation keyset uses `sort_at` = last public message time, falling back to `created_at` when no public message exists (doc 10 D10; CCR-D2). Timeline uses `occurredAt`. Cursors stay stable under inserts (doc 11 §7.3). Each list item carries its window as `WindowInfo` (`{ state, expiresAt }`, doc 11 §6.6); clients display it and never compute it (doc 11 §7.4).

---

## 3. Provider port

The port is the only seam between `modules/inbox/**` and Chatwoot. Method names are the §6.12 names; `downloadAttachment` is added (CCR-P1). Rules: every method takes `workspaceId` (tenancy, doc 11 §7.1); provider references are opaque strings; commands take an explicit `ProviderActor` (D3); the port never returns credentials, `pubsub_token` or secret material.

### 3.1 Interface (sketch)

```ts
// sketch — modules/inbox/provider/inboxProvider.ts
export type ProviderActor =
  | { kind: 'member'; memberId: string } // command runs with that member's agent identity (D3)
  | { kind: 'service' }; // administrative reads, provisioning, reconciliation

export interface InboxProvider {
  // provisioning and identities (§4.6, §4.7)
  provisionWorkspace(input: {
    workspaceId: string;
    workspaceName: string;
  }): Promise<ProvisionedAccount>;
  ensureMemberIdentity(input: {
    workspaceId: string;
    memberId: string;
    displayName: string;
  }): Promise<ProviderIdentity>;
  revokeMemberIdentity(input: { workspaceId: string; memberId: string }): Promise<void>;
  // channels (§2.3, §2.6)
  startChannelConnect(input: {
    workspaceId: string;
    channelType: ChannelType;
    reconnectInboxRef?: string;
  }): Promise<ChannelConnectStart>;
  completeWhatsAppConnect(input: {
    workspaceId: string;
    code: string;
    wabaId: string;
    phoneNumberId: string;
    reconnectInboxRef?: string;
  }): Promise<ProviderChannel>;
  listChannels(input: { workspaceId: string }): Promise<ProviderChannel[]>;
  getChannelHealth(input: {
    workspaceId: string;
    providerInboxRef: string;
  }): Promise<ChannelHealth>;
  disconnectChannel(input: { workspaceId: string; providerInboxRef: string }): Promise<void>;
  registerWebhook(input: {
    workspaceId: string;
    url: string;
    subscriptions: readonly string[];
  }): Promise<RegisteredWebhook>;
  // conversations and messages
  listConversations(input: {
    workspaceId: string;
    page: number;
  }): Promise<ProviderPage<ProviderConversationSnapshot>>;
  getConversation(input: {
    workspaceId: string;
    providerConversationRef: string;
  }): Promise<ProviderConversationSnapshot>;
  listMessages(input: {
    workspaceId: string;
    providerConversationRef: string;
    afterRef?: string;
    beforeRef?: string;
  }): Promise<ProviderMessageSnapshot[]>;
  sendMessage(command: ProviderSendCommand, actor: ProviderActor): Promise<ProviderMessageSnapshot>;
  retryMessage(
    input: { workspaceId: string; providerConversationRef: string; providerMessageRef: string },
    actor: ProviderActor
  ): Promise<ProviderMessageSnapshot>;
  setConversationStatus(
    input: {
      workspaceId: string;
      providerConversationRef: string;
      status: 'open' | 'resolved' | 'pending' | 'snoozed';
    },
    actor: ProviderActor
  ): Promise<ProviderConversationSnapshot>;
  assignConversation(
    input: { workspaceId: string; providerConversationRef: string; assigneeRef: string | null },
    actor: ProviderActor
  ): Promise<ProviderConversationSnapshot>; // P1
  setPriority(
    input: { workspaceId: string; providerConversationRef: string; priority: Priority | null },
    actor: ProviderActor
  ): Promise<ProviderConversationSnapshot>; // P1
  setLabels(
    input: { workspaceId: string; providerConversationRef: string; labels: string[] },
    actor: ProviderActor
  ): Promise<string[]>; // P1
  // catalogues
  listTemplates(input: {
    workspaceId: string;
    providerInboxRef: string;
  }): Promise<ProviderTemplate[]>;
  listCannedResponses(input: { workspaceId: string }): Promise<ProviderCannedResponse[]>;
  upsertCannedResponse(input: {
    workspaceId: string;
    providerCannedRef: string | null;
    shortCode: string;
    content: string;
  }): Promise<ProviderCannedResponse>;
  deleteCannedResponse(input: { workspaceId: string; providerCannedRef: string }): Promise<void>;
  // inbound and media
  verifyAndParseWebhook(input: {
    webhookKey: string;
    rawBody: Uint8Array;
    signature: string | undefined;
    timestamp: string | undefined;
    nowSeconds: number;
  }): Promise<VerifiedWebhook>;
  downloadAttachment(input: {
    workspaceId: string;
    providerConversationRef: string;
    providerMessageRef: string;
    providerAttachmentRef: string;
  }): Promise<AttachmentBytes>; // CCR-P1
}
```

Types not spelled out in this sketch (`ProviderPage`, `ProviderSendCommand`, `AttachmentBytes`, and similar) are module-internal and are defined beside the port. `VerifiedWebhook` is `{ workspaceId: string; event: ProviderEvent | null }`. `null` means a verified delivery of an unsubscribed event type. The receiver (§5) stores only `event`.

### 3.2 Normalised `ProviderEvent` shapes (six)

Allowlist construction: each shape carries only the fields below. Anything not listed (contact email, phone, custom attributes, `contact_inbox`, channel secrets) is dropped during normalisation, so it cannot reach `inbox_webhook_events`. The denylist in §5.3 is a second, independent check.

```ts
// sketch — modules/inbox/provider/providerEvents.ts
type ProviderEventBase = {
  workspaceId: string;
  idempotencyKey: string; // §6.9 keys, with payload hash (CCR-D1)
  payloadHash: string; // SHA-256 of canonical normalised JSON
};
type ConversationEvent<
  T extends 'conversation.created' | 'conversation.updated' | 'conversation.status_changed',
> = ProviderEventBase & {
  providerEventType: T;
  conversation: ProviderConversationSnapshot;
  changedAttributes: string[];
}; // changedAttributes informational only (doc 02 §7.9)
type MessageEvent<T extends 'message.created' | 'message.updated'> = ProviderEventBase & {
  providerEventType: T;
  providerConversationRef: string;
  message: ProviderMessageSnapshot;
};
type ContactEvent = ProviderEventBase & {
  providerEventType: 'contact.updated'; // also produced by contact_created (doc 02 §7.2)
  contact: { providerContactRef: string; displayName: string | null; identifier: string | null };
};
export type ProviderEvent =
  | ConversationEvent<'conversation.created'>
  | ConversationEvent<'conversation.updated'>
  | ConversationEvent<'conversation.status_changed'>
  | MessageEvent<'message.created'>
  | MessageEvent<'message.updated'>
  | ContactEvent;

type ProviderConversationSnapshot = {
  providerConversationRef: string; // display id as string (doc 02 §7.4 `id`)
  providerInboxRef: string;
  channelType: 'whatsapp' | 'instagram';
  status: 'open' | 'pending' | 'snoozed' | 'resolved' | null; // null = unrecognised value: keep the stored status
  priority: 'low' | 'medium' | 'high' | 'urgent' | null;
  assigneeRef: string | null;
  labels: string[];
  providerContactRef: string | null;
  waitingSince: string | null; // 0 normalised to null (doc 02 §11.2 item 7)
  firstReplyAt: string | null;
  lastActivityAt: string;
  lastMessageAt: string | null;
  snoozedUntil: string | null;
  canReply: boolean;
  providerUpdatedAt: string; // ISO string with microseconds: monotonic guard (D5.7)
  createdAt: string;
};
type ProviderMessageSnapshot = {
  providerMessageRef: string; // global message id, not display id (doc 02 §7.4)
  direction: 'incoming' | 'outgoing'; // from string `message_type`
  isPrivate: boolean;
  senderKind: 'contact' | 'agent' | 'native_app' | 'none';
  senderRef: string | null;
  content: string | null; // stored after Liquid; never logged
  contentType: string;
  status: 'sent' | 'delivered' | 'read' | 'failed' | null;
  failedReason: string | null; // catalogue value only; raw provider text is not stored
  correlationKey: string | null; // content_attributes.sellerdesk_client_message_id (S15)
  isExternalEcho: boolean; // outgoing, no sender, content_attributes.external_echo (R19)
  attachments: {
    providerAttachmentRef: string;
    fileType: string;
    declaredSizeBytes: number | null;
  }[];
  createdAt: string;
};
```

### 3.3 Typed errors and HTTP mapping

```ts
// sketch — modules/inbox/provider/providerErrors.ts (no provider body text is carried in any error)
export class ProviderUnavailable extends Error {
  readonly kind = 'ProviderUnavailable';
  constructor(
    readonly cause:
      'timeout' | 'network' | 'upstream_5xx' | 'identity_rejected' | 'contract_mismatch'
  ) {
    super(cause);
  }
}
export class ProviderRejected extends Error {
  readonly kind = 'ProviderRejected';
  constructor(
    readonly reason:
      | 'number_in_use'
      | 'code_exchange_failed'
      | 'waba_mismatch'
      | 'template_rejected'
      | 'validation'
      | 'not_permitted'
      | 'unknown'
  ) {
    super(reason);
  }
}
export class ChannelDisconnected extends Error {
  readonly kind = 'ChannelDisconnected';
}
export class RateLimited extends Error {
  readonly kind = 'RateLimited';
  constructor(
    readonly source: 'provider_throttle' | 'flood_guard' | 'sellerdesk_budget',
    readonly retryAfterSeconds: number | null
  ) {
    super(source);
  }
}
export class NotFound extends Error {
  readonly kind = 'NotFound';
  constructor(
    readonly resource:
      'conversation' | 'message' | 'inbox' | 'canned_response' | 'attachment' | 'account'
  ) {
    super(resource);
  }
}
```

| Port error                                                                             | API response                                                                                                    | Notes                                                                           |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `ProviderUnavailable` (`timeout`, `network`, `contract_mismatch`, `identity_rejected`) | 503 `provider_unavailable`                                                                                      | `identity_rejected` also sets the identity or channel health to `error` (§4.5). |
| `ProviderUnavailable` (`upstream_5xx`)                                                 | 502 `provider_unavailable`                                                                                      | Doc 11 §6.5 allows 502 or 503.                                                  |
| `ProviderRejected`                                                                     | 422 `provider_rejected`                                                                                         | `message` is a fixed sentence per reason; no provider text.                     |
| `ChannelDisconnected`                                                                  | 409 `channel_disconnected`                                                                                      |                                                                                 |
| `RateLimited`                                                                          | 429 `rate_limited`                                                                                              | `Retry-After` set when `retryAfterSeconds` is not null.                         |
| `NotFound`                                                                             | 404 `conversation_not_found` / `message_not_found` / `channel_not_found` / `attachment_not_found` / `not_found` | `canned_response` and `account` map to `not_found` (CCR-E2).                    |

Background loops do not map these to HTTP. They treat `ProviderUnavailable` and `RateLimited` as "retry later" and `ProviderRejected` as a terminal recorded failure (§6, §8).

---

## 4. Chatwoot adapter (`modules/integrations/chatwoot/**`)

### 4.1 Client

- One `request(principal, method, endpointKey, path, options)` function. `endpointKey` is the §4.4 identifier (for example `CV6`) and is the only endpoint label used in logs and metrics.
- Auth: `Authorization: Bearer <token>` on every call (user, member and service tokens on the Application API; platform token on the Platform API). The legacy `api_access_token` header (doc 04 §2.1) is not used; a contract test pins Bearer on the pinned tag (§11).
- Paths are built only by typed helpers from numeric ids that were validated at the boundary. No caller-supplied path fragments.
- Timeouts through `AbortSignal.timeout(...)`: reads 5 s, sends 8 s, provisioning 10 s, attachment download 15 s. Values are [NR] until S8 and S13 measure them.
- Redirects: `redirect: 'error'` for API calls. Attachment downloads follow the §4.9 allowlist.
- Response size cap 2 MiB for JSON bodies (a 25-item conversation page is well under this) [NR].
- Retries: **GET only**, at most 2 retries (3 attempts) on timeout, network error, 5xx, or 429. Backoff `250 ms × 2^n` with full jitter; a 429 `retry_after` is honoured only when ≤ 2 s. **No adapter-level retry for any non-GET call.** Provisioning steps are idempotent by design and are resumed by the state machine (§4.6), not by the client.
- Logs and metrics: `endpointKey`, status, duration, `requestId`. Never the URL with ids in it, never the body, never the token.

### 4.2 Budgets

Chatwoot's Rack::Attack counts all SellerDesk egress as one IP bucket (3000/min by default; doc 04 §7.1). Background work is capped so that interactive traffic keeps headroom.

| Scope                     | Default                                     | Used by                                                          | Enforcement                                                     |
| ------------------------- | ------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------- |
| Background, aggregate     | `INBOX_RECONCILE_BUDGET_PER_MIN` = 600 (D6) | reconciler, channelHealth, drain parent fetches, copier re-reads | Counter row per (scope, minute) in `inbox_call_budget` (CCR-T2) |
| Background, per workspace | 120 per minute [NR]                         | same                                                             | Counter row per (workspace, minute)                             |

- Background tokens are **reserved in chunks of at most 10** per upsert, and unused tokens are not carried into the next tick. This keeps the DB write rate far below the call rate.
- Budget exhaustion in a background loop means "stop for this minute and resume from the persisted watermark". It is not an error and records `inbox.provider.budget_used{scope}`.
- Interactive traffic has no aggregate counter in P0. Reads are bounded by pagination, the 10-second cache on counts (route 2) and the pilot gate `INBOX_ENABLED_WORKSPACES`. Sends are limited per conversation and per workspace (§7.4). An aggregate interactive ceiling is open question OQ-4.

### 4.3 Tolerant response validation and drift

- Each endpoint has a Zod schema built with `z.looseObject` (unknown keys ignored). Only fields the projection needs are required. Optional fields in doc 04 (for example `priority`, `waiting_since`) are nullable.
- An unknown enum value (for example a new conversation status) becomes `null` in the snapshot, and the handler keeps the stored value (§3.2).
- A schema failure throws `ProviderUnavailable('contract_mismatch')`. Logs carry the failing field path only, never the value.
- Drift: the reconciler (§9) compares fetched snapshots with the projection and increments `inbox.reconcile.drift_found{kind}`, with `kind` ∈ `conversation_missing`, `status`, `assignee`, `labels`, `message_missing`, `delivery_status`, `last_activity`. It then applies the snapshot through the same monotonic write path as webhooks.

### 4.4 Endpoint usage (port method → doc 04 matrix)

| Port method                        | Chatwoot call (doc 04 ID)                                                                                                                                    | Principal                                                           | Adapter retry | Timeout |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- | ------------- | ------- |
| `provisionWorkspace`               | A1 `POST /platform/api/v1/accounts`; resume by A4 `GET /platform/api/v1/accounts` matched on stored name                                                     | platform                                                            | GET only (A4) | 10 s    |
| `ensureMemberIdentity`             | B1 `POST /platform/api/v1/users`; B4 token read; B5 `POST …/account_users` (`agent`); K8 `POST /api/v1/accounts/:id/inbox_members` (add) per connected inbox | platform, then service admin                                        | none          | 10 s    |
| `revokeMemberIdentity`             | B7 `DELETE /platform/api/v1/accounts/:id/account_users/destroy`; K10 `DELETE /inbox_members/destroy` (cleanup)                                               | platform, then service admin                                        | none          | 10 s    |
| `startChannelConnect` (Instagram)  | `POST /api/v1/accounts/:id/instagram/authorization` (doc 03 §2; admin)                                                                                       | service admin                                                       | none          | 8 s     |
| `completeWhatsAppConnect` (path A) | `POST /api/v1/accounts/:id/whatsapp/authorization` (doc 03 §2.2; admin); status re-read via K1                                                               | service admin                                                       | none          | 8 s     |
| `listChannels`                     | K1 `GET /api/v1/accounts/:id/inboxes`                                                                                                                        | service admin                                                       | GET           | 5 s     |
| `getChannelHealth`                 | K1 `GET /inboxes/:id` (`reauthorization_required` flag, doc 03 C11)                                                                                          | service admin                                                       | GET           | 5 s     |
| `disconnectChannel`                | K7 `DELETE /inboxes/:id` (asynchronous on Chatwoot)                                                                                                          | service admin                                                       | none          | 8 s     |
| `registerWebhook`                  | H1 `POST /webhooks`; recovery H2 `GET /webhooks`                                                                                                             | service admin                                                       | GET (H2)      | 10 s    |
| `listConversations`                | CV1 `GET /conversations?status=all&page=N` (25 per page; reconciler only)                                                                                    | service admin                                                       | GET           | 5 s     |
| `getConversation`                  | CV6 `GET /conversations/:display_id`                                                                                                                         | service admin                                                       | GET           | 5 s     |
| `listMessages`                     | M1 `GET /conversations/:cid/messages` with `after` and/or `before`                                                                                           | service admin                                                       | GET           | 5 s     |
| `sendMessage`                      | M2 JSON (text, template); M4 multipart (media)                                                                                                               | member                                                              | none          | 8 s     |
| `retryMessage`                     | M9 `POST …/messages/:id/retry` (only when Chatwoot reports `failed`)                                                                                         | member                                                              | none          | 8 s     |
| `setConversationStatus`            | CV10 `POST …/toggle_status`                                                                                                                                  | member                                                              | none          | 8 s     |
| `assignConversation` (P1)          | CV9 `POST …/assignments`                                                                                                                                     | member                                                              | none          | 8 s     |
| `setPriority` (P1)                 | CV11 `POST …/toggle_priority`                                                                                                                                | member                                                              | none          | 8 s     |
| `setLabels` (P1)                   | CV12 `GET` then `POST …/labels` (replace-all; one compare retry on mismatch)                                                                                 | member                                                              | GET only      | 5 s     |
| `listTemplates`                    | K12 `GET /inboxes/:id/message_templates` (WhatsApp only)                                                                                                     | service admin                                                       | GET           | 5 s     |
| `listCannedResponses`              | G1 `GET /canned_responses` (no Chatwoot policy; D17 gates writes in SellerDesk)                                                                              | service admin                                                       | GET           | 5 s     |
| `upsertCannedResponse`             | G1 `POST /canned_responses` or `PATCH /canned_responses/:id`                                                                                                 | service admin                                                       | none          | 8 s     |
| `deleteCannedResponse`             | G1 `DELETE /canned_responses/:id`                                                                                                                            | service admin                                                       | none          | 8 s     |
| `verifyAndParseWebhook`            | none (local HMAC over raw bytes; doc 02 §7.6)                                                                                                                | none                                                                | n/a           | n/a     |
| `downloadAttachment` (CCR-P1)      | M1 single-message re-read (§8.1), then GET of the fresh attachment URL (§4.9)                                                                                | service admin; unauthenticated egress only to allowlisted CDN hosts | 1 retry       | 15 s    |

The channel path B (`…/whatsapp/manual/preview` and `…/manual/connect`, K3) is owned by doc 17 and is not a port method in P0.

### 4.5 Error mapping (Chatwoot signal → port error)

| Chatwoot signal                                                                               | Port error                                      | Side effect                                                                      |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------- |
| Transport timeout or abort                                                                    | `ProviderUnavailable('timeout')`                | none                                                                             |
| DNS, TLS or connection failure                                                                | `ProviderUnavailable('network')`                | none                                                                             |
| 401 (`Invalid access_token`, `Account is suspended`, `Non permissible resource`; doc 04 §7.4) | `ProviderUnavailable('identity_rejected')`      | identity health `error`; `inbox.channel.status_changed` if a channel is affected |
| 403                                                                                           | `ProviderRejected('not_permitted')`             | none                                                                             |
| 404 (`Resource could not be found`)                                                           | `NotFound` for the call's resource              | none                                                                             |
| 422 whose message contains `Too many messages` (flood guard; S10)                             | `RateLimited('flood_guard', 60)`                | none                                                                             |
| 422 WhatsApp phone already registered (S25)                                                   | `ProviderRejected('number_in_use')`             | none                                                                             |
| 422 other, with a template-related attribute                                                  | `ProviderRejected('template_rejected')`         | none                                                                             |
| 422 other                                                                                     | `ProviderRejected('validation')`                | none                                                                             |
| 429 (`retry_after`)                                                                           | `RateLimited('provider_throttle', retry_after)` | none                                                                             |
| 5xx                                                                                           | `ProviderUnavailable('upstream_5xx')`           | none                                                                             |
| 2xx with schema mismatch                                                                      | `ProviderUnavailable('contract_mismatch')`      | `inbox.provider.calls{status}`                                                   |

A message that Chatwoot later marks `failed` (for example, a closed WhatsApp window; doc 03 R2) is not an HTTP error. It arrives as message state through a webhook or reconcile (§6, §9).

### 4.6 Provisioning (resumable state machine)

The state is `inbox_provider_accounts.provisioning_step` (`ProvisioningStep` enum, CCR-T1) plus a lease `provisioning_lease_until` (60 s, renewed per step; CCR-T1). Each step reads the persisted step, skips if complete, runs one idempotent action, and persists the new step with compare-and-set (`WHERE provisioning_step = <previous>`). A concurrent `POST …/inbox/setup` gets 202 with the current step (§2.7).

| Step (`ProvisioningStep`) | Doc 04 §10                            | Action                                                                                                                    | Resume rule                                                                                                                                                                                                     |
| ------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account_created`         | Step 1                                | A1 create; persist `id`                                                                                                   | A4 lookup by stored name before any create. After a lost response with no match, create again: the only duplicate risk is an orphan account, mitigated by the lease and a workspace-UUID suffix in the name [I] |
| `service_identity_ready`  | Step 2                                | B1 create; persist `id` and encrypted token (§4.7)                                                                        | B1 returns the existing record for the app-owned alias (N11)                                                                                                                                                    |
| `service_admin_ready`     | Steps 3–4                             | B5 with `role: administrator`; verify with B10 `GET /agents`                                                              | B5 is an upsert; the read is safe                                                                                                                                                                               |
| `webhook_ready`           | Step 5                                | Generate `webhook_key` (32 random bytes, base64url) before the call; H1 create; persist `webhook_id` and encrypted secret | Duplicate URL returns 422: recover with H2 `GET /webhooks`, which returns the secret                                                                                                                            |
| `ready`                   | Step 9 (checks as tests, not runtime) | none                                                                                                                      | Setup is complete. Channel connects (§2.3, §2.6) pin settings per inbox (step 7)                                                                                                                                |

Per channel inbox (step 7), at connect time: K6 `PATCH /inboxes/:id` with the D21 values `lock_to_single_conversation: true`, `allow_messages_after_resolved: true`, `greeting_enabled: false`, `working_hours_enabled: false`, `enable_auto_assignment: false`, `csat_survey_enabled: false`. The PATCH is idempotent.

Member sync (step 8) runs when a member joins a `ready` workspace and when a channel becomes connected. It uses K8 **add** only. Doc 04 §10 step 8(c) uses K9 (`PATCH /inbox_members/update`), which replaces the whole member list and can remove members that another writer added. This spec corrects that step (DC-1, below).

The Chatwoot API inbox (step 6b, K2) is not used in P0, because channel inboxes are created by the WhatsApp and Instagram flows. Member notification mail is suppressed by the identity flow (S12). Until S12 is confirmed, member provisioning is gated (OQ-2).

### 4.7 Identities and token handling

- Kinds: one `service` identity per workspace and one `member` identity per (workspace, member) (D3). Stored in `inbox_agent_identities` (`token_enc`, `key_id`, `kind`; §6.2).
- Encryption: AES-256-GCM with a fresh 12-byte IV per write and authentication data `workspaceId|kind|memberId-or-service`. The key comes from `INBOX_SECRETS_ENCRYPTION_KEY`, and `INBOX_SECRETS_KEY_ID` is stored with each ciphertext. Decryption happens only inside the adapter. Tokens are never returned by any route or logged.
- Member aliases: Chatwoot user emails are SellerDesk-owned aliases (for example `member-<uuid>@<internal-domain>` [NR]), never a member's real address. This avoids the foreign-email 401 (N11) and any invitation mail.
- Token rotation (B8, `POST /api/v1/profile/reset_access_token`) is not used in P0. It is a manual runbook step after a suspected leak, and is blocked on S21.
- Revocation (doc 04 §10, "Revocation"): B7 removes the member from the Chatwoot account and K10 removes inbox memberships. The local identity row is then marked `revoked_at` and `token_enc` is cleared. The Chatwoot user row remains (doc 04 §3.5). After B7 the token has no membership in the workspace's account.

### 4.8 Message creation (send shapes)

| Kind                   | Request                                                                                                                                                                | Required and forbidden fields                                                                                                                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text` (M2 JSON)       | `POST /api/v1/accounts/:id/conversations/:displayId/messages` with `{ content, private: false, content_attributes: { sellerdesk_client_message_id } }`                 | Required: correlation key. Forbidden: `source_id` (D14: makes the message record-only on WhatsApp and Instagram), `echo_id` (not persisted), `sender_type` and `sender_id` (D14). `message_type` is omitted (outgoing). |
| `media` (M4 multipart) | Same path, multipart: `content` (caption, WhatsApp only in P0), one `attachments[]` file streamed from Storage, and `content_attributes[sellerdesk_client_message_id]` | Multipart key format and round-trip are [NR] until S15 covers multipart. Instagram media has no caption in P0 (OQ-6).                                                                                                   |
| `template` (M2 JSON)   | As `text`, plus top-level `template_params: { name, namespace, language, processed_params: { body: {"1": "<v>"}, … } }` (doc 03 §7.4, C4)                              | Only after the approved-template check in §2.1 step 3 (R3). Template parameter values are also Liquid-rendered (doc 02 §6.6), so the `{{`/`{%` rejection applies to parameter values too.                               |

- **Correlation.** The value is the outbox `client_message_id` (UUID). It round-trips into `message_created` (S15). If the webhook arrives before the send response is written, the webhook handler sets `inbox_outbox.provider_message_ref` only when it is null (compare-and-set). The send handler does not overwrite a value it did not set.
- **Liquid (S16).** Until S16 proves an escape that renders identically on both channels, any seller text or template parameter containing `{{` or `{%` is rejected with 422 `validation_failed`. Backtick code spans are not used because they change the rendered output.
- **No automatic re-create.** A timed-out or ambiguous send is reconciled by reading the conversation window (§7.3), never by sending again (D14).

### 4.9 Egress for attachment downloads

- Allowed hosts: the `CHATWOOT_BASE_URL` host (Active Storage URLs) and the Meta CDN hosts used by Instagram and WhatsApp media [NR; the list is confirmed in S11 and the channel spikes].
- The bearer token is sent only to the `CHATWOOT_BASE_URL` host. Redirects are followed manually, at most 3 hops, and only to allowlisted hosts. Private-network and link-local destinations are rejected by the allowlist. DNS-rebinding exposure is an accepted residual risk (AR-2).
- Maximum inbound size 25 MiB (proposal; Chatwoot allows 40 MB by default, doc 04 §7.5) [NR]. Downloads stream to Storage without buffering the whole file in memory.

---

## 5. Webhook receiver (`POST /webhooks/chatwoot/:webhookKey`)

### 5.1 Algorithm (D5, doc 02 §11.2)

Runs with no session, no `requireAuth` and no `requireWorkspace`. Each step stops the request on failure. No body content is logged on any path.

| Step | Check                                                                                                                                                                                                                                                                                | On failure                                                                                                                  | Metric (`inbox.webhook.rejected{reason}`)          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 1    | `webhookKey` matches `^[A-Za-z0-9_-]{32,64}$`; look up `inbox_provider_accounts` by `webhook_key` (unique)                                                                                                                                                                           | 404 `not_found`                                                                                                             | `unknown_key`                                      |
| 2    | Workspace is in `INBOX_ENABLED_WORKSPACES` and the account status is active                                                                                                                                                                                                          | 404 `not_found` (no processing, no receipt)                                                                                 | `disabled`                                         |
| 3    | `Content-Length` ≤ 512 KiB if present; read the bytes with a running cap of 512 KiB                                                                                                                                                                                                  | 413 `payload_too_large`                                                                                                     | `too_large`                                        |
| 4    | `Content-Type` starts with `application/json`                                                                                                                                                                                                                                        | 400 `malformed_request`                                                                                                     | `content_type`                                     |
| 5    | `X-Chatwoot-Signature` is `sha256=` plus 64 hex characters; `X-Chatwoot-Timestamp` is integer seconds; HMAC-SHA256 over `"<timestamp>." + rawBytes` with the workspace secret (decrypted in the adapter, §4.7); constant-time compare with `timingSafeEqual` on equal-length buffers | 401 `unauthorized`                                                                                                          | `signature`                                        |
| 6    | `abs(now − timestamp) ≤ INBOX_WEBHOOK_REPLAY_WINDOW_SECONDS` (default 300)                                                                                                                                                                                                           | 401 `unauthorized`                                                                                                          | `stale`                                            |
| 7    | Parse JSON with `z.looseObject`. Malformed JSON or a missing `account.id` gives 400; `account.id` not equal to `provider_account_ref` gives 403 `forbidden`                                                                                                                          | 400 or 403                                                                                                                  | `payload` / `account_mismatch`                     |
| 8    | `event` is one of the seven subscribed names (doc 02 §11.2 item 1)                                                                                                                                                                                                                   | 200 `{}` with `event: null` (verified, ignored)                                                                             | `unsubscribed` (counted as received, not rejected) |
| 9    | Redact (§5.3), then normalise to `ProviderEvent` (§3.2) with the payload hash                                                                                                                                                                                                        | 400 `malformed_request` for a subscribed event that does not normalise                                                      | `normalise`                                        |
| 10   | Insert `inbox_webhook_events` (`status = pending`, `next_attempt_at = now()`) `ON CONFLICT (workspace_id, idempotency_key) DO NOTHING`                                                                                                                                               | Store failure: 503 `service_unavailable`. No receipt is written. Chatwoot does not retry, so reconcile covers the gap (§9). | `store`                                            |
| 11   | Return 200 `{}`; increment `inbox.webhook.received`                                                                                                                                                                                                                                  | —                                                                                                                           | —                                                  |

- Receipt write timeout: 2 s (statement timeout on the request connection) [NR]. The 200 is returned after the insert and before any projection work (D5 step 5).
- The `event` names map to normalised types: `conversation_created` → `conversation.created`, `conversation_updated` → `conversation.updated`, `conversation_status_changed` → `conversation.status_changed`, `message_created` → `message.created`, `message_updated` → `message.updated`, and `contact_created` and `contact_updated` → `contact.updated`.
- Idempotency keys (§6.9 with CCR-D1): `conv:{display_id}:{updated_at}:{payloadHash}`, `msg:{message_id}:{event}:{payloadHash}`, `contact:{contact_id}:{payloadHash}`. `X-Chatwoot-Delivery` is logged only as a request correlation hint and is never a dedupe key (doc 04 §7.6).
- Upstream note: Chatwoot's own Meta inbound signature check is fail-open for some channels (doc 03 G14, C7). This receiver cannot fix that. It is tracked as an upstream risk (AR-3).

### 5.2 Headers and envelope

- Request headers used: `X-Chatwoot-Signature`, `X-Chatwoot-Timestamp`, `Content-Type` and `Content-Length`. Nothing else is trusted.
- Response bodies are `{}` (200) or the standard error envelope (§1.4). No stack traces or account identifiers.

### 5.3 Redaction (denylist, before normalisation)

| Key path (JSON path)                                                                                                                             | Event types                                  | Action                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- | ---------------------------- |
| `contact_inbox.pubsub_token`                                                                                                                     | `conversation_*` (top-level `contact_inbox`) | delete (S1)                  |
| `conversation.contact_inbox.pubsub_token`                                                                                                        | `message_*` (top-level `conversation`)       | delete (S1)                  |
| `messages[*].conversation.contact_inbox.pubsub_token`                                                                                            | `conversation_*` with nested message         | delete (S1)                  |
| `*.access_token` at any depth                                                                                                                    | all                                          | delete                       |
| `inbox.channel.*` and `channel.*` keys matching `secret`, `token`, `hmac`, `api_key` or `app_secret` (case-insensitive)                          | defensive; not subscribed (S2)               | delete                       |
| `sender.email`, `sender.phone_number`, `sender.custom_attributes`, `sender.additional_attributes`, and contact fields beyond name and identifier | message and contact events                   | not copied (allowlist, §3.2) |

The allowlist in §3.2 is the primary control. This denylist removes the nested tokens before any value is copied, and tests assert both (§11).

---

## 6. Drain loop and handlers (`modules/inbox/loops/webhookDrain.ts`)

### 6.1 Loop contract

| Property    | Value                                                                                                                                                                                                                                                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claim       | Short transaction: select rows where `status = 'pending'` (or `processing` with `locked_until < now()`) and `next_attempt_at <= now()`, ordered by `received_at`, `limit 50`, `for('update', { skipLocked: true })`. Then set `status = processing`, `locked_until = now + 60 s`, and `attempts = attempts + 1` (counter via Drizzle `sql`, §0). |
| Tick        | 1 s after work, 5 s when idle                                                                                                                                                                                                                                                                                                                    |
| Slice       | 20 s per tick; stop claiming when the slice expires                                                                                                                                                                                                                                                                                              |
| Concurrency | `SKIP LOCKED` makes multiple replicas safe; the drain needs no advisory lock                                                                                                                                                                                                                                                                     |
| Retry       | Failure → `status = pending`, `next_attempt_at = now + min(2^attempts s, 600 s)` with ±20% jitter                                                                                                                                                                                                                                                |
| Dead letter | `attempts ≥ 8` → `status = dead`; `inbox.webhook.dead` increments; redrive is manual (OQ-7)                                                                                                                                                                                                                                                      |
| Done        | `status = done` in the same transaction as the projection write (D5 step 6)                                                                                                                                                                                                                                                                      |
| Lag         | `inbox.webhook.lag_ms` = now − `received_at`, measured at claim                                                                                                                                                                                                                                                                                  |

The claim transaction commits before any handler makes a network call. A parent fetch (drain §6.5) runs with no transaction open. The merge then runs in a new short transaction.

### 6.2 Projection writes (monotonic and set-based)

- **Conversation upsert** applies only when `event.providerUpdatedAt ≥ stored.provider_updated_at` (D5 step 7). Equal timestamps apply (idempotent overwrite). Accepted risk: two different snapshots with the same timestamp can end in either order until the next reconcile (AR-1).
- **Message status** uses rank `sent (0) < delivered (1) < read (2)`. `failed` is non-absorbing: it is set only when no `delivered` or `read` has been observed, and any later `delivered` or `read` replaces it. The update is set-based: one `update … where provider_message_ref in (…)` per batch, with the rank comparison built from the Drizzle `case` helper (not raw SQL) in the `where` clause.
- **Stubs.** `message.updated` for an unknown message creates an `inbox_messages` row with `is_hydrated = false`. The next `message.created` or a reconcile read hydrates it (CCR-T1).
- **Version.** Each conversation write increments `version`. Realtime hints carry the conversation version (CCR-RT1).

### 6.3 Per-event handlers

| Event                                                 | Handler steps (each in its own short transaction, after any fetch)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conversation.created` / `updated` / `status_changed` | Resolve the channel by `providerInboxRef`. An unknown inbox marks the event `done` and increments `inbox.webhook.rejected{reason:'unknown_inbox'}`; no row is created. Monotonic upsert of status, priority, assignee, labels, `waiting_since`, `first_reply_at`, `last_activity_at`, `last_message_at`, `snoozed_until`, `can_reply` and `sort_at`. On status `resolved`, clear `needs_action_auto` and `needs_action_manual` (D9). Recompute `needs_action` (doc 15). Publish `inbox.conversation.upserted` after commit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `message.created`                                     | If the parent conversation is missing: REST fetch via `getConversation` **before** the transaction; then, inside the transaction, take `pg_advisory_xact_lock` on `inbox:conv:{workspaceId}:{providerConversationRef}` and upsert the conversation (drain §6.5). Upsert the message by `(workspace, provider, provider_message_ref)`, hydrating any stub. Correlation: if `correlationKey` matches an outbox row, set its `provider_message_ref` when null (§4.8). Kind comes from attachments and content type. Private note (`isPrivate`): store with `is_private`; no effect on `needs_action`, window or `last_message_at`. Public incoming: set `last_incoming_at`, `needs_action_auto = true`, `last_message_at` and the window inputs (doc 15). Public outgoing from a SellerDesk member: clears `needs_action_auto`. Native-app echo (`isExternalEcho`): stored as outgoing with `sender_kind = native_app`, and clears `needs_action_auto` (D9). Attachment metadata rows are inserted with `copy_status = pending` (§8). Publish `inbox.message.upserted`, `inbox.conversation.upserted`, and `inbox.counts.changed` when unread or needs-action changed. |
| `message.updated`                                     | Upsert as above; create a stub if the message is missing (drain §6.2); apply the monotonic status rule and re-evaluate `failed` against observed statuses. Publish `inbox.message.upserted`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `contact.updated`                                     | Coalesce pending contact events for the same `providerContactRef` within one claim and apply only the newest. Update the channel identity display name (`customer_channel_identities`). Never write email or phone (D16). Avatar is not stored in P0 (OQ-8).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Handler rules: no handler reads Chatwoot contact email or phone; no handler sends anything to Chatwoot; `inbox.counts.changed` carries no per-member data.

### 6.4 Privacy and visibility in handlers

- Private notes are staff-only. They appear in the staff timeline and are never a customer-facing or send-path input (D5 step 9; doc 11 §7.7).
- Activity messages never arrive by webhook, so `last_activity_at` comes from conversation events and reconcile (doc 02 §11.2 item 11).
- Logs carry `eventType`, `workspaceId`, `conversationId` (SellerDesk id), `attempts` and `errorCode`. They never carry content, handles or contact fields.

### 6.5 Parent fetch and the per-conversation lock

- The REST read happens outside any transaction (production reliability §3).
- The advisory lock (`pg_advisory_xact_lock` on the §6.9 key) is taken only inside the short merge transaction, so it covers the DB work and nothing else. Drizzle `sql` is used for the lock call (§0).
- The lock is transaction-scoped. No session-level locks are used (§1.6).

### 6.6 Realtime

Hints are typed as `InboxRealtimeEvent` in `@repo/contracts` (doc 11 §6.6), and the five event names are the doc 11 §6.7 names. Every publish happens after the transaction commits (D7). A publish failure is logged and counted in `inbox.realtime.published{result:'error'}`; it does not fail the event. Clients refetch on reconnect (doc 16).

---

## 7. Outbox and send pipeline (`modules/inbox/loops/outboxSender.ts`)

### 7.1 States

`inbox_outbox.status` (`OutboxStatus`, doc 11 §6.3): `pending` → `sending` → `sent` or `failed`; `pending` → `abandoned` (stale); `sending` → `failed` (stale, `last_error_code = 'unknown_outcome'`); `failed` → `sending` (explicit retry, §7.5).

| From      | To                           | Trigger                                                                                | Provider call?                    |
| --------- | ---------------------------- | -------------------------------------------------------------------------------------- | --------------------------------- |
| (none)    | `pending`                    | Request inserts the row (§2.1 step 6)                                                  | no                                |
| `pending` | `sending`                    | Compare-and-set in the request path (§2.1 step 7)                                      | the send starts after this commit |
| `sending` | `sent`                       | Provider returned a message ref, or a webhook or reconcile matched the correlation key | —                                 |
| `sending` | `failed`                     | Definitive provider error (§4.5)                                                       | —                                 |
| `pending` | `abandoned`                  | Older than 60 s: the process died before the CAS, so no provider call was made         | no                                |
| `sending` | `failed` (`unknown_outcome`) | Older than 180 s with no match after a window read (§7.3)                              | no new call                       |

### 7.2 Send request path

Steps 1–8 are in §2.1. Additional rules:

- The provider call (8 s budget) runs with no transaction open. The CAS to `sending` is committed first.
- A `sent` response writes `provider_message_ref`, `status = sent` and the message row in one transaction, then publishes.
- An ambiguous outcome (timeout, or connection reset after the request was written): the row stays `sending`, the response is 202 with `outboxStatus: 'sending'`, and the outbox loop reconciles it (§7.3). No second call is made.
- Definitive failure: the row becomes `failed` with the mapped code, the placeholder message becomes `failed`, and the response is 503, 422 or 409 as §3.3 specifies.

### 7.3 Reconciling a `sending` row

The loop reads the conversation window after `baseline_message_ref` (`listMessages(afterRef = baseline)`, M1, 100 per call, bounded). If a message carries the row's correlation key, the row becomes `sent` and the message is attached. If none is found after 180 s, the row becomes `failed` with `unknown_outcome`. The baseline is the highest provider message id known when the row was created (§2.1 step 6), so the read covers only messages created after the send began.

### 7.4 Limits

- Per conversation: at most 60 outbox rows created in the last 60 s (proposal; below Chatwoot's 200-per-minute flood guard, doc 04 §7.2). Counted with a bounded query (`limit 61`) on `(conversation_id, created_at)`.
- Per workspace: at most 300 rows in the last 60 s [NR].
- Exceeding either returns 429 `rate_limited` with `Retry-After: 60` and writes no row.

### 7.5 Retry (route 6)

- Allowed from `failed` (and from `abandoned`, which made no provider call) when `last_error_code` is in `{provider_unavailable, rate_limited, unknown_outcome}`. Other stored codes return the error the original failure returned (`provider_rejected` 422; `window_expired` or `channel_disconnected` 409) with no state change, because those cannot succeed unchanged.
- Compare-and-set `failed → sending`. A second retry while `sending` returns the current state and makes no provider call.
- For `unknown_outcome`, the window read in §7.3 runs first. If the message is found, the row becomes `sent` and no send occurs. If it is absent, the user has explicitly chosen to send again, and the UI warns that the original may still arrive (OQ-5).
- Replays return the stored result.

### 7.6 Idempotency of the send command

- `(workspace_id, client_message_id)` is unique. A replay with the same canonical `payloadHash` returns 200 with the stored result and makes no provider call. A replay with a different hash returns 409 `duplicate_client_message`.
- The hash is SHA-256 over the canonical JSON of the validated input (`kind`, the text or media upload id, template name and parameters).

---

## 8. Attachment copier (`modules/inbox/loops/attachmentCopier.ts`)

### 8.1 Inbound copy (D13)

| Step | Action                                                                                                                                                                                                                                                                                                                                                                           | Transaction  |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1    | Claim up to 10 `inbox_message_attachments` rows with `copy_status = pending` (SKIP LOCKED; attempts + 1; per-workspace concurrency 2)                                                                                                                                                                                                                                            | short        |
| 2    | Re-read the message over REST with `listMessages(afterRef = N, beforeRef = N + 1)`, which returns message N only. The adapter takes the integer successor for the upper bound, and S23 must confirm that `after` is inclusive and `before` exclusive. The re-read gives a fresh URL: stored provider URLs are never kept (redaction), and Instagram CDN URLs expire (doc 03 C2). | none         |
| 3    | If the message or attachment no longer exists: `copy_status = expired`                                                                                                                                                                                                                                                                                                           | short        |
| 4    | Stream the bytes from the fresh URL (§4.9) to `{workspaceId}/{conversationId}/{messageId}/{attachmentIndex}` in the private bucket (`INBOX_ATTACHMENTS_BUCKET`), with no upsert. An "already exists" response counts as success.                                                                                                                                                 | none         |
| 5    | Commit `storage_path`, `copy_status = copied`, and the byte size and MIME type taken from the stored object (not the provider's claim)                                                                                                                                                                                                                                           | short        |
| 6    | Publish `inbox.message.upserted` so the timeline can show the attachment                                                                                                                                                                                                                                                                                                         | after commit |

- Retry: on failure, `copy_status` stays `pending` with `next_attempt_at = now + 30 s × 2^attempts`. After 5 attempts it becomes `failed`.
- `unsupported` kinds (doc 11 §6.3 `AttachmentKind`) are stored as metadata with `copy_status = failed` and no download attempt.
- Budget: the re-read uses the background budget (§4.2). Downloads do not count against the Chatwoot budget.

### 8.2 Reads (route 25)

Attachment metadata in message payloads is an `InboxMessageAttachment` (doc 11 §6.6) with `copyStatus` and never a provider URL. Signed read URLs are created from the stored `storage_path` only, after the membership check, with a 5-minute TTL [NR]. A `copyStatus` other than `copied` returns `url: null`. Client-supplied paths are never used.

### 8.3 Outbound media

Outbound files are staged by route 24 and verified at send (§2.5). The copier does not touch outbound objects.

---

## 9. Reconciler and channel-health interface

The reconciliation algorithm (sweep order, watermark rules, gap heuristics) is owned by doc 16. This section fixes the interface, leadership, scheduling bounds and persistence rules that doc 16 must respect.

### 9.1 Leadership (CCR-L1)

- Exactly one replica runs the reconciler (D6). Leadership is a lease row in `inbox_sync_state` keyed `inbox:reconciler:leader` (name from §6.9), with `holder` (random instance id), `lease_until` (60 s), and renewal every 20 s.
- Acquire: `update … set holder = :me, lease_until = now() + 60 s where key = … and (lease_until < now() or holder = :me)`, returning the row. No row returned means another leader holds it.
- Losing the lease (failed renewal, or the instance noticing `holder ≠ :me`) stops scheduling immediately. In-flight page work finishes only if its merge transaction has not started; otherwise it is discarded and the watermark is not advanced.
- Why not a Postgres session advisory lock: it is tied to one connection, which a transaction pooler may reassign (`prepare: false` already signals pooler risk, §1.6), and a crashed holder leaves no lease to expire. The lease row has a bounded expiry instead.
- If the database is unreachable, no replica is leader and no sweep runs. This is a gap, not silence: post-outage recovery (§9.2) covers it when the database returns.

### 9.2 Scheduling bounds (D6 modes)

| Mode       | Cadence [NR]                                         | Scope                                                                                                    | Bound per run                                                |
| ---------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `tail`     | every 5 min                                          | Conversations `status=all` ordered by last activity, from the stored watermark minus a 10-minute overlap | ≤ 5 pages (125 conversations) per workspace                  |
| `status`   | every 10 min                                         | Conversations with an outbound message in a non-terminal status created in the last 48 h                 | ≤ 100 conversations per run; message reads with `after` only |
| `deep`     | daily per workspace, off-peak                        | Open conversations and those active in the last 7 days                                                   | paged; resumes from the stored cursor                        |
| `recovery` | on detected gap                                      | Lookback widened to 2 h [NR]                                                                             | same as `tail` with a larger page budget; still budget-bound |
| `on_open`  | on user open, when the projection is older than 60 s | One conversation: CV6 plus M1 after the latest known id                                                  | ≤ 1 per conversation per minute (`last_synced_at`, CCR-T1)   |

Gap signals for `recovery` [NR]: no receipt for 15 minutes in a workspace that received traffic in the previous hour, a deploy or restart marker, or a drift count above a threshold in `tail`. `inbox.reconcile.runs{mode}` counts each run.

### 9.3 Interface (sketch)

```ts
// sketch — modules/inbox/loops/reconciler.ts
export type ReconcileMode = 'tail' | 'status' | 'deep' | 'recovery' | 'on_open';
export type ReconcileWatermark = { watermarkAt: Date | null; cursor: string | null }; // persisted in inbox_sync_state

export type ReconcileRun = {
  workspaceId: string;
  mode: ReconcileMode;
  watermark: ReconcileWatermark;
  limits: { maxCalls: number; maxConversations: number; sliceMs: number };
};
export type ReconcileOutcome =
  | { kind: 'completed'; nextWatermark: ReconcileWatermark; drift: Record<string, number> }
  | { kind: 'budget_exhausted'; resumeAfter: Date; nextWatermark: ReconcileWatermark }
  | { kind: 'provider_unavailable'; retryAfter: Date; nextWatermark: ReconcileWatermark };

export function runReconcile(run: ReconcileRun, deps: ReconcileDeps): Promise<ReconcileOutcome>;
// ReconcileDeps: provider port (§3.1), repository, projection writer (the webhook write path, drain §6.2), background budget (§4.2), clock, metrics
```

Persistence rules (production reliability §5):

- Each page is fetched with no transaction open. The merge and the watermark update commit in **one** short transaction, so the watermark never moves ahead of the data it covers.
- A page that fails leaves the watermark where it was. A retry re-reads the same page; the monotonic writes make the repeat harmless.
- Budget exhaustion returns `budget_exhausted` with the watermark at the last committed page. The loop resumes on the next tick (§4.2).

### 9.4 Channel health (`channelHealth`)

- Scope: connected WhatsApp channels whose `last_health_at` is older than 6 h (R28 pattern), at most 25 per run, background budget.
- Calls K1 `GET /inboxes/:id` and maps the result: `reauthorization_required` flag → status `reauthorization_required`; identity rejected (§4.5) → `error`; inbox missing (404) → `disconnected` with reason `inbox_missing`; otherwise `connected`.
- Writes `status`, `status_reason` and `last_health_at`. Publishes `inbox.channel.status_changed` only when the status changes.
- The user-facing `GET …/health` (route 15) uses a live read for WhatsApp at most once per 30 s per channel. On a provider failure it returns the stored value with `source: 'cached'`, not an error.

---

## 10. Observability

### 10.1 Metrics (names from §6.11)

Labels are bounded enums. `workspaceId` is a log field, never a metric label.

| Metric                        | Type        | Labels                                                                                                                                                        | Emitted by                  | Operational intent                                                                 |
| ----------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------- |
| `inbox.webhook.received`      | counter     | `eventType`                                                                                                                                                   | receiver step 11            | Volume baseline; zero for 15 min triggers `recovery` (§9.2)                        |
| `inbox.webhook.rejected`      | counter     | `reason` (`unknown_key`, `disabled`, `too_large`, `content_type`, `signature`, `stale`, `payload`, `account_mismatch`, `normalise`, `store`, `unknown_inbox`) | receiver, drain             | A sustained `signature` or `account_mismatch` rate means misconfiguration or abuse |
| `inbox.webhook.lag_ms`        | histogram   | `eventType`                                                                                                                                                   | drain claim                 | p95 above 60 s means the drain is behind                                           |
| `inbox.webhook.dead`          | counter     | `eventType`                                                                                                                                                   | drain                       | Any increase needs review (OQ-7)                                                   |
| `inbox.drain.processed`       | counter     | `result` (`done`, `retry`, `dead`)                                                                                                                            | drain                       | Throughput and failure mix                                                         |
| `inbox.reconcile.runs`        | counter     | `mode`                                                                                                                                                        | reconciler                  | Cadence check                                                                      |
| `inbox.reconcile.drift_found` | counter     | `kind` (§4.3)                                                                                                                                                 | reconciler                  | Rising drift means missing events or a projection bug                              |
| `inbox.send.attempted`        | counter     | `kind` (`text`, `media`, `template`)                                                                                                                          | send path                   | Send volume                                                                        |
| `inbox.send.failed`           | counter     | `code` (doc 11 §6.5 codes)                                                                                                                                    | send path, outbox loop      | Failure mix; `unknown_outcome` should be rare                                      |
| `inbox.outbox.pending_age_s`  | gauge (max) | none                                                                                                                                                          | outbox loop tick            | Above 180 s means stuck sends                                                      |
| `inbox.provider.calls`        | counter     | `endpoint` (§4.4 key), `status` (HTTP class, `timeout`, `network`, `contract_mismatch`)                                                                       | adapter                     | Per-endpoint health and contract drift                                             |
| `inbox.provider.budget_used`  | gauge       | `scope` (`background_aggregate`, `background_workspace`)                                                                                                      | budget                      | 100% for 10 min means reconciliation is starved                                    |
| `inbox.channel.status`        | gauge       | `type` (`whatsapp`, `instagram`), `status` (doc 11 §6.3 `ChannelStatus`)                                                                                      | channelHealth, provisioning | Reauthorization and error counts                                                   |
| `inbox.realtime.published`    | counter     | `result` (`ok`, `error`)                                                                                                                                      | publisher                   | Hint delivery health (lost hints are tolerated, D7)                                |

### 10.2 Logs

- Fields (§6.11): `workspaceId`, `conversationId`, `eventType`, `loop`, `requestId`, `durationMs`, `errorCode`. Plus `endpoint` for provider calls (CCR-O1).
- `loop` values are the §6.9 names: `webhookDrain`, `outboxSender`, `attachmentCopier`, `reconciler`, `channelHealth`.
- The logger has an **allowlist**: keys outside the list are dropped, not redacted. Message text, phone numbers, emails, handles, tokens, signatures, raw payloads and provider error bodies never reach the logger (§11 asserts this with a captured logger).

### 10.3 Suggested alerts [NR]

| Condition                                                 | Threshold                     |
| --------------------------------------------------------- | ----------------------------- |
| `inbox.webhook.rejected{reason="signature"}`              | any sustained rate over 5 min |
| `inbox.webhook.lag_ms` p95                                | above 60 s for 10 min         |
| `inbox.webhook.dead`                                      | any increase                  |
| `inbox.outbox.pending_age_s`                              | above 180 s                   |
| `inbox.provider.budget_used`                              | 100% for 10 min               |
| `inbox.reconcile.drift_found`                             | rate above the pilot baseline |
| `inbox.channel.status{status="reauthorization_required"}` | any increase                  |

---

## 11. Contract and test plan

### 11.1 Test tree (mirrors `apps/api/src`)

```text
apps/api/__tests__/
  app.test.ts                                  route mounting; /health, webhook and landing unscoped; inbox behind auth
  index.test.ts                                boot: loops start only when INBOX_ENABLED_WORKSPACES is set; fail-fast names only
  env.test.ts                                  (extend existing) conditional required names; fail-fast lists names, never values
  middleware/
    requireAuth.test.ts                        asymmetric alg allowlist; expired; wrong iss/aud; non-UUID sub; JWKS cache reused
    requireWorkspace.test.ts                   non-member 404; invalid uuid 422; feature gate 403; role guard 403
    cors.test.ts                               methods and Authorization header; origin allowlist
    errorHandler.test.ts                       DomainError mapping; 500 without internals; Retry-After set
    bodyLimit.test.ts                          413 payload_too_large per route limit
    rawBody.test.ts                            Content-Length cap; streamed byte cap; body not parsed before verification
  errors/
    domainError.test.ts                        DomainError fields; provider error classes map to the §3.3 responses
  webhooks/
    chatwootWebhook.test.ts                    one case per §5.1 step: 404 unknown key and disabled; 413; 400 content type and payload; 401 signature and stale; 403 account; 200 ignored event; 200 duplicate (one receipt); 503 store failure
  modules/inbox/routes/
    conversations.test.ts                      tabs; filters; keyset; cursor 422; cross-workspace 404
    counts.test.ts                             per-member counts; cache invalidated by inbox.counts.changed
    timeline.test.ts                           merged keyset across messages and events; private notes visible to staff
    send.test.ts                               idempotent replay; 409 duplicate hash; window 409 without row; template 422 before any row; 202 on ambiguous; no second call
    retry.test.ts                              CAS; replay no call; unknown_outcome reconciles first
    read-unread.test.ts                        monotonic cursor; forcedUnread; no Chatwoot seen-state call
    status.test.ts                             provider first; write-through from response; resolve clears needs action
    needs-action.test.ts                       manual flag; cleared on resolve
    customer.test.ts                           zero state; contact phone and email from customers only; no Chatwoot contact read
    channels.test.ts                           list; disconnect idempotent; health cached on provider failure
    whatsapp-connect.test.ts                   state hash; TTL; replay; 503 keeps the state for retry
    instagram-connect.test.ts                  pending row; landing four path shapes; error codes; replay
    quick-replies.test.ts                      admin-only writes; duplicate short code 422; reads for agents
    attachments.test.ts                        size and type 413/415; signed URL only when copied; cross-workspace 404
    setup.test.ts                              owner/admin POST; resumable; concurrent POST 202
  modules/inbox/provider/
    inboxProvider.contract.test.ts             one suite run against the fake provider and the Chatwoot adapter
  modules/inbox/projection/
    statusRank.test.ts                         sent < delivered < read; failed non-absorbing; failed → delivered → failed sequence
    needsAction.test.ts                        the 15-case table (doc 15) plus ⚑ rules
    window.test.ts                             expiry minus 5 min margin; exact expiry; server clock injected
  modules/inbox/loops/
    webhookDrain.test.ts                       SKIP LOCKED: two workers never claim one row; backoff; dead letter; stub then hydrate; version guard; done only after commit
    outboxSender.test.ts                       pending → abandoned; sending → reconciled; sending → unknown_outcome
    attachmentCopier.test.ts                   fresh re-read; expired; already-exists success; no URL persisted
    reconciler.test.ts                         lease acquire/renew/lose; watermark moves only with merge; budget resume
    channelHealth.test.ts                      status mapping; change-only publish
  modules/integrations/chatwoot/
    client.test.ts                             Bearer; timeouts; GET-only retries; no POST retry; Retry-After cap; redirect error
    schemas.test.ts                            tolerant parsing; contract_mismatch; unknown enum becomes null
    errorMapping.test.ts                       one case per §4.5 row
    webhookVerifier.test.ts                    §11.2 vector; replay window; malformed signature; timingSafeEqual path
    redact.test.ts                             §5.3 paths; nested message conversation; no pubsub_token in output
    provisioning.test.ts                       resume from each step; lease; A4 match; H2 recovery; K8 add never K9
    budget.test.ts                             chunked reserve; unused returned; exhaustion; per-workspace limit
    egress.test.ts                             allowlist; no bearer on CDN host; 3-hop redirect cap; size cap
    chatwootProvider.contract.test.ts          recorded fixtures per endpoint key; S15, S23 and S24 cases
  modules/customers/
    customerSummary.test.ts                    zero-state defaults; orders source default
```

Database-backed behaviour (`SKIP LOCKED`, unique keys, `ON CONFLICT`, the advisory lock, lease CAS) runs as integration tests against Postgres. The repository has no CI Postgres service today (doc 06 §4), so these tests depend on OQ-9.

### 11.2 Required cases (release-blocking)

- **Tenancy.** Every route, called with a valid member token for workspace B against workspace A's resource ids, returns 404 (doc 11 §7.1).
- **Authorization matrix.** Agent-role calls to owner/admin routes return 403 (rows 14, 16–18, 21–23, 26 write); the role matrix is pending doc 19 (OQ-1).
- **Idempotency.** Send replay with the same and different hash; webhook duplicate delivery with the same key creates one receipt; read and unread repeated; retry replay makes no provider call.
- **Lifecycle sequences.** Outbox transitions (§7.1) exhaustively; status `sent → failed → delivered → failed`; a late `delivered` after `failed` wins.
- **Clock boundaries.** Window state at expiry minus the margin, at exact expiry and one second after; server clock injected.
- **Rollback with existing state.** A failure after the projection write but before commit leaves no partial rows and does not advance the watermark or mark the receipt `done`.
- **Webhook signature.** Test vector `secret test-secret-0001`, timestamp `1767312000`, body `{"event":"message_created","id":1}` gives `sha256=fa3516e5f4bd56715f2c3a1f05a93b9276e2498bf47115239930465f7553bde6`; a one-byte body change must fail.
- **Redaction.** Receipts contain no `pubsub_token` at any §5.3 path; the captured logger contains no content or contact fields.
- **Send shape.** No outgoing request contains `source_id`, `echo_id`, `sender_type` or `sender_id`; the correlation key is present.
- **Feature disabled.** With `INBOX_ENABLED_WORKSPACES` empty, no loop starts and the webhook returns 404 for any key.
- **No lock or transaction across the network.** An instrumented client asserts no open transaction and no advisory lock during any provider call.

### 11.3 Chatwoot contract tests

Run against the pinned tag (v4.20.2) in a separate, opt-in job, with recorded fixtures for normal runs. Covered: Bearer auth on both APIs; M1 `after` and `before` boundaries (S23); correlation key round-trip (S15) for JSON and multipart [NR]; `toggle_status` assignee overwrite (S24); flood guard text (S10); pagination shapes (CV1, M1); webhook headers and signature (§7.6). Each fixture records the Chatwoot tag it came from.

### 11.4 Non-goals for tests

No assertions about Meta policy, template approval rules or channel media limits. Those are product and channel checks (OQ-15) and are not encoded as passing tests of this spec.

---

## 12. Acceptance criteria

| #     | Criterion                                                                                                                                                        | Verified by                                                   |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| AC-1  | Every §6.4 route is mounted at its path. P1 routes (assignee, priority, labels) are not mounted in P0 and return 404 `not_found`.                                | `app.test.ts`, route suites                                   |
| AC-2  | A cross-workspace id returns 404 for every workspace-scoped route.                                                                                               | §11.2 tenancy                                                 |
| AC-3  | A bad signature or stale timestamp returns 401 with no receipt. A valid delivery writes its receipt before the 200. A duplicate writes one receipt.              | `webhooks/chatwootWebhook.test.ts`, `webhookVerifier.test.ts` |
| AC-4  | Stored receipts contain no `pubsub_token` and no contact email or phone. Logs carry only the §10.2 fields.                                                       | `redact.test.ts`, logger test                                 |
| AC-5  | Send is idempotent by `clientMessageId`. An expired window returns 409 with no outbox row. An unapproved template returns 422 before any row is written.         | `send.test.ts`                                                |
| AC-6  | An ambiguous send returns 202 and the system never makes a second provider call for the same `clientMessageId`.                                                  | `send.test.ts`, `outboxSender.test.ts`                        |
| AC-7  | Retry is allowed only from `failed` with an allowed code. `unknown_outcome` reconciles before any send.                                                          | `retry.test.ts`                                               |
| AC-8  | Delivery status follows rank `sent < delivered < read`. `failed` is replaced by a later `delivered` or `read`.                                                   | `statusRank.test.ts`                                          |
| AC-9  | The read cursor only moves forward. Opening or marking unread never calls Chatwoot seen-state endpoints.                                                         | `read-unread.test.ts`                                         |
| AC-10 | Needs Action follows D9 and the doc 15 case table.                                                                                                               | `needsAction.test.ts`                                         |
| AC-11 | Setup is resumable from each `ProvisioningStep`. A concurrent POST returns 202. Only owner or admin may POST.                                                    | `setup.test.ts`, `provisioning.test.ts`                       |
| AC-12 | Background provider calls across all replicas stay within `INBOX_RECONCILE_BUDGET_PER_MIN` per minute. Measured with three instances in an integration run (S8). | `budget.test.ts` plus integration                             |
| AC-13 | With the feature disabled, no loop starts and no receipt is written.                                                                                             | `app.test.ts`, `index.test.ts`                                |
| AC-14 | Boot fails when the inbox is enabled and a required name is missing. The message lists names, never values.                                                      | `env.test.ts`                                                 |
| AC-15 | CORS allows `Authorization` and the added methods. Origins remain env-driven.                                                                                    | `cors.test.ts`                                                |
| AC-16 | Every §6.11 metric name is emitted by the emitter in §10.1.                                                                                                      | metric unit tests                                             |
| AC-17 | No Chatwoot subscription includes an `inbox_*` event.                                                                                                            | `provisioning.test.ts`                                        |
| AC-18 | No outgoing send request includes `source_id`.                                                                                                                   | `send.test.ts`                                                |
| AC-19 | The Instagram landing handles the four path shapes. Errors redirect with `connectError` and never return JSON.                                                   | `instagram-connect.test.ts`                                   |
| AC-20 | No transaction or advisory lock is open during a provider call.                                                                                                  | instrumented client test                                      |

---

### 12.1 Route acceptance (one row per §2 route)

Common rule for P0: routes that call Chatwoot have **no SellerDesk rate limit** beyond the per-route body cap and the send limits in §7.4. Chatwoot per-token limits (doc 04 §7.1) surface as 429 `rate_limited` (§4.5). Background budgets (§4.2) never apply to interactive routes.

| Row | Route                                           | Acceptance that must hold                                                                                         | Limit or budget                                                                  |
| --- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 1   | `GET /conversations`                            | Tab predicates follow D9 and D10 (doc 15); keyset stable under inserts; no `COUNT(*)`; cross-workspace 404        | `limit` ≤ 100; no provider call                                                  |
| 2   | `GET /counts`                                   | Four aggregates for the caller only; cache invalidated by `inbox.counts.changed`; `EXPLAIN` (S13) before enabling | 10 s cache; no provider call                                                     |
| 3   | `GET /conversations/:id`                        | `sendability` derived on the server; cross-workspace 404                                                          | none                                                                             |
| 4   | `GET …/timeline`                                | Merged keyset order holds across both sources; private notes visible in the staff surface only                    | `limit` ≤ 100; no provider call                                                  |
| 5   | `POST …/messages`                               | §2.1 steps 1–8; AC-5, AC-6, AC-18                                                                                 | 60 per conversation and 300 per workspace per minute; 64 KiB body; 8 s, no retry |
| 6   | `POST …/retry`                                  | §7.5 rules; AC-7; replay makes no provider call                                                                   | as row 5                                                                         |
| 7   | `POST …/read`                                   | Cursor moves forward only; no Chatwoot seen-state call (AC-9)                                                     | none; DB only                                                                    |
| 8   | `POST …/unread`                                 | Sets `forcedUnread`; idempotent (AC-9)                                                                            | none; DB only                                                                    |
| 9   | `POST …/status`                                 | Provider first; write-through from the response; a 503 changes nothing locally                                    | 8 s; no SellerDesk limit                                                         |
| 10  | `PUT …/needs-action`                            | Idempotent set; local only (AC-10)                                                                                | none; DB only                                                                    |
| 11  | `PUT …/assignee`, `…/priority`, `…/labels` (P1) | Not mounted in P0: 404 `not_found` (AC-1)                                                                         | n/a in P0                                                                        |
| 12  | `GET …/customer`                                | Zero-state per §2.2; contact phone and email from `customers` only; no Chatwoot contact read                      | none; orders source zero by default                                              |
| 13  | `GET /channels`                                 | Only the workspace's channels; no token, secret or `pubsub_token` in output                                       | none; DB only                                                                    |
| 14  | `DELETE /channels/:id`                          | Idempotent 204; provider first (K7); conversations kept                                                           | 8 s; no SellerDesk limit                                                         |
| 15  | `GET /channels/:id/health`                      | Stored value with `source: 'cached'` on provider failure, not an error                                            | live read at most once per 30 s per channel                                      |
| 16  | `POST /channels/whatsapp/connect`               | State stored only as a hash; 15-minute TTL; no Chatwoot call                                                      | 5 per minute per member [NR]                                                     |
| 17  | `POST /channels/whatsapp/complete`              | State consumed only on success; 503 keeps state for retry; 200 when already connected                             | 8 s; shares the row-16 limit                                                     |
| 18  | `POST /channels/instagram/connect`              | Pending row; returns `authorizeUrl`; one start call to Chatwoot                                                   | shares the row-16 limit                                                          |
| 19  | `GET /channels/:id/templates`                   | APPROVED only; language filter; 422 for a non-WhatsApp channel                                                    | 60 s cache per channel                                                           |
| 20  | `GET /quick-replies`                            | Unpaginated; `id` equals `shortCode` (CCR-R2)                                                                     | 60 s cache                                                                       |
| 21  | `POST /quick-replies`                           | Owner or admin only; duplicate short code 422; cache invalidated                                                  | 8 s; no SellerDesk limit                                                         |
| 22  | `PATCH /quick-replies/:id`                      | Owner or admin only; another workspace's id 404                                                                   | as row 21                                                                        |
| 23  | `DELETE /quick-replies/:id`                     | Owner or admin only; idempotent 204                                                                               | as row 21                                                                        |
| 24  | `POST /attachments/uploads`                     | Idempotent by `uploadId`; per-channel type and size checks; 15-minute TTL                                         | 64 KiB JSON body; no provider call                                               |
| 25  | `GET /attachments/:id/url`                      | URL only when `copied`; cross-workspace 404                                                                       | signed URL TTL 5 min [NR]                                                        |
| 26  | `GET` and `POST /setup`                         | §2.7 single flight; resumable; concurrent POST 202; owner or admin for POST                                       | 10 s; no SellerDesk limit                                                        |
| 27  | `POST /webhooks/chatwoot/:key`                  | §5.1 status codes; no receipt on 401, 403, 404, 400 or 413; duplicate writes one receipt                          | 512 KiB body cap; no per-IP limit [NR]; the signature check is the control       |
| 28  | `GET /integrations/chatwoot/instagram/landing`  | Four path shapes handled (§2.6); errors redirect with `connectError` and never return JSON                        | none                                                                             |

## Open questions

| ID    | Question                                                                                                                                                            | Owner (proposed)   | Blocks                    |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------- |
| OQ-1  | Role matrix beyond doc 11 §7.2 (send, resolve, flag, channel connect, quick replies). Pending doc 19.                                                               | product + security | Routes 5–10, 14–18, 21–23 |
| OQ-2  | S12: can per-identity notification mail be disabled, and is there an API for it? Doc 04 has none. Member provisioning stays gated until confirmed.                  | backend            | §4.6 member sync          |
| OQ-3  | Supabase JWT details: signing algorithm (ES256 or RS256), issuer, audience and JWKS path for the project. All [NR].                                                 | backend            | `requireAuth`             |
| OQ-4  | Aggregate interactive ceiling for Chatwoot calls, sized from S8. P0 has none (§4.2).                                                                                | backend            | Pilot size                |
| OQ-5  | Explicit retry after `unknown_outcome` can duplicate a message if the first send was only queued. Accept with a UI warning, or require confirmation?                | product            | Route 6                   |
| OQ-6  | Instagram media captions, and captions for WhatsApp media. P0 assumes no Instagram caption.                                                                         | product            | §4.8                      |
| OQ-7  | Dead-letter redrive: manual admin action or automatic after N days?                                                                                                 | backend            | drain §6.1                |
| OQ-8  | Store a SellerDesk copy of contact avatars? Privacy and storage cost. P0 stores no avatar.                                                                          | product + privacy  | drain §6.3                |
| OQ-9  | CI Postgres service and the `DATABASE_URL` role and pooler (doc 06 §4 and Q4). Needed for integration tests and the RLS decision.                                   | platform           | §11.1                     |
| OQ-10 | Retention for `inbox_webhook_events` (message content and contact names). Proposal: purge `done` rows after 30 days [NR].                                           | privacy            | §5.1                      |
| OQ-11 | Source of the "Customer since" field (`customers.created_at` or first order date). Doc 18a §1.                                                                      | product            | §2.2                      |
| OQ-12 | Two concurrent Instagram connects in one workspace: step 4 of §2.6 picks the newest attempt, which may be wrong.                                                    | backend            | §2.6                      |
| OQ-13 | Chatwoot canned-response short codes: unique per account? Needed for CCR-R2. [NR]                                                                                   | backend            | Route 20                  |
| OQ-14 | Liquid: once S16 proves an escape, do we allow `{{`/`{%` through it, and what does the composer say?                                                                | product            | §4.8                      |
| OQ-15 | Meta channel limits (media sizes, text and caption lengths, template parameter rules). Verify against current Meta documentation before release. Not asserted here. | channel owner      | §2.1, §2.5                |
| OQ-16 | Member alias domain. Are Chatwoot users deleted when a member has no remaining memberships?                                                                         | backend            | §4.7                      |
| OQ-17 | Webhook subscriptions: doc 04 §10 step 5 lists five events; D5 step 8 lists seven. This spec uses seven. Confirm and correct doc 04.                                | backend            | §5.1                      |
| OQ-18 | Volume of `contact_created` and `contact_updated` at pilot scale (D5 step 10). Measure with S8.                                                                     | backend            | drain §6.3                |

---

## Contract change requests

Each row changes a binding contract in doc 11 or a dependency doc. None is applied in this document, which only proposes them.

| ID      | Target                        | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Reason                                                                   |
| ------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| CCR-E1  | §6.5, auth                    | Align `/auth` validation to `validation_failed` 422 (currently 400, `authRoutes.ts:27-35`). Replace `http_error` with `malformed_request` 400 (`errorHandler.ts:6`). Update `auth.test.ts`.                                                                                                                                                                                                                                                                                                                        | One envelope and status for validation across the API                    |
| CCR-E2  | doc 11 §6.5                   | Add `malformed_request` 400, `payload_too_large` 413, `not_found` 404 (quick replies, templates, customers, routes, canned responses, accounts), `message_not_found` 404, and `service_unavailable` 503 (receiver store failure).                                                                                                                                                                                                                                                                                  | Several routes need codes §6.5 does not list                             |
| CCR-E3  | §6.10                         | Add `APP_PUBLIC_URL` (landing redirect target, §2.6).                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Instagram landing needs a server-side target                             |
| CCR-E4  | doc 11 §6.10                  | Add server-readable `META_APP_ID` and `WHATSAPP_CONFIG_ID` (or read the `EXPO_PUBLIC_*` names in the API). Add all new names to `turbo.json` `globalEnv` and `.env.example` names.                                                                                                                                                                                                                                                                                                                                 | Route 16 returns the app and configuration ids (§2.3)                    |
| CCR-D1  | §6.9                          | Conversation key becomes `conv:{ref}:{updatedAt}:{payloadHash}`.                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Same-timestamp snapshots must not collide (doc 02 §11.2 item 6)          |
| CCR-D2  | doc 11 §6.2; doc 11 §7 rule 3 | Add `sort_at` to `inbox_conversations` and use it as the keyset basis and cursor `t`. Doc 11 §7 rule 3 currently says `lastMessageAt`.                                                                                                                                                                                                                                                                                                                                                                             | Conversations with no public message still need a stable sort key (§2.8) |
| CCR-D3  | doc 11 §6.6                   | Add DTO names `ReadState`, `ChannelHealth`, `AttachmentUpload`, `AttachmentSignedUrl` and `InboxSetupState` to the §6.6 list. The §2 route bodies use them.                                                                                                                                                                                                                                                                                                                                                        | The routes return these shapes, and §6.6 does not name them              |
| CCR-L1  | doc 11 §6.9, §6.2             | Leader election uses a lease row in `inbox_sync_state` (key `inbox:reconciler:leader` kept). The advisory lock is still used for the per-conversation merge (drain §6.5).                                                                                                                                                                                                                                                                                                                                          | Pooler safety and bounded expiry (§9.1)                                  |
| CCR-P1  | §6.12                         | Add `downloadAttachment`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | The copier needs bytes without exposing URLs to the inbox module (§8.1)  |
| CCR-R1  | doc 11 §6.4                   | Add `GET /workspaces` (shell selector), `GET /workspaces/:workspaceId/inbox/setup` (state read), `GET /workspaces/:workspaceId/customers/:customerId/summary` (the §6.8 key), customer tag and note writes, `POST …/attachments/:attachmentId/copy` (manual copy retry), and unscoped `GET /health/ready`.                                                                                                                                                                                                         | Routes needed by the UI or ops that §6.4 does not list                   |
| CCR-R2  | §6.4, §6.6                    | `QuickReply.id` equals the Chatwoot short code, contingent on uniqueness (OQ-13). Fallback: a SellerDesk id table.                                                                                                                                                                                                                                                                                                                                                                                                 | Trust boundary: no Chatwoot numeric id reaches clients (§2.4)            |
| CCR-T1  | §6.2, §6.3 (detail in doc 13) | Add: `inbox_channels` connect-attempt columns (`state_hash`, `expires_at`) and the `connecting` status; `inbox_attachment_uploads` (outbound staging); `inbox_outbox.baseline_message_ref`; `inbox_messages.is_hydrated`; `inbox_agent_identities.revoked_at`; `inbox_provider_accounts.provisioning_step`, `provisioning_lease_until` and a provider account status; `inbox_conversations.last_synced_at`; watermark and gap columns on `inbox_sync_state`. Enums `ProvisioningStep` and `ProviderAccountStatus`. | Required by §2, §4.6, drain §6.2, §9                                     |
| CCR-T2  | §6.2                          | Add `inbox_call_budget` (`scope`, `scope_id`, `window_start`, `used`; primary key on the first three). Rows older than one hour are pruned.                                                                                                                                                                                                                                                                                                                                                                        | Cross-replica budget counter (§4.2)                                      |
| CCR-RT1 | §6.7                          | `version` on `inbox.message.upserted` is the **conversation** version after commit.                                                                                                                                                                                                                                                                                                                                                                                                                                | Clients compare versions on conversation rows (drain §6.2)               |
| CCR-O1  | §6.11                         | Add the log field `endpoint` (the §4.4 key) for provider calls.                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Traceable provider failures without raw URLs (§10.2)                     |

Corrections to dependency docs (recorded for their owners; not applied here):

- **DC-1 (doc 04 §10 step 8c).** Use K8 `POST /inbox_members` (add) and K10 `DELETE /inbox_members/destroy` (remove), not K9 `PATCH /inbox_members/update`, which replaces the whole list and races with other writers.
- **DC-2 (doc 04 §10 step 5).** Subscribe to the seven events in D5 step 8 (doc 02 §11.2 item 1), not the five in the example.
- **DC-3 (doc 02 §11.1 row 15).** Customer-facing reads should pass `filter_internal_messages`. The staff timeline deliberately does not (§2, route 4). This divergence is intended.

### Accepted risks

| ID   | Risk                                                                                                                | Owner                                           | Rationale                                                       | Mitigation                                               | Follow-up or activation condition                         |
| ---- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------- |
| AR-1 | Two conversation snapshots with the same timestamp can apply in either order until the next reconcile (drain §6.2). | Inbox backend lead (to be named before Gate G0) | Equal timestamps are rare, and the next sweep converges the row | Reconcile tail sweep; drift metric                       | Revisit if `drift_found{kind="status"}` rises after pilot |
| AR-2 | DNS rebinding against allowlisted attachment hosts (§4.9).                                                          | Platform security (to be named)                 | Hosts are fixed names; no caller-supplied URLs                  | No bearer on CDN hosts; size and time caps; redirect cap | Pin resolved addresses before GA                          |
| AR-3 | Chatwoot's Meta inbound signature check is fail-open for some channels (doc 03 G14, C7).                            | Operations, with the D22 patch decision         | This receiver does not ingest Meta directly                     | Keep Meta inbound on Chatwoot only; track the patch list | Activation: any direct Meta ingest                        |
| AR-4 | An explicit retry after `unknown_outcome` can duplicate a message (OQ-5).                                           | Product (to be named)                           | Missing a message is worse for sellers than a rare duplicate    | Reconcile before retry; UI warning                       | Revisit after pilot send-failure data                     |
