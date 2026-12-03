# 16 — Realtime and Sync Specification

> **Status: PLAN — specification; nothing implemented.**
> Date: 2026-12-02 · Owner: TBD · Part of the Unified Inbox plan (`docs/unified-inbox/`).
> Binding inputs: [doc 10](10-architecture-decisions.md) (decisions D1–D24, Gate G0 spikes) and [doc 11](11-target-architecture-and-naming-contract.md) §6 (naming contract). Where this document needs a name or behaviour the contract does not supply, it follows the contract as written, states the interim behaviour, and lists a change request in §14. Nothing here amends doc 10 or doc 11.

## Contents

**Part A — Realtime:** [1 Scope and invariants](#1-scope-and-invariants) · [2 Supabase setup](#2-supabase-setup) · [3 Server publisher](#3-server-publisher) · [4 Client](#4-client) · [5 Realtime acceptance and failure matrix](#5-realtime-acceptance-and-failure-matrix)

**Part B — Sync and reconciliation:** [6 Why reconciliation is mandatory](#6-why-reconciliation-is-mandatory) · [7 Reconciler design](#7-reconciler-design) · [8 Projection write rules and conflicts](#8-projection-write-rules-and-conflicts) · [9 Webhook-feed health](#9-webhook-feed-health) · [10 Capacity model](#10-capacity-model) · [11 Test plan](#11-test-plan) · [12 Sync acceptance and failure matrix](#12-sync-acceptance-and-failure-matrix)

**Closing:** [13 Open questions](#13-open-questions) · [14 Contract change requests](#14-contract-change-requests)

---

## 0. Evidence and conventions

- **Tags.** **[V]** verified in code (Chatwoot paths are relative to the `develop` checkout at `1d5c836c8f`; SellerDesk paths are relative to the repo root). **[I]** inferred. **[S#]** depends on spike S# in doc 10 §5. **[NR]** not run. **[ENT — do not copy]** Enterprise behaviour, recorded for awareness only.
- **Supabase and Meta statements are assumptions**, not verified facts. Each is listed in §2.2 with the design it supports and must be verified against current Supabase (or Meta) documentation.
- **References.** `doc 10 §x`, `doc 11 §x` and `AGENTS.md §x` name those files. A bare `§6.n` means doc 11 §6.n; other bare `§N` or `§N.N` means this document; `§6 row n` means the §6 table here. Chatwoot code was re-read for this document (docs 02, 04, 05 and research note 12 cross-checked); exact ranges are cited in §6.
- **SellerDesk baseline (re-read).** `apps/expo/src/providers/queryProvider.tsx:4-11` (QueryClient defaults); `apps/expo/src/app/_layout.tsx` (one `createApiClient` at mount); `packages/api-client/src/client.ts:1-12` (bare Hono `hc` wrapper, no auth header); `apps/expo/package.json:28` (`@tanstack/react-query` 5.108.4). **No `@supabase/supabase-js`** appears in any manifest or in `pnpm-lock.yaml`; `apps/api/package.json:28` is the Supabase **CLI** devDependency. **No NetInfo, no `AppState` listener and no focus or online wiring** exist under `apps/` or `packages/` [V, `rg`]. Owners: FND (D18 items 3 and 6) for the Supabase client and session storage; FND-6 for the auth header, focus and online managers and logout clearing; OQ-9 for NetInfo.
- **Scope assumption (P0).** Every workspace member can see every conversation. Hints are therefore workspace-wide. If conversation-level visibility arrives (P1), hints must be scoped per member or per conversation. Chatwoot's custom-role filtering of conversation events is **[ENT — do not copy]**; it is cited only as a signal that this matters.

---

# Part A — Realtime

## 1. Scope and invariants

**Scope.** How workspace-level changes reach clients (Supabase Realtime hints), and how the client keeps its cache correct across gaps. Out of scope: receiver internals (docs 14, 21), Needs Action rules (doc 15), the role matrix (doc 19), Meta onboarding (doc 17).

| ID  | Invariant                                                                                                                                                                    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I-1 | **Hints are not history.** Payloads carry ids and versions only (§6.7). No content, phone, handle, token, signature or raw payload (§6.11).                                  |
| I-2 | A client never renders content from a hint. It refetches, or patches only from a server response (§4.2).                                                                     |
| I-3 | Hints may be lost, duplicated, reordered or delayed. Convergence comes from refetch on reconnect, focus and online (client) and from sweeps (server) (D6, D7).               |
| I-4 | Publish happens after commit and is best-effort. A publish failure never changes the outcome of a write.                                                                     |
| I-5 | Channel authorization is enforced by Realtime RLS on the topic. Data authorization is enforced by the API on every request. The subscription is never the security boundary. |
| I-6 | `version` for a projection row never decreases, including across rebuilds and restores (§8.4).                                                                               |
| I-7 | No user read path calls Chatwoot (D4). Reads come from the projection. Only commands and bounded background work call Chatwoot.                                              |

---

## 2. Supabase setup

### 2.1 Topic, channel and events

- **Topic** `workspace:{workspaceId}:inbox` (§6.7), **private** (`config: { private: true }` at channel creation; verify the supabase-js API).
- **One channel per (signed-in session, active workspace).** Created when the inbox route tree mounts; removed on unmount, sign-out or workspace switch. Only the route adapter (`apps/expo/src/app/(workspace)/inbox/_layout.tsx`) owns it, so no background subscription exists in P0.
- **Events** are exactly the five in §6.7. Clients ignore unknown event names.
- **Not used:** presence (no fake presence, AGENTS.md §7); `postgres_changes` (it streams table rows and makes table RLS the hint boundary, contrary to I-1); client-sent broadcasts (clients never publish).

### 2.2 Assumptions

| ID     | Assumption                                                                                                                                                                  | Design that depends on it             | Verify                                            |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------- |
| A-RT-1 | Realtime Authorization for private channels is enabled; policies on `realtime.messages` are evaluated.                                                                      | §2.3                                  | Supabase Realtime Authorization docs              |
| A-RT-2 | The API can broadcast by REST with the server-only key, several messages per request. Assumed body `{ messages: [{ topic, event, payload, private }] }`.                    | §3.3, §3.5 batch size                 | Broadcast REST reference: path, body, batch limit |
| A-RT-3 | Policies are evaluated when a client **joins**; a joined subscription is not re-checked per message. Whether a token refresh re-authorizes a joined channel is **unknown**. | §2.4 revocation (critical)            | Realtime authorization on token change            |
| A-RT-4 | Access-token lifetime is the Supabase Auth default (assumed 1 h) and configurable.                                                                                          | §2.4 exposure window                  | Auth JWT expiry settings                          |
| A-RT-5 | supabase-js forwards refreshed tokens to Realtime. On React Native, auto-refresh must be started and stopped with `AppState`.                                               | §2.5                                  | supabase-js React Native guide                    |
| A-RT-6 | Plan limits (connections, messages per second, quota) cover the average column in §3.7 with headroom.                                                                       | §3.7                                  | Realtime limits and pricing                       |
| A-RT-7 | Transaction-mode connection poolers do not support session-level advisory locks.                                                                                            | §7.1 (transaction-scoped lock chosen) | Supavisor pooling modes                           |

### 2.3 RLS sketch on `realtime.messages`

```sql
-- sketch — not a migration. Column and function names are proposals for doc 13.
create function public.inbox_topic_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspace_members wm
    where wm.user_id = (select auth.uid())
      and (select realtime.topic()) = 'workspace:' || wm.workspace_id::text || ':inbox'
  );
$$;

create policy inbox_hints_select_members
on realtime.messages
for select
to authenticated
using (
  realtime.messages.extension = 'broadcast'
  and (select public.inbox_topic_member())
);
-- No insert, update or delete policy for authenticated: clients cannot publish or alter messages.
```

- The topic is compared by **equality** with a rebuilt string; casting its segment to `uuid` would turn a malformed topic into a server error. `SECURITY DEFINER` lets the lookup ignore `workspace_members` RLS, and the empty `search_path` with qualified names reduces hijack risk (verify Supabase guidance).
- Wrapping `auth.uid()` and `realtime.topic()` in `(select …)` is intended to cache each value per statement (verify). Hono runs its own membership check (§2.4), and inbox tables are never exposed through the Data API to `authenticated` (AGENTS.md §4).

### 2.4 Membership, caching and revocation

| Layer                                      | Membership source                | Cache                                                         | When a removal takes effect                               |
| ------------------------------------------ | -------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------- |
| Hono API (`requireWorkspace`, doc 11 §7.2) | `workspace_members`, per request | None in P0                                                    | Next request (403 or 404)                                 |
| Realtime join (RLS)                        | `workspace_members`, at join     | No application cache; Realtime's own caching unknown (A-RT-3) | Next join, or re-authorization if A-RT-3 holds            |
| Client                                     | None; learns from 403 or 404     | QueryClient cache until cleared                               | Next refetch, which leads to leaving the workspace (§2.6) |

- A removed member with an open socket learns **only ids, versions and counts**. Content is served only by the API, which denies from T0.
- **Exposure window:** until the earliest of the client's next hint-triggered refetch (immediate for any client that reacts to hints), a rejoin, or token expiry (A-RT-4). Worst case, for a client that ignores hints, is the token lifetime. Accepted risk **R-RT-1** (§5.2).
- **Do not put roles or membership in JWT claims.** They would be stale until the next refresh. Authorization reads the database on each request.
- No in-process membership cache in P0. If one is added, its TTL is the revocation latency; it must be at most 15 s (proposal) with same-replica invalidation.

### 2.5 JWT usage and refresh

| Platform        | Session storage                                                | Refresh                                                                                             | Realtime token                             |
| --------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Web             | supabase-js default browser storage (verify)                   | Auto-refresh while the app runs; tabs coordinate refresh (verify)                                   | The session token, through the same client |
| iOS and Android | Secure-storage adapter behind `@repo/supabase` (library: OQ-8) | Auto-refresh only while `AppState` is `active`: start on active, stop otherwise (pattern to verify) | The session token, through the same client |

- `@repo/api-client` reads the **current** session access token per request (AGENTS.md §5) and sets `Authorization: Bearer`. Today it injects no header (FND-6, D18).
- On `401 unauthorized`: refresh the session **once**, then retry **idempotent reads only**. Sends are never retried automatically (§4.5).
- On `SIGNED_OUT` or refresh failure: remove inbox channels, stop timers, `queryClient.clear()` (§6.8: cleared on logout), route to sign-in.
- A refresh during a live subscription must not drop the channel (AC-RT-14, staging with a short token lifetime).

### 2.6 Channel lifecycle

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> joining: inbox mounted and workspace active
  joining --> joined: SUBSCRIBED
  joining --> denied: join rejected by RLS
  joining --> backoff: timeout or error
  joined --> backoff: CLOSED or CHANNEL_ERROR
  backoff --> joining: timer fires
  joined --> idle: unmount, workspace switch, sign-out
  denied --> idle: membership refetch shows no access
```

- `denied` is terminal for the workspace. The client stops retrying the join, refetches membership-scoped data (which returns 403 or 404), and leaves.
- Subscribe status names come from supabase-js (verify).
- Handler closures capture `workspaceId` at subscribe time and check it before writing, so a late hint from a previous workspace cannot enter the current cache.

---

## 3. Server publisher

### 3.1 Producers and the ChangeSet

Producers (§6.9 loop names): `webhookDrain`, `outboxSender`, `attachmentCopier`, `reconciler`, `channelHealth`. Each projection transaction returns a **ChangeSet** listing only rows whose `version` changed in that transaction (§8.4). It is consumed after commit.

```ts
// sketch — ChangeSet is built inside the transaction and handed to the publisher after commit
type ProjectionChangeSet = {
  workspaceId: string;
  conversations: { conversationId: string; version: number }[];
  messages: { conversationId: string; messageId: string; version: number }[];
  countsChanged: boolean; // a count input changed
  readReceipts: { conversationId: string; memberId: string }[]; // F3 mark read or unread only
  channels: { channelId: string; status: ChannelStatus }[];
};

const changes = await db.transaction(async (tx) => {
  const result = await applyReceiptToProjection(tx, receipt); // database writes only, no network I/O
  await markReceiptDone(tx, receipt.id);
  return result;
});
realtimePublisher.enqueue(changes); // synchronous, bounded, never throws, never inside the transaction
```

### 3.2 After-commit rules

- Nothing is published from inside a transaction, so a rollback cannot publish a hint for state that never existed (I-4). `enqueue` never awaits network I/O, so write latency is unaffected.
- A crash between commit and enqueue loses that hint. §5 covers it: the next refetch, or the 5-minute safety refresh while joined, converges. P0 has no realtime outbox table (§3.3, option E).
- A message change that also changes its conversation row produces **both** `inbox.message.upserted` and `inbox.conversation.upserted`.

### 3.3 Publish mechanism options

| Option                                                                            | How                                                      | Advantages                                                                                                                      | Disadvantages                                                                                                                                     | Verdict                                                     |
| --------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| **A.** In-process after-commit broadcast over Realtime REST, service key, batched | API posts coalesced `messages[]` batches (A-RT-2)        | After commit; batching in app code; no database write amplification; failure isolated from writes; same deployable as producers | Extra outbound dependency; best-effort delivery; server key held by the API (already in §6.10)                                                    | **Recommended**                                             |
| **B.** `realtime.send` inside the write transaction                               | SQL function called from projection code [verify timing] | No HTTP hop                                                                                                                     | Hint can precede commit or be lost on rollback; a publish error rolls back the write unless wrapped in a savepoint (breaks I-4); hard to coalesce | Rejected                                                    |
| **C.** Trigger-based `realtime.broadcast_changes`                                 | Row triggers emit row-shaped messages                    | No application code                                                                                                             | Fires on no-op writes and sweeps; leaks row shape into the topic; cannot coalesce or redact                                                       | Rejected                                                    |
| **D.** Client `postgres_changes` on inbox tables                                  | Clients subscribe to table changes                       | No server code                                                                                                                  | Row payloads reach clients; table RLS per change per subscriber; contradicts I-1                                                                  | Rejected                                                    |
| **E.** Durable realtime outbox table                                              | Same-transaction outbox rows, drained and published      | Replayable attempts                                                                                                             | Extra write per change; hints are advisory and refetch-recoverable                                                                                | Not in P0. Revisit if P1 push needs durability (doc 10 §4). |

### 3.4 Payloads (exact §6.7 keys)

| Event                          | Payload keys                             | Version source                             | Produced when                                                                                           | Client action (§4.2)                                                          |
| ------------------------------ | ---------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `inbox.message.upserted`       | `conversationId`, `messageId`, `version` | `inbox_messages.version` after commit      | A message row changed (new, status, attachment copy state)                                              | Debounced thread refetch (no patch: `InboxMessage` has no version yet, CR-04) |
| `inbox.conversation.upserted`  | `conversationId`, `version`              | `inbox_conversations.version` after commit | A conversation row changed (last message, status, assignee, labels, needs-action, window, count inputs) | Version-guarded detail invalidation; debounced list refetch                   |
| `inbox.conversation.read`      | `conversationId`, `memberId`             | None (CR-02)                               | A member marked read or unread (F3)                                                                     | Debounced counts and list refetch; detail invalidation                        |
| `inbox.counts.changed`         | `{}`                                     | None                                       | A count input changed (after coalescing)                                                                | Debounced counts refetch                                                      |
| `inbox.channel.status_changed` | `channelId`, `status`                    | None (CR-03)                               | `inbox_channels.status` changed                                                                         | Debounced channel refetch; templates when `connected`                         |

### 3.5 Coalescing, batching and bounds

| Constant (code, not env)            |                                  Value | Rule                                                                                                                                                |
| ----------------------------------- | -------------------------------------: | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INBOX_RT_COALESCE_CONVERSATION_MS` |                                    250 | Per (workspace, conversation), trailing. Keep the **highest** version; emit once per window. Skipped versions are harmless because clients refetch. |
| `INBOX_RT_COALESCE_COUNTS_MS`       |                                   1000 | Per workspace, trailing. `countsChanged` is boolean, so one hint covers the window.                                                                 |
| Read hints                          |                                   none | Rare (user action); immediate.                                                                                                                      |
| `INBOX_RT_PUBLISH_BATCH_MAX`        |                                     50 | Messages per REST request (A-RT-2).                                                                                                                 |
| `INBOX_RT_PUBLISH_FLUSH_MS`         |                                    100 | Flush cadence for a non-empty batch.                                                                                                                |
| `INBOX_RT_PUBLISH_QUEUE_MAX`        |                                   5000 | Per process. On overflow, drop the oldest hint and count it.                                                                                        |
| `INBOX_RT_PUBLISH_TIMEOUT_MS`       |                                   2000 | Per request (`AbortSignal.timeout`).                                                                                                                |
| `INBOX_RT_PUBLISH_CONCURRENCY`      |                                      2 | In-flight requests per process.                                                                                                                     |
| Retry                               |                         1 after 300 ms | Then drop, log, count `inbox.realtime.published{result=error}`.                                                                                     |
| Circuit                             | Open 30 s after 5 consecutive failures | Hints are dropped and counted while open; a half-open probe decides.                                                                                |

### 3.6 Failure tolerance

- Publisher code runs in `try`. Its catch logs `loop: 'realtimePublisher'`, `workspaceId`, `errorCode`, never the payload. It never rethrows into a producer, and no producer awaits `enqueue`.
- Counter `inbox.realtime.published` gets a `result` label (`ok`, `error`, `dropped`) (CR-11).

### 3.7 Volume and fan-out

Assumptions [I]: 500 public messages per workspace per day (0.35 per minute); 50 outbound messages per day, each with two status transitions; 3 members per workspace; 3 hints per message before coalescing (message, conversation, counts).

Hints per workspace per minute: 0.35 × 3 + (50 × 2 ÷ 1440 ≈ 0.07) ≈ **1.1**.

| Workspaces | Hints per minute (average) | Hints per second (average) | Deliveries per second (× 3 members) | Deliveries per second at ×10 burst (bound, not forecast) |
| ---------: | -------------------------: | -------------------------: | ----------------------------------: | -------------------------------------------------------: |
|        100 |                        110 |                        1.8 |                                 5.5 |                                                       55 |
|        500 |                        555 |                        9.3 |                                  28 |                                                      280 |
|      2,000 |                      2,220 |                         37 |                                 111 |                                                    1,110 |

- Publish requests: 2,000 workspaces need about 1 to 2 requests per second on average across the fleet (50 messages per request, 100 ms flush).
- Client API load (derived; none reaches Chatwoot, I-7): assume 600 concurrently active clients (10% of 6,000 members). Each refetches about 2.5 times per minute (list ≈ 1.1, counts ≈ 1.1, thread ≈ 0.3), about 1,500 requests per minute.
- A-RT-6 quotas must cover the average column with headroom.

---

## 4. Client

### 4.1 Lifecycle hook

```ts
// sketch — @repo/inbox/src/realtime/useInboxRealtime.ts (path proposed)
export function useInboxRealtime(workspaceId: string) {
  const queryClient = useQueryClient();

  useEffect(() => {
    const scheduler = createInboxRefetchScheduler(queryClient, workspaceId); // debounced, cancellable
    const lifecycle = createInboxConnectionLifecycle({ workspaceId, scheduler }); // backoff, fallback, AppState, online
    const channel = supabase.channel(inboxTopic(workspaceId), { config: { private: true } });

    registerInboxHintHandlers(channel, { queryClient, workspaceId, scheduler });
    channel.subscribe((status) => lifecycle.onChannelStatus(status));
    lifecycle.start();

    return () => {
      lifecycle.stop(); // clears reconnect, fallback and safety timers and listeners
      scheduler.cancelAll(); // clears debounce timers
      void supabase.removeChannel(channel); // verify API name
    };
  }, [queryClient, workspaceId]);
}
```

`inboxTopic(workspaceId)` returns `workspace:${workspaceId}:inbox`. The route adapter mounts the hook once; components never subscribe directly.

### 4.2 Per-event cache rules

Keys are exactly §6.8. A **prefix** means array-prefix matching, so `['inbox','conversations', ws]` covers every tab and filter.

| Hint                           | Target keys                                                                            | Guard                                                                | Action                                                                                        | Reason                                                              |
| ------------------------------ | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `inbox.message.upserted`       | `['inbox','timeline', ws, conversationId]` if cached                                   | None until CR-04                                                     | Debounced refetch of active timeline pages (`exact`), capped at `INBOX_RT_TIMELINE_MAX_PAGES` | The message body is not in the hint                                 |
| `inbox.conversation.upserted`  | `['inbox','conversation', ws, conversationId]`; prefix `['inbox','conversations', ws]` | `hint.version > cached.version` (detail must carry `version`, CR-04) | Invalidate the detail if newer; debounced list refetch (1500 ms)                              | Tab membership (D9, D10) is decided by the server, never recomputed |
| `inbox.conversation.read`      | `['inbox','counts', ws]`; prefix `['inbox','conversations', ws]`; the detail           | None (no version; CR-02)                                             | Debounced refetch only                                                                        | A stale read hint must not clear unread after a newer message       |
| `inbox.counts.changed`         | `['inbox','counts', ws]`                                                               | None                                                                 | Debounced refetch (2000 ms)                                                                   | Aggregate; the payload is empty                                     |
| `inbox.channel.status_changed` | `['inbox','channels', ws]`; `['inbox','templates', ws, channelId]` when `connected`    | None (no version; CR-03)                                             | Debounced channel refetch; invalidate templates                                               | No ordering field yet                                               |

**Patch policy.** `setQueryData` is used only for (a) optimistic writes with rollback (send, mark read) and (b) merging a server page into the same key, deduplicated by id. Everything else invalidates or refetches.

**Example.** Hint `inbox.conversation.upserted {conversationId: "c_81", version: 12}` with a cached detail at version 11: invalidate `['inbox','conversation', ws, 'c_81']` (one GET) and schedule the list prefix refetch. With a detail at version 12 or later: no-op. If no cached page contains `c_81`, the list refetch is still scheduled, because the conversation may belong on the first page.

```ts
// sketch
export function isHintNewerThanCache(
  cachedVersion: number | undefined,
  hintVersion: number
): boolean {
  return hintVersion > (cachedVersion ?? 0); // duplicates and stale hints fail; invalidating a missing key is a no-op
}
```

**Timeline dedupe.** Merge pages into a `Map` keyed by message `id`, ordered `(createdAt desc, id desc)`. Never append without a lookup. Optimistic items use `local:{clientMessageId}` and are removed when a server item with the same `messageId` is merged.

### 4.3 Refetch scheduler and staleness

- Debounce, trailing edge only: `INBOX_RT_INVALIDATE_DEBOUNCE_MS` = 1500 for list, thread and channel; `INBOX_RT_COUNTS_DEBOUNCE_MS` = 2000 for counts. A burst costs one request per key.
- `staleTime` for inbox keys is 0, so focus refetches are not blocked by the 30 s default in `queryProvider.tsx`. Timers are owned by the scheduler and cleared by `cancelAll()`.

### 4.4 Unread and counts

- Counts are computed per member by the server (D8). The client never derives `hasUnread`.
- **Opening a conversation** issues an optimistic `POST …/read` with rollback: patch the list row (`hasUnread = false`, `unreadCount = 0`) and the detail; restore the snapshot on error. This is the only low-risk optimistic patch besides send (AGENTS.md §5).
- **Mark unread** has no optimistic patch; it refetches on success. Another device of the same member receives `inbox.conversation.read` and refetches counts. Other members' reads also refetch counts, because the client does not know its own `memberId` (CR-05); the debounce bounds this.

### 4.5 Optimistic send and outbox reconciliation

```mermaid
stateDiagram-v2
  [*] --> composing
  composing --> pending: user sends, clientMessageId created once
  pending --> sent: response with messageId
  pending --> failed: typed error from the API
  pending --> unconfirmed: no response within INBOX_RT_SEND_TIMEOUT_MS
  unconfirmed --> sent: resend returns the original messageId
  unconfirmed --> failed: resend returns an error
  failed --> pending: user retry
  sent --> [*]
```

1. `clientMessageId` is a UUID created **once per user send** and kept with the draft until the send resolves. A retry reuses it.
2. **Two retry paths, both per D14.** If the server has a message id (response received, status `failed`), retry calls `POST …/messages/:id/retry`. If the response was lost, the client re-POSTs the **same** `clientMessageId`; the server returns the original result (`duplicate_client_message`, §6.5) and does not call Chatwoot twice.
3. **No automatic retry in P0** (`mutations.retry` stays `false`). The user is the retry trigger, which keeps duplicate-risk decisions with the user (AGENTS.md §5).
4. `unconfirmed` shows "Sending…", then "Not confirmed. Resend?". The copy must not claim delivery (AGENTS.md §7; wording is OQ-15).
5. Once a `messageId` is known, timeline merge by id replaces the local item. Until CR-04 adds `InboxMessage.clientMessageId`, a lost-response send is matched only after the replayed POST returns its id.
6. Drafts stay in local screen state across failures; surviving an app kill needs persistence (OQ-8). The client never reads `inbox_outbox`; server-side resolution is §8.8.

Constants: `INBOX_RT_SEND_PENDING_WARN_MS` = 15000 ("still sending"); `INBOX_RT_SEND_TIMEOUT_MS` = 30000 (abort, then `unconfirmed`).

### 4.6 Lifecycle triggers

| Trigger           | Signal                                                                                         | Action                                                                                                                                                                               | Rate limit                                    |
| ----------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| Foreground        | `AppState` `active`; web `visibilitychange` visible; NetInfo or `online` regained; web `focus` | Rejoin if not `joined`; refetch list page 1, counts and thread head; start session auto-refresh (native). Web `focus` runs TanStack `focusManager` for stale active queries instead. | `INBOX_RT_FOREGROUND_MIN_INTERVAL_MS` = 10000 |
| Background        | `AppState` `background` or `inactive`                                                          | Stop fallback polling and safety refresh; stop session auto-refresh; let the OS close the socket                                                                                     | None                                          |
| Channel reconnect | `SUBSCRIBED` after `CLOSED` or `CHANNEL_ERROR`                                                 | Refetch as foreground (a gap is assumed)                                                                                                                                             | Debounce only                                 |
| Open conversation | Route change                                                                                   | Detail and thread head, plus `on_open` refresh (§7.10)                                                                                                                               | One in-flight request per conversation        |

TanStack Query v5 provides `focusManager.setEventListener` and `onlineManager.setEventListener`. Wire them to AppState, NetInfo and the web events (verify against 5.108.4 [NR]).

### 4.7 Backoff, fallback polling and safety refresh

| Constant (code, not env)      |  Value | Use                                                                                                                                 |
| ----------------------------- | -----: | ----------------------------------------------------------------------------------------------------------------------------------- |
| `INBOX_RT_RECONNECT_BASE_MS`  |   1000 | First reconnect delay                                                                                                               |
| `INBOX_RT_RECONNECT_MAX_MS`   |  30000 | Cap                                                                                                                                 |
| `INBOX_RT_RECONNECT_JITTER`   |    0.5 | Equal jitter: `min(BASE × 2^attempt, MAX) × (1 − JITTER × random())`                                                                |
| `INBOX_RT_FALLBACK_AFTER_MS`  |  10000 | Not `joined` for this long while visible: fallback polling starts                                                                   |
| `INBOX_RT_FALLBACK_POLL_MS`   |  20000 | Fallback cadence (doc 11 §8 range is 15–30 s)                                                                                       |
| `INBOX_RT_SAFETY_REFRESH_MS`  | 300000 | While `joined` and visible: refetch the thread head and counts. Catches a silently dead socket and publisher drops.                 |
| `INBOX_RT_TIMELINE_MAX_PAGES` |      5 | Memory bound per open thread. Drop the oldest-loaded pages beyond the cap; never the newest. Verify TanStack page retention ([NR]). |

- Fallback starts when the channel has not been `joined` for `INBOX_RT_FALLBACK_AFTER_MS` while visible or foregrounded, and stops at the first `joined`. It polls the foreground keys (list page 1, counts, thread head).
- Fallback is **per client**. If all 600 active clients were in fallback at once, polling every 20 s with three keys would add about 5,400 requests per minute to the API. That is why fallback is gated on not-joined and not backgrounded. None of it reaches Chatwoot. Safety refresh runs only while `joined`; fallback covers the not-joined case.
- Backoff: `delay = min(BASE × 2^attempt, MAX) × (1 − JITTER × random())`, reset on `joined`. The connection banner appears after 10 consecutive failures. Automatic recovery stays banner-free (doc 11 §8), but AGENTS.md §7 requires an explicit network-error state.

### 4.8 Native, multi-tab and memory safety

- **Native background.** P0 has no background socket and no push (push is P1, doc 10 §4). Assume **no events while backgrounded** (verify on device [NR]). Every foreground transition refetches. Android may keep a socket alive; nothing depends on that.
- **Multiple tabs and devices.** Each web tab has its own QueryClient and channel (N tabs, N sockets; acceptable in P0). Read state is per member, so a read in one tab or device refetches counts in the others. Sign-out in one tab should reach others through storage events (verify); otherwise the 401 path (§2.5) clears them.
- **Leaks.** One channel per mounted inbox tree, removed in cleanup; zero live channels after 100 mount and unmount cycles (AC-RT-10). All timers are owned by the lifecycle or scheduler and cleared in `stop()` or `cancelAll()`. Handlers check the current workspace before touching the cache. **Cache hygiene.** On workspace switch: `cancelQueries` for the old workspace keys, then `removeQueries` by predicate on the workspace segment (index 2 in §6.8 keys). On logout: `clear()`. No Zustand or other store duplicates server data (AGENTS.md §5).

---

## 5. Realtime acceptance and failure matrix

### 5.1 Acceptance criteria

| ID       | Criterion                                                                                                                                                                          | Verified by                                 |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| AC-RT-01 | A member can subscribe to `workspace:{id}:inbox`; a non-member is denied.                                                                                                          | Integration test, two users, two workspaces |
| AC-RT-02 | A removed member is denied on the next join; every inbox route returns 403 or 404 on the next request.                                                                             | Integration test with removal               |
| AC-RT-03 | A publish failure (500, timeout, open circuit) never fails the write; the transaction commits and the row is correct.                                                              | Fault injection in the publisher            |
| AC-RT-04 | No hint is published for a rolled-back transaction.                                                                                                                                | Rollback test                               |
| AC-RT-05 | Payload keys match §6.7 exactly; no content, phone, handle, token or signature.                                                                                                    | Schema test, log scan                       |
| AC-RT-06 | Replayed, duplicated and permuted hints leave the client cache equal to a fresh refetch.                                                                                           | Property test (§11 test 6)                  |
| AC-RT-07 | After a 2-minute disconnect with at least 5 messages, list, counts and thread show the new messages within 2 s p95 of reconnect on a staging device (threshold confirmed in soak). | Device test                                 |
| AC-RT-08 | Background 30 minutes, then foreground: convergence, and no duplicate messages in the timeline.                                                                                    | Device test                                 |
| AC-RT-09 | Workspace switch and logout leave no cached data from the previous workspace or session.                                                                                           | Cache inspection                            |
| AC-RT-10 | After 100 mount and unmount cycles: zero channels, timers and listeners remain.                                                                                                    | Leak test                                   |
| AC-RT-11 | Fallback starts within `INBOX_RT_FALLBACK_AFTER_MS` (+1 s) while visible and not joined; stops within one poll after `joined`.                                                     | Timer-controlled test                       |
| AC-RT-12 | An optimistic send goes pending to sent or failed. A lost response, replayed with the same `clientMessageId`, produces exactly one Chatwoot message.                               | Integration test, fake provider and staging |
| AC-RT-13 | 100 messages to one conversation within 1 s produce at most 4 conversation hints and at most 2 counts hints; the final hinted version is the latest.                               | Publisher unit test                         |
| AC-RT-14 | A token refresh during a live subscription keeps the channel joined (short-lifetime staging project).                                                                              | Staging test (A-RT-3, A-RT-5)               |

### 5.2 Failure matrix (realtime)

|       # | Failure                                                       | Detection                                            | Client behaviour                                                                  | Server behaviour                        | Bound and recovery                                                  |
| ------: | ------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------- |
|      R1 | Socket drops                                                  | `CLOSED` or `CHANNEL_ERROR`                          | Backoff reconnect; refetch on `joined`                                            | None                                    | Backoff max (30 s) plus refetch                                     |
|      R2 | Join denied (RLS)                                             | `denied` state                                       | Stop joining; refetch membership-scoped data; leave                               | None                                    | Immediate                                                           |
|      R3 | Token expired while backgrounded                              | 401 on refetch                                       | Refresh once; retry the idempotent read; sign out if refresh fails                | None                                    | One refresh attempt                                                 |
|      R4 | Hint lost (publisher error; crash between commit and enqueue) | Counter `result=error`                               | None needed                                                                       | Counted                                 | Next event, next foreground, or safety refresh (5 min while joined) |
|      R5 | Hint storm (1000 per minute)                                  | Coalescing                                           | One debounced refetch per key per window                                          | Coalesced to 250 ms and 1 s windows     | Bounded by debounce                                                 |
|      R6 | Duplicate or out-of-order hints                               | Version compare                                      | Ignored (`version ≤ cached`)                                                      | None                                    | None                                                                |
|      R7 | Hint for an uncached conversation                             | Cache miss                                           | Only the list refetch is scheduled                                                | None                                    | None                                                                |
|      R8 | Publisher queue full                                          | Queue length                                         | Converges at the next refetch                                                     | Oldest hint dropped and counted         | Safety refresh                                                      |
|      R9 | Realtime unavailable                                          | Repeated `CHANNEL_ERROR`                             | Fallback polling every 20 s while visible; refetch on focus                       | None                                    | Fallback                                                            |
|     R10 | Membership revoked, socket open                               | Next hint triggers a refetch that returns 403 or 404 | Leave the workspace; clear its cache                                              | API denies from T0                      | Accepted risk R-RT-1                                                |
|     R11 | Send response lost                                            | Pending past `INBOX_RT_SEND_TIMEOUT_MS`              | `unconfirmed`; resend with the same `clientMessageId`                             | Returns the original result             | One Chatwoot message (AC-RT-12)                                     |
|     R12 | App killed during a send                                      | Next launch                                          | Draft and pending bubble gone; the thread refetch shows any message that did send | None                                    | "May have been sent" wording is OQ-15                               |
|     R13 | Workspace switch with a fetch in flight                       | Workspace id mismatch                                | Late responses discarded; old keys cancelled                                      | None                                    | Immediate                                                           |
|     R14 | Client clock wrong                                            | None                                                 | None: ordering uses server versions and server times                              | Windows use server clocks (doc 11 §7.4) | None                                                                |
| **R15** | **Missed events recovered by refetch**                        | Reconnect, foreground or safety refresh              | Refetch list page 1, counts and thread head; dedupe by id                         | None                                    | Converges after the first refetch (AC-RT-07)                        |

**Accepted risk R-RT-1 (membership revoked, socket open).**

- _Scenario and impact:_ a removed member's socket keeps delivering hints (ids, versions, counts) until a refetch, a rejoin or token expiry in the worst case (R10). The member learns activity metadata, never content.
- _Rationale:_ content is API-only and denied from T0; the hint path is metadata-only by design (I-1).
- _Mitigation:_ no content in hints; the first hint triggers a refetch that returns 403; no roles in JWT claims.
- _Follow-up:_ confirm A-RT-3. If Realtime does not re-check joined subscriptions, evaluate shorter token lifetimes for inbox sessions or per-member topics. Re-review when P1 visibility scoping lands.
- _Owner:_ TBD (product and security).

---

# Part B — Sync and reconciliation

## 6. Why reconciliation is mandatory

Chatwoot gives no delivery guarantee for account webhooks. Each verified limit below has evidence and a design response.

|   # | Verified limit                                                                                                                                                                                                   | Evidence                                                                                                     | Design response                                                                                                                                             |
| --: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
|   1 | Webhook POST has a 5 s timeout; a non-2xx or exception is logged; no retry; no dead letter                                                                                                                       | `lib/webhooks/trigger.rb:24-40,116-123`; `app/jobs/webhook_job.rb:1-8` (no `retry_on`); doc 04 §7.6          | Durable receipt and 2xx in under 5 s (D5), plus sweeps (§7)                                                                                                 |
|   2 | No delivery log, no replay, no changed-since for messages or contacts                                                                                                                                            | Doc 02 §10 (absent in every searched path)                                                                   | Only REST re-reads recover a gap (§7)                                                                                                                       |
|   3 | No ordering; enqueue order is not delivery order                                                                                                                                                                 | Doc 02 §7.7 [I]; S4                                                                                          | Monotonic guards (§8)                                                                                                                                       |
|   4 | Delivery IDs are minted per enqueue and per endpoint; a retried `EventDispatcherJob` mints new ids                                                                                                               | `app/listeners/webhook_listener.rb:134-144`; research note 12 claim 4                                        | Dedupe is an optimisation; handlers are idempotent                                                                                                          |
|   5 | Payload is rebuilt at job time; `X-Chatwoot-Timestamp` is send time; no state version in the payload                                                                                                             | `lib/webhooks/trigger.rb:52-63`; research note 12 claim 4                                                    | Timestamp is a replay guard only; ties need verify-after-conflict (§8.2)                                                                                    |
|   6 | A job whose record was deleted before it runs is discarded                                                                                                                                                       | `app/jobs/application_job.rb:3-7`                                                                            | Deletions vanish silently; deep reads detect them (§8.5)                                                                                                    |
|   7 | `conversation_updated` fires only on a fixed key list; not for `last_activity_at`, `unread_count` or last-seen                                                                                                   | `app/models/conversation.rb:355-372`; doc 02 §7.8                                                            | Activity needs message events; attribute changes need deep reads                                                                                            |
|   8 | No message `show` route; `message_updated` has no changed attributes; `after=` cannot see status changes                                                                                                         | `config/routes.rb:212`; doc 02 §6.8, §10                                                                     | Status sweep re-reads windows (§7.4)                                                                                                                        |
|   9 | Message reads: `after` filters by id but orders by `created_at`, limit 100; the `after`+`before` window is inclusive at its lower bound, limit 1000; with no cursor, the latest 20                               | `app/finders/message_finder.rb:39-58`                                                                        | Page-full rule (§7.6); commit-order overlap (§7.7); S4                                                                                                      |
|  10 | Conversation list: default `status=open`; 25 per page; offset-based; sorted by `last_activity_at` (no `updated_at` sort key); `updated_within` is unpaginated                                                    | `app/services/conversations/sort_service.rb:3-22`; `app/finders/conversation_finder.rb:194-197`; doc 04 §7.3 | Tail follows activity; deep covers the rest; never use `updated_within`                                                                                     |
|  11 | `last_activity_at` and `updated_at` are written together with `update_columns` on message creation, with no callbacks and no webhook                                                                             | `app/models/concerns/conversation_message_activity.rb:21-36`                                                 | `updated_at` moves without an event: a usable tuple component, not a sort key                                                                               |
|  12 | Counts: `conversations/meta` is a full aggregate per call, 30 per minute per token                                                                                                                               | Doc 02 §10; doc 04 CV3 (`rack_attack.rb:391`)                                                                | Counts come from the projection; the reconciler never calls meta                                                                                            |
|  13 | Rate limit: `req/ip` default 3000 per minute, production only, keyed by IP; per-token conversation list 1000 per minute                                                                                          | `config/initializers/rack_attack.rb:144,455` (`RACK_ATTACK_LIMIT`); doc 04 §7.1                              | Configurable in our Chatwoot deployment (D15). The real ceiling is Chatwoot capacity (§10.6).                                                               |
|  14 | Message flood guard: 200 per conversation per minute                                                                                                                                                             | Doc 04 §7.2                                                                                                  | Backfill pacing (§7.10)                                                                                                                                     |
|  15 | Contact merge and delete, and conversation deletion, are not webhook events                                                                                                                                      | D5 step 10; doc 02 §9 (`remove_orphan_conversations_job`)                                                    | Deep reads detect them (§8.5)                                                                                                                               |
|  16 | Snoozes older than 3 days never wake                                                                                                                                                                             | Research note 12 claim 14                                                                                    | Mirror Chatwoot; do not invent wake-ups                                                                                                                     |
|  17 | Chatwoot's own ActionCable client recovers at most 100 missed messages                                                                                                                                           | Doc 05 §3.5                                                                                                  | Confirms the refetch design (§4)                                                                                                                            |
|  18 | **Silent Chatwoot drops.** Inbound is acknowledged then dropped (a stuck dedupe key for a day; a reauthorization flag that drops all inbound). An outbound "Meta error without message" leaves status unchanged. | Doc 03 §3.4, §5.5                                                                                            | **Not recoverable by REST**: the message never exists in Chatwoot. Covered by channel health, the canary (§9) and explicit UI states. Accepted risk R-SY-1. |
|  19 | Channel health is not in the API; `GET …/health` is a live Meta call                                                                                                                                             | Doc 03 §8.2                                                                                                  | Health poll is budgeted and infrequent (§10.2)                                                                                                              |

**Conclusion.** Reconciliation is mandatory for rows 1 to 17 and for the health mirror in row 19. It cannot recover row 18, which is why channel health, send-state honesty and the canary are separate requirements.

**Accepted risk R-SY-1 (silent Chatwoot drops).** _Scenario:_ Chatwoot drops a message (doc 03 §3.4) and never stores it. _Impact:_ the seller never sees it. _Rationale:_ REST cannot recover what Chatwoot never stored. _Mitigation:_ channel health mirror, canary, reauthorization UI, and the "unconfirmed" send state (§4.5). _Follow-up:_ per-channel S-checks at G0. _Owner:_ TBD.

---

## 7. Reconciler design

### 7.1 Leader election

- **Lock.** Transaction-scoped advisory lock `inbox:reconciler:leader` (§6.9), taken with the non-blocking `pg_try_advisory_xact_lock`.
- **Lease.** A row in `inbox_sync_state` (scope `reconciler:leader`; CR-08) holding `holder` and `lease_expires_at`.
- **One short transaction per acquire or renew:** try the lock, then conditionally update the lease. The lock releases at commit, so a dead process cannot hold it and a transaction-mode pooler cannot strand it (A-RT-7). Lease comparisons use database `now()`, never replica clocks.
- **Timing.** Lease TTL 30 s; renew every 10 s; followers attempt every 10 s with 0–3 s jitter. Worst-case failover ≈ 30 s + 13 s ≈ 45 s.
- **Fencing.** The leader re-checks its lease before each call batch and each state write. On failure it stops at the next call boundary without advancing cursors. Writes are monotonic, so a zombie leader cannot corrupt state; it can only waste calls, which the re-check bounds.
- **Raw SQL exception.** Drizzle has no advisory-lock API [I]. The lock call is one named, tested helper and the only exception to "Drizzle for queries" (AGENTS.md §4).

```ts
// sketch
async function claimReconcilerLease(db: Db, replicaId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const locked = await tryTransactionAdvisoryLock(tx, 'inbox:reconciler:leader'); // named helper
    if (!locked) return false;
    return renewOrTakeLease(tx, { scope: 'reconciler:leader', holder: replicaId, ttlSeconds: 30 });
    // renewOrTakeLease: upsert the scope row, then UPDATE … WHERE holder = :me OR lease_expires_at < now()
  });
}
```

### 7.2 Scheduler and queues

- The leader ticks every 5 s and reads due units from `inbox_sync_state` (`next_due_at ≤ now()`, ordered, limit 50). The in-memory queue is rebuilt from persisted state after failover. There is no queue table, so nothing is lost on failover.
- A **unit** is one bounded step: one tail page, one conversation's catch-up, one status window, one deep page or one backfill page. At most `MAX_CALLS_PER_UNIT` = 25 Chatwoot calls.
- **Fairness:** round-robin across workspaces; one unit in flight per workspace; four per leader.
- **Per-conversation exclusion.** Advisory lock `inbox:conv:{workspaceId}:{provider_conversation_ref}`, held only around the write transaction and **never across a Chatwoot call** (doc 11 §3, loops row: no DB rows held across network calls).
- **Drain priority.** The reconciler yields to `webhookDrain` when a workspace has more than `INBOX_RT_DRAIN_YIELD_THRESHOLD` (proposal: 1000) pending receipts.

### 7.3 Budget and priorities

| Bucket                | Capacity                                                                                                                                                                                     | Owner                                  | Used by                                                                        |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------ |
| **Reconciler bucket** | `INBOX_RECONCILE_BUDGET_PER_MIN`: proposed default **450 calls per minute** [I]                                                                                                              | Leader only, so global by construction | tail, status, deep, recovery, backfill, channel health                         |
| **User path**         | Not bucketed. Each user action is already limited (on-open cooldown; explicit sends). A per-process safety bucket of 300 per minute guards against client loops and never delays normal use. | Each process                           | Sends and retries, resync, on-open refresh, missing-parent fetch during ingest |

- **Budget conflict (OQ-11).** D6 targets ≤ 600 calls per minute aggregate, which is `450 + user traffic`. User traffic averages about 17 per minute at 100 workspaces, 85 at 500 and 340 at 2,000 (§10.3). At 2,000 workspaces the aggregate is about 790 per minute, above the D6 target. The target is **not** changed silently.
- **Priority** when the bucket is contended (highest first): recovery; status (degraded tier); tail; status (healthy tier); deep; channel health; backfill. A unit that cannot obtain tokens waits and keeps its due time. It is never dropped.
- **429:** honour `retry-after` by pausing the reconciler bucket; count `inbox.provider.calls{status=429}`. **Per-workspace backoff** on 5xx or timeout: 30 s doubling to a 10-minute cap, with equal jitter, reset on success; one workspace never stalls the others.
- **401** on a workspace identity: pause that workspace's sweeps, mark the identity invalid (D3), and alert.

### 7.4 Modes and cadence

"Healthy" means the feed for the workspace is healthy. "Degraded" means §9 has moved it to `suspect`, `degraded` or `recovering`.

| Mode (`ReconcileMode`, CR-09) | Trigger and cadence                                                                                                 | Unit                                                                                                             |                                      Chatwoot calls per unit | Cursor or watermark                 | Stop rule                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -----------------------------------------------------------: | ----------------------------------- | ------------------------------------------------------- |
| `tail`                        | Healthy: probe every 15 min. Degraded: every 3 min.                                                                 | One page of `conversations?sort_by=last_activity_at_desc&status=all`, then one catch-up per changed conversation |                                   1 per page; 1 per catch-up | Tail watermark (§7.7); page cursor  | Row older than watermark − 10 min                       |
| `status`                      | Healthy: 15 min for outbound sent ≤ 2 h ago; 60 min for 2–48 h. Degraded: 5 min and 30 min.                         | One conversation's window from `oldest non-terminal id − 1`, with `filter_internal_messages`                     |                                           1 (≤ 100 messages) | `status_observed_at` (CR-07)        | No non-terminal message left, or 48 h passed            |
| `deep`                        | Daily per workspace, staggered by hash over 24 h, paced over up to 2 h. Deferred during a fleet-wide outage (§9.5). | One list page, then per conversation: `show` and a window                                                        | 1 per page + 2 per conversation; ≤ 300 conversations per run | Page cursor and run id              | Run complete, or 2 h of budget used; resumes next day   |
| `recovery`                    | On a trigger (§7.9)                                                                                                 | As `tail` and `status`, lookback from gap start − overlap                                                        |                                                     As above | Checkpoint per page                 | Watermark reaches gap start − overlap                   |
| `on_open`                     | Conversation opened and `last_synced_at` older than 60 s                                                            | One conversation: window from last known id − 50                                                                 |                                                            1 | `last_synced_at`                    | Completes or fails; no retry loop                       |
| `backfill`                    | Channel connected to an inbox that already holds conversations                                                      | Per conversation, newest first, ≤ 200 messages                                                                   |                                                          ≤ 3 | Backfill cursor (conversation page) | 30-day lookback (OQ-4); ≤ 500 conversations per channel |

`on_open` uses the **user path** (§7.3). Channel health is the `channelHealth` loop, not a mode.

### 7.5 Run flow

1. Only the leader runs. A replica without a fresh lease stops at the tick.
2. Read due units from `inbox_sync_state` and skip workspaces in backoff.
3. Take budget tokens. If there are not enough, defer the unit and keep its due time.
4. Run the unit (at most 25 calls). On 5xx or timeout, back off the workspace and keep its cursor. On 429, pause the bucket for `retry-after`.
5. Apply results through the mappers in short transactions, advance the cursor only if the unit is complete, then enqueue the ChangeSet after commit.

### 7.6 Unit behaviour

- **Tail page (one unit).** Walk the page newest first. When a row is older than `watermark − TAIL_OVERLAP_MS`, the pass completes and its new watermark is the highest `lastActivityAt` it saw. Each row newer than the projection's `lastActivityAt` enqueues its own catch-up unit. A page shorter than `pageSize` also completes the pass; otherwise the page cursor advances and is persisted.
- **Message catch-up (one conversation).** Start at the stored message cursor − `MESSAGE_OVERLAP_IDS`. Apply each page through the mappers as monotonic upserts. A page shorter than 100 ends the unit. A full page continues from its highest id; a lower-id message with a later `created_at` can be skipped there, and status and deep windows repair it (§7.7, S4). After 25 calls the unit throws `UnitIncomplete`, and the cursor stays at the last applied page.
- **Status window (one conversation).** Read from the oldest non-terminal outbound id − 1 (`after` is exclusive) with `filter_internal_messages`, and apply the rank rule with tentative `failed` (§8.3). A full window (100 messages) marks the status cursor incomplete.

### 7.7 Watermarks, overlap and cursors

| Cursor                               | Stored as                                               | Advances when                                                                                      | Overlap                                          | On failure                                                     |
| ------------------------------------ | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------- |
| Tail watermark (per workspace)       | Highest `lastActivityAt` in the last complete tail pass | Only when the pass reaches a row older than `watermark − TAIL_OVERLAP_MS` and every unit succeeded | `TAIL_OVERLAP_MS` = 10 min                       | Not advanced; page cursor persisted                            |
| Message cursor (per conversation)    | `lastMessageRef`: highest provider id applied           | After each applied page                                                                            | `MESSAGE_OVERLAP_IDS` = 50 ids (global id space) | Re-read from cursor − 50 (idempotent)                          |
| Status cursor (per outbound message) | `status_observed_at` (CR-07)                            | After each applied window                                                                          | Window starts at oldest non-terminal id − 1      | Retried at tier cadence                                        |
| Deep cursor (per workspace)          | Page number, run id, run start                          | After each page                                                                                    | None (offset paging)                             | Resume if the run is under 24 h old; otherwise start a new run |
| Feed receipt (per workspace)         | `last_receipt_at` (CR-08)                               | Each verified receipt, written at most every 30 s                                                  | —                                                | —                                                              |

- **Watermarks use Chatwoot's clock** (`last_activity_at`), so SellerDesk clock skew cannot move the window.
- **Time overlap** exists because `last_activity_at` is set from the message's `created_at` inside the insert transaction (`record_message_activity!`). A long transaction can commit with an earlier timestamp than a pass has already read. The overlap must exceed the longest expected transaction [I].
- **Id overlap** exists because ids are assigned at insert but become visible at commit, so a lower id can commit after a higher one a reader has already seen (validate with S4) [I].
- **Offset paging on an activity-sorted list** shifts rows toward the top on activity, so a pass sees duplicates rather than omissions for activity [I]. Deletions and reordering can still skip rows; the deep sweep covers them.

### 7.8 Fields that do not move `last_activity_at`

| Field                            | Chatwoot signal (doc 02 §7.8)                                                                                                                     | Coverage                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Status (resolve, reopen, snooze) | Status event. The resolve path uses `update_column`, which skips callbacks; Rails `update_column` also skips `updated_at` [I; verify in S-check]. | Webhook; verify-after-conflict (§8.2); daily deep; on-open              |
| Assignee, team, labels, priority | `conversation_updated`                                                                                                                            | Webhook; deep                                                           |
| `snoozed_until` and wake-up      | Wake-up goes through `open!`, which emits events (doc 02 §9)                                                                                      | Webhook; deep                                                           |
| `waiting_since`                  | `conversation_updated`; resolve clears it silently                                                                                                | Cross-check only (D9)                                                   |
| `unread_count`, last-seen        | No event                                                                                                                                          | Not used (D8)                                                           |
| Contact fields                   | `contact_updated` on every save (doc 02 §7.10)                                                                                                    | Deep `show` per linked contact in scope, coalesced                      |
| Message status                   | `message_updated`, no delta                                                                                                                       | Status sweep (§7.4)                                                     |
| Private notes                    | `message_created` with `private: true`                                                                                                            | Webhook only; reads with `filter_internal_messages` exclude them (OQ-3) |
| Activity messages                | Not sent                                                                                                                                          | Not reconciled by design; the activity they cause is covered by tail    |

Attribute-only changes missed by webhook surface at the next deep run (up to 24 h), or sooner through on-open. **Accepted risk R-SY-2**: sellers may see a stale assignee, label, priority or status for up to 24 h after a missed webhook, because attribute changes have no sort key or delta read (§6 rows 7 and 10). Mitigations: on-open refresh and verify-after-conflict. Product tolerance is OQ-17. Owner TBD.

### 7.9 Post-outage recovery

| Trigger                                | Detector                                                                                                                          | Recovery scope                                                 | Bound                                        |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------- |
| **T-R1** Deploy or restart gap         | First tick after boot: `now − last_receipt_at` exceeds `FEED_GAP_MIN_MS` (2 min) for the workspace                                | `recovery` tail from gap start − overlap; then `status`        | Lookback ≤ `RECOVERY_MAX_LOOKBACK_MS` (72 h) |
| **T-R2** Receiver down or erroring     | Feed silence detector enters `suspect` (§9)                                                                                       | As T-R1                                                        | As T-R1                                      |
| **T-R3** Event gap                     | Public message older than the grace period with no receipt row                                                                    | Window re-read for the conversation; feed to `degraded` (§9.2) | Per conversation, plus workspace tail        |
| **T-R4** Subscription or config change | Webhook secret rotated (delete and recreate, doc 02 §7.6), subscriptions edited, `ENABLE_INBOX_EVENTS` toggled, Chatwoot upgraded | Recovery from the change time                                  | As T-R1                                      |
| **T-R5** Manual                        | Admin workspace resync (§8.7)                                                                                                     | Deep for the workspace                                         | Once per 6 h                                 |

- **Gap start** is SellerDesk's own last verified receipt, not Chatwoot's clock. **Fleet-wide outage.** Recovery runs in priority order: active workspaces first (open conversations with activity in the gap), then the rest. **Deep sweeps are deferred while a fleet-wide outage is active.** After it ends, recovery runs tail and status first; deep then resumes on its daily schedule, limited to the active set when the outage lasted more than 1 h (§10.4).
- **Coverage bound (production-reliability §7).** Recovery lookback is capped at `RECOVERY_MAX_LOOKBACK_MS` = 72 h. Beyond that, recovery covers the active set (open, pending, snoozed) and outbound messages from the last 48 h, and the workspace shows `syncing` (CR-12) until done. This cap is the coverage limit the rollout must state.

### 7.10 On-open refresh and backfill

- **On-open.** Detail and thread reads return the projection immediately (I-7). If `last_synced_at` is older than `ON_OPEN_COOLDOWN_MS` = 60 s and no unit is in flight for that conversation, enqueue `on_open` on the user path. The request does not wait; the change arrives as a hint.
- **Backfill.** Triggered when a channel connects to an inbox that already holds conversations. Scope: `BACKFILL_LOOKBACK_DAYS` = 30 (proposal, OQ-4); ≤ 500 conversations per channel; ≤ 200 messages each, newest first. Progress lives in `inbox_sync_state` (CR-08). The UI shows "Loading history" (AGENTS.md §7). Backfill never blocks the thread and is idempotent with webhooks.

---

## 8. Projection write rules and conflicts

### 8.1 Ownership

| Field group                                                                                 | Owner      | Writers                              | Rule                                                               |
| ------------------------------------------------------------------------------------------- | ---------- | ------------------------------------ | ------------------------------------------------------------------ |
| Conversation status, assignee, team, priority, labels, `snoozed_until`, provider timestamps | Chatwoot   | Webhook, sweep, command response     | Tuple rule (§8.2)                                                  |
| `last_activity_at`, `last_message_at`                                                       | Chatwoot   | Same                                 | `greatest(stored, incoming)`, mirroring `record_message_activity!` |
| Message content, direction, kind, `is_private`, `provider_message_ref`, `created_at`        | Chatwoot   | Webhook, sweep                       | Insert or keep; content from the latest read                       |
| Message `delivery_status`                                                                   | Chatwoot   | Webhook, sweep, command              | Rank rule with non-absorbing `failed` (§8.3)                       |
| Attachment `copy_status`, `storage_path`                                                    | SellerDesk | Attachment copier                    | Never overwritten by provider writes                               |
| `needs_action_manual`, `forced_unread`, `inbox_conversation_reads`                          | SellerDesk | API                                  | Never written by sync                                              |
| Customer link, identities, tags, notes, timeline events                                     | SellerDesk | API, commerce modules                | Never written by sync; contact changes set `needs_review` (§8.5)   |
| `needs_action` (auto), `has_unread`, `window_expires_at`, counts                            | Derived    | Recomputed after each applied change | Never copied from the provider                                     |
| `version`, `last_synced_at`, `provider_observed_at`                                         | SellerDesk | Projection writer                    | Set by the writer                                                  |

### 8.2 Provider-owned conversation fields: tuple rule and verify-after-conflict

The tuple is `(provider_updated_at, provider_observed_at)`. For a webhook, `provider_observed_at` is the receipt time. For a REST read, it is the **request start** (conservative).

| Case                                               | Action                                                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Incoming `provider_updated_at` greater than stored | Apply; bump `version`                                                                                                                                   |
| Equal timestamps, identical values                 | No write; no version bump; no hint                                                                                                                      |
| Equal timestamps, different values                 | Apply if the incoming `provider_observed_at` is later, then queue **one verify read** at priority P2 on the reconciler bucket, starting after the write |
| Incoming `provider_updated_at` older               | Discard for provider fields; count `stale_discarded` (not drift)                                                                                        |
| REST read older than stored tuple                  | Discard                                                                                                                                                 |

Timestamps alone are not enough: payloads carry no state version and are built at job time (§6 row 5), and some update paths do not move `updated_at` (§7.8). Ties are real. The **verify read** is the convergence mechanism: a read that starts after the last known event reflects it.

### 8.3 Messages and delivery status

- **Apply rule** (Chatwoot's guard, doc 02 §6.5; ranks in §6.3): apply when `new = failed`, or `old = failed`, or `rank(new) ≥ rank(old)`. Ranks: `sent` 0, `delivered` 1, `read` 2.
- **Stale `failed` regression.** A sweep read taken before a later `delivered` commit can return `failed` after the webhook already applied `delivered`. A sweep-sourced `failed` that overrides `delivered` or `read` schedules one re-read 5 s later. `failed` stays in the status set for 48 h, so any remaining error converges at the next window (AC-SY-06).
- `external_error` is set with `failed` and cleared otherwise (doc 02 §6.5). The mapper writes both in one statement.

### 8.4 Monotonic activity, derived values and versions

- `last_activity_at` and `last_message_at` take `greatest(stored, incoming)`.
- `last_incoming_at` and needs-action use `(created_at, provider id)` order, **not arrival order**, because sweeps can insert older messages (D9).
- `version` increments only when an UPDATE changes a stored value. A no-op re-read issues no write (CR-06), so sweeps create no hint storms.
- `version` never decreases for a row id, including across rebuild and restore (I-6). Any rebuild that writes sets `version = max(stored, incoming) + 1`.

### 8.5 Deletes, merges and contact changes

- **Missing conversation** (`show` returns 404, doc 04 §7.4): after two misses in two deep runs at least 6 h apart, set `provider_missing_at` (CR-07). Hide the row from lists. Never hard-delete (timeline and audit history). The mark clears if the conversation reappears.
- **Contact merged or deleted:** detected when a deep read links a conversation to a different contact than the projection. The identity link (D16) moves only on an exact channel identifier or an explicit seller action; otherwise `needs_review`. Customers are never merged by name. A conversation whose webhook job was discarded (§6 row 6) is found the same way.

### 8.6 Drift: definition, metrics and thresholds

- **Drift** is an applied sweep change to a provider-owned field for which no verified receipt exists for that conversation with `provider_updated_at` at or after the change's. Drift therefore measures **feed loss**, not sweep activity.
- Counter `inbox.reconcile.drift_found{kind}` with `DriftKind` (CR-09): `conversation_status`, `conversation_assignee`, `conversation_labels`, `conversation_priority`, `conversation_missing`, `contact_link`, `message_missing`, `message_status`.
- Logs carry `workspaceId`, `conversationId`, `loop: 'reconciler'`, `errorCode`, never values.

| Signal                                   | Warn                                          | Page                                                                               |
| ---------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------- |
| `drift_found{kind=message_missing}`      | More than 5 per hour per 1,000 messages swept | Any in a workspace with no receipt for 15 min, or more than 50 per hour fleet-wide |
| `drift_found{kind=conversation_*}`       | More than 10 per 1,000 conversations per day  | More than 50 per 1,000                                                             |
| `drift_found{kind=conversation_missing}` | Any                                           | 1% or more of a workspace's conversations                                          |
| `inbox.webhook.lag_ms` (p95)             | Above 60 s for 10 min                         | Above 300 s for 10 min                                                             |
| `inbox.webhook.dead`                     | Above 0                                       | Rising over 3 consecutive windows                                                  |
| `inbox.outbox.pending_age_s` (p95)       | Above 60 s                                    | Above 300 s                                                                        |
| `inbox.reconcile.runs{mode=tail}` absent | 3 × cadence                                   | 6 × cadence (no leader)                                                            |
| `inbox.provider.calls{status=429}` share | Above 1% for 5 min                            | Above 5% for 5 min                                                                 |
| Canary (§9.3)                            | One miss                                      | Two consecutive misses                                                             |

Thresholds are proposals to validate in the S18 soak.

### 8.7 Admin actions and authorization

| Action              | Route (proposed; CR-12)                                                    | Who                                                            | Behaviour                                                                  | Limit                                                    |
| ------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------- |
| Resync conversation | `POST /workspaces/:workspaceId/inbox/conversations/:conversationId/resync` | Owner, admin, agent (any member who can read the conversation) | `202`; enqueues `on_open` on the user path under the per-conversation lock | One per conversation per 60 s, else `rate_limited` (429) |
| Resync workspace    | `POST /workspaces/:workspaceId/inbox/resync`                               | Owner, admin                                                   | `202`; schedules `deep` now                                                | Once per 6 h, else `rate_limited`                        |
| Sync status         | `GET /workspaces/:workspaceId/inbox/sync`                                  | Any member                                                     | `{ feedState, lastSyncedAt, recovering }`; no provider data                | None                                                     |

- Cross-workspace ids return 404 (`*_not_found`, §6.5). Role rules must match doc 19 (OQ-7).
- Resync accepts SellerDesk ids only and resolves provider refs server-side.

### 8.8 Outbox resolution and idempotency

- An `inbox_outbox` row in `pending` or `sending` for more than `OUTBOX_STUCK_AFTER_MS` = 120 s is resolved by reading the window for `content_attributes.sellerdesk_client_message_id` (S15). **Found:** `sent` with `provider_message_ref`, and the message merged. **Not found** after two windows at least 2 min apart: `abandoned`, with `last_error_code`. Abandonment never re-creates the message; a later user send uses a new `clientMessageId`. The reconciler never re-sends (D14).
- Webhook and outbox keys are §6.9, unchanged. A sweep unit key is `sweep:{mode}:{workspaceId}:{providerConversationRef or pageNo}:{runId}`. Re-running a unit makes the same writes, and no-op writes bump nothing. Duplicate receipts are suppressed by `idempotency_key`; handlers are idempotent regardless.

---

## 9. Webhook-feed health

### 9.1 Signals

| Signal              | Source                                                                                                                                                                             | Detects                                                 | Limit                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------- |
| Receipt recency     | `last_receipt_at` per workspace and fleet-wide                                                                                                                                     | Silence, where traffic should exist                     | A quiet workspace is not silent                          |
| **Gap detector**    | Tail, status and deep reads: a public message older than `FEED_GAP_GRACE_MS` (3 min) with **no** `inbox_webhook_events` row (pending, done or dead) for its `provider_message_ref` | Dropped deliveries, verification failures, receiver 5xx | 15-minute window per workspace                           |
| Receiver rejections | `inbox.webhook.rejected{reason}`                                                                                                                                                   | Secret, clock or payload problems                       | A spike without gaps points to a secret or clock problem |
| Canary (§9.3)       | End-to-end probe through the real edge, receiver and Sidekiq                                                                                                                       | Whole-path failure                                      | Canary account only                                      |
| Boot marker         | First tick after boot                                                                                                                                                              | Deploy or restart gaps (T-R1)                           | Coarse                                                   |

The gap detector checks **receipt rows**, not only the projection, which avoids false gaps for receipts pending in the drain. A receiver that returns 5xx records no row, so the gap detector is the only evidence of that failure.

### 9.2 Feed state

```mermaid
stateDiagram-v2
  [*] --> healthy
  healthy --> suspect: gap detected or canary missed once
  suspect --> degraded: second gap in 15 min or canary missed twice
  suspect --> healthy: two clean checks
  degraded --> recovering: recovery unit started
  recovering --> healthy: recovery complete and two clean canary probes
  degraded --> healthy: no gap for 30 min
```

- `FeedState` values (CR-09): `healthy`, `suspect`, `degraded`, `recovering`.
- Effects: `healthy` probes tail every 15 min and uses the healthy status tiers. `suspect`, `degraded` and `recovering` use tail every 3 min and the degraded tiers; recovery is queued or running. The 30-minute quiet period before returning to `healthy` prevents flapping.

### 9.3 Canary

- **Account.** A dedicated internal Chatwoot account owned by SellerDesk operations, not a customer workspace, so D3 is unaffected. It has one API inbox (incoming messages are allowed only in API inboxes, doc 04 M7) and an account webhook to the same receiver path. Its webhook key maps to an internal canary workspace.
- **Probe.** Every `CANARY_INTERVAL_MS` = 5 min, post one incoming message with the body `canary <epoch-ms>` into one **reused** conversation. Expect a `message_created` receipt for that message id within `CANARY_DEADLINE_MS` = 2 min. Cost: one write and one receipt per 5 min. Metric `inbox.canary.lag_ms` (CR-11).
- **Limits.** The canary proves the path for its own account only. Its inbox and conversation must be excluded from every seller surface. It shares Sidekiq and the edge with production traffic, which is deliberate: it is the path under test.
- OQ-5 asks whether an operations-owned canary account is acceptable.

### 9.4 Runbook triggers

| Trigger                                                        | Automatic action                                         | Human action                                                                                             |
| -------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Canary missed twice                                            | Feed `degraded` for all workspaces; recovery by priority | Page on-call. Check edge rules, receiver, Sidekiq queue and subscriptions (`GET webhooks`, doc 04 §6.8). |
| Gaps in 2 or more workspaces within 15 min                     | `degraded` for those workspaces                          | Check Chatwoot job failures; confirm the stored secret matches (`inbox_provider_accounts`)               |
| `inbox.webhook.rejected{reason=signature}` spike               | Reject (no state change)                                 | Check for a secret rotation (doc 02 §7.6) or redaction change                                            |
| `inbox.webhook.dead` above 0                                   | None                                                     | Inspect redacted receipts; fix the mapper; replay through the drain                                      |
| Deploy with gap above 2 min                                    | T-R1                                                     | None unless recovery exceeds the lookback                                                                |
| Chatwoot upgrade, subscription or `ENABLE_INBOX_EVENTS` change | T-R4                                                     | Contract tests (doc 20) pass before traffic                                                              |
| 429 share above 5%                                             | Pause bucket for `retry-after`; halve it                 | Review budget and `RACK_ATTACK_LIMIT` (D15)                                                              |

### 9.5 Fleet-wide outage behaviour

In a fleet-wide outage every workspace moves to `degraded` at once. At degraded cadence the reconciler exceeds the bucket at about 73 workspaces (§10.3), so load-shedding applies: recovery first, then status; **deep is deferred**; tail last. Recovery cost is in §10.4.

---

## 10. Capacity model

### 10.1 Assumptions

All values are **[I]** until replaced by S13 and S18 measurements.

| ID  | Assumption                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------ |
| A1  | Active conversations per workspace (open, pending, snoozed): 200                                             |
| A2  | Non-terminal outbound conversations: 15 with a send in the last 2 h; 45 with a send 2–48 h ago               |
| A3  | Public messages per workspace per day: 500 on average; 10× burst for peaks                                   |
| A4  | Outbound per day: 50, each with two status transitions. Members per workspace: 3. Channels per workspace: 2. |
| A5  | Per workspace per day: 200 conversation opens and 50 sends                                                   |
| A6  | Deep run: 300 conversations (one `show` and one window each) plus 12 list pages per day                      |
| A7  | Degraded tail run (every 3 min): 2 list pages and about 1.5 message reads                                    |
| A8  | Recovery: touched conversations carry 1.3 messages each on average                                           |

### 10.2 Reconciler calls per workspace per minute

| Mode                        | Healthy cadence                             | Calls/min (healthy) | Degraded cadence                          | Calls/min (degraded) |
| --------------------------- | ------------------------------------------- | ------------------: | ----------------------------------------- | -------------------: |
| `tail`                      | 1 page per 15 min                           |   1 ÷ 15 = **0.07** | (2 pages + 1.5 reads) per 3 min = 3.5 ÷ 3 |             **1.17** |
| `status`                    | 15 per 15 min + 45 per 60 min = 1.00 + 0.75 |            **1.75** | 15 per 5 min + 45 per 30 min = 3.0 + 1.5  |             **4.50** |
| `deep`                      | (300 × 2 + 12) ÷ 1440 = 612 ÷ 1440          |            **0.43** | Same                                      |             **0.43** |
| `channelHealth`             | 2 channels per 60 min                       |            **0.03** | Same                                      |             **0.03** |
| **Reconciler subtotal**     |                                             |            **2.28** |                                           |             **6.13** |
| User path (separate bucket) | (200 opens + 50 sends) ÷ 1440               |                0.17 | Same                                      |                 0.17 |

### 10.3 Scale against the budget

| Workspaces | Reconciler calls/min, all healthy | Reconciler calls/min, all degraded | User-path calls/min (average) |
| ---------: | --------------------------------: | ---------------------------------: | ----------------------------: |
|        100 |                               228 |                                613 |                            17 |
|        500 |                             1,140 |                              3,065 |                            85 |
|      2,000 |                             4,560 |                             12,260 |                           340 |

- The 450 per minute bucket supports about **197 healthy workspaces** (450 ÷ 2.28) or about **73 degraded** (450 ÷ 6.13).
- The default Rack::Attack limit (3,000 per minute per IP) is exceeded by the all-degraded column at 500 workspaces, and by the all-healthy column plus user traffic at 2,000 (4,560 + 340 = 4,900).
- **Idle workspaces.** A quiet workspace still costs one tail probe every 15 min (0.07 per minute). At 2,000 idle workspaces that is about 133 per minute, the largest fixed cost. Probing every 60 min for workspaces idle 48 h or more cuts it to about 33.

### 10.4 Post-outage recovery arithmetic

Calls per workspace at average activity, with no burst factor. Minutes at 450 per minute in brackets.

| Outage                                      | Work per workspace                                                              | Calls per workspace | 100 workspaces | 500 workspaces |  2,000 workspaces |
| ------------------------------------------- | ------------------------------------------------------------------------------- | ------------------: | -------------: | -------------: | ----------------: |
| 30 min (no deep)                            | Tail: 8 touched conversations plus 2 pages = 10. Status: 15 re-reads.           |                  25 |    2,500 (5.6) |    12,500 (28) |      50,000 (111) |
| 6 h (tail, status, then deep on active set) | Tail: 96 touched plus 4 pages = 100. Status: 30. Deep: 200 × 2 + 8 pages = 408. |                 538 |   53,800 (120) |  269,000 (598) | 1,076,000 (2,391) |
| 72 h, capped to active set                  | Status: 30. Deep-equivalent on active set: 408.                                 |                 438 |    43,800 (97) |  219,000 (487) |   876,000 (1,947) |

- The 30-minute case fits the bucket for about 100 workspaces in roughly 6 minutes, and in about 28 minutes at 500.
- A 6-hour fleet-wide outage at 2,000 workspaces needs about 40 hours at 450 per minute. **Large fleets need more budget or a different recovery design, not a longer timeout** (OQ-11). Fleet-wide recovery is dominated by status re-reads (about 15 per workspace) and touched-conversation reads (about 8).

### 10.5 Chatwoot load and what to measure

- **The unknown is per-call database cost, not call rate.** 450 per minute is 7.5 per second, which is modest. The expensive calls are the conversation list (activity order with `status=all`, offset paging, so deep pages slow as the offset grows) and message windows on long conversations.
- **S13** (production-sized replica): `EXPLAIN` the list query at offsets 0, 500 and 2,000; `messages?after` at 100 rows; `after`+`before` windows at 100 and 1,000 rows. Confirm index use for activity ordering and for messages by conversation and id (check `db/schema.rb` [NR]). Record p95 timings; the threshold is set in S13.
- **S18** (reconciler prototype, staging with synthetic traffic): recover a 30-minute receiver outage. Record wall time, calls, bucket compliance and projection equal to REST truth. Also record per-call p95 at 450 per minute, Chatwoot p95 and Sidekiq queue depth, and user-path p95.
- **S8** (Rack::Attack): the 429 onset at the configured limit, and `RACK_ATTACK_ALLOWED_IPS` for egress addresses. **S4** (arrival versus commit order at concurrency 10) validates `MESSAGE_OVERLAP_IDS` and `TAIL_OVERLAP_MS`.
- **Decision rule.** S18 passes if the 30-minute recovery completes within the §12.2 bound at the pilot's workspace count and the bucket is never exceeded. If S13 shows sequential scans or p95 above threshold, change the query (cursor by id, no offsets) before scaling.

### 10.6 Levers if the fleet grows (cheapest first)

1. Demand-driven cadence: idle workspaces probe tail every 60 min and skip status.
2. Lengthen healthy cadences only after the canary and gap detector have run clean in production for a period (proposal: 14 days).
3. Jitter per-workspace probes across the period to avoid minute-boundary bursts.
4. Raise `RACK_ATTACK_LIMIT` and the reconciler share only after S8 and S18 show Chatwoot capacity. Keep egress allowlisted (D15).
5. **Pilot constraint.** Keep the pilot at or below about 100 workspaces on healthy cadences.

---

## 11. Test plan

|   # | Test                      | Scope              | Setup                                                                                                                                    | Pass criteria                                                                                                                                                                            |
| --: | ------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|   1 | Simulated receiver outage | Sync, staging      | Stop the receiver for 5 min, 30 min, 2 h and 6 h. Generate messages, status transitions, attribute edits, resolves and snoozes. Restart. | Projection equals a REST truth snapshot (messages, status, assignee, labels, priority) within the §12.2 bound. Bucket never exceeded. No deep run while the fleet-wide outage is active. |
|   2 | Duplicate storm           | Sync, integration  | Replay each receipt 1 to 5 times; interleave command responses                                                                           | Final state equals the single-delivery oracle; zero version increments from duplicates                                                                                                   |
|   3 | Out-of-order storm        | Sync, property     | Random permutation within 10-minute windows of one conversation's events                                                                 | Converges to the in-order result after a verify read                                                                                                                                     |
|   4 | Stale-read regression     | Sync, integration  | Sweep reads `failed` after the webhook applied `delivered`                                                                               | Corrected within one re-read (AC-SY-06)                                                                                                                                                  |
|   5 | Projection properties     | Sync, property     | Generated event sequences per conversation and message                                                                                   | Idempotent; sync never changes SellerDesk-owned fields; `version` never decreases; a no-op write changes no version                                                                      |
|   6 | Client cache properties   | Realtime, property | Random hint permutations and duplicates against a fake server                                                                            | After refetch the cache equals the oracle; at most one request per key per debounce window                                                                                               |
|   7 | Leader chaos              | Sync               | Three replicas; kill the leader at random points (before the lease write, mid-unit, after writes but before the cursor)                  | At most one leader at any instant; failover within 45 s; at most one unit of progress lost; no duplicate final writes                                                                    |
|   8 | Fault injection           | Sync               | Chatwoot 5xx, timeout or 429 at each call index of each unit type                                                                        | Watermark unchanged; resume correct; `retry-after` honoured; no unbounded retry                                                                                                          |
|   9 | Budget                    | Sync               | 500 simulated workspaces, controlled clock                                                                                               | Any 60 s window at or below the bucket; deferred units not lost                                                                                                                          |
|  10 | Realtime on devices       | Realtime           | Expo build on iOS, Android and web: background 30 min; airplane mode; short-lifetime token; workspace switch; logout                     | AC-RT-07 to AC-RT-14 pass; channels and timers inspected                                                                                                                                 |
|  11 | Tenant isolation          | Both               | Two workspaces, two users; cross-subscribe, cross-read, cross-resync                                                                     | All denied; hints for A never reach B. Release-blocking (D15).                                                                                                                           |
|  12 | Revocation                | Realtime and API   | Remove a member with an open socket                                                                                                      | API denies at once; hints (ids only) until a refetch leaves; no content                                                                                                                  |
|  13 | Soak                      | Sync and realtime  | 72 h, 500 synthetic workspaces at average load, daily deep runs, clients with safety refresh                                             | No growth in queue, memory or open handles; drift steady; bucket never exceeded; canary above 99% green                                                                                  |
|  14 | Query plans               | Sync               | S13 on a production-sized replica                                                                                                        | Index use; no sequential scan on list or window queries; timings recorded                                                                                                                |
|  15 | Contract fixtures         | Sync, API          | Fixtures per pinned Chatwoot version (conversation, message, status, contact, inbox)                                                     | Mappers accept the pinned version; unknown fields ignored; `pubsub_token` and channel secrets removed (doc 20)                                                                           |

---

## 12. Sync acceptance and failure matrix

### 12.1 Acceptance criteria

| ID       | Criterion                                                                                                                                           | Verified by             |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| AC-SY-01 | Exactly one active reconciler across three replicas; failover within 45 s of a kill                                                                 | Test 7                  |
| AC-SY-02 | Each unit makes at most 25 Chatwoot calls and processes at most its row limit; the bucket is never exceeded in any 60 s window                      | Tests 8, 9              |
| AC-SY-03 | The watermark advances only on a complete pass                                                                                                      | Test 8                  |
| AC-SY-04 | Replaying a receipt N times and re-running sweeps gives identical state; no-op writes change no version                                             | Test 5                  |
| AC-SY-05 | Permuted event sequences for one conversation converge to the in-order result after a verify read                                                   | Test 3                  |
| AC-SY-06 | `failed` → `delivered` → `failed` converges to Chatwoot's final status within one status window                                                     | Test 4                  |
| AC-SY-07 | A 30-minute receiver outage recovers to REST truth within the §12.2 bound, with calls inside the bucket (S18)                                       | Test 1                  |
| AC-SY-08 | A deploy gap above 2 min triggers recovery automatically                                                                                            | Test 1, restart variant |
| AC-SY-09 | A conversation returning 404 on two deep runs at least 6 h apart is marked `provider_missing_at`; nothing is hard-deleted; the timeline is retained | Integration test        |
| AC-SY-10 | An agent cannot trigger a workspace resync (403); a conversation from another workspace returns 404 on resync                                       | API tests               |
| AC-SY-11 | Drift emits `drift_found{kind}`; logs contain no message content, phone, handle or token                                                            | Log scan, metric test   |
| AC-SY-12 | Cursors persist; a restart resumes from the cursor, not from scratch                                                                                | Test 7                  |
| AC-SY-13 | Canary missed twice moves the feed to `degraded` and pages; two clean probes after recovery return it to `healthy`                                  | Fault-injection test    |
| AC-SY-14 | S13 plans show index use for list and window queries on a production-sized replica                                                                  | S13 gate                |
| AC-SY-15 | A gap within the lookback cap recovers fully; a longer outage shows `syncing` until complete                                                        | Test 1, 6 h variant     |

### 12.2 Recovery bound (used by AC-SY-07)

A 30-minute outage converges within 15 minutes of receiver restart at the pilot's workspace count, with the bucket never exceeded [I; confirm in S18]. §10.4 gives 6 minutes for 100 workspaces.

### 12.3 Failure matrix (sync)

|   # | Failure                                          | Detection                            | Behaviour                                                                                                                                                                | Bound and recovery                           |
| --: | ------------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
|  S1 | Chatwoot down, slow or returning 429             | Call errors, timeouts, `status=429`  | Projection reads still work. Workspace backs off; 429 pauses the bucket for `retry-after`. Watermark and cursors unchanged. Sends fail fast with `provider_unavailable`. | Backoff to 10-minute cap; resume from cursor |
|  S2 | Identity invalid or revoked                      | 401 on a workspace                   | Pause that workspace's sweeps; mark the identity invalid (D3); alert                                                                                                     | Admin action                                 |
|  S3 | Lease lost mid-run, or leader crash              | Failed fencing check or lease expiry | Stop at next call boundary, no cursor advance; a follower takes over                                                                                                     | ≤ 45 s                                       |
|  S4 | Webhook storm while sweeping                     | Pending receipts above threshold     | Reconciler yields to the drain (§7.2)                                                                                                                                    | Drain first                                  |
|  S5 | Deploy during recovery                           | Boot marker                          | Checkpoints persisted per page; recovery resumes                                                                                                                         | Next tick                                    |
|  S6 | Outage beyond the lookback cap                   | Gap start older than 72 h            | Active-set recovery; `syncing` shown                                                                                                                                     | Workspace resync (§8.7) for full coverage    |
|  S7 | Projection mapping error                         | Drift, `errorCode` in logs           | Unit fails; cursor unchanged; alert                                                                                                                                      | Fix mapper; re-run unit                      |
|  S8 | Stale `failed` overwrites `delivered`            | Re-read after 5 s (§8.3)             | Converges                                                                                                                                                                | Within one status window                     |
|  S9 | Concurrent resync and sweep for one conversation | Per-conversation advisory lock       | Serialised                                                                                                                                                               | Bounded by write-transaction time            |
| S10 | Outbox row stuck in `sending`                    | `inbox.outbox.pending_age_s`         | Window search; `sent` or `abandoned` (§8.8)                                                                                                                              | Two windows, 2 min apart                     |
| S11 | Projection rebuilt or restored                   | Client version compare               | `version = max(stored, incoming) + 1` on writes (§8.4)                                                                                                                   | Clients refetch on the next hint             |
| S12 | Offset shift on list pages                       | Duplicates or skips                  | Duplicates idempotent; skips caught by deep                                                                                                                              | Daily deep                                   |
| S13 | Message page full (100)                          | Result length                        | Continue from highest id; status and deep windows repair                                                                                                                 | Next run                                     |
| S14 | Canary path broken                               | Deadline miss                        | Feed `degraded`; page                                                                                                                                                    | §9.4 runbook                                 |

---

## 13. Open questions

| ID    | Question                                                                                                                                                                                                | Why it matters                                          | Route                                                                      | Interim assumption in this document                                       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| OQ-1  | Supabase facts: broadcast REST path, body and batch limit; RLS re-check on join and token refresh; JWT lifetime; token propagation; plan quotas; pooler support for session locks                       | Revocation window (R-RT-1), publish path, lock design   | Supabase docs (A-RT-1 to A-RT-7)                                           | As §2.2                                                                   |
| OQ-2  | Product rule for silent outbound failures (doc 03 §5.5) and silent inbound drops (§6 row 18): what does the seller see when a status never moves?                                                       | Honest UI; no fake ticks                                | Product, with S-checks                                                     | Status shown as last known; "unconfirmed" only for client timeouts        |
| OQ-3  | Should the reconciler read private notes? Doc 02 recommends always passing `filter_internal_messages`, which excludes private notes. This conflicts with the goal of reconciling everything we display. | Private notes missed by webhook would never be repaired | Product and architecture (doc 02 §11 row 15)                               | Excluded: private notes are webhook-only                                  |
| OQ-4  | Backfill window and caps (30 days, 500 conversations, 200 messages per conversation)                                                                                                                    | Cost and history expectations                           | Product                                                                    | §7.10                                                                     |
| OQ-5  | Is an operations-owned canary account acceptable (a separate Chatwoot account, one API inbox, one reused conversation)?                                                                                 | The canary is the main whole-path signal (§9.3)         | Ops and security                                                           | Yes, assumed                                                              |
| OQ-6  | Instagram status sweep: is `sent` final after about 1 h? Doc 03 notes Instagram stays `sent` until verified.                                                                                            | Capacity (status tier)                                  | S-check (SP-5); product                                                    | Instagram `sent` watched 60 min, then stops                               |
| OQ-7  | Resync role matrix                                                                                                                                                                                      | Authorization                                           | Doc 19                                                                     | Conversation resync: owner, admin, agent. Workspace resync: owner, admin. |
| OQ-8  | Device storage for session, pending sends and drafts (secure storage or another library)                                                                                                                | Survival across app kill; dependency policy             | Engineering. Verify maintenance and advisories before adding a dependency. | In memory only                                                            |
| OQ-9  | Network-status library: `@react-native-community/netinfo` or `expo-network`                                                                                                                             | Native connectivity events (§4.6)                       | Engineering. Verify maintenance first.                                     | Not yet chosen                                                            |
| OQ-10 | Membership cache policy in the API                                                                                                                                                                      | Revocation latency                                      | Engineering                                                                | None in P0                                                                |
| OQ-11 | D6 aggregate target (600 per minute) versus reconciler share plus user traffic at 500 and 2,000 workspaces (§7.3, §10.3). Default 450 per minute.                                                       | Scale plan and budget                                   | Architecture decision; validate in S18                                     | 450 default, tagged [I]; D6 target not changed                            |
| OQ-12 | Response to a replayed `clientMessageId` while the original is in flight                                                                                                                                | Client retry decisions                                  | Doc 14                                                                     | `200` with the current outbox status (CR-14)                              |
| OQ-13 | Realtime or badges outside the inbox (for example a tab-bar unread count)                                                                                                                               | Channel lifetime and cost                               | Product (P1)                                                               | Not in P0                                                                 |
| OQ-14 | Does the conversation list payload include `updated_at` and contact identifiers?                                                                                                                        | Tuple guard and deep cost                               | S13 or staging call [NR]                                                   | Assumes `show` is needed for provider fields                              |
| OQ-15 | Copy and behaviour for `unconfirmed` sends and for "may have been sent" after an app kill                                                                                                               | Honest seller UI; duplicate risk                        | Product and UX                                                             | "Not confirmed. Resend?"                                                  |
| OQ-16 | Owner for accepted risks R-RT-1, R-SY-1 and R-SY-2                                                                                                                                                      | Accountability                                          | Product and security                                                       | TBD                                                                       |
| OQ-17 | Acceptable staleness for attribute-only changes when a webhook is missed: up to 24 h by deep sweep, sooner through on-open                                                                              | Deep cadence and cost                                   | Product                                                                    | Daily deep; on-open refresh                                               |

---

## 14. Contract change requests

Each request asks doc 11 (and its dependents) to add or clarify a name. Until accepted, this document follows doc 11 as written and states the interim behaviour. Accepting a request is a PR to doc 11 (its §7, item 10).

| ID        | Proposal                                                                                                                                                                                                                                                                                                                                                 | Reason                                                                                                       | Affected docs               |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------- |
| **CR-01** | Add `newerThan` (message id) to `GET …/conversations/:conversationId/timeline`: at most 100 items, newest first.                                                                                                                                                                                                                                         | Hint-driven and reconnect gap fill otherwise refetch whole pages. Interim: refetch active pages (§4.2).      | 11 §6.4, 14, 13 (index), 16 |
| **CR-02** | Add `conversationVersion` to `inbox.conversation.read`.                                                                                                                                                                                                                                                                                                  | Lets a read hint be applied as a patch without clearing unread after a newer message. Interim: refetch only. | 11 §6.7, 14, 16             |
| **CR-03** | Add `version` to `inbox_channels` and `inbox.channel.status_changed`.                                                                                                                                                                                                                                                                                    | Ordering of channel status. Interim: refetch only.                                                           | 11 §6.2 and §6.7, 13, 14    |
| **CR-04** | Add `version` to `InboxMessage` and `InboxConversationDetail`; add `clientMessageId: string \| null` to `InboxMessage`.                                                                                                                                                                                                                                  | Message hints need a comparable version (§4.2). Lost-response reconciliation needs the key (§4.5).           | 11 §6.6, 14, UI doc (18)    |
| **CR-05** | Expose `currentMemberId` on `InboxCounts`, or on a membership payload.                                                                                                                                                                                                                                                                                   | The client must tell its own reads from other members' reads (§4.4).                                         | 11 §6.6, 14                 |
| **CR-06** | Clarify §6.1: `version` increments only on an UPDATE that changes a stored value. A no-op re-read is not a write.                                                                                                                                                                                                                                        | Prevents sweep-driven hint storms (§8.4)                                                                     | 11 §6.1, 13, 16, 20         |
| **CR-07** | Add projection columns: `inbox_conversations.provider_updated_at`, `provider_observed_at`, `last_synced_at`, `provider_missing_at`; `inbox_messages.status_observed_at`.                                                                                                                                                                                 | Tuple guard, deletes, status cursor (§8.2, §8.5, §7.7)                                                       | 11 §6.2, 13                 |
| **CR-08** | Define logical fields and scopes for `inbox_sync_state`: `scope` (`reconciler:leader`, `tail`, `status`, `deep`, `backfill`, `feed`), `workspace_id`, `cursor`, `watermark_at`, `holder`, `lease_expires_at` (database time), `next_due_at`, `backoff_until`, `last_full_sweep_at`, `gap_started_at`, `last_receipt_at`, `feed_state`, `backfill_state`. | Lease, cursors, feed state (§7, §9)                                                                          | 11 §6.2, 13, 20             |
| **CR-09** | Add enumerations to §6.3: `ReconcileMode` (`tail`, `status`, `deep`, `recovery`, `on_open`, `backfill`); `DriftKind` (§8.6); `FeedState` (`healthy`, `suspect`, `degraded`, `recovering`).                                                                                                                                                               | Stable metric labels and state values                                                                        | 11 §6.3, 14, 20             |
| **CR-10** | Add loop names to §6.9: `realtimePublisher`, `feedCanary`. Clarify that the leader lock is a transaction-scoped advisory lock with a lease row (name unchanged).                                                                                                                                                                                         | Loop metrics and lock semantics (§3, §7.1)                                                                   | 11 §6.9, 20, 21             |
| **CR-11** | Metrics (§6.11): add the label `result` (`ok`, `error`, `dropped`) to `inbox.realtime.published`; add `inbox.reconcile.lease_lost`, `inbox.reconcile.stale_discarded`, `inbox.reconcile.calls_deferred`, `inbox.sync.feed_state` (gauge, label `state`), `inbox.canary.lag_ms`. No workspace id as a label (cardinality); logs only.                     | Observability for §3, §7, §8, §9. New names are added by PR (doc 11 §7, item 10).                            | 11 §6.11, 20, 21            |
| **CR-12** | New routes: `GET /workspaces/:workspaceId/inbox/sync`, `POST …/inbox/resync`, `POST …/conversations/:conversationId/resync`; query key `['inbox','sync', workspaceId]` in §6.8.                                                                                                                                                                          | Sync status and admin actions (§8.7, §7.9)                                                                   | 11 §6.4 and §6.8, 14, 19    |
| **CR-13** | If the canary is adopted, add `INBOX_CANARY_*` names to §6.10 (account, key, workspace mapping). Bucket and cadence constants stay in code.                                                                                                                                                                                                              | Canary configuration (§9.3)                                                                                  | 11 §6.10, 21                |
| **CR-14** | Define an idempotent replay of `clientMessageId` while the original is in flight: `200` with the current outbox status.                                                                                                                                                                                                                                  | Client retry decisions (OQ-12, §4.5)                                                                         | 11 §6.5, 14                 |
| **CR-15** | §6.8 heading says "workspace first", but the keys place the workspace third (after the domain). Restate as: domain first, workspace second.                                                                                                                                                                                                              | Prefix invalidation and removal depend on this order (§4.8)                                                  | 11 §6.8                     |
| **CR-16** | Name the membership user column (`workspace_members.user_id`), the realtime helper (`public.inbox_topic_member()`) and its policy in doc 13.                                                                                                                                                                                                             | Consistent RLS names (§2.3)                                                                                  | 11 §6.2, 13, 19             |

**Budget note (not a name change).** OQ-11 concerns the D6 aggregate target. It is raised here, not changed.
