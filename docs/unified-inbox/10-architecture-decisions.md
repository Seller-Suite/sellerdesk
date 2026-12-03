# 10 — Architecture Decisions (ADR register)

> Status: PLAN — nothing here is implemented. This file is the **authoritative decision register** for the Unified Inbox.
> Every other doc in this folder must follow it. If a doc disagrees, this file wins, and the disagreement is a bug in the other doc.
> Changing a decision = a PR that edits this file and records the rationale (AGENTS.md §10.6).

**Evidence base:** Chatwoot **v4.20.2** (`develop` @ `1d5c836c8f`), read-only code analysis plus an independent verification pass (nothing was executed against a running Chatwoot). SellerDesk repo at branch `refactor/rename-mobile-app-to-expo`. Claims tagged **[V]** were read in code; **[I]** are inferred; **[S#]** means "must be confirmed by spike S# before relying on it" (see §5).

---

## 0. Decision summary

| ID  | Decision (one line)                                                                                                                                                       | Status                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| D1  | Chatwoot CE (pinned tag) is the headless inbox **engine** behind an `InboxProvider` port; SellerDesk's **projection is the canonical model** for UI, filters and realtime | Decided (AGENTS.md §7) · **confirmed or reversed at Gate G0** |
| D2  | Run the **CE-only** build (no `enterprise/` directory); port nothing from `enterprise/`                                                                                   | Proposed · **blocked on legal confirmation**                  |
| D3  | **One Chatwoot account per workspace**; one **agent identity per (workspace, member)** plus one service identity; tokens server-side only                                 | Decided                                                       |
| D4  | Source-of-truth matrix (§D4) — commands go to Chatwoot, reads come from the projection                                                                                    | Decided                                                       |
| D5  | Ingestion = **signed webhook → verify raw bytes → redact → durable event row → ack → drain**                                                                              | Decided                                                       |
| D6  | **Reconciliation is mandatory** (Chatwoot webhooks have no retry/replay/ordering); one leader, rate-budgeted                                                              | Decided                                                       |
| D7  | Realtime = **Supabase Realtime Broadcast hints** on a private per-workspace channel; clients refetch; converge on reconnect                                               | Decided                                                       |
| D8  | **Unread** = per-member read cursor owned by SellerDesk; Chatwoot seen-state is ignored                                                                                   | Decided                                                       |
| D9  | **Needs Action** = derived "customer spoke last" (+ manual flag); Chatwoot `waiting_since` is only a cross-check                                                          | Decided · product validates bot/template rules                |
| D10 | Tab semantics: All = every status; Unread status-independent; Needs Action = not resolved/snoozed; Resolved                                                               | Proposed · product sign-off                                   |
| D11 | **SellerDesk enforces** the 24h reply window server-side for WhatsApp and Instagram                                                                                       | Decided                                                       |
| D12 | Channel onboarding: WhatsApp via SellerDesk-hosted Embedded Signup → Chatwoot; Instagram via Chatwoot OAuth + **edge redirect rewrite**                                   | Gated on spikes S5/S6/S11                                     |
| D13 | Attachments: **copy inbound media into private Supabase Storage at ingest**; signed URLs; outbound via Storage → Hono → Chatwoot multipart                                | Decided                                                       |
| D14 | Outbound: **outbox row + `content_attributes` correlation key**; never set `source_id`; never auto-recreate on timeout                                                    | Decided · [S15]                                               |
| D15 | Security boundaries: firewall rules, secret redaction, token encryption, no `inbox_*` webhooks                                                                            | Decided                                                       |
| D16 | **Customers, channel identities, tags and notes are SellerDesk-native**; Chatwoot contacts are linked, not authoritative                                                  | Decided                                                       |
| D17 | Canned responses = Chatwoot pass-through (cached, RBAC-gated by SellerDesk); WhatsApp templates read from the synced list, **approved only**                              | Proposed                                                      |
| D18 | **Foundations first**: CI fix, close open `/auth`, Supabase auth + workspace tenancy + RLS, api-client auth                                                               | Decided                                                       |
| D19 | UI stack is **Unistyles** (what the repo has), not NativeWind; new primitives go in `@repo/ui`, tokens in `@repo/theme`                                                   | Decided                                                       |
| D20 | Toolchain stays pnpm + Node 24; API runtime Bun-vs-Node is an explicit decision; **no Redis/BullMQ in MVP** (Postgres-backed drain)                                       | Needs decision                                                |
| D21 | Chatwoot inbox settings pinned by provisioning (single thread per customer/channel, no greeting/OOO, no auto-assign)                                                      | Proposed                                                      |
| D22 | **No Chatwoot core patches by default**; external adapter first; a short patch list is pre-identified                                                                     | Decided                                                       |
| D23 | P0 channel feature scope (what we expose, what we explicitly don't)                                                                                                       | Decided                                                       |
| D24 | **Meta Business Verification + App Review are day-one critical-path tasks**                                                                                               | Decided                                                       |

---

## 1. Context

**Mission.** Build the Unified Inbox described in AGENTS.md §7 and the approved mockup (doc 18a): one place for Instagram and WhatsApp conversations, four tabs (All · Unread · Needs Action · Resolved), search, a chat thread with composer, and a right-hand customer panel — on web, Android and iOS from one Expo app.

**Where the repo actually is.** It is the `expo-turbo-starter` template, not a product (doc 06). Verified gaps that gate any inbox work:

- **No authentication.** Every API route is open; `GET /auth` returns up to 20 users' names and emails to any caller. **[V]**
- **No tenancy.** One global `users` table, one migration, no `workspace_id`, no RLS, no `@supabase/supabase-js`. **[V]**
- **Probable CI break.** 12 specifier mismatches between manifests and `pnpm-lock.yaml` across 4 importers (e.g. `apps/expo` pins `react 19.2.3`, the lock resolves `19.3.1`); six CI job invocations run `pnpm install --frozen-lockfile` (`ci.yml`, `native-build.yml`). Mismatch **[V]**; the failure itself **[I]** (nothing was installed).
- **Styling is Unistyles 3.3.0**, there is no NativeWind/React Native Reusables, and no responsive hooks or inbox primitives (no Avatar, Tabs, SearchInput, Menu, Modal, Sheet, Skeleton, list virtualisation, Composer…). **[V]**
- Zero Chatwoot/inbox/realtime code. **[V]**

**What Chatwoot gives us (and where it fights us).** Facts that shaped the decisions below (all **[V]** unless marked):

| Finding                                                                                                                                                        | Consequence                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Instagram inboxes **cannot be created via API**; OAuth always ends on Chatwoot dashboard paths at the `FRONTEND_URL` host with no caller-supplied return URL   | D12 needs an edge rewrite (or a patch / native IG)                       |
| WhatsApp Cloud inboxes **can** be created headlessly (`POST /inboxes`, `/whatsapp/authorization`, `/whatsapp/manual/*`)                                        | WhatsApp is the lower-risk first channel                                 |
| Account webhooks: 5 s timeout, **no retry, no delivery log, no replay, no ordering**, payload rebuilt at job time, `X-Chatwoot-Delivery` is _not_ a dedupe key | D5/D6: durable receipt + mandatory reconciliation                        |
| Message status has **no delta read** (no message `show`; `after=` cannot see status changes) and `message_updated` carries no `changed_attributes`             | Reconciler re-reads recent message windows                               |
| Webhook payloads embed `contact_inbox.pubsub_token`; `inbox_*` events (flag-gated) embed raw channel secrets                                                   | D15: redact before persisting; never subscribe to `inbox_*` **[S1][S2]** |
| `agent_last_seen_at` is one shared, silent, throttled cursor; "unread" moves it backwards for everyone; **no native Unread tab; no Needs Action concept**      | D8/D9 are SellerDesk-native                                              |
| 24h window: WhatsApp enforced (async `failed`, no Meta call); **Instagram not enforced on send**                                                               | D11                                                                      |
| `source_id` set on an outgoing message **suppresses the provider send** (WhatsApp/Instagram/Facebook/…)                                                        | D14: never set it                                                        |
| `content_attributes` accepts **any key** and persists; `echo_id` is not persisted and absent from webhooks                                                     | D14 correlation key                                                      |
| Liquid is rendered server-side on **every** outgoing message, including API sends                                                                              | D14: escape `{{`/`{%` **[S16]**                                          |
| `chatwoot/chatwoot:latest` is the **EE** image; only `:latest-ce` is MIT-only; EE code loads by directory presence; EE licence is seat-based                   | D2                                                                       |
| One user token spans every account that user belongs to; no platform-side token rotation or deactivation                                                       | D3                                                                       |
| `req/ip` limit 3000/min, production only, keyed on IP → all tenants share SellerDesk's egress IP                                                               | D15: allowlist + budgets                                                 |
| Reactions are ignored on both channels; Instagram inbound media is an expiring Meta CDN URL (not copied)                                                       | D13, D23                                                                 |

**The tension to resolve (T1).** AGENTS.md says _Chatwoot is the inbox engine_; the request says _migrate Chatwoot's logic/code_. Both are served by D1: the engine-independent core (foundations, projection, semantics, realtime, UI, commerce links) is ~70% of the work either way and is **ported/designed as SellerDesk-native TypeScript**; only the **engine lane** differs. Sized options are in D1.

---

## 2. Decisions

### D1 — Inbox engine: Chatwoot CE behind a provider port; the projection is canonical

**Status:** Decided (AGENTS.md §7). **Confirmed or reversed at Gate G0 (§5).**

**Decision.** Run Chatwoot (CE, pinned release tag) headless. All _commands_ (send, resolve, assign, label…) go through a provider adapter to Chatwoot's REST API; all _reads, filters, counts and realtime_ are served from SellerDesk's Postgres **projection** (`inbox_*` tables). The projection schema and the API/UI contracts are **engine-neutral** (SellerDesk uuids are canonical keys; Chatwoot ids live in `provider_*` columns). Chatwoot specifics live only in `apps/api/src/modules/integrations/chatwoot/` and docs 14/16/17.

**Options and sizing.** 1 EW = one focused senior engineer-week including tests and review; excludes Meta approvals and the engine-independent core. _Order-of-magnitude, to be refined by G0._

| Option                                                     | Engine-lane work                                                                                                                                                                                                        | EW          | Notes                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Chatwoot headless** (chosen)                          | deploy+harden 1.5–2 · provisioning 1–1.5 · REST client+contracts 1 · webhook ingest 1–1.5 · mappers 1.5–2 · reconciler 2–2.5 · outbound commands 1.5–2 · channel connect (WA page + IG rewrite) 2–3 · attachments 1–1.5 | **12.5–17** | Fastest path to real Meta traffic (WhatsApp manual connect in days). Cost: second stack to run, reconciliation machinery, edition/licence handling, IG redirect workaround.                                                                                                 |
| B. Native Meta adapter in Hono (port Chatwoot logic to TS) | WhatsApp Cloud I/O + embedded signup + templates + media 4–6 · Instagram login/token/webhooks/send 3–4 · local conversation commands 1–1.5 · idempotency 0.5–1 · Meta app ops 0.5                                       | **9–13**    | One database, no sync/reconcile, no IG hack, no licence question, clean semantics. Cost: slower to first real message; we own Meta API drift and edge cases Chatwoot already handles (unsupported types, BSUID/phone aliases, media quirks). Port map in doc 12 Appendix B. |
| C. Hybrid per channel (`provider` per channel row)         | A for WhatsApp; B for Instagram (or vice-versa)                                                                                                                                                                         | 8–12 + core | **Pre-approved fallback** if spike S11 shows the Instagram redirect rewrite is not viable.                                                                                                                                                                                  |

**Why A despite similar effort to B:** it follows the repository's stated direction, produces working WhatsApp traffic earliest (valuable for UI development against real data), and the port boundary keeps B/C open. **B is a legitimate strategic option after the pilot** — the plan does not close it.

**Consequences.** We must build the receiver, reconciler and provisioning (D5/D6/D3). We must keep contract tests against every Chatwoot upgrade (doc 20).

### D2 — Edition: CE-only

**Status:** Proposed · **blocked on legal confirmation.**

`ChatwootApp.enterprise?` is `root.join('enterprise').exist?` (`lib/chatwoot_app.rb:14-18`); `DISABLE_ENTERPRISE` is **not** a CE equivalent (eager-load paths and `omniauth_saml.rb` still load, `config/application.rb:44-55`). The stock compose file pulls `chatwoot/chatwoot:latest` (EE). `enterprise/LICENSE` allows production use only under a seat-sized subscription and forbids copying outside dev/test. **[V]**

**Decision.** Deploy `chatwoot/chatwoot:<tag>-ce` (CI deletes `enterprise/` and `spec/enterprise/` for that image) or a self-built tree with `enterprise/` removed. Never port or copy `enterprise/` code. None of SellerDesk's P0/P1 needs EE (SLA, custom roles, Captain, audit logs, capacity assignment, advanced search).

**Open for counsel:** what a "user seat" means for multi-tenant SaaS if EE were ever used; whether `spec/enterprise` is MIT or EE; MIT attribution for any copied MIT code (keep the root notice).
**Known CE side effects:** daily ping to `hub.2.chatwoot.com` still occurs (`DISABLE_TELEMETRY` removes only metrics) **[V]**; Cloud-only gates such as `api_and_webhooks` are always-on in CE **[V]**; account `limits` are not enforced in CE (SellerDesk enforces its own plan limits) **[V]**.

### D3 — Tenancy mapping and identities

**Status:** Decided.

- **One Chatwoot account per SellerDesk workspace**, created via the Platform API (`POST /platform/api/v1/accounts`). Never share an account across workspaces (labels, contacts, canned responses and inbox membership are account-wide).
- **Identities.** One **service identity** per workspace (Chatwoot `administrator`) for reads, provisioning and reconciliation, and one **agent identity per (workspace, member)** for sends so message `sender` attribution is real and permanent. Each identity is a distinct Chatwoot _user_ (not shared across workspaces) with an internal, non-routable email alias, because **a user token is valid for every account that user belongs to** and cannot be rotated or deactivated from the Platform API **[V]**.
- Tokens are stored **encrypted** in `inbox_agent_identities`, never sent to clients, never logged.
- Revoking a member = remove the `account_users` row (PA `DELETE …/account_users/destroy`) **and** delete our stored token; the Chatwoot user row is retained.
- **SellerDesk RBAC is authoritative.** Chatwoot has no policy on canned responses CRUD, contact merge, message delete, notes, or assignee validity **[V]**; Hono gates all of them.
- Per-identity email notifications are disabled at provisioning (otherwise Chatwoot mails the alias).

### D4 — Source-of-truth matrix

**Status:** Decided. (AGENTS.md §7: "avoid two competing writable copies".)

| Entity / fact                                                                     | Authoritative owner                                | SellerDesk store                                                     | Writers                                                            |
| --------------------------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Conversation existence, channel thread, message content, provider delivery status | **Chatwoot** (Meta behind it)                      | `inbox_conversations`, `inbox_messages` (read model)                 | ingestor, reconciler, command write-through — **never the client** |
| Conversation status, assignee, team, priority, labels                             | **Chatwoot**                                       | projection columns                                                   | commands via adapter (write-through), then webhook/reconciler      |
| Per-member read state, forced-unread                                              | **SellerDesk**                                     | `inbox_conversation_reads`                                           | API only                                                           |
| `needs_action` (derived + manual flag)                                            | **SellerDesk**                                     | projection columns                                                   | handlers + API                                                     |
| Customers, channel identities, customer tags, customer notes                      | **SellerDesk**                                     | `customers`, `customer_channel_identities`, `tags`, `customer_notes` | API                                                                |
| Orders/invoices/payments and their timeline cards                                 | **SellerDesk**                                     | `orders…`, `conversation_timeline_events`                            | API                                                                |
| Conversation private notes                                                        | **Chatwoot** (private messages)                    | `inbox_messages` (`is_private`)                                      | via adapter                                                        |
| Canned responses                                                                  | **Chatwoot**                                       | pass-through cache (no table)                                        | via adapter (RBAC in Hono)                                         |
| WhatsApp templates and approval state                                             | **Meta**, cached by Chatwoot (`message_templates`) | cached read (no table)                                               | sync via Chatwoot                                                  |
| Channel credentials, token health                                                 | **Chatwoot**                                       | `inbox_channels` stores **status mirror only** (no secrets)          | provisioning, health poll                                          |
| Attachment bytes                                                                  | **SellerDesk Storage** (copy)                      | `inbox_message_attachments.storage_path`                             | ingest job                                                         |

### D5 — Ingestion pipeline

**Status:** Decided. Reviewed against `docs/production-reliability.md` §3, §5, §6 (doc 21 §Reliability).

1. Route: `POST /webhooks/chatwoot/:webhookKey` (opaque random key per workspace → looks up that workspace's stored secret; the payload is **not trusted to select its own tenant**).
2. **Verify on the raw bytes before parsing**: `sha256=HMAC_SHA256(secret, "<X-Chatwoot-Timestamp>.<raw body>")`, constant-time compare, ±5 min replay window (Chatwoot does not enforce one; the timestamp is set at send time so it shows neither event age nor order) **[V]**.
3. Parse, then assert `account.id` equals the workspace's `chatwoot_account_id` (defence in depth).
4. **Redact** (strip `contact_inbox.pubsub_token`, any `channel.*secret|token|hmac|api_key`) and **only then** persist. The un-redacted body is never stored or logged **[S1]**.
5. Insert a row into `inbox_webhook_events` (durable receipt) and **return 2xx immediately** (well under the 5 s timeout).
6. Drain asynchronously with `SELECT … FOR UPDATE SKIP LOCKED` (safe with multiple API replicas). A row is `done` only after the projection transaction commits; reprocessing is always safe.
7. Correctness comes from **idempotent, monotonic upserts**, not from dedupe: conversation upserts apply only if the incoming `updated_at` ≥ stored; message status uses rank `sent < delivered < read` and treats `failed` as **non-absorbing** (Chatwoot can overwrite `failed` with a later status); a `message_updated` arriving before its `message_created` upserts a stub; a missing parent conversation is fetched via REST under a per-conversation lock. Duplicate suppression by `(event_type, entity id, payload hash)` is an optimisation only.
8. Subscribe to exactly: `conversation_created`, `conversation_updated`, `conversation_status_changed`, `message_created`, `message_updated`, `contact_created`, `contact_updated`. **Never** `inbox_created/updated` (and keep `ENABLE_INBOX_EVENTS` off) **[V]**.
9. Private notes arrive as `message_created` with `private: true` (stored with `is_private`, excluded from customer-facing logic); activity messages do **not** arrive (reconciler covers them).
10. `contact_updated` fires on every save including `last_activity_at` bumps (high volume): coalesce per contact; `contact_merged`/`contact_deleted` are **not** webhook events → reconciler.

### D6 — Reconciliation is mandatory

**Status:** Decided.

Chatwoot offers no replay, no delivery log, no `updated_since`, and `updated_within` is undocumented and **unpaginated** **[V]**. Therefore:

- **Leader-only scheduler.** Exactly one replica runs reconciliation (Postgres advisory lock). Work is queued per workspace with a **global request budget** (target ≤ ~600 Chatwoot calls/min aggregate, leaving headroom under the 3000/min/IP ceiling shared with user-driven calls).
- **Modes:** (1) _tail sweep_ every few minutes — conversations by `last_activity_at desc` until a watermark minus overlap, then `messages?after=<lastKnownId>` (≤100/call); (2) _status sweep_ — re-read the newest message window of conversations with non-terminal outbound statuses in the last 48 h (the only way to see missed status changes); (3) _daily deep sweep_ of open/recent conversations (also catches merges/deletes); (4) _post-outage recovery_ — widen lookback after any receiver downtime, deploy gap, or detected event gap; (5) _on-open refresh_ — bounded, per-conversation, rate-limited.
- Command write-through (apply the adapter response to the projection immediately) removes most drift from SellerDesk-originated changes; sweeps cover channel-originated events and Chatwoot automations (auto-resolve, snooze wake-up — note snoozes older than 3 days never wake **[V]**).
- Disabling or losing the webhook feed must degrade to polling, not to silence (doc 16).

### D7 — Realtime

**Status:** Decided. AGENTS.md §5 ("Realtime is not a replacement for fetching initial history").

Supabase Realtime **Broadcast** on a **private** channel `workspace:{workspaceId}:inbox`, authorised by an RLS policy on `realtime.messages` that checks `workspace_members`. The server publishes compact **hint events** after the projection commit (`inbox.message.upserted`, `inbox.conversation.upserted`, `inbox.conversation.read`, `inbox.counts.changed`, `inbox.channel.status_changed`). Clients update targeted caches or invalidate keys, **deduplicate by id**, and on reconnect/focus/online **refetch** the active list and open thread. Lost events are harmless by construction. Chatwoot's ActionCable is **not** consumed (not advisable for a third-party client, role filtering is EE) **[V]**.

### D8 — Unread

**Status:** Decided.

Unread is a **SellerDesk per-member cursor**: `has_unread = forced_unread OR last_incoming_at > coalesce(last_read_at, member.joined_at)`. Opening a conversation sets `last_read_at`; "Mark unread" sets `forced_unread`. Chatwoot's `agent_last_seen_at`, `assignee_last_seen_at` and `unread_count` are **not inputs** (shared, silent via `update_columns`, throttled to 1 h, capped at 10, and `unread` moves the cursor backwards for everyone) **[V]**. The row badge count is computed for the visible page only and capped at "99+". `Unread` is **independent of status** (AGENTS.md §7).

### D9 — Needs Action

**Status:** Decided · product validates the two policy rules marked ⚑.

`needs_action = status ∈ {open, pending} AND NOT snoozed AND (needs_action_auto OR needs_action_manual)`.
`needs_action_auto` = the **last public chat message is incoming** (not private, not activity), derived from `message_created` events (candidate **B** in the analysis). Cleared when a **non-private outgoing message from a SellerDesk member or a native-app echo** arrives (⚑ a seller-sent _template_ also clears — Chatwoot's own `waiting_since` would not), and on resolve. `needs_action_manual` is a SellerDesk flag set/cleared by the "Flag as Needs Action" action, cleared on resolve. Chatwoot `waiting_since` is a **cross-check only**: it yields false positives for agent-created conversations with only a private note or template, hides bot-answered conversations, is cleared silently on resolve, and is not filterable **[V]**. Full scenario matrix (15 cases) lives in doc 15. ⚑ Bot replies: SellerDesk has no bots in MVP; policy "bot reply counts as answered" is the default and revisited when automations land.

### D10 — Tab semantics

**Status:** Proposed · product sign-off.

- **All** = every status (open, pending, snoozed, resolved). The mockup shows All 124 ⊇ Resolved 84 **[mockup]**; Chatwoot's own `status=all` is the same **[V]**.
- **Unread** = `has_unread` for the current member, any status.
- **Needs Action** = D9 (excludes resolved and snoozed; a snoozed conversation re-enters when it wakes and the rule holds).
- **Resolved** = `status = resolved`.
- Tabs **overlap** (they are views, not a partition). The mockup's arithmetic (24 + 16 + 84 = 124) is illustrative only — flag to design.
- Default sort `last_message_at desc, id desc` (public messages; private notes don't bump), keyset-paginated. Secondary filters (channel, assignee/team, labels, priority, dates) layer on top of any tab.

### D11 — Reply-window enforcement

**Status:** Decided.

SellerDesk computes `window_expires_at = last_incoming_message_at + 24h` for both WhatsApp and Instagram and **blocks free-form sends server-side before calling Chatwoot**. WhatsApp: Chatwoot marks a closed-window free-form send `failed` asynchronously without calling Meta, and its clock is _ingestion_ time, not Meta's timestamp **[V]**; Instagram: Chatwoot advertises `can_reply` but **does not enforce** on send **[V]**. Use a small safety margin before expiry (default 5 min). Expired WhatsApp → template flow (**approved templates only** — Chatwoot's backend will happily send unapproved ones **[V]**). Expired Instagram → blocked with explanation (the 7-day `HUMAN_AGENT` path is out of MVP). Window state is returned to clients as data (`open | closing_soon | expired` + `expiresAt`), never inferred client-side from clocks alone.

### D12 — Channel onboarding

**Status:** Gated — spikes S5, S6, S11 (and S9 for the redirect host).

- **WhatsApp:** SellerDesk hosts the Meta Embedded Signup page (Expo web route; native opens it via an auth session). The page obtains `code`, `waba_id`, `phone_number_id` and the API forwards them to Chatwoot `POST /api/v1/accounts/:id/whatsapp/authorization` — which requires the **same Meta app** (`WHATSAPP_APP_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_CONFIGURATION_ID`) configured in Chatwoot. Alternative **path B**: SellerDesk exchanges the code itself and calls `…/whatsapp/manual/preview` + `…/manual/connect` (`access_token`, `app_secret`). Never set `provider_config.source = embedded_signup` on manual creates (it disables webhook auto-setup and drops inbound during reauth) **[V]**.
- **Instagram:** `POST /api/v1/accounts/:id/instagram/authorization` returns the Meta authorize URL (default login mode **`instagram_login`**; avoid `unified_login`). For `instagram_login` the channel and inbox are created **inside the callback**, then the browser is redirected to a **fixed Chatwoot dashboard path on the `FRONTEND_URL` host** **[V]**. Plan: an **edge rule on the Chatwoot host intercepts that single landing path and 302s to a SellerDesk landing URL/deep link** (the dashboard remains firewalled otherwise). If S11 shows this is not viable → fallback in order: (1) tiny external patch making the post-connect redirect configurable (D22), (2) Option C: native Instagram adapter.
- Both channels need **Meta app credentials set once at installation level** in Chatwoot (Super Admin). `GlobalConfigService` copies ENV into the DB on first read and ignores later ENV changes — rotate in Super Admin **[V]**. One Instagram account and one WhatsApp number map to **one tenant installation-wide** (`instagram_id`, `phone_number` are globally unique) **[V]**.
- Reconnect/health UI polls `reauthorization_required`; push events need `ENABLE_INBOX_EVENTS` (which we do not enable) **[V]**.

### D13 — Attachments

**Status:** Decided.

Inbound: on ingest, a job downloads each attachment (from Chatwoot's blob URL, or the Meta CDN URL for Instagram — **expiring**) and stores it in a **private Supabase Storage bucket** under `{workspaceId}/{conversationId}/{messageId}/…`; the projection keeps metadata + `storage_path`, **never** Chatwoot `data_url`/`download_url`/CDN URLs. Clients get **short-lived signed URLs** from the API after a membership check. Outbound: client uploads to Storage via a signed upload URL (size/content-type validated per channel server-side); Hono streams to Chatwoot as multipart (`attachments[]`, ≤15 files, 40 MB default) or direct upload. Chatwoot's `/upload` endpoint is capped at 60/h/account and is not used **[V]**.

### D14 — Outbound commands and correlation

**Status:** Decided · [S15].

Send path: `POST …/messages` writes an **outbox row** (`client_message_id` unique per workspace) → adapter calls Chatwoot with the member's token and `content_attributes.sellerdesk_client_message_id` → stores the returned Chatwoot message id → later webhook rows are matched by Chatwoot id (and by the correlation key when the webhook beats the response). Rules: **never set `source_id`** (it makes the message record-only on WhatsApp/Instagram/Facebook/…); `echo_id` is useless (not persisted, absent from webhooks); **no automatic re-create on timeout** — reconcile by reading the conversation window (Sidekiq may still deliver the first attempt, and `SendReplyJob` has no retry and no provider idempotency) **[V]**; failed sends are retried only by explicit user action (`POST …/messages/:id/retry`). Chatwoot's flood guard (200 msgs/min per conversation) is surfaced as a typed error **[S10]**. Escape `{{`, `{%` in seller text (Liquid) **[S16]**. Do not send `sender_type/sender_id` overrides.

### D15 — Security boundaries

**Status:** Decided. Detail in doc 19.

- **Edge/firewall for the Chatwoot host.** _Reachable:_ `/webhooks/*` (Meta → Chatwoot), the Instagram OAuth callback path, `/api/*`, `/platform/*`, `/health`. _Blocked or allowlisted:_ the dashboard (`/app/*`), Super Admin (`/super_admin/*` → VPN/IP allowlist), `/installation/onboarding` (public until a Redis flag is cleared — clear it at bootstrap), `/auth/*` dashboard sign-in, ActionCable. The single IG landing path is intercepted and rewritten **before** the block rule (D12).
- **Secrets.** Set all three `ACTIVE_RECORD_ENCRYPTION_*` keys on day one (otherwise channel tokens are plaintext; `installation_configs` and `AccessToken` are _always_ plaintext) **[V]**. SellerDesk stores Chatwoot tokens/webhook secrets encrypted (AES-GCM, key from env/secret manager, key id stored for rotation).
- **Never** subscribe to `inbox_*`; redact before persistence (D5). Treat all webhook payloads as containing PII and secrets; no message content or PII in logs (AGENTS.md §4).
- **Rate limit.** Set `RACK_ATTACK_ALLOWED_IPS` to SellerDesk's API egress IPs (and/or raise `RACK_ATTACK_LIMIT`); budget calls (D6) **[V]**.
- **SSRF.** Private/loopback IPs are blocked for webhook delivery by default; for dev/staging receivers use `SAFE_FETCH_ALLOW_PRIVATE_NETWORK` knowingly (it is global to all SafeFetch callers) or a public tunnel **[V]**.
- Tenant isolation tests (cross-workspace read/write must fail) are release-blocking (doc 20).

### D16 — Customers, identities, tags, notes

**Status:** Decided. AGENTS.md §4, §7.

`customers` are SellerDesk-owned (phone/email/address are seller-entered or explicitly linked — an Instagram DM provides name, handle and avatar, **not** a phone). `customer_channel_identities` link a customer to **`contact_inboxes.id`** (not `source_id`, which is mutable and is the _reply address_; WhatsApp can hold phone and BSUID aliases on one contact) **[V]**. Never merge by display name; link only by reliable identifier or explicit seller action. **Customer tags and notes are native** (Chatwoot contacts and conversations share one label namespace and `POST …/labels` is replace-all; Chatwoot contact notes have no author/role check and rewrite the author on edit) **[V]**. Conversation private notes remain Chatwoot private messages and are visually distinct from customer notes (AGENTS.md §7).

### D17 — Canned responses and templates

**Status:** Proposed.

Quick replies read/write Chatwoot canned responses through the adapter (short TTL cache, SellerDesk RBAC — Chatwoot has none **[V]**); variable expansion happens in SellerDesk **before** send (never rely on Chatwoot's Liquid). WhatsApp templates come from the channel's synced list (Chatwoot syncs every 3 h, 25 channels/run; a failed later page can persist a truncated list **[V]**) filtered to **APPROVED** and the conversation's language; the picker explains the expired-window state. Keep canned/quick replies distinct from approved templates in the UI (AGENTS.md §7).

### D18 — Foundations first

**Status:** Decided.

Before any inbox endpoint ships: (1) restore green CI (React/lockfile drift) **[I]**; (2) **close `GET/POST /auth`** — it leaks emails to anyone **[V]**; (3) Supabase Auth + JWT verification middleware; (4) `workspaces` + `workspace_members` with server-side membership resolution (never trust a client workspace id); (5) RLS baseline and a decision on the `DATABASE_URL` role (a superuser bypasses RLS → explicit server-side authorisation is mandatory); (6) `@repo/api-client` auth header + workspace-scoped query keys + cache clear on logout/switch; (7) Unistyles tokens/primitives and responsive shell. These are shared platform work for every module and are tracked as **Track FND** in doc 31.

### D19 — UI stack and package layout

**Status:** Decided. AGENTS.md §2 ("respect actual repo choices").

Use **Unistyles 3** as installed; extend `@repo/theme` with a **lavender/purple accent** and fix the contrast gaps found (light focus `#818CF8` is 2.98:1 on white; input borders 1.31:1 **[V]**); add inbox primitives to `@repo/ui` (Avatar + channel badge, Tabs with counts, SearchInput, IconButton, Menu/Popover, Modal, BottomSheet, Skeleton, EmptyState, Toast, divider handle). New feature package `@repo/inbox` (screens/components/hooks/api, public `index.ts`); `apps/expo/src/app/(workspace)/inbox/**` are thin route adapters (note: routes live in `src/app/`, not `app/` as AGENTS.md §3 shows). Cross-feature workflows (Create Order from Inbox) compose at the route/shell layer — no `@repo/inbox → @repo/orders` import.

### D20 — Runtime and job execution

**Status:** Needs decision.

Toolchain is **pnpm 10.11.1 + Node 24 everywhere**; Bun appears only in `apps/api` `dev/start` scripts, and there is no Dockerfile/deploy config **[V]**. **Default:** keep pnpm/Node for tooling, tests and CI; run the API on **Bun only if** a compatibility spike (postgres driver, Hono, JWT/crypto, Supabase client) passes in FND, otherwise Node 24. **No Redis/BullMQ in MVP:** the webhook drain, outbox sender, attachment copy and reconciler run as in-process loops over Postgres tables (`SKIP LOCKED` + advisory-lock leader), moving to `apps/worker` only on demonstrated need (AGENTS.md §2 "introduce only if needed").

### D21 — Chatwoot inbox settings pinned at provisioning

**Status:** Proposed. (From `lock_to_single_conversation` reuse and `allow_messages_after_resolved` behaviour, `app/builders/conversation_builder.rb`.)

`lock_to_single_conversation = true` (one thread per customer per channel, like WhatsApp), `allow_messages_after_resolved = true`, `greeting_enabled = false`, `working_hours_enabled = false` (greeting/OOO are real outbound messages on every channel and the timezone defaults to UTC **[V]**), `enable_auto_assignment = false`, `csat_survey_enabled = false`, account setting `auto_resolve_after` unset (it lives in `accounts.settings`; the legacy `auto_resolve_duration` column is not the live key **[V]** `app/models/account.rb:57`). Chatwoot's auto-resolve default also resolves _waiting_ conversations because `auto_resolve_ignore_waiting` has no default **[V]** — another reason to leave it off. Mute is **not** used: in Chatwoot "mute" = resolve + block the contact + drop WhatsApp inbound **[V]**. Business hours and auto-replies become SellerDesk features later.

### D22 — Patch policy

**Status:** Decided.

Prefer an **external adapter** over Chatwoot patches (core has **131** `prepend_mod_with`/`include_mod_with` call sites in **115** files **[V]**, so every patch to a core model/controller rides every upgrade, including Rails steps). Pre-identified candidate patches, each requiring a contract test and an owner, and the disposition chosen now:

| #   | Candidate                                                                   | Disposition                                                                    |
| --- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 1   | Configurable post-connect redirect for Instagram OAuth (landing path only)  | Fallback if spike S11 fails; edge rewrite first                                |
| 2   | Per-URL SSRF allowlist instead of global `SAFE_FETCH_ALLOW_PRIVATE_NETWORK` | Only if a private-network receiver is required; prefer a public HTTPS receiver |
| 3   | Webhook payload redaction/allowlist                                         | **Not patched** — redact on our side at ingestion (D5)                         |
| 4   | Onboarding endpoint hardening                                               | **Not patched** — clear the Redis flag at bootstrap + firewall (D15)           |
| 5   | Rate-limit keying on token instead of IP                                    | **Not patched** — `RACK_ATTACK_ALLOWED_IPS` / `RACK_ATTACK_LIMIT`              |
| 6   | Disable the Hub ping                                                        | Not patched; accept and document (D2)                                          |
| 7   | Webhook retries + delivery log                                              | **Not patched** — replaced by SellerDesk reconciliation (D6)                   |
| 8   | OAuth base-URL split (agent-facing domain ≠ Meta redirect domain)           | Not needed while Chatwoot has **one** public host equal to `FRONTEND_URL`      |

Pin to a **release tag or image digest**, never `develop`/`latest`. Never add to `enterprise/`.

### D23 — P0 channel feature scope

**Status:** Decided. AGENTS.md §7: "Expose only supported channel features. No fake presence, calling or read receipts."

| Capability                                        | WhatsApp                                                      | Instagram                                                                        |
| ------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Inbound text                                      | ✅                                                            | ✅                                                                               |
| Inbound image / video / audio / document          | ✅ (copy to Storage)                                          | image/video/audio/file ✅ (CDN URL expires → copy on ingest)                     |
| Inbound location / contacts / interactive replies | display as readable text/card where Chatwoot provides content | n/a                                                                              |
| Story mention/reply, shares, reels                | n/a                                                           | **limited** — show as a labelled placeholder with link where Chatwoot exposes it |
| Reactions                                         | ignored by Chatwoot → not shown                               | ignored by Chatwoot → not shown                                                  |
| Unsupported types                                 | placeholder row ("Unsupported message")                       | placeholder row                                                                  |
| Outbound text                                     | ✅ (inside window)                                            | ✅ (inside window)                                                               |
| Outbound image/document/audio                     | ✅ (≤ Chatwoot/Meta limits)                                   | image/video/audio/file ✅                                                        |
| Outbound templates                                | ✅ approved only, expired window                              | ❌                                                                               |
| Delivery/read ticks                               | from provider status only (`sent/delivered/read/failed`)      | **`sent` only** until verified                                                   |
| Typing/presence/calls                             | ❌ not exposed                                                | ❌ not exposed                                                                   |
| Voice-note _recording_                            | P1                                                            | P1                                                                               |
| Message edit/delete/reply-to                      | reply-to display P1; no edit/delete in P0                     | same                                                                             |

### D24 — Meta prerequisites are the critical path

**Status:** Decided. **Start in week 0, in parallel with Gate G0.**

WhatsApp Embedded Signup (Tech Provider), Instagram Business Login advanced access and App Review, **Meta Business Verification**, policy URLs, data-deletion handling and test accounts have calendar lead times that can exceed the entire engineering plan. They are verified against **current Meta developer documentation** at kickoff (this plan does not assert current Meta policy; Meta's rules and India-specific pricing/category rules change). Chatwoot uses _global_ app secrets, so SellerDesk's Meta app becomes the single installation-wide app (D12).

---

## 3. Conflicts between AGENTS.md and the repository (resolve by amending AGENTS.md; not changed by this plan)

| #   | AGENTS.md says                                        | Repo reality                                                                                                                                                     | Plan treatment                                                              |
| --- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| R1  | Bun preferred; Hono on Bun                            | pnpm 10.11.1 + Node 24 in CI/scripts; Bun only in `apps/api` dev/start                                                                                           | D20                                                                         |
| R2  | NativeWind + React Native Reusables (proposed)        | Unistyles 3.3.0                                                                                                                                                  | D19                                                                         |
| R3  | `apps/expo/app/` routes                               | `apps/expo/src/app/`                                                                                                                                             | route adapters live in `src/app`                                            |
| R4  | `packages/{inbox,orders,…,supabase,config}`           | present: `api-client, auth, contracts, database, theme, ui, utils`; `@repo/auth` is a _users demo_, not auth                                                     | add `@repo/inbox`, `@repo/supabase`; plan a rename of the demo `@repo/auth` |
| R5  | Tests only in root `__tests__/`; camelCase test names | README/`docs/working-with-agents.md` say colocated; one kebab-case test; `pnpm generate package` emits `src/index.test.ts` and a jest config without `testMatch` | fix generator output before use (FND)                                       |
| R6  | Mobile bottom nav / desktop sidebar                   | no shell, Stack only, portrait-locked, breakpoints unused                                                                                                        | FND-09                                                                      |
| R7  | "Preserve working code"                               | template identity (`com.example.*`, "Hello, world" route is the only Maestro assertion)                                                                          | rename task in FND                                                          |

---

## 4. Non-goals (this plan)

AI replies/chatbots, automation builder, campaigns/broadcasts, SLA, CSAT, email/web-widget/Telegram channels, Chatwoot dashboard for sellers, push notifications (P1), multi-location inventory, Razorpay, and any use of `enterprise/` code. P1 items (assignment/teams, snooze UI, priority, advanced filters, push, business hours, voice notes, reply-to) are scheduled in doc 30 after the pilot.

---

## 5. Gate G0 — spike and go/no-go (end of week 1–2)

Stand up Chatwoot CE (pinned tag) in staging with a Meta test app and run the following. **All pass → Option A confirmed. Instagram fails → Option C for Instagram. Broad failure or counsel blocks CE → reopen Option B.**

| Spike   | What to prove                                                                                                    | Ref                                    |
| ------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| S1      | `pubsub_token` appears in conversation webhook payloads (confirms redaction need)                                | `bin/rails runner` one-liner in doc 20 |
| S2      | Channel secrets in `inbox_*` events when `ENABLE_INBOX_EVENTS=1`                                                 | doc 20                                 |
| S3      | Signature headers, exactly one POST per event, no retry on 5xx                                                   | local receiver                         |
| S4      | Arrival order vs commit order under Sidekiq concurrency 10                                                       | rapid create/update                    |
| S5      | `provider_config.source=embedded_signup` skips the app-secret check but not the Meta check                       | curl                                   |
| S6      | Webhook registration failure still returns 201 + `prompt_reauthorization`                                        | bad WABA                               |
| S7      | Snooze with past `snoozed_until` never wakes                                                                     | runner                                 |
| S8      | Rack::Attack 429 at 3000/min from one IP; `RACK_ATTACK_ALLOWED_IPS` works                                        | load                                   |
| S9      | Redirect host equals `FRONTEND_URL`                                                                              | runner                                 |
| S10     | 201st message/min/conversation → 422                                                                             | API                                    |
| S11     | `POST /inboxes {type:instagram}` → 422; **edge rewrite of IG OAuth landing returns to SellerDesk**               | curl + browser                         |
| S12     | Platform `POST /users` returns `access_token`, sends no mail; per-identity notification settings can be disabled | curl                                   |
| S13     | `EXPLAIN` of messages cursor and conversations list on a production-sized replica                                | psql                                   |
| S14     | Wisper/Sidekiq semantics: listener exception → retried dispatcher → new delivery ids                             | dev                                    |
| **S15** | `content_attributes.sellerdesk_client_message_id` round-trips into the `message_created` webhook                 | API + receiver                         |
| **S16** | Liquid escaping approach for `{{`/`{%` in outgoing text on WhatsApp and Instagram                                | API                                    |
| **S17** | CE image has no enterprise routes/features; Hub ping behaviour acceptable; counsel sign-off on D2                | docker + legal                         |
| **S18** | Reconciler prototype recovers from a 30-minute receiver outage inside the call budget                            | script                                 |

Output: a short G0 report committed to this folder that either confirms D1–D14 or amends them.
