# 12 — Migration map: Chatwoot → SellerDesk

> Status: PLAN — specification; nothing implemented.
> Binding inputs: `10-architecture-decisions.md` (register D1–D24, Gate G0) and `11-target-architecture-and-naming-contract.md` §6. Names below follow §6 exactly. Where a name is missing, it is marked **proposed, see CR-n** and listed in §9; nothing is coined silently.
> Evidence: Chatwoot v4.20.2, `develop` @ `1d5c836c8f`, read-only. Tags: **[V]** verified in source (path:line; "(doc NN)" where the line was taken from an analysis doc and re-checked where cited); **[I]** inferred; **[S#]** depends on Gate G0 spike S#; **[NR]** not run or not verified here. **[ENT — do not copy]** marks anything under `enterprise/`.
> Not legal advice. Licence procedure in §1.2 needs counsel sign-off (OQ-12).

## Contents

0. Summary
1. How to read this map (strategies · licence procedure · what is reusable)
2. Concept map (backend and data)
3. Frontend port table
4. Test-oracle map
5. SellerDesk-native replacements
6. Appendix A — what we do not migrate
7. Appendix B — native Meta adapter lane (Option B / C fallback)
8. Open questions
9. Contract change requests

---

## 0. Summary

- **The migration is of rules and behaviour, not of code.** Chatwoot is Ruby and Vue; SellerDesk is TypeScript (Hono, Drizzle, Expo). What ports is small pure logic, rule tables and specs used as oracles. Nothing is copied wholesale.
- **Engine-independent code is not Chatwoot's to give.** Window, status rank, needs-action, unread, projection, realtime and UI are re-derived under D4, D8–D11 and §6 whatever Gate G0 decides.
- **Chatwoot defects must not be ported.** §7.3 lists 22 defects found in the code, including an unscoped cross-tenant write, fail-open signature checks, a dedupe key never released on failure, and sends that leave status unchanged on error.
- **Frontend (doc 05 §3.11, 35 rows).** After re-disposition: PORT 3 · REIMPLEMENT 10 · REPLACE 11 · SKIP 11. **22 rows change** against doc 05 because filtering, counts and tabs are server-side (D4, D10). Each change has a reason in §3.2. Four frontend items named in the brief but absent from doc 05 §3.11 (message grouping, status ticks, canned-response trigger, template variable form) are in §3.2a; doc 05's counts are unchanged by them.
- **28-item UX checklist (doc 05 §3.14):** accepted 7 · modified 10 · rejected 11. Detail belongs in doc 18.
- **Option B sizing (D1) is understated.** Bottom-up, the engine-lane B-specific work is **14.5–22.5 EW** against D1's 9–13. That is not cheaper than Option A's 12.5–17, so effort alone does not favour B. See §7.4 and **CR-10**.
- **Naming gaps appear only when the native lane is built.** The most material: `provider_message_ref bigint` cannot hold Meta message ids (**CR-1**), and no encrypted store exists for channel access tokens (**CR-2**). Routes, env names and loop names are also missing (CR-3 to CR-5). **CR-6** (status rank) affects both options; CR-1 should be fixed for both; CR-2 to CR-5, CR-8 and CR-9 apply only if Option B or C is chosen.
- **Contract change requests:** nine active, CR-1 to CR-6 and CR-8 to CR-10 (§9). CR-7 is withdrawn: it misread Chatwoot's `inbox_members` endpoint as a SellerDesk table (clarification C-1, §9).
- **Licence:** the root `LICENSE` is MIT outside `enterprise/`. Any PORT needs a header and a `THIRD_PARTY_NOTICES.md` entry, which the repo does not yet have [V: no such file at repo root]. `enterprise/` is never a source. The two `@chatwoot/*` npm packages are not verified and are not vendored.

---

## 1. How to read this map

### 1.1 Strategies

| Strategy | Meaning | Inputs allowed | Output in SellerDesk | Notice required |
|----------|---------|----------------|----------------------|-----------------|
| **PORT** | Translate MIT logic into TypeScript, keeping the behaviour and renaming to the §6 contract | Chatwoot files outside `enterprise/` (MIT) | New TS file under the target path | Yes — header + `THIRD_PARTY_NOTICES.md` (§1.2) |
| **REIMPLEMENT** | Re-derive the rule from the contract, the analysis docs and the spec cases (inputs → outputs). No copied text | Docs 02–06, §6, Chatwoot specs as oracles | New code, cited to its oracle in the test | No, unless text was translated |
| **INTEGRATE** | Call Chatwoot at runtime through the `InboxProvider` port (D1). Nothing copied | Chatwoot REST and webhooks | Adapter code under `integrations/chatwoot/` | No code notice. The deployed Chatwoot image's licence is governed by D2 |
| **REPLACE** | SellerDesk-native by design (AGENTS.md, D-register, §6) | Contract and product rules | New code | No |
| **SKIP** | Not migrated in P0: out of scope, enterprise-bound, or Chatwoot-specific. "(P1)" marks a planned later item | — | — | No |

Rules that apply to every row:
- Anything under `enterprise/` is **[ENT — do not copy]**. Re-implementing enterprise behaviour is also excluded (doc 01 §5.5 reads the licence that way). Such rows are SKIP.
- Spec files are oracles, not sources. Extract the case, then write it as a SellerDesk table-driven test (§4).
- Ruby and Vue have no reusable code here. The reusable parts are small pure JavaScript helpers, rule tables and test cases.

### 1.2 Licence procedure (proposal; counsel to confirm — OQ-12)

1. **Quote the notice.** `/Users/p0m072g/Documents/chatwoot/LICENSE:1` reads: `Copyright (c) 2017-2026 Chatwoot Inc.` The same file names three regimes: content under `enterprise/` (licensed by `enterprise/LICENSE`), third-party components (their own licences), and everything else under the MIT (Expat) licence [V].
2. **Classify every source before use.**
   - *MIT core:* `app/`, `lib/`, `config/`, `spec/` (excluding `spec/enterprise`), outside any vendored third-party code.
   - *Third-party inside the repo:* keep that component's own licence; do not treat it as MIT.
   - *Excluded:* `enterprise/**`, `spec/enterprise/**`. Not a source for PORT, REIMPLEMENT or spec mining. `spec/enterprise` is unresolved in doc 01 §5.5 and is treated as excluded.
3. **Header for each PORT file.** Carry the source path, the commit, the copyright line and the MIT permission notice in the file header. `THIRD_PARTY_NOTICES.md` is the index (item 4). Sketch (procedure, not code; the permission paragraph is copied verbatim from the upstream `LICENSE`):

   ```text
   Portions adapted from Chatwoot: <upstream path> at commit 1d5c836c8f.
   Copyright (c) 2017-2026 Chatwoot Inc.

   Permission is hereby granted, free of charge, to any person obtaining a copy
   of this software and associated documentation files (the "Software"), to deal
   in the Software without restriction, including without limitation the rights
   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
   copies of the Software, and to permit persons to whom the Software is
   furnished to do so, subject to the following conditions:

   The above copyright notice and this permission notice shall be included in
   all copies or substantial portions of the Software.

   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
   THE SOFTWARE.
   ```

   JSON files cannot carry comments. Those get a `THIRD_PARTY_NOTICES.md` entry only.
4. **`THIRD_PARTY_NOTICES.md`.** Not present at the SellerDesk repo root [V]. It is created in the first PORT PR. Each entry holds: component, upstream path, commit, licence, copyright line, and the SellerDesk files that carry the port. The index does not replace the notice: the MIT permission text travels in each file header (item 3).
5. **Spec mining.** Re-express cases as inputs and expected outputs in SellerDesk tests. Do not copy spec text. If spec code is translated, rule 3 applies.
6. **npm packages.** `@chatwoot/utils` (`^0.0.58`) and `@chatwoot/pico-search` (`0.6.2`) are declared in `/Users/p0m072g/Documents/chatwoot/package.json:44` and `:42` [V]. Their licences are **not verified** [NR]. Do not vendor them. Reimplement the subset used (file-type and size rules; template-sendability rule) from behaviour and specs.
7. **Third-party JS dependencies of Chatwoot's frontend** (markdown-it, json-logic-js, date-fns, dompurify, tinykeys and others) have their licences checked at adoption [NR]. None is asserted here.
8. **Trademarks.** The MIT grant gives no trademark right (doc 01 §5.5). SellerDesk UI never uses "Chatwoot" in customer-facing copy.
9. **SellerDesk's own licence.** The repo `LICENSE` is the template's MIT notice (`Copyright (c) 2026 Expo Turbo Starter contributors`) [V]. Whether that is the product licence is open (OQ-12).

### 1.3 What is reusable verbatim

Very little. In practice:
- **Pure helpers (PORT with a header):** `timeHelper.js` (159 lines), `MessageTypeHelper.js` (25), `commons.js` `createPendingMessage` (122), the `FileHelper.js` constants (87). Re-typed in TypeScript.
- **i18n strings:** do not copy. Write SellerDesk copy that uses AGENTS.md §7 terms ("Needs Action", "Resolved"). If a string is copied, add a `THIRD_PARTY_NOTICES.md` entry.
- **Fixtures:** do not copy Chatwoot fixtures (for example `app/javascript/dashboard/components-next/message/fixtures/instagramConversation.js`, 1,096 lines [V]). Write synthetic Meta payloads.
- **Specs:** oracles only (§4).

---

## 2. Concept map (backend and data)

Columns: **Chatwoot evidence** (path:line, verified unless marked), **SellerDesk target** (§6 names where they exist), **Strategy** (§1.1), and notes with the test oracle.

### 2.1 Tenancy and identity

| # | Chatwoot concept | Chatwoot evidence | SellerDesk target | Strategy | Notes · oracle |
|---|------------------|-------------------|-------------------|----------|----------------|
| A1 | Account (tenant) | `app/models/account.rb` (webhook gate 171–173) [V]; Platform API create (doc 04 §3) | `inbox_provider_accounts` (`provider_account_ref`, `webhook_key`, `status`); `workspaces` (FND) | INTEGRATE | One Chatwoot account per workspace (D3). Labels, contacts and canned responses are account-wide, so accounts are never shared |
| A2 | Platform app token | `app/models/platform_app.rb` (16 lines); `app/controllers/platform/api/v1/` | `CHATWOOT_PLATFORM_APP_TOKEN` (§6.10); `integrations/chatwoot/provisioning.ts` | INTEGRATE | Server-only. Never in an Expo bundle (AGENTS §3) |
| A3 | User and access token | `app/models/user.rb` (264; `send_devise_notification` 130–134 [V]); `app/models/access_token.rb` (21); `platform/api/v1/users_controller.rb` create (10–15) returns `access_token` | `inbox_agent_identities` (`kind`, `token_enc`, `key_id`) | INTEGRATE | A token is valid for every account its user belongs to (D3). Store encrypted (§7.8). Per-identity mail disabled (S12) |
| A4 | AccountUser membership and role | `app/models/account_user.rb` (118); `platform/api/v1/account_users_controller.rb:9–13` skips `AgentBuilder` (licence and invite checks) [V] | `workspace_members` (FND); Chatwoot `inbox_members` through the adapter (C-1) | INTEGRATE | Revoke = delete membership and the stored token (D3). Agent invitation (`app/builders/agent_builder.rb`) is REPLACE: the workspace invite flow is FND-owned (doc 19) |
| A5 | Role checks | `app/policies/conversation_policy.rb` (47), `inbox_policy.rb` (104), `contact_policy.rb` (55). **No canned-response policy file** [V: absence] | Hono `requireWorkspace` role matrix (doc 19; §7.2) | REPLACE | Chatwoot has no policy on canned-response CRUD, contact merge, message delete or notes (D3). SellerDesk RBAC is authoritative |

### 2.2 Channels

| # | Chatwoot concept | Chatwoot evidence | SellerDesk target | Strategy | Notes · oracle |
|---|------------------|-------------------|-------------------|----------|----------------|
| B1 | Inbox (container) and membership | `app/models/inbox.rb:64` (`belongs_to :channel`); `app/models/inbox_member.rb` (44); create allowlist `inboxes_controller.rb:106–108` (7 types, no Instagram) (doc 12-verification claim 1) | `inbox_channels` (`type`, `provider_inbox_ref`, `status`, `status_reason`); membership is Chatwoot's `inbox_members` via the adapter (C-1) | INTEGRATE (A) · REPLACE (B) | Headless create is possible for WhatsApp only. Instagram create returns 422 (S11). Settings pinned by D21. Membership added per member at connect (F4/F5) |
| B2 | WhatsApp Cloud channel | `app/models/channel/whatsapp.rb` (227): `validate_provider_config` (40) calls Meta on save; `after_create :sync_templates` (43); `setup_webhooks` rescues all errors (151–156) | A: adapter + F4 · B: `metaNative/whatsapp/*` (§7) | INTEGRATE (A) · PORT-rule (B) | A 201 can come back with the webhook unregistered (claim 3). `provider_config.source` must not be set on manual creates (D12) |
| B3 | Instagram channel (Login) | `app/models/channel/instagram.rb` (114); `app/controllers/instagram/callbacks_controller.rb` (230) | A: F5 + edge rewrite (D12) · B: `metaNative/instagram/*` (§7) | INTEGRATE (A) · PORT-rule (B) | The callback ends on Chatwoot dashboard paths at the `FRONTEND_URL` host with no caller-supplied return URL (claim 2) |
| B4 | Other channels: Facebook Page, web widget, email, SMS, Telegram, LINE, TikTok, API inbox | `app/models/channel/facebook_page.rb` (68), `web_widget.rb` (109), `api.rb` (46), `tiktok.rb` (45), `line.rb` (47) | none | SKIP | Non-goals (doc 10 §4; D23) |

### 2.3 Contacts and identities

| # | Chatwoot concept | Chatwoot evidence | SellerDesk target | Strategy | Notes · oracle |
|---|------------------|-------------------|-------------------|----------|----------------|
| C1 | Contact (customer record) | `app/models/contact.rb` (253); `resolved_contacts` hides identifier-less contacts from the index only (claim 15) | `customers` (SellerDesk-owned, D16) | REPLACE | Chatwoot contacts are linked, not authoritative. Not used for customer lists or identity |
| C2 | ContactInbox (channel identity) | `app/models/contact_inbox.rb` (85); `pubsub_token` column, embedded in `webhook_data` (claim 5f) | `customer_channel_identities` keyed by `provider_contact_inbox_ref` (never `source_id`) | INTEGRATE (ref) · REDACT | `pubsub_token` is stripped before persistence (D5 step 4). Key type: CR-1 |
| C3 | Contact and contact-inbox creation | `app/builders/contact_inbox_with_contact_builder.rb` (120; `perform` 8); `app/builders/contact_inbox_builder.rb` (107). **No `ContactBuilder` class** [V: absence] | `customers` service on first inbound | PORT-rule (B) · REPLACE (A) | Chatwoot's lookup (source id, then identifier/email/phone, then create; doc 03 §3.8) is not ported. Link only on reliable identifiers or explicit seller action (AGENTS §4; OQ-9) |
| C4 | Name and avatar updates | Name overwrite rule (doc 03 §3.8); `contact_updated` fires on every save (D5.10) | Customer display name from seller entry or channel profile; never overwritten automatically | REPLACE | Coalesce `contact_updated` per contact (D5.10) |
| C5 | Contact merge and delete | Not webhook events (D5.10); daily deep sweep (D6) | none in P0 | SKIP | Merges appear only through the reconciler in Option A |

### 2.4 Conversations

| # | Chatwoot concept | Chatwoot evidence | SellerDesk target | Strategy | Notes · oracle |
|---|------------------|-------------------|-------------------|----------|----------------|
| D1 | Conversation identity (`display_id`) | `app/models/conversation.rb:40` (unique `(account_id, display_id)`); per-account sequence (claim 13) | `provider_conversation_ref` = `display_id` (A) · synthetic text ref (B) | INTEGRATE (A) | Never store the global `conversations.id` (§6.2). Key type: CR-1 |
| D2 | Status enum | `conversation.rb:92` (`open 0`, `resolved 1`, `pending 2`, `snoozed 3`) | `ConversationStatus` (§6.3 strings) | PORT (values) | Integer enum becomes a string enum at the adapter boundary |
| D3 | Priority enum | `conversation.rb:93` (`low 0` … `urgent 3`) | `Priority` (§6.3) | PORT (values) | Set and filter are P1 (§9) |
| D4 | Assignee, team, auto-assignment | `app/services/conversations/assignment_service.rb` (62); `app/jobs/auto_assignment/assignment_job.rb` (54); Redis rate limiter in `app/services/auto_assignment/` | `PUT …/assignee` (P1); auto-assign off (D21) | SKIP (P1) | Chatwoot auto-assign stays disabled at provisioning (D21) |
| D5 | Waiting-since clock | `conversation.rb:145` (set on create, even with no messages); `:195` (`bot_handoff!`); `:299` (`update_column` clears on resolve, skipping callbacks); `:311–312`. `message.rb:395–409` set and clear rules | Cross-check only (D9). Needs-action is derived from message direction in `inbox/projection/needsAction.ts` | REIMPLEMENT (D9) | Templates do not clear it; `0` means "not waiting" (claim 9). Oracle: `spec/models/conversation_spec.rb` (1,326), waiting cases |
| D6 | Last activity and unattended | `conversation.rb:101` (`unattended` scope); `last_activity_at` is not a `conversation_updated` key (`conversation.rb:363–366`) | `last_message_at` (projection; default sort, D10) | REIMPLEMENT | The projection must not depend on `conversation_updated` for activity (verification plan-breaker 3) |
| D7 | Snooze | `conversation.rb:304` (clears `snoozed_until`); `app/jobs/conversations/reopen_snoozed_conversations_job.rb` (7 lines; lookback in claim 14) | `snoozed` status (P1; D10) | SKIP (P1) | A snooze older than 3 days never wakes (claim 14). Do not reproduce the lookback |
| D8 | Auto-resolve | `app/jobs/conversations/resolution_job.rb` (27; limit 100); `app/jobs/account/conversations_resolution_scheduler_job.rb` | none (D21 leaves it unset) | SKIP (P1) | The default also resolves waiting conversations (claim 14). Cautionary cases only (§4) |
| D9 | Read state, last seen, unread count | `app/services/conversations/unread_counts/store_keys.rb` (43); `unread_counts_controller.rb` (32); `agent_last_seen_at` is not a `conversation_updated` key | `inbox_conversation_reads` + counts query (D8; §6.4) | REPLACE | The shared cursor is silent, throttled and moves backwards for everyone (D8). Never ported |
| D10 | `can_reply` on conversation JSON | `app/models/conversation.rb:156–158`; advisory for Instagram (claim 8) | `WindowInfo` from `inbox/projection/window.ts` (§6.6) | REIMPLEMENT (D11) | See J3 |

### 2.5 Messages

| # | Chatwoot concept | Chatwoot evidence | SellerDesk target | Strategy | Notes · oracle |
|---|------------------|-------------------|-------------------|----------|----------------|
| E1 | Message enums | `app/models/message.rb:89` (`incoming 0`, `outgoing 1`, `activity 2`, `template 3`); `:90` (content type); `:105` (`sent 0`, `delivered 1`, `read 2`, `failed 3`); `:81` (150,000 characters) | `inbox_messages` (`direction`, `kind`, `delivery_status`, `is_private`) (§6.3) | PORT (value mapping) | `activity` is not webhook-delivered; private notes are (claim 5) |
| E2 | Private notes | `private` column on messages; `Base::SendOnChannelService` skips them (`app/services/base/send_on_channel_service.rb`, 56) | `inbox_messages.is_private`; staff-only rendering | INTEGRATE (A) · REIMPLEMENT (B) | Never mapped to a customer-visible path (§7.7) |
| E3 | Message creation API | `app/builders/messages/message_builder.rb` (258; `content_attributes` any key 41–49; `additional_attributes` dropped 163–177); `app/controllers/api/v1/accounts/conversations/messages_controller.rb` (107) | `POST …/messages` → `SendMessageInput` → `inbox_outbox` | REIMPLEMENT | Correlation key `content_attributes.sellerdesk_client_message_id` (§6.9). Chatwoot's reserved keys (`automation_rule_id`, `external_echo`, `forwarded_message_id`, `in_reply_to`, `deleted`, `translation_pending`; claim 6) are never used. `source_id` is never set (D14). Liquid is rendered on every outgoing message, including API sends (`app/models/concerns/liquidable.rb:5–7`; doc 05 §3.7), so seller text escapes `{{` and `{%` (D14; S16 decides the method) |
| E4 | Send gating | `base/send_on_channel_service.rb` (56): outgoing or template only; skips private and `source_id`-set messages; does **not** check `can_reply?` (doc 03 §5.1) | Gate in `inbox/loops/outboxSender.ts` and in the send service, before enqueue | REIMPLEMENT | The window gate runs before Chatwoot is called (D11) |
| E5 | Message list and cursors | `app/finders/message_finder.rb` (69; latest 20, before 20, after 100, between 1,000 — claim 12) | `GET …/timeline` (keyset, `Cursor`, §7.3) | REIMPLEMENT | Chatwoot pages by id but orders by `created_at`. SellerDesk orders and cursors on `(occurredAt, id)` |
| E6 | Status transition guard | `app/services/messages/status_update_service.rb` (46; guard at 44): forward-only, but any transition to or from `failed` is allowed | `inbox/projection/statusRank.ts` (`sent < delivered < read`; `failed` non-absorbing) | PORT (rule) | Chatwoot lets `failed` overwrite `read` (line 44). See CR-6 |
| E7 | Ticks | Behaviour only: `MessageMeta.vue:56–128` (doc 05 §3.14 #13) | Ticks from `delivery_status` only (D23) | REIMPLEMENT | Instagram branches for "delivered" and "read" are not ported (D23) |
| E8 | Activity, reactions, unsend | Activity not delivered (claim 5); reactions ignored (doc 03 §3.6, §4.6); IG `is_deleted` → unsend (doc 03 §4.3) | Activity via reconciler (D5.9); reactions not stored; no edit or delete in P0 (D23) | SKIP | Deleted-message placeholder only if the provider reports one (OQ-13) |

### 2.6 Attachments, quick replies, notes, labels

| # | Chatwoot concept | Chatwoot evidence | SellerDesk target | Strategy | Notes · oracle |
|---|------------------|-------------------|-------------------|----------|----------------|
| F1 | Attachment model | `app/models/attachment.rb` (233; file-type enum at 48; size and type validated only for `Channel::WebWidget` at 187–193; default 40 MB at 214) | `inbox_message_attachments` (`kind`, `copy_status`, `storage_path`) + private Storage (D13) | REIMPLEMENT | Chatwoot does not check WhatsApp or Instagram media (doc 03 §5.3). Instagram CDN URLs expire (doc 03 §4.4). Oracle: `spec/models/attachment_spec.rb` (362) |
| F2 | Direct upload | `app/controllers/api/v1/accounts/conversations/direct_uploads_controller.rb` (36; ActiveStorage) | `POST …/attachments/uploads` (signed upload URL) | REPLACE | Chatwoot's `/upload` is capped at 60 per hour per account (D13) |
| F3 | Canned responses | `app/models/canned_response.rb` (32); `app/controllers/api/v1/accounts/canned_responses_controller.rb` (45) | `GET/POST/PATCH/DELETE …/quick-replies` pass-through (D17) + SellerDesk RBAC | INTEGRATE (A) · REPLACE (RBAC) | Variables expanded in SellerDesk, never Chatwoot Liquid (D17; S16). Native lane needs a table (CR-9). Oracle: `spec/controllers/api/v1/accounts/canned_responses_controller_spec.rb` (142) |
| F4 | Contact notes | `app/models/note.rb` (36); `app/controllers/api/v1/accounts/contacts/notes_controller.rb` (32) | `customer_notes` (author, timestamp, role check) | REPLACE | No author or role check in Chatwoot; the author is rewritten on edit (D16) |
| F5 | Labels and custom attributes | `app/models/label.rb` (56); `labels_controller.rb` (13); `app/models/custom_attribute_definition.rb` (101) | Customer tags: `tags`, `customer_tags`. Conversation labels P1 (`PUT …/labels`). Custom attributes: none | REPLACE (tags) · SKIP (labels P1, custom attributes) | Chatwoot's label namespace is shared between contacts and conversations, and `POST …/labels` replaces all (D16). AGENTS §7 keeps status and tags apart |

### 2.7 Events, webhooks and realtime

| # | Chatwoot concept | Chatwoot evidence | SellerDesk target | Strategy | Notes · oracle |
|---|------------------|-------------------|-------------------|----------|----------------|
| G1 | Account webhook signing | `lib/webhooks/trigger.rb` (134; headers 59–60: `sha256=HMAC_SHA256(secret, "ts.body")`; timeout 118–122 per claim 4) | `POST /webhooks/chatwoot/:webhookKey` (§6.4); HMAC on raw bytes (D5.2) | PORT (scheme as spec) · REIMPLEMENT (receiver) | Oracle: `spec/lib/webhooks/trigger_spec.rb` (303) for signature vectors. Do not port: no delivery-id dedupe (claim 4), no retry |
| G2 | Fan-out and dispatch | `app/listeners/webhook_listener.rb` (158; per-endpoint `delivery_id` at 142); `app/jobs/event_dispatcher_job.rb` (7); `app/jobs/webhook_job.rb` (7); `app/dispatchers/async_dispatcher.rb` (27) | none (plumbing is not ported) | SKIP | Two async hops; payload is rebuilt at job time (claim 4). Use only the subscription list (D5.8) |
| G3 | Subscribed events | D5.8 (seven subscriptions) | `POST /webhooks` in provisioning (F7) | INTEGRATE | Never `inbox_*` (S1, S2) |
| G4 | ActionCable to the browser | `app/channels/room_channel.rb`; `app/listeners/action_cable_listener.rb`; `app/jobs/action_cable_broadcast_job.rb`; `app/javascript/dashboard/helper/actionCable.js` (551) | Supabase Realtime hints (D7; §6.7) | REPLACE | Chatwoot's ActionCable is not consumed (D7) |
| G5 | Reconnect after offline | `app/javascript/dashboard/helper/ReconnectService.js` (146) | Refetch on focus, online and reconnect (D7; AGENTS §5) | REIMPLEMENT | The `location.reload()` rule is not ported (doc 05 §3.12) |

### 2.8 Lists, search, counts and scheduling

| # | Chatwoot concept | Chatwoot evidence | SellerDesk target | Strategy | Notes · oracle |
|---|------------------|-------------------|-------------------|----------|----------------|
| H1 | Conversation list, filters and search | `app/finders/conversation_finder.rb` (201; `DEFAULT_STATUS = 'open'` at 4; page size 197; `updated_within` unpaginated 194–196); filter engine `app/services/conversations/filter_service.rb` behind `POST …/conversations/filter` (`conversations_controller.rb:52–53`; route `routes.rb:208`) | `GET …/conversations` (tabs, `q`, filters; §6.4) | REIMPLEMENT | Chatwoot defaults to open only; SellerDesk "All" includes resolved (D10). Never use `updated_within` for reconciliation (claim 12) |
| H2 | Counts | `conversation_finder.rb` `perform_meta_only` (161–171, claim 12) | `GET …/inbox/counts` for the member (D8; §6.4) | REIMPLEMENT | Chatwoot counts follow the list filters, which is not the same as per-member unread |
| H3 | Scheduler | `config/schedule.yml:22–25` (`AUTO_RESOLVE_CRON`) [V] | In-process loops over Postgres (D20) | REPLACE | No Redis or BullMQ in MVP (D20) |
| H4 | Meta-specific scheduled jobs | Templates: 3-hour staleness, 25 per run (doc 03 §7.1). Health: 6-hour staleness, 25 per run (doc 03 §8.2). `app/jobs/channels/whatsapp/*_scheduler_job.rb` (14, 15) | `templateSync` and `channelHealth` loops (§6.9; CR-5) | PORT-rule (B) · INTEGRATE (A) | Partial-list and no-approval defects are not ported (§7.3) |

### 2.9 Security and operations

| # | Chatwoot concept | Chatwoot evidence | SellerDesk target | Strategy | Notes · oracle |
|---|------------------|-------------------|-------------------|----------|----------------|
| K1 | Rack::Attack | `config/initializers/rack_attack.rb` (455: enabled in production only; `req/ip` at 144 with `RACK_ATTACK_LIMIT` default 3000/min; allowlist at 122) [V] | Egress allowlist and call budgets (D6, D15) | REPLACE | Keyed by IP, so all tenants share one bucket (claim 10). Oracle for case shape: `spec/initializers/rack_attack_spec.rb` (282) |
| K2 | Meta signature verification | `app/controllers/concerns/meta_token_verify_concern.rb` (71): candidate secrets from channel, `provider_config` and global env; fail-open for unsecured manual channels (doc 03 §3.2) | `metaWebhookVerifier.ts` (B only) | REIMPLEMENT (fail-closed) | Chatwoot's signature check is sound only when a secret exists (§7.3, D-6, D-7) |
| K3 | Encryption of secrets | Chatwoot encryption keys (`ACTIVE_RECORD_ENCRYPTION_*`, D15); `installation_configs` and `AccessToken` stored in plaintext (D15) | `INBOX_SECRETS_ENCRYPTION_KEY`, `INBOX_SECRETS_KEY_ID` (§6.10); AES-GCM with key id (§7.8) | REPLACE | Plaintext exceptions in Chatwoot are not reproduced |
| K4 | Outbound fetch (SSRF) | `lib/safe_fetch.rb` (private networks blocked; global `SAFE_FETCH_ALLOW_PRIVATE_NETWORK`, claim 4 and D15) | Egress rules and allowlist (doc 19) | REPLACE | A per-URL allowlist is only needed if a private receiver is required (D22 #2) |

### 2.10 Meta-engine logic (detail in §7)

| # | Chatwoot concept | Chatwoot evidence | SellerDesk target | Strategy | Notes · oracle |
|---|------------------|-------------------|-------------------|----------|----------------|
| J1 | WhatsApp inbound, statuses, media | §7.1 file map | `metaNative/whatsapp/*` (B only) | PORT-rule (B) | Appendix B |
| J2 | Instagram inbound, sends, tokens | §7.1 file map | `metaNative/instagram/*` (B only) | PORT-rule (B) | Appendix B |
| J3 | 24-hour window (and 7-day variant) | `app/services/conversations/message_window_service.rb` (70; `can_reply?` 9–13; Instagram 55–57; Meta 63–65; last inbound 67–69) | `inbox/projection/window.ts`, **engine-neutral, shared by both lanes** | REIMPLEMENT (D11) | The 7-day HUMAN_AGENT variant is out of MVP (D11). The anchor is provider time when available, else ingest time (§7.4 of doc 11). Chatwoot's ingest anchor is a defect (D-15) |
| J4 | Embedded signup, manual connect | `app/services/whatsapp/embedded_signup_service.rb` (97); `manual_setup_service.rb` (61) | F4 (D12 path A / path B) | INTEGRATE (A) · PORT-rule (B) | `provider_config.source` rule in D12 |
| J5 | Instagram OAuth | `app/controllers/instagram/callbacks_controller.rb` (230); `app/controllers/concerns/instagram_concern.rb` (68) | F5 (D12) | INTEGRATE (A) · PORT-rule (B) | In B the callback is SellerDesk-hosted, so no edge rewrite is needed (CR-3) |

---

## 3. Frontend port table

### 3.1 Scope note

Under D4 and D10, the client renders server data. It does not filter, count or merge conversation sets locally. Client-side logic is limited to presentation, optimistic send state, drafts, realtime hint handling, reconnect refetch and visibility. Every row below follows from that.

Target paths are camelCase under `packages/inbox/src/` (AGENTS §3, doc 11 §5). Tests go in `packages/inbox/__tests__/` mirroring `src/`.

### 3.2 Port table (doc 05 §3.11, re-dispositioned)

`†` = changed from doc 05. Line counts are doc 05's, re-checked for the spec files cited.

| # | Chatwoot file (lines) | Doc 05 | Strategy now | SellerDesk target | Reason for disposition | Oracle spec (lines) and cases to test |
|---|----------------------|--------|--------------|-------------------|------------------------|---------------------------------------|
| 1 † | `dashboard/store/modules/conversations/helpers/filterHelpers.js` (529) | PORT | REIMPLEMENT | `apps/api/src/modules/inbox/queries/conversationFilters.ts` (server; P1) | Filtering runs on the projection (D4, D10). Doc 05 §3.14 #1 rules out predicates on a partial list | `filterHelpers.spec.js` (1,991). P1 only. Mine date-range boundaries and operator cases |
| 2 † | `…/conversations/helpers.js` (223) | PORT | REIMPLEMENT | Server tab predicates in `inbox/queries/tabPredicates.ts`; client page merge in `packages/inbox/src/api/mergeConversationPages.ts` | Tabs are server predicates (D10) | `…/conversations/specs/helpers.spec.js` (276). Page merge: dedupe by id; order `last_message_at desc, id desc` |
| 3 † | `…/conversations/helpers/actionHelpers.js` (79) | PORT list builders | REPLACE | Expo Router routes in `apps/expo/src/app/(workspace)/inbox/` | Routing is Expo Router's (AGENTS §3) | `actionHelpers.spec.js` (46): not used |
| 4 † | `dashboard/helper/conversationHelper.js` (94) | PORT | REIMPLEMENT | `apps/api/src/modules/inbox/projection/preview.ts` (server supplies `lastMessage.preview`, §6.6) | Preview is server data. The WhatsApp source-id dedupe is server-side (§6.9) | `dashboard/helper/specs/conversationHelper.spec.js` (101). Media labels: "Photo", "Document", "Voice message", "Unsupported message" (doc 18a §3) |
| 5 † | `dashboard/helper/filterQueryGenerator.js` (45) | PORT | REPLACE | Zod query schema in `@repo/contracts`; typed RPC | Typed query via Hono RPC (AGENTS §2, §5) | `filterQueryGenerator.spec.js` (157): encoding edge cases only |
| 6 † | `dashboard/helper/validations.js` (231) | PORT `validateSingleFilter`, `parseRouteFilters` | REPLACE | Zod at the boundary (`@repo/contracts`) | Validation at trust boundaries (AGENTS §3). Invalid input returns 422 (§6.5) | `dashboard/helper/specs/validations.spec.js` (190): invalid shapes rejected |
| 7 | `shared/helpers/timeHelper.js` (159) | PORT | PORT | `packages/inbox/src/format/conversationTime.ts` (workspace timezone) | Same. Use `Intl` with the workspace zone (default `Asia/Kolkata`, doc 18a §3). Check whether `date-fns` is already a dependency [NR] | `shared/helpers/specs/timeHelper.spec.js` (268). Cases: Today, Yesterday, `MMM d`, midnight boundary, one-day check |
| 8 † | `shared/helpers/FileHelper.js` (87) + `dashboard/helper/inbox.js` (252) | PORT (subset) | REIMPLEMENT | Server: `apps/api/src/modules/inbox/attachments/attachmentPolicy.ts`. Client mirror: `packages/inbox/src/attachments/fileRules.ts` from contracts | Limits are server-authoritative (D13). `@chatwoot/utils` is not used (§1.2 item 6) | `shared/helpers/specs/FileHelper.spec.js` (248): size and type cases |
| 9 | `shared/helpers/MessageTypeHelper.js` (25) | PORT | PORT | Channel limits in `@repo/contracts` | Same (25-line lookup). Values are product-defined (OQ-6) | `MessageTypeHelper.spec.js` (24) |
| 10 † | `shared/constants/messages.js` (170) | PORT | REPLACE | Per-module `constants.ts` (AGENTS §3) | CSAT entries are out of scope; SellerDesk constants are per module | none (not used) |
| 11 † | `dashboard/constants/globals.js` (84) | PORT selectively | REPLACE | `@repo/theme` breakpoints (`packages/theme/src/breakpoints.ts` [V]) | Breakpoints are web layout values; the theme already holds them (D19) | none |
| 12 † | `dashboard/components-next/message/constants.js` (114) | PORT | REPLACE | Enums from `@repo/contracts` (§6.3) | One source of enums for API and UI | none |
| 13 | `dashboard/helper/commons.js` `createPendingMessage` (122 total) | PORT | PORT | `packages/inbox/src/outbox/createPendingMessage.ts` | Same. States follow §6.3 `OutboxStatus` and the optimistic states (AGENTS §5) | `dashboard/helper/specs/commons.spec.js` (205). Cases: pending → sent, pending → failed, `clientMessageId` present and stable across retries |
| 14 † | `dashboard/store/modules/conversationStats.js` (132) + races | PORT as functions | REPLACE | TanStack Query counts `['inbox','counts',workspaceId]` (§6.8) | The query cache replaces the Vuex store. Stale responses are handled by keys (AGENTS §5) | `dashboard/store/modules/specs/conversationStats/races.spec.js` (315): used as a scenario list (out-of-order responses, stale response ignored) |
| 15 † | `dashboard/composables/useAbortableRequest.js` (62) | REIMPLEMENT | REPLACE | TanStack Query `signal` per query | Request cancellation belongs to the query layer (AGENTS §5). No local `AbortController` | `dashboard/composables/spec/useAbortableRequest.spec.js` (120): latest-wins cases |
| 16 † | `shared/helpers/MessageFormatter.js` (156) | PORT options and plugins | SKIP | none in P0 | Formatting in bubbles is not specified (OQ-4) | `MessageFormatter.spec.js` (341), deferred |
| 17 † | `shared/helpers/markdownIt/link.js` (70), `linkifyHardBreak.js` (12) | PORT with #16 | SKIP | none in P0 | Follows #16 | covered by #16 |
| 18 | `shared/helpers/HTMLSanitizer.js` (34) | SKIP | SKIP | none | No HTML on native (doc 05 §3.12) | `HTMLSanitizer.spec.js` (32): not used |
| 19 † | `dashboard/helper/actionCable.js` (551) | REIMPLEMENT | REPLACE | `packages/inbox/src/realtime/inboxRealtimeEvents.ts` (hints, §6.7) | Realtime is Supabase Broadcast (D7). The version rule is new: ignore a hint whose `version` ≤ cached (§6.7) | `dashboard/helper/specs/actionCable.spec.js` (457): dedupe and ordering cases only |
| 20 † | `shared/helpers/BaseActionCableConnector.js` (96) | REIMPLEMENT timers | REPLACE | `@repo/supabase` realtime helper (doc 11 §5) | Connector is replaced by the Supabase client | covered by #19 |
| 21 | `dashboard/helper/ReconnectService.js` (146) | REIMPLEMENT | REIMPLEMENT | `packages/inbox/src/hooks/useReconnectRefetch.ts` (AppState and network status) | Web reload rule dropped (doc 05 §3.12) | `dashboard/helper/specs/ReconnectService.spec.js` (333). Case: reconnect refetches page 1 and the open thread (doc 05 §3.14 additional) |
| 22 † | `dashboard/helper/handoffAlertWindow` (timing in `actionCable.js`) | REIMPLEMENT timing | SKIP | none | No bot handoff in MVP (D9) | `handoffAlertWindow.spec.js` (399): not used |
| 23 | `dashboard/store/modules/conversations/actions/messageReadActions.js` (35) | REIMPLEMENT | REIMPLEMENT | `packages/inbox/src/hooks/useMarkConversationRead.ts` (`POST …/read` on open, F3) | Server read cursor is the source (D8). Delay is OQ-1 | none. Write from F3 |
| 24 | `dashboard/store/modules/draftMessages.js` (55) | REIMPLEMENT | REIMPLEMENT | `packages/inbox/src/drafts/draftStorage.ts` (storage adapter; key `workspaceId` + `conversationId`) | Native storage via adapter (doc 05 §3.12). Drafts survive failed sends (AGENTS §7) | none. Cases: draft kept after failed send; cleared on logout |
| 25 | `dashboard/components/widgets/conversation/MessagesView.vue` (702) | REIMPLEMENT logic | REIMPLEMENT | `packages/inbox/src/thread/useThreadScroll.ts` | Logic only; native virtualised list | none. Behaviour list in doc 05 §3.14 #9–10 |
| 26 † | `dashboard/helper/AudioAlerts/DashboardAudioNotificationHelper.js` (224), `AudioNotificationStore.js` (47) | REIMPLEMENT | SKIP | none (P1) | No sound requirement in AGENTS §7 (OQ-5) | none |
| 27 | `dashboard/helper/AudioAlerts/WindowVisibilityHelper.js` (21), `faviconHelper.js` (21) | REIMPLEMENT visibility; SKIP favicon | REIMPLEMENT | `packages/inbox/src/hooks/useAppIsActive.ts` (AppState) | Favicon and title are web-only (doc 05 §3.12) | `WindowVisibilityHelper.spec.js` (114): visibility transitions |
| 28 | `WootWriter/AudioRecorder.vue` (160), `audioConversionUtils.js` (162), `webmOpusToOgg.js` (464) | SKIP first version | SKIP | none (P1) | Voice notes are P1 (D23); format decided on native (doc 05 note 09 §8.2) | none |
| 29 | `dashboard/composables/useKeyboardEvents.js` (90) | SKIP native | SKIP | none (web hardware keys P1) | Keyboard shortcuts are web-only | none |
| 30 † | `dashboard/composables/useContactConversationNavigation.js` (154) | REIMPLEMENT behaviour (candidate) | SKIP | none | Not a P0 requirement | none |
| 31 † | `dashboard/composables/chatlist/useBulkActions.js` (273), `store/modules/bulkActions.js` (74) | REIMPLEMENT | SKIP | none (P1) | Bulk operations are "proposed" in AGENTS §7 | none |
| 32 † | `dashboard/store/modules/customViews.js` (205) | REIMPLEMENT | SKIP | none (P1 saved views) | Not in the P0 scope | none |
| 33 † | `dashboard/store/modules/conversationUnreadCounts.js` (103) | REIMPLEMENT | REPLACE | Server counts (D8; §6.4) | Chatwoot counts are not the source for unread (D8) | none |
| 34 | `dashboard/api/enterprise/account.js` | SKIP | SKIP | none | Calls Chatwoot billing endpoints (`/enterprise/api/v1/*`); not migrated | none |
| 35 | All `.vue` files in doc 05 §3.1 | REIMPLEMENT | REIMPLEMENT | `packages/inbox/src/components/`, `packages/ui` primitives (D19) | Behaviour spec only. Templates and styles are not copied (AGENTS §9) | Visual and behaviour checks in doc 18 |

Count: 35 rows. PORT 3 (#7, #9, #13) · REIMPLEMENT 10 (#1, #2, #4, #8, #21, #23, #24, #25, #27, #35) · REPLACE 11 (#3, #5, #6, #10, #11, #12, #14, #15, #19, #20, #33) · SKIP 11 (#16, #17, #18, #22, #26, #28, #29, #30, #31, #32, #34). **Changed from doc 05: 22** (the rows marked †).

### 3.2a Additions requested by the brief (not in doc 05 §3.11)

Four items the brief named are absent from doc 05 §3.11, so they are not among the 35 rows or the totals above. Columns mean what they mean in §3.2.

| # | Behaviour (Chatwoot file, lines) | Strategy | SellerDesk target | Reason for disposition | Oracle and cases to test |
|---|----------------------------------|----------|-------------------|------------------------|--------------------------|
| A1 | Message grouping: same sender and type within a minute. `dashboard/components-next/message/MessageList.vue` (211); `shouldGroupWithNext` 125–144 (doc 05 §3.14 #14) | REIMPLEMENT | `packages/inbox/src/thread/groupMessages.ts` (proposed) | Presentation rule over server data. Placement is a doc 18 decision (OQ-3) | No Chatwoot spec tests this rule [V: name search in spec files; one unrelated hit, `components-next/captain/assistant/AssistantPlayground.spec.js`, not read]. Write cases from the rule: same sender and type group; a failed next message breaks the group; two templates never group; same `Math.floor(createdAt / 60)` |
| A2 | Status ticks: gate 44–55 and per-channel rules 56–128 of `dashboard/components-next/message/MessageMeta.vue` (156; doc 05 §3.14 #13) | REIMPLEMENT | `packages/inbox/src/thread/deliveryTicks.ts` (proposed), input `delivery_status` (D23) | Ticks come only from provider-backed status (AGENTS §7). Instagram shows `sent` only (D23) | No Chatwoot spec tests the tick rules [V: same name search as A1]. Cases: shown only for outgoing and template; hidden for private, failed and deleted; WhatsApp follows `sent`, `delivered`, `read`; Instagram never shows above `sent` |
| A3 | Canned "/" trigger and insert: `dashboard/components/widgets/WootWriter/Editor.vue` (1,269; `shouldShowCannedResponses` 263–265); menu `dashboard/components/widgets/conversation/CannedResponse.vue` (143; doc 05 §3.7) | REIMPLEMENT (trigger and insert); menu UI REPLACE | `packages/inbox/src/composer/quickReplyTrigger.ts` (proposed); menu from `packages/ui` (D19) | Gate is enabled, menu open, not a private note (`Editor.vue:263–265`). Search is the server quick-reply query (D17), not `@chatwoot/pico-search` | `dashboard/components/widgets/conversation/specs/CannedResponse.spec.js` (63) and `dashboard/components/widgets/WootWriter/Editor.spec.js` (220). Case list not read in this pass [NR]. Minimum: hidden for private notes; selecting inserts the quick-reply text; variables expanded before send (D17) |
| A4 | Template variable form: `dashboard/components-next/whatsapp/WhatsAppTemplateParser.vue` (355; header steps 1–5 at lines 2–10) | REIMPLEMENT | `packages/inbox/src/templates/templateParameterForm.ts` (proposed); parameters checked by the send contract (E3) | Approved templates and their parameter form are P0 (D17). Only APPROVED templates are offered (W14; D-13) | `dashboard/components-next/whatsapp/specs/WhatsAppTemplateParser.spec.js` (77). Cases: each placeholder becomes a field; send blocked until every variable is filled (step 3); placeholders replaced by values (step 4); reset (step 5) |

Four rows added. Doc 05's 35 rows and the totals in §3.2 are unchanged.

### 3.3 Web-only pieces and native replacements

Doc 05 §3.12 stands. SellerDesk additions:

| Web mechanism (Chatwoot) | Native replacement in SellerDesk |
|--------------------------|-----------------------------------|
| `IntersectionObserver` load-more (`ConversationList.vue`) | End-reached callback on the list; keyset cursor (§6.4, §7.3) |
| `virtua` list | Native virtualised list. Library choice belongs to doc 18 |
| `vuedraggable` reordering (`ContactPanel.vue`) | Not needed in P0; fixed section order (AGENTS §7) |

### 3.4 UX checklist disposition (doc 05 §3.14, 28 behaviours)

Labels: **Accepted** · **Modified** · **Rejected** (where deferral applies, the label reads "Rejected for P0 (P1)"). Detail and visual specification belong to doc 18.

| # | Chatwoot behaviour | Disposition | SellerDesk basis |
|---|--------------------|-------------|------------------|
| 1 | Tabs filter the loaded list client-side | Rejected | Counts and tabs are server queries (D10) |
| 2 | Status filter defaults to open; status options | Rejected | Four tabs only (AGENTS §7) |
| 3 | Twelve sort options | Rejected for P0 (P1) | Fixed default order `last_message_at desc, id desc` (D10) |
| 4 | Pages of 25; next page within 100 px | Modified | Keyset; default 30, max 100 (§6.4) |
| 5 | Advanced filter resets to page 1 | Accepted | Applies to tab and filter changes |
| 6 | Folders saved, edited and deleted | Rejected for P0 (P1) | Not in the P0 scope |
| 7 | Unread shown as bold text and badge; 9+ cap | Modified | Unread defined by D8; badge caps at 99+ (§6.6) |
| 8 | Message marked read after 4,000 ms | Modified | Read cursor set on open (F3); delay is OQ-1 |
| 9 | Opens at first unread, else bottom | Accepted | Anchor from the member's read cursor |
| 10 | Top scroll loads older messages and keeps position | Accepted | Keyset timeline (§7.3) |
| 11 | Sent message shows a clock, then sent or failed | Accepted | Optimistic with rollback (AGENTS §5) |
| 12 | Retry only for external errors and within one day | Modified | Explicit retry for any failed send (D14); window is OQ-2 |
| 13 | Ticks per channel; Instagram delivered and read branches | Modified | Instagram shows `sent` only (D23); WhatsApp from provider statuses |
| 14 | Same sender in the same minute groups | Modified | Rule belongs to doc 18 (OQ-3) |
| 15 | Avatar shown only on agent, bot or no-sender messages | Rejected | Avatar placement is a doc 18 decision; no bot senders in P0 (D9) |
| 16 | Private notes styled distinctly, no tick | Accepted | AGENTS §7 distinction |
| 17 | Reply preview jumps to original; highlight 1,000 ms | Rejected for P0 (P1) | Reply-to is P1 (D23) |
| 18 | Typing indicator | Rejected | Typing is not exposed (D23) |
| 19 | Drafts saved per conversation locally | Accepted | Local drafts (AGENTS §5), #24 |
| 20 | Undefined variables trigger confirmation | Modified | SellerDesk expands variables before send (D17); confirm-or-block is OQ-7 |
| 21 | Multi-message sends on some channels confirm | Modified | Text and attachments are separate provider calls; OQ-8 |
| 22 | Enter sends, or inserts a newline per setting | Rejected for P0 (P1) | Keyboard behaviour is platform-specific |
| 23 | Pasted files attach only if the channel allows the type | Accepted | Server-validated per channel (D13) |
| 24 | Over-limit files rejected; 40 MB setting | Modified | Per-channel limits, server-validated (OQ-6); 40 MB is Chatwoot's default |
| 25 | Bot handoff banner | Rejected | No bots in MVP (D9) |
| 26 | Contact history walk; reading mode | Rejected for P0 (P1) | Candidate only |
| 27 | Sidebar static at 768 px; overlay below | Rejected | Divider-handle panel (AGENTS §7; doc 18a §5) |
| 28 | Contact panel drag-reorder; remembers open or closed | Modified | Remember open or closed locally (AGENTS §5); no drag-reorder |

Totals: **Accepted 7 · Modified 10 · Rejected 11** (of which 5 read "for P0 (P1)").

---

## 4. Test-oracle map

### 4.1 Extraction rules

1. Read a Chatwoot spec only for its **cases** (inputs, expected outputs, boundary values). Do not copy its text, helpers or fixtures.
2. Write the case as a table-driven test in the SellerDesk package that owns the behaviour, under the package-root `__tests__/` tree (AGENTS §3). Test names are camelCase.
3. Record provenance in one comment line at the top of the test: `Cases derived from <upstream path> (Chatwoot, 1d5c836c8f).` Add the notice header only if code was translated (§1.2 item 3).
4. Drop cases that exercise a Chatwoot defect (§7.3) or a non-goal. Say so in the commit message.
5. **Excluded sources:** `enterprise/**` and `spec/enterprise/**` (never used). Chatwoot fixtures and component stories.

### 4.2 Backend and API oracles

| Chatwoot spec (lines) | Mine for | SellerDesk test file(s) under `apps/api/__tests__/` | Cases to extract |
|-----------------------|----------|------------------------------------------------------|------------------|
| `spec/services/conversations/message_window_service_spec.rb` (628) | Window | `modules/inbox/projection/window.test.ts` | Exactly-24h boundary; no inbound → closed; outbound, private and activity do not count; template sends not window-gated (WhatsApp) |
| `spec/services/messages/status_update_service_spec.rb` (123) | Status rank | `modules/inbox/projection/statusRank.test.ts` | Forward-only; `failed` over `sent`; `failed` over `read` is **not** adopted (CR-6); unknown status rejected |
| `spec/models/conversation_spec.rb` (1,326): waiting-since cases | Needs-action cross-check | `modules/inbox/projection/needsAction.test.ts` | Set on create even with no messages; cleared by human reply; not cleared by template, private or activity; `0` means not waiting |
| `spec/models/message_spec.rb` (997) | Mappers | `modules/integrations/chatwoot/mappers.test.ts` | `private` maps to `is_private`; `message_type` string labels; echo handling; flood limit surfaced as typed error (D14, S10) |
| `spec/finders/message_finder_spec.rb` (115) | Timeline cursor | `modules/inbox/queries/timeline.test.ts` | Stable under inserts; no offset paging; cursor round-trip |
| `spec/finders/conversation_finder_spec.rb` (338) | Conversation list | `modules/inbox/queries/conversationList.test.ts` | Page size bounds; counts consistent with filters. Not the default status (D10) |
| `spec/lib/webhooks/trigger_spec.rb` (303) | Signature | `modules/integrations/chatwoot/webhookVerifier.test.ts` | HMAC over `timestamp.body`; header format `sha256=`; mismatch rejected; constant-time compare |
| `spec/models/contact_inbox_spec.rb` (131) | Channel identity | `modules/integrations/chatwoot/mappers.test.ts` | Identity keyed by contact-inbox, never by `source_id` |
| `spec/models/attachment_spec.rb` (362) | Attachment policy | `modules/inbox/attachments/attachmentPolicy.test.ts` | Size and type per channel; over-limit rejected (422/413, §6.5) |
| `spec/controllers/api/v1/accounts/canned_responses_controller_spec.rb` (142) | Quick replies | `modules/inbox/quickReplies/*.test.ts` (proposed, CR-9 if native) | CRUD with role gate (SellerDesk-added); pass-through shape |
| `spec/models/note_spec.rb` (22); `spec/models/label_spec.rb` (65) | Notes and tags | `modules/customers/*.test.ts` | Tags replace-all; notes keep author on edit (SellerDesk-added rule) |
| `spec/initializers/rack_attack_spec.rb` (282); `spec/requests/rack_attack_throttled_response_spec.rb` (31) | Budget limiter (shape only) | `modules/inbox/loops/budget.test.ts` (proposed) | Allowlist bypass for egress IPs; 429 handling; per-minute budget |
| `spec/jobs/conversations/resolution_job_spec.rb` (83); `spec/jobs/conversations/reopen_snoozed_conversations_job_spec.rb` (25) | P1 cautionary | P1 suites (doc 30) | Waiting conversations excluded when configured; snooze wakes within its window (not a 3-day lookback) |
| `spec/services/auto_assignment/*` (up to 465) | P1 only | none in P0 | Not used in P0 |

### 4.3 Channel oracles (Option B only; see §7)

| Chatwoot spec (lines) | Mine for | SellerDesk test file(s) under `apps/api/__tests__/modules/integrations/metaNative/` | Cases to extract |
|-----------------------|----------|------------------------------------------------------------------------------------|------------------|
| `spec/services/whatsapp/incoming_message_service_spec.rb` (861) | WhatsApp inbound | `whatsapp/whatsappInboundMapper.test.ts` | Type table (text, interactive reply, image, audio, document, location, contacts, unsupported); reactions ignored; first `messages[]` entry vs all (see W4) |
| `spec/services/whatsapp/incoming_message_whatsapp_cloud_service_spec.rb` (1,052) | WhatsApp media | `whatsapp/whatsappMediaFetch.test.ts` | Metadata success; metadata 401 → reauthorization state; download failure leaves a message with `copy_status = failed` (not rollback, see D-19) |
| `spec/services/whatsapp/message_dedup_lock_spec.rb` (43) | Dedupe | `whatsapp/whatsappInboundMapper.test.ts` | Duplicate `wamid` yields one message. **Do not** port the "key never released on failure" behaviour (D-1) |
| `spec/services/whatsapp/providers/whatsapp_cloud_service_spec.rb` (693) | Outbound shapes | `whatsapp/whatsappSendMessage.test.ts` | Interactive button vs list; media type mapping; reply context; BSUID-shaped recipient |
| `spec/services/whatsapp/template_processor_service_spec.rb` (163) | Template parameters | `whatsapp/whatsappTemplateSync.test.ts` | Parameter shape (body, header, buttons); approval gate (new, D-13) |
| `spec/services/whatsapp/health_service_spec.rb` (381) | Health | `whatsapp/whatsappHealth.test.ts` | Quality and status mapping to channel status; no exposure of secrets |
| `spec/services/whatsapp/embedded_signup_service_spec.rb` (243) | Connect | `whatsapp/whatsappEmbeddedSignup.test.ts` | Missing code or WABA rejected; webhook failure is visible, not silent |
| `spec/controllers/webhooks/whatsapp_controller_spec.rb` (355) | Webhook handshake and signature | `metaWebhookVerifier.test.ts` | Verify token match; `sha256=` HMAC over raw bytes; mismatch rejected. **Not** the unsigned-accept case (D-7) |
| `spec/services/instagram/send_on_instagram_service_spec.rb` (227); `spec/services/instagram/messenger/send_on_instagram_service_spec.rb` (193) | Instagram outbound | `instagram/instagramSendMessage.test.ts` | Text and media payloads; error → `failed` with safe code; token sent in header, not query (D-11) |
| `spec/jobs/webhooks/instagram_events_job_spec.rb` (415) | Instagram events | `instagram/instagramInboundMapper.test.ts` | Message, echo and read events; reactions ignored; postback as text. **Not** the unlocked fallback (D-9) or test-event hook (D-8) |
| `spec/services/instagram/refresh_oauth_token_service_spec.rb` (156) | Token refresh | `instagram/instagramTokenRefresh.test.ts` | Refresh before expiry; failure → reauthorization state; never send with an empty token (D-18) |
| `spec/controllers/webhooks/instagram_controller_spec.rb` (137) | Instagram handshake | `metaWebhookVerifier.test.ts` | Handshake; fail-closed without a secret |
| `spec/services/instagram/read_status_service_spec.rb` (66) | Read events | `instagram/instagramInboundMapper.test.ts` | Read maps to status for the referenced message only if verified (D23) |

### 4.4 Frontend oracles

| Chatwoot spec (lines, verified this pass) | Mine for | SellerDesk test file(s) under `packages/inbox/__tests__/` | Cases to extract |
|-------------------------------------------|----------|------------------------------------------------------------|------------------|
| `app/javascript/shared/helpers/specs/timeHelper.spec.js` (268) | Time labels | `format/conversationTime.test.ts` | Today, Yesterday, `MMM d`; midnight in workspace timezone |
| `app/javascript/dashboard/helper/specs/commons.spec.js` (205) | Pending message | `outbox/createPendingMessage.test.ts` | Pending state; stable `clientMessageId` across retry |
| `app/javascript/dashboard/store/modules/conversations/specs/helpers.spec.js` (276) | Page merge | `api/mergeConversationPages.test.ts` | Dedupe by id; stable order; cursor continuation |
| `app/javascript/dashboard/store/modules/specs/conversations/helpers.spec.js` (194; path verified this pass) | Tab and sort predicates | `apps/api/__tests__/modules/inbox/queries/tabPredicates.test.ts` (server, §3.2 #2) | Each tab's predicate; All includes resolved and snoozed (D10); default sort order |
| `app/javascript/dashboard/helper/specs/actionCable.spec.js` (457) | Realtime hints | `realtime/inboxRealtimeEvents.test.ts` | Dedupe by id; ignore version ≤ cached; refetch on uncertainty (not a Chatwoot rule) |
| `app/javascript/dashboard/helper/specs/ReconnectService.spec.js` (333) | Reconnect | `hooks/useReconnectRefetch.test.ts` | Reconnect refetches page 1 and open thread |
| `app/javascript/dashboard/composables/spec/useAbortableRequest.spec.js` (120) | Latest request wins | Query-level test in `api/` | Newer request supersedes older; stale result ignored |
| `app/javascript/dashboard/store/modules/specs/conversationStats/races.spec.js` (315) | Count races | `api/inboxCounts.test.ts` | Out-of-order count responses; last-written-by-key wins |
| `app/javascript/shared/helpers/specs/FileHelper.spec.js` (248) | File rules | `attachments/fileRules.test.ts` | Size and type per channel; paste allowed only if type allowed |
| `app/javascript/shared/helpers/specs/MessageTypeHelper.spec.js` (24) | Channel length | `attachments/channelLimits.test.ts` | Lookup per channel |
| `app/javascript/dashboard/helper/AudioAlerts/specs/WindowVisibilityHelper.spec.js` (114) | Visibility | `hooks/useAppIsActive.test.ts` | Background and foreground transitions |
| `app/javascript/dashboard/helper/specs/conversationHelper.spec.js` (101) | Preview | `apps/api/__tests__/modules/inbox/projection/preview.test.ts` (server) | Last-message preview per type; media labels |
| `app/javascript/dashboard/helper/specs/validations.spec.js` (190) | Boundary validation | `apps/api/__tests__/modules/inbox/queries/*.test.ts` | Invalid shapes → 422 |
| `app/javascript/dashboard/store/modules/conversations/helpers/specs/filterHelpers.spec.js` (1,991) | Advanced filter semantics | P1 only (doc 30) | Date ranges and operators when P1 filters are built |
| `app/javascript/shared/helpers/specs/MessageFormatter.spec.js` (341) | Formatting | deferred (OQ-4) | — |
| `app/javascript/dashboard/helper/specs/handoffAlertWindow.spec.js` (399) | Handoff alerts | not used (D9) | — |

### 4.5 Excluded sources

- `enterprise/**` and `spec/enterprise/**` [ENT — do not copy]. Enterprise overlays were used in the analysis only to identify behaviour to avoid (doc 12-verification claim 16).
- `app/javascript/dashboard/components-next/**/fixtures/**` and story files.
- Chatwoot snapshot or screenshot tests (none are ported; the target UI is designed in doc 18).

---

## 5. SellerDesk-native replacements

Chatwoot behaviour that SellerDesk replaces on purpose. Each row names the decision that justifies it.

| # | Chatwoot behaviour (evidence) | SellerDesk replacement | Why |
|---|-------------------------------|------------------------|-----|
| 1 | Shared `agent_last_seen_at` as unread (doc 02 §3.1–3.4) | Per-member read cursor and forced unread (D8) | Shared, silent, throttled, and moves backwards for everyone |
| 2 | `waiting_since` as "needs action" (doc 02 §3.6, §3.9) | Customer-spoke-last plus manual flag (D9) | Yields false positives; clears silently on resolve; not filterable |
| 3 | Status as the main filter (doc 05 §3.14 #2) | Four tabs with overlap (D10; AGENTS §7) | Unread is status-independent; status is not a tab |
| 4 | Contact tags and notes in a shared label namespace (doc 05 §4.2) | `customer_tags`, `customer_notes`, with author and role checks (D16) | Chatwoot notes have no role check; labels replace all |
| 5 | Instagram window advertised but not enforced (claim 8) | Server-side window for both channels (D11) | Meta's error is the only backstop in Chatwoot |
| 6 | Attachments via Chatwoot blobs and CDN URLs (doc 03 §4.4) | Private Storage copies with signed URLs (D13) | Instagram CDN URLs expire; Chatwoot URLs are not for clients |
| 7 | ActionCable to the browser (`app/channels/room_channel.rb`) | Supabase Realtime hints on a private topic (D7; §6.7) | Chatwoot's channel is not consumed; role filtering is enterprise [ENT — do not copy] |
| 8 | Dashboard customer sidebar (doc 05 §3.8) | Customer panel with orders, timeline and notes (AGENTS §7; doc 18a §3) | Commerce data is SellerDesk's (D16) |
| 9 | No order card concept | `conversation_timeline_events` (order draft, invoice, payment), staff-only (doc 11 §6.2) | Commerce events are SellerDesk's; never sent as a message (AGENTS §8) |
| 10 | No canned-response RBAC (verified absence) | Role gate in Hono (D3) | Chatwoot has no policy file for canned responses |
| 11 | Rack::Attack keyed by IP (`rack_attack.rb:144`) | Egress allowlist and call budgets (D6, D15) | All tenants share one IP bucket |
| 12 | Devise sign-in and Chatwoot user UI | Supabase Auth and workspace membership (D18) | Authorisation is SellerDesk's |
| 13 | Liquid rendered on every outgoing message (claim 6; D14) | SellerDesk variable expansion before send (D17); `{{` and `{%` escaped (S16) | Keeps seller text out of the template language |
| 14 | `window.location.reload()` on reconnect (`ReconnectService.js`) | Refetch on focus and reconnect (AGENTS §5) | No page reload on native |
| 15 | Webhook without retry or replay (claim 4) | Durable receipt, drain and reconciler (D5, D6) | Chatwoot offers no replay |
| 16 | Send failures that are silent (doc 03 §5.5) | Outbox with typed errors (§6.5; D14) | No silent status |
| 17 | Flood guard as a generic failure (claim 6) | Typed `rate_limited` error (§6.5; S10) | Visible and retryable by user action |
| 18 | `source_id` suppression as a loop-avoidance trick (claim 7) | Never set `source_id`; correlation key (D14) | `source_id` silently disables sends |
| 19 | Vuex stores and local request guards (doc 05 §3.4, §3.11 #15) | TanStack Query with workspace-scoped keys (AGENTS §5; §6.8) | One cache per session; cleared on logout and workspace switch |
| 20 | `vuedraggable` contact-panel sections (doc 05 §3.12) | Fixed sections (AGENTS §7) | Simpler, and matches the approved design |

---

## 6. Appendix A — what we do not migrate

| Area | Chatwoot evidence (doc 05 §) | Why not migrated | Revisit |
|------|------------------------------|------------------|---------|
| Enterprise features: SLA, custom roles, advanced search, audit, capacity, SAML, `voice` channel, branding removal | §4.12; §4.17; `enterprise/` [ENT — do not copy] | Not P0/P1 needs (D2); licence bars copy and re-implementation | Never, unless D2 changes with counsel |
| Captain and AI assistants | §4.13 (OSS Captain tasks need an OpenAI key; enterprise overlays are [ENT — do not copy]) | Non-goal (doc 10 §4; AGENTS §6) | P2 |
| Chatwoot dashboard (Vue app) | §3 | SellerDesk has its own UI (doc 18) | — |
| Automation rules, macros, agent bots | §4.4 | Non-goal in MVP; P1 automations are SellerDesk-native | P1 (doc 30) |
| Working hours, greeting, out-of-office | §4.5 | Disabled by D21; business hours are a later feature | P1 |
| Bulk actions | §4.6 | "Proposed" in AGENTS §7 | P1, after confirmation |
| Contact import, export, merge, block, mute | §4.7 | Mute semantics wrong for us (D21); block is channel-dependent (AGENTS §7); import later | P1 |
| Message search across content | §4.8 | P0 searches names, handles and previews (§6.2 note) | P1 (trigram or FTS, doc 11 §9) |
| Notifications, push, mentions | §4.9 | Push is P1 (doc 10 §4) | P1 |
| Reports and analytics | §4.10 | Minimum dashboard scope not decided (AGENTS §11) | Decision needed |
| CSAT | §4.11 | Non-goal (doc 10 §4) | — |
| Campaigns and broadcasts, WhatsApp one-off campaigns | §4.15; `app/services/whatsapp/oneoff_campaign_service.rb` (159) | Non-goal (AGENTS §6) | P2 |
| Integrations marketplace (Slack, Linear and others) | §4.14 | Not in scope | — |
| Other channels: email, web widget, SMS, Telegram, LINE, TikTok, Facebook Page, 360dialog | §4.16; §2.2 B4; `whatsapp/providers/whatsapp_360_dialog_service.rb` (129) | Non-goals (doc 10 §4; D23) | — |
| Roles, teams, auto-assignment | §4.17 | SellerDesk RBAC (doc 19); teams P1 | P1 |
| Platform, application and client APIs beyond provisioning; outbound webhooks | §4.18 | Only the provisioning calls in F7 are used | — |
| Hub ping, telemetry, push relay | D2 | Accepted and documented; no code to port | — |
| Installation onboarding and Super Admin | D15 | Firewalled (D15); not a SellerDesk feature | — |
| Contact-info requests, CSAT templates, WhatsApp Flows (`nfm_reply`) | `whatsapp/contact_info_*` services; `csat_template_service.rb` (139) | Not P0 | P2 |
| Unified Instagram login (`unified_login`) | `instagram/unified_login_service.rb` (74) | Not a target flow (D12 uses `instagram_login`) | — |

---

## 7. Appendix B — native Meta adapter lane (Option B / Option C fallback)

### 7.0 Status and scope

- This lane exists only if D1 is reversed at Gate G0, or if Option C is chosen for Instagram (§7.5). It is **not** a parallel build alongside Option A.
- **Shared with Option A (not counted in §7.4):** projection tables and semantics (`inbox/projection/*`), the outbox, the drain and attachment-copier loops, realtime, the HTTP API, the UI, the hosted Embedded Signup page (F4), and the Storage copy job.
- **Scope:** D23 P0 only. **SKIP:** 360dialog, Flows, contact-info requests, campaigns and CSAT templates, Facebook Page and Messenger, `unified_login`, the HUMAN_AGENT tag (7-day window, D11), and Liquid.
- **Identifiers are kept, not skipped:** WhatsApp BSUID/phone aliasing and Instagram IGSID handling are rules to mirror (§7.2). Their Meta behaviour is to be verified with current Meta developer documentation (OQ-14).
- **Meta facts are Chatwoot's assumptions, not confirmed behaviour.** Where a rule depends on a Meta fact, it says so. Verify each with current Meta developer documentation before a task depends on it.

### 7.1 Port map (Chatwoot files → native targets)

Line counts are from one `wc -l` run over the list below in this pass. "Engine-neutral" rules are not implemented inside `metaNative/`; they go to the shared projection (§7.2 note).

**Disposition key:** PORT-rule = rule re-expressed in TypeScript; REFERENCE = read for facts, no code; REIMPLEMENT = different design; DO NOT PORT = defect; SKIP = out of P0.

| Chatwoot file | Lines | Responsibility in Chatwoot | Disposition | Native target (`apps/api/src/modules/integrations/metaNative/…`) |
|---------------|------:|----------------------------|-------------|-------------------------------------------------------------------|
| `app/controllers/webhooks/whatsapp_controller.rb` | 98 | Verify handshake; POST entry; fail-open for unsecured manual channels; inactive-number 422 | PORT-rule (fail-closed) | `whatsapp/whatsappWebhookParser.ts`, `metaWebhookVerifier.ts` |
| `app/controllers/concerns/meta_token_verify_concern.rb` | 71 | `==` verify-token compare; HMAC candidates from several secrets | REIMPLEMENT (constant-time, one app secret) | `metaWebhookVerifier.ts` |
| `app/jobs/webhooks/whatsapp_events_job.rb` | 185 | Channel by `phone_number_id`; drop rules; lock; 20 retries on lock conflict | PORT-rule (lookup; no silent drops) | `whatsapp/whatsappInboundMapper.ts` + shared drain |
| `app/services/whatsapp/incoming_message_base_service.rb` | 219 | Statuses and messages; contact and conversation reuse; one transaction | PORT-rule (all entries; shared projection) | `whatsapp/whatsappInboundMapper.ts`, `whatsapp/whatsappStatusMapper.ts` |
| `app/services/whatsapp/incoming_message_service_helpers.rb` | 110 | Type table; reaction skip; referrals | PORT-rule (type table) | `whatsapp/whatsappInboundMapper.ts` |
| `app/services/whatsapp/incoming_message_identifier_helper.rb` | 131 | `wa_id` primary; BSUID aliases | PORT-rule (alias rules, W5) | `whatsapp/whatsappIdentity.ts` |
| `app/services/whatsapp/incoming_message_whatsapp_cloud_service.rb` | 29 | Media metadata and download entry | PORT-rule | `whatsapp/whatsappMediaFetch.ts` |
| `app/services/whatsapp/message_dedup_lock.rb` | 19 | Redis `SET NX`, 1-day key never released on failure | DO NOT PORT (D-1) | Unique key in the projection transaction (`inbox_messages`, §6.2) |
| `app/services/whatsapp/send_on_whatsapp_service.rb` | 79 | Template vs session; closed window → `failed` with no HTTP call | PORT-rule (window moved to projection) | `whatsapp/whatsappSendMessage.ts` |
| `app/services/whatsapp/providers/whatsapp_cloud_service.rb` | 261 | Graph calls, payload shapes, media send, mixed versions | PORT-rule (shapes; one version constant) | `whatsapp/whatsappSendMessage.ts`, `whatsapp/whatsappTemplateSync.ts`, `metaGraphClient.ts` |
| `app/services/whatsapp/providers/base_service.rb` | 136 | Interactive button vs list; BSUID-shaped recipient | PORT-rule | `whatsapp/whatsappSendMessage.ts` |
| `app/services/whatsapp/media_upload_service.rb` | 78 | Upload to `/media`; falls back to sending a download URL | REIMPLEMENT (no URL fallback, D-12 family) | `whatsapp/whatsappMediaUpload.ts` |
| `app/services/whatsapp/template_processor_service.rb` | 134 | Component build; sends without an approval check | PORT-rule (approval gate added, D-13) | `whatsapp/whatsappTemplateSync.ts` |
| `app/services/whatsapp/embedded_signup_service.rb` | 97 | Code exchange, phone info, channel create, webhook setup | REFERENCE (path B semantics) | `whatsapp/whatsappEmbeddedSignup.ts` |
| `app/services/whatsapp/manual_setup_service.rb` | 61 | Manual preview and connect (D12 path B) | REFERENCE | `whatsapp/whatsappEmbeddedSignup.ts` |
| `app/services/whatsapp/webhook_setup_service.rb` | 140 | Subscribe and unsubscribe | PORT-rule (subscription check) | `whatsapp/whatsappEmbeddedSignup.ts`, `whatsapp/whatsappHealth.ts` |
| `app/services/whatsapp/user_id_rotation_service.rb` | 190 | BSUID rotation on identity change | REFERENCE (alias update rule; P1 unless Meta requires it) | `whatsapp/whatsappIdentity.ts` |
| `app/services/whatsapp/identifier_sync_service.rb` | 80 | Identifier sync | REFERENCE | `whatsapp/whatsappIdentity.ts` |
| `app/services/whatsapp/facebook_api_client.rb` | 222 | Graph client: exchange, phone list, subscribe, `debug_token` | REFERENCE | `metaGraphClient.ts` |
| `app/services/whatsapp/health_service.rb` | 229 | Quality, status and tier; stored but not exposed | PORT-rule (expose as channel state) | `whatsapp/whatsappHealth.ts` |
| `app/models/channel/whatsapp.rb` | 227 | Validation calls Meta on save; `app_secret` rule; webhooks on create; reauthorization flags | REFERENCE | `inbox_channels` columns (CR-2, CR-8); `whatsapp/whatsappEmbeddedSignup.ts` |
| `app/jobs/channels/whatsapp/templates_sync_job.rb` + `templates_sync_scheduler_job.rb` | 7 + 14 | Template sync job and scheduler (3 h, 25 per run) | PORT-rule (bounds) | `whatsapp/whatsappTemplateSync.ts`, loop `templateSync` (CR-5) |
| `app/jobs/channels/whatsapp/health_sync_job.rb` + `health_sync_scheduler_job.rb` | 9 + 15 | Health job rescues and returns nil; scheduler (6 h, 25 per run) | REIMPLEMENT (failure becomes visible state) | `whatsapp/whatsappHealth.ts`, loop `channelHealth` |
| `app/services/whatsapp/template_parameter_converter_service.rb`; `phone_number_normalization_service.rb`; `liquid_template_processor_service.rb`; `providers/whatsapp_360_dialog_service.rb` | 120 + 79 + 66 + 129 = 394 | Legacy parameter arrays; BR/AR/MX phone normalisers; Liquid; 360dialog | SKIP | — (store numbers as sent; normalisation is OQ-9) |
| `app/controllers/webhooks/instagram_controller.rb` | 83 | Handshake; `object` check; signature | REIMPLEMENT (fail-closed; one app secret) | `metaWebhookVerifier.ts`, `instagram/instagramWebhookParser.ts` |
| `app/jobs/webhooks/instagram_events_job.rb` | 237 | Lock 3 s; unlocked after 3 conflicts; test-event hook | PORT-rule (events) · DO NOT PORT (fallback, hook; D-8, D-9) | `instagram/instagramInboundMapper.ts` |
| `app/services/instagram/base_message_text.rb` | 71 | Reauthorization check; unsend; profile fetch | PORT-rule | `instagram/instagramInboundMapper.ts` |
| `app/services/instagram/message_text.rb` | 98 | Profile-fetch error mapping; first message dropped on error | REIMPLEMENT (fail-soft; D-10) | `instagram/instagramProfileFetch.ts` |
| `app/services/instagram/base_send_service.rb` + `send_on_instagram_service.rb` | 97 + 33 = 130 | Attachments then text; errors swallowed; token in query string | PORT-rule (error → `failed`; header auth) | `instagram/instagramSendMessage.ts` |
| `app/services/instagram/refresh_oauth_token_service.rb` | 91 | Lazy refresh; returns old token on failure | PORT-rule (scheduled, not lazy; D-18) | `instagram/instagramTokenRefresh.ts`, loop `instagramTokenRefresh` (CR-5) |
| `app/services/instagram/read_status_service.rb` | 23 | Read event → status for a message id | PORT-rule (gated, D23) | `instagram/instagramInboundMapper.ts` |
| `app/services/instagram/user_details_service.rb` | 34 | Profile fields | REFERENCE | `instagram/instagramProfileFetch.ts` |
| `app/services/instagram/test_event_service.rb` | 79 | Writes into `Channel::Instagram.last` (any tenant) | **DO NOT PORT** (D-8) | — |
| `app/controllers/concerns/instagram_concern.rb` + `app/controllers/instagram/callbacks_controller.rb` | 68 + 230 = 298 | OAuth URL and callback; creates channel and inbox; redirects to dashboard | REFERENCE (flow; no dashboard redirect) | `instagram/instagramOAuth.ts` |
| `app/builders/messages/instagram/base_message_builder.rb` + `app/builders/messages/messenger/message_builder.rb` | 201 + 153 = 354 | Transaction; errors swallowed; echo handling; attachment types; story and reel placeholders | PORT-rule (type table; no swallowed failures, D-22) | `instagram/instagramInboundMapper.ts`; media download via `metaMediaFetch.ts` (shared, E-B-06) |
| `app/models/channel/instagram.rb` | 114 | Reauthorization threshold 1; dedupe scope; subscribe | REFERENCE | `inbox_channels.status` (CR-2), `instagram/instagramTokenRefresh.ts` |
| `app/services/instagram/messenger/message_text.rb`; `messenger/send_on_instagram_service.rb`; `instagram/message_id.rb`; `login_configuration.rb`; `unified_login_service.rb`; `app/services/facebook/human_agent_tag_helpers.rb` | 56 + 40 + 26 + 19 + 74 + 18 = 233 | Facebook Page path; unified-login aliases; login-mode switch; HUMAN_AGENT tag | SKIP | — (`instagramOAuth.ts` uses the `instagram_login` constant) |
| `app/services/conversations/message_window_service.rb` | 70 | 24 h / 7 d windows; anchor on last inbound | REIMPLEMENT in shared projection | `inbox/projection/window.ts` (engine-neutral) |
| `app/services/messages/status_update_service.rb` | 46 | Forward-only guard, `failed` allowed over `read` | PORT-rule (statusRank; CR-6) | `inbox/projection/statusRank.ts` (engine-neutral) |
| `app/services/base/send_on_channel_service.rb` | 56 | Outgoing-only gate; skips private and `source_id`-set | REIMPLEMENT | `inbox/loops/outboxSender.ts` (engine-neutral) |
| `app/controllers/api/v1/accounts/whatsapp/authorizations_controller.rb` | 86 | Admin-only embedded-signup endpoint | REFERENCE (path A only) | — |

**Totals (one `wc -l` run over every file listed above: 5,338 lines).** WhatsApp rows marked PORT-rule, REIMPLEMENT, REFERENCE or DO NOT PORT including the jobs: 2,841 lines. WhatsApp SKIP group: 394. Instagram rows of the same kinds: 1,612. Instagram and Facebook SKIP group: 233. Shared engine-neutral rows: 172. WhatsApp authorisation controller (reference): 86. Most SKIP lines sit in 360dialog, legacy parameters, Liquid and the Facebook Page path, none of which P0 needs.

### 7.2 Target modules and rules to mirror

**Target layout (proposed; camelCase per AGENTS §3):**

```text
apps/api/src/modules/integrations/metaNative/
  metaNativeProvider.ts        # implements the InboxProvider port (doc 11 §6.12)
  metaGraphClient.ts           # versioned Graph calls; typed errors; token in header
  metaMediaFetch.ts            # shared media download: bearer header, size and type checks (E-B-06; W13)
  constants.ts                 # Graph version (one constant), endpoints, limits
  types.ts                     # shared types for sibling files
  metaWebhookVerifier.ts       # challenge + HMAC on raw bytes, shared by WA and IG
  whatsapp/
    whatsappWebhookParser.ts   # Zod parse of the Meta payload
    whatsappIdentity.ts        # wa_id, BSUID aliases
    whatsappInboundMapper.ts   # → normalised ProviderEvent (inbox/provider/providerEvents.ts)
    whatsappStatusMapper.ts
    whatsappSendMessage.ts
    whatsappMediaFetch.ts
    whatsappMediaUpload.ts
    whatsappTemplateSync.ts
    whatsappHealth.ts
    whatsappEmbeddedSignup.ts
  instagram/
    instagramWebhookParser.ts
    instagramInboundMapper.ts
    instagramProfileFetch.ts
    instagramSendMessage.ts
    instagramOAuth.ts
    instagramTokenRefresh.ts
apps/api/__tests__/modules/integrations/metaNative/   # mirrors src/; fixtures in __tests__/fixtures/ (proposed)
```

**Engine-neutral rules stay in the projection.** The Meta mappers produce the same normalised events that the Chatwoot mappers produce (`inbox/provider/providerEvents.ts`). They do not reimplement window, status rank or needs-action. `inbox/projection/window.ts`, `statusRank.ts` and `needsAction.ts` are shared. Chatwoot's Redis locks and `NX` keys map to Postgres unique constraints in the same transaction as the projection write, and to advisory locks (D20).

**Pseudo-rules (WhatsApp).** Each rule names its Chatwoot evidence and whether it changes.

- **W1 Handshake.** `GET` with `hub.verify_token` equal to `META_WEBHOOK_VERIFY_TOKEN` (CR-4) by constant-time compare → echo `hub.challenge`. Otherwise 403. Field names are as Chatwoot's code uses them (`meta_token_verify_concern.rb:9–17`). Chatwoot compares with `==` and never reads `hub.mode` [V: absence in that concern]. Whether Meta sends `hub.mode = subscribe` is to be verified with current Meta developer documentation (OQ-14). Do not copy.
- **W2 Signature.** For every `POST`: compute `HMAC_SHA256(META_APP_SECRET, rawBody)`; compare with the `sha256=` header in constant time. Missing or wrong → reject. There is no fail-open path (D-7). Chatwoot's fail-open is `whatsapp_controller.rb:52–62`.
- **W3 Receipt.** Insert the redacted receipt and return 200 quickly. Drain asynchronously. Idempotency key `msg:{provider_message_ref}:{event}:{payloadHash}` (§6.9). Do not persist the raw body (D5.4 by analogy).
- **W4 Entries.** Iterate every `entry[].changes[].value.messages[]` and `statuses[]`. Chatwoot reads only the first element of each (`incoming_message_base_service.rb:51–59`, doc 03 C10). Whether Meta batches several elements per POST: verify with current Meta developer documentation (OQ-14).
- **W5 Identity.** Primary key = `wa_id` digits, stored as `provider_contact_inbox_ref` on the customer channel identity. Any BSUID-shaped id (`user_id`, `parent_user_id`) is an **alias** on the same identity. Match on any known alias. Never merge by display name (AGENTS §4). Phone normalisation is not applied (OQ-9).
- **W6 Dedupe.** Unique `(workspace_id, provider, provider_message_ref)` on `inbox_messages`, written in the same transaction as the message. A rollback leaves no key, so a redelivery can succeed (fixes D-1). `wamid` is looked up **inside the workspace**, never globally (D-20).
- **W7 Types.** Map text, interactive reply, image, audio (voice flag), video, document (keep filename), location, contacts, sticker (as image, per Chatwoot's mapping, doc 03 §3.6). Reactions, ephemeral and welcome requests are ignored. Unknown types become `kind = unsupported` with a placeholder. **Never raise**, because a raised type rolls back the whole message (D-2).
- **W8 Echoes.** Echo events are stored as `outgoing`, `delivered`, with no sender, deduped by echo id. Applies only if Business echoes are in scope (OQ-14).
- **W9 Status.** Apply the rank (`sent < delivered < read`). `failed` with `errors[]` stores a safe code and title. A status for an unknown `wamid` is **held** in `inbox_webhook_events` (status `pending`, bounded attempts), not dropped. After the bound it becomes `dead` with a metric (D-2). CR-6 governs whether `failed` may overwrite `read`.
- **W10 Window.** Anchor = provider timestamp of the latest inbound on the customer's thread, falling back to ingest time only when the provider time is missing (§6.6 and doc 11 §7.4). Open for 24 h, minus `INBOX_WINDOW_SAFETY_MARGIN_SECONDS` (default 300). Template sends are not window-gated, but require an **APPROVED** template (D17, D-13). The server computes this before any Meta call.
- **W11 Send.** Write the outbox row first (`clientMessageId` unique). Call Graph. On success store the returned id and mark `sent`. On timeout: mark `failed` with `provider_unavailable` and do not re-create automatically (D14). Duplicate risk after timeout is OQ-11. Chatwoot's send is not retried (`send_reply_job.rb:1–2`).
- **W12 Media out.** Upload to Meta media, then send by media id. If upload fails, **fail the send**. Do not fall back to a signed URL (Chatwoot's fallback sends `download_url`, `media_upload_service.rb:32–34`).
- **W13 Media in.** Fetch metadata, then download with the bearer header. Check size and content type before storing to Storage. A metadata 401 sets `reauthorization_required`. Any other failure stores the message with `copy_status = failed` (D-19).
- **W14 Templates.** Paged fetch. A failed page fails the whole sync, and the previous list is kept (D-12). Store **APPROVED** rows, filtered by language, with `last_synced_at`. Deleted templates are removed only by a successful complete sync.
- **W15 Health.** Read quality, status and tier periodically. Surface `RED`, `YELLOW` and blocked statuses on `inbox_channels.status` and `status_reason` (D-21). Chatwoot only logs them (`health_service.rb:39–40`).
- **W16 Token.** Stored encrypted (CR-2). A Meta auth error marks `reauthorization_required` immediately, with no unexpiring counter (D-17). Error codes are verified against Meta documentation (OQ-14).

**Pseudo-rules (Instagram).**

- **I1 Handshake and signature.** As W1 and W2, with the same single installation app secret (D12). Chatwoot accepts any configured app secret for any account (`meta_token_verify_concern.rb:32–36`; D-6). Do not copy.
- **I2 Events.** `messages` (inbound and `is_echo`), `read` (the referenced `mid`, gated by D23), `postback` (text with title). Field names are as Chatwoot's code uses them (`instagram_events_job.rb:14`; `read_status_service.rb:15–18`); verify with current Meta developer documentation (OQ-14). Reactions are ignored (`instagram_events_job.rb:14`, doc 03 §4.2).
- **I3 Routing.** Route by the Instagram account id in `entry.id`. Instagram account ids are unique per installation (doc 10 D12). If no workspace owns the id, drop with a metric and no write (never write to "the last channel", D-8).
- **I4 Identity.** Contact identity = `(channel, IGSID)`. The profile fetch runs on the first message as an async job and is fail-soft: the message is stored with a placeholder name and the fetch is retried later. A profile error never drops the message (D-10). The token is sent in a header, not the query string (D-11).
- **I5 Dedupe.** Unique `(workspace_id, channel_id, mid)` in the same transaction (doc 03 §4.3: Chatwoot scopes dedupe to the inbox).
- **I6 Outbound.** Server 24 h gate before any call (D11, D-14). Text and media only. Status is `sent` until a verified provider signal exists (D23). Errors become `failed` with a safe code, not silent (D-3). No HUMAN_AGENT tag (out of MVP).
- **I7 Token lifecycle.** A scheduled refresh runs before expiry (loop `instagramTokenRefresh`, CR-5). A failed refresh sets `reauthorization_required` with a reason. Never send with an empty token (D-18). Chatwoot's assumed 60-day lifetime is in its code comment (`refresh_oauth_token_service.rb:2`); verify with current Meta developer documentation (OQ-14).

**Pseudo-rules (shared Meta).**

- **M1 Graph version.** One constant in `constants.ts` for every call, including media and templates. Chatwoot mixes `v11.0`, `v13.0`, `v14.0`, `v22.0`, `v24.0` (doc 03 §5.3; D-5). Pin the version and verify it against current Meta developer documentation before release.
- **M2 Budgets.** Outbound Graph calls go through the per-workspace and global budget (D6 pattern). No Redis (D20).
- **M3 Errors.** Typed, safe codes (§6.5). Provider bodies and tokens never reach responses or logs (§7.8, §6.11).

### 7.3 Chatwoot defects not to copy

| ID | Chatwoot behaviour (evidence) | Native treatment |
|----|-------------------------------|------------------|
| D-1 | Dedupe key set before processing; never released on failure; 1-day TTL (`message_dedup_lock.rb:7,16–18`; doc 03 §3.5) | Unique key in the projection transaction (W6) |
| D-2 | Silent drops: no contact, blocked contact, unlisted type raising `NoMethodError`, download error rolling back the message, unknown status ids (doc 03 §3.4) | Receipt stays `pending`, bounded retry, then `dead` with a metric. Unsupported types get a placeholder |
| D-3 | Send exceptions reported to the tracker only; status unchanged (`base_send_service.rb:13–15`; doc 03 §5.5) | Every send ends `sent` or `failed` with a safe code |
| D-4 | No send retry: `SendReplyJob` has no `retry_on` (`send_reply_job.rb:1–2` [V]) | No automatic re-create (D14). Explicit user retry only |
| D-5 | Mixed Graph versions; `WHATSAPP_API_VERSION` not applied to sends; Facebook path hard-coded `v11.0` (`messenger/send_on_instagram_service.rb:17` [V]; doc 03 §5.3) | One constant (M1) |
| D-6 | Instagram signature accepts any configured Meta app secret for any account (`meta_token_verify_concern.rb:32–36` [V]; doc 03 §4.1) | One installation app secret (I1) |
| D-7 | WhatsApp fail-open for manual channels without an app secret; unsigned payloads accepted (doc 03 §3.2) | Fail-closed (W2) |
| D-8 | Test-event hook writes into `Channel::Instagram.last` with no tenant scope (`instagram/test_event_service.rb:23` [V]; keyed on sender `12334` and recipient `23245`) | Not ported; the Meta lane has no test hook in production paths (I3) |
| D-9 | After three lock conflicts the job runs unlocked; duplicate first conversations possible (`instagram_events_job.rb:11,28–31` [V]) | No unlocked fallback; conflicts retry in the drain |
| D-10 | A profile-fetch error drops the first Instagram message (doc 03 §4.5) | Message always stored; fetch is async (I4) |
| D-11 | Access token in the query string for send and profile fetch (doc 03 §4.5, §5.4) | Header auth; never logged |
| D-12 | Template sync persists partial lists; deleted templates linger (doc 03 §7.2) | Complete-or-fail (W14) |
| D-13 | Send path does not check approval; sends with empty components (doc 03 §7.3) | APPROVED-only gate (W10) |
| D-14 | Instagram window not enforced on send (doc 03 §6.2; claim 8) | Server gate (I6) |
| D-15 | Window anchored to ingest time, not provider time (doc 03 §6.1) | Provider time first (W10) |
| D-16 | `failed` may overwrite `read` (`status_update_service.rb:44` [V]) | CR-6 |
| D-17 | Reauthorization state in Redis flags without expiry (doc 03 §8.3–8.5) | Postgres status column (W16) |
| D-18 | Instagram refresh is lazy; an expired token is sent empty (`refresh_oauth_token_service.rb:13,24–29` [V]; doc 03 §8.4) | Scheduled refresh; never send empty (I7) |
| D-19 | Media download failure rolls back the whole message (doc 03 §3.7, §4.4) | Message kept; `copy_status = failed` (W13) |
| D-20 | `Message.find_by(source_id:)` is global, not per account (doc 03 §3.8) | Workspace-scoped lookup (AGENTS §4) |
| D-21 | Health results stored but not exposed (doc 03 §8.2) | Channel status surfaces (W15) |
| D-22 | Builder rescues `StandardError` and returns `true`, so failures look like success (`base_message_builder.rb:11–19`; doc 03 §4.3) | Typed errors; no swallowed failures |

### 7.4 Task outline and sizing

**Basis.** Engine-lane **B-specific** deltas only: the items that replace Chatwoot's Meta handling, and the items that Option A does not need. Excluded: the hosted Embedded Signup page, outbox, projection, `window.ts`, `statusRank.ts`, the attachment copier loop, realtime, API and UI (all shared with A); Meta app review and business verification (D24); P1 items. Sizes: **S** = 0.5–1.0 EW · **M** = 1.0–1.5 EW · **L** = 1.5–2.5 EW. One EW = one senior engineer-week including tests and review (D1).

| ID | Task | Size | EW (low–high) | Notes |
|----|------|:----:|:-------------:|-------|
| E-B-01 | Meta app config, secrets, Graph client (version constant, typed errors, redaction) | S | 0.5–1.0 | CR-4 names |
| E-B-02 | WhatsApp receiver: challenge, HMAC on raw bytes, fail-closed, receipt | S | 0.5–1.0 | Receipt and drain are shared with A |
| E-B-03 | WhatsApp inbound mapping: type table, alias identity, echoes | L | 1.5–2.0 | Identity aliasing is the hard part |
| E-B-04 | WhatsApp status ingestion: all entries, hold-and-replay, rank | S | 0.5–1.0 | Depends on CR-6 |
| E-B-05 | WhatsApp outbound: session, template, media; window; correlation; no auto-retry | L | 2.0–2.5 | Largest single item |
| E-B-06 | Meta media fetch and checks (copy through the shared copier) | S | 0.5–1.0 | Copier loop is shared |
| E-B-07 | WhatsApp connect, server side: code exchange, discovery, subscribe, encrypt token | M | 1.0–1.5 | Page is shared |
| E-B-08 | Template sync: paged, complete-or-fail, APPROVED filter, cache, loop | M | 1.0–1.5 | CR-5 |
| E-B-09 | WhatsApp health and quality → channel status | S | 0.5–1.0 | |
| E-B-10 | Instagram Login connect on SellerDesk: state nonce, exchange, long-lived token | M | 1.0–1.5 | No edge rewrite needed (CR-3) |
| E-B-11 | Instagram receiver and event parse: messages, echoes, reads; fail-closed | S | 0.5–1.0 | |
| E-B-12 | Instagram inbound mapping and fail-soft profile fetch; placeholders | M | 1.0–1.5 | |
| E-B-13 | Instagram outbound: text and media; server window gate; `sent` only | M | 1.0–1.5 | |
| E-B-14 | Instagram token lifecycle: scheduled refresh, expiry, reauthorization | S | 0.5–1.0 | CR-5 |
| E-B-15 | Local command path: status, read, needs-action written to projection (replaces Chatwoot REST writes) | S | 0.5–1.0 | Projection code shared |
| E-B-16 | Postgres uniqueness and advisory locks (replace Redis keys) | S | 0.5 | D20 |
| E-B-17 | Fixture-based contract tests: sanitised Meta payloads, signature vectors, re-expressed oracle cases | M | 1.0–1.5 | No live Meta in CI |
| E-B-18 | Observability, redaction review and runbooks for the Meta lane | S | 0.5 | Metric names from §6.11 |
| | **Total** | | **14.5–22.5** | |

**Drivers.** WhatsApp rows E-B-01…09 total **8.0–12.5**; Instagram rows E-B-10…14 total **4.0–6.5**; shared-minor rows E-B-15…18 total **2.5–3.5**. D1 gives Option B 9–13 (WhatsApp 4–6, Instagram 3–4, local commands 1–1.5, idempotency 0.5–1, Meta app ops 0.5). The gap is in WhatsApp media, templates, status correlation and alias identity, and in the test fixtures that D1 did not separately count.

**Comparison with D1.** Option A's engine lane is 12.5–17 EW (D1, not re-derived). The bases differ: that figure includes the WhatsApp page, attachment copy and webhook ingest, which §7.0 counts as shared, so on a like-for-like basis Option A is lower and the gap is wider than "overlaps" suggests. Option B is not cheaper on either basis. The case for B rests on licence and ownership (D2), not on effort. Raised as **CR-10**.

### 7.5 Switching criteria tied to Gate G0

| G0 outcome (doc 10 §5) | Action | Lane affected | Effort delta (EW) | Note |
|------------------------|--------|---------------|-------------------|------|
| S11 fails: edge rewrite of the Instagram landing is not viable, and the patch in D22 #1 is not accepted | Option C: Instagram on native lane, WhatsApp stays on Chatwoot | E-B-10…E-B-14, E-B-15…E-B-18 (Instagram share) | 4.0–6.5 (Instagram rows) plus shared minor | D1 Option C is "8–12 + core" |
| S15 fails: `sellerdesk_client_message_id` does not round-trip, and no other correlation exists | Affected channel's send path moves to native (E-B-05 or E-B-13) | Send path of that channel | As above for that channel | D14 requires S15 to pass |
| S16 fails: `{{` and `{%` in outgoing text cannot be escaped safely | Outbound text for that channel moves to native, or seller text is restricted | E-B-05 or E-B-13 | As above | Liquid applies to every send (doc 10 D14) |
| S17 fails: counsel does not clear CE (D2) | Option B for both channels | All of E-B-01…E-B-18 | 14.5–22.5 | D1 says "reopen Option B" |
| S3, S4, S14 or S18 show that ordering or recovery cannot be made safe within the call budget | Reopen B for WhatsApp first | E-B-02…E-B-09 | 8.0–12.5 | Whether Meta retries webhook deliveries must be verified (OQ-14) |
| S1 or S2 show secrets reaching a path that redaction cannot cover | No lane change. Treat as a security defect (doc 19) | — | — | Lane choice does not fix it |
| S5, S6 or S9 | Connect-path change, not a lane change (doc 17) | E-B-07 / E-B-10 if the connect path moves | Small | |
| S8, S10 or S13 | Capacity and operations work (docs 16, 20) | — | — | Not lane switches |

Post-pilot switching (not G0) has no thresholds yet. Drift rate, outage recovery time and upgrade effort need numbers from engineering (OQ-13).

### 7.6 What stays identical and what changes

| Stays identical (both lanes) | Changes (engine lane only) |
|------------------------------|----------------------------|
| Projection tables and semantics: `inbox_conversations`, `inbox_messages`, window, status rank, needs-action, unread (D4, D8–D11) | Webhook ingestion comes from Meta, signed with the Meta app secret (not Chatwoot's `ts.body` scheme) |
| Outbox, `clientMessageId`, typed errors (D14; §6.5) | No reconciler against Chatwoot (D6 modes 1–3 do not apply). Meta exposes no message-read API for status (verify, OQ-14), so state comes from webhooks plus the local outbox |
| HTTP API, Zod contracts, query keys (§6.4, §6.6, §6.8) | Local conversation commands write the projection directly (E-B-15) |
| Realtime hints and UI (D7; doc 18) | Provisioning: no Chatwoot account, no member identities; Meta app and WABA or Instagram subscriptions instead (`registerWebhook`) |
| Commerce links and timeline (D16) | Channel tokens stored in SellerDesk (CR-2) |
| Embedded Signup page (F4), Storage copy (D13) | Template list comes from Graph, not from Chatwoot's cache |

Port methods (doc 11 §6.12) keep their signatures. Their native meaning differs for `provisionWorkspace`, `ensureMemberIdentity`, `revokeMemberIdentity` and `registerWebhook`. `verifyAndParseWebhook` becomes the Meta verifier plus parser. `listCannedResponses`, `upsertCannedResponse` and `deleteCannedResponse` need a SellerDesk table (CR-9).

---

## 8. Open questions

Product, design, engineering, security and legal questions raised by this map. None is decided here.

| ID | Question | Owner | Affects |
|----|----------|-------|---------|
| OQ-1 | Read timing. Chatwoot marks read after 4,000 ms (`messageReadActions.js:6–14`). Mark read immediately on open, or after a visibility threshold? | Product, eng | #23; §3.4 #8 |
| OQ-2 | Retry window for failed sends. Chatwoot offers Retry only for external errors within one day (doc 05 §3.14 #12). D14 allows explicit retry at any time. Which rule? | Product | §3.4 #12; §6.5 |
| OQ-3 | Same-minute grouping and avatar placement in the thread | Design (doc 18) | §3.4 #14–15 |
| OQ-4 | Should bubbles render channel formatting (for example WhatsApp `*bold*`)? If yes, a small tokenizer is needed, not HTML | Product | #16–#18 |
| OQ-5 | Audio alerts in P0? AGENTS §7 does not require them | Product | #26 |
| OQ-6 | Per-channel attachment limits and types. Values must come from current Meta documentation. 40 MB is Chatwoot's default, not a Meta value | Product, eng; verify with current Meta developer documentation | #8, #9; §3.4 #24 |
| OQ-7 | Quick reply with an unresolved variable: confirm, or block? | Product | §3.4 #20 |
| OQ-8 | Multi-part sends (text and attachments are separate provider calls): confirm first, or send in order silently? | Product | §3.4 #21 |
| OQ-9 | Link a WhatsApp or Instagram contact to an existing seller-entered customer automatically on exact phone match, or only by explicit action? AGENTS §4 allows "reliable identifiers or explicit linking" | Product | C3; W5 |
| OQ-10 | Retention and PII for stored provider payloads. D5 redacts Chatwoot secrets only. Meta payloads contain customer text and numbers. What is retained, and for how long? | Security, legal | W3; `inbox_webhook_events` |
| OQ-11 | After a send timeout, Meta may already have delivered the message. A user retry could send a duplicate. Accept the risk, or block retry until a status is seen? | Product, eng | W11; D14 |
| OQ-12 | Licence. The repo `LICENSE` is the template's MIT notice (`Copyright (c) 2026 Expo Turbo Starter contributors`). Confirm the product licence, the `THIRD_PARTY_NOTICES.md` approach, and the header wording (§1.2). Counsel sign-off. | Legal | §1.2 |
| OQ-13 | Post-pilot switching thresholds: drift rate, outage recovery time, Chatwoot upgrade effort. None are defined in D1 | Eng | §7.5 |
| OQ-14 | Meta facts to verify with current Meta developer documentation before any task depends on them: 60-day Instagram token lifetime (Chatwoot's comment); whether Meta retries webhook deliveries; 24 h and 7-day rules; BSUID rollout and alias behaviour; error codes that trigger reauthorization (for example 190); Business echoes availability; Embedded Signup eligibility (D24); the field names used in W1 and I2 (`hub.mode`, `read`) | Eng, partner | W-rules; I-rules; E-B-05, E-B-14 |
| OQ-15 | Are advanced filters (P1) pulled into P0? That decides whether any filter compiler is needed now (#1) | Product | §3.2 #1 |
| OQ-16 | Licences of `@chatwoot/utils` and `@chatwoot/pico-search` are not verified. The plan does not depend on them | Legal, eng | §1.2 item 6 |

Unverified in this pass [NR]: npm package licences (OQ-16); the Wisper dispatch semantics (not installed in the checkout; doc 12-verification plan-breaker 2); all Meta policy and error-code facts (OQ-14); licences of third-party JS dependencies (§1.2 item 7); runtime behaviour of any Chatwoot endpoint (none was run).

---

## 9. Contract change requests

Format: **ID · proposal · reason · affected docs.** None is applied to docs 10 or 11 by this document. Each needs a PR to the owning doc (doc 10 §0 for decisions; doc 11 §6 for names).

| ID | Proposal | Reason | Affected docs |
|----|----------|--------|---------------|
| **CR-1** | Change every `_ref` column in §6.1–§6.2 to `text`. In particular `provider_message_ref` (currently `bigint`), `provider_conversation_ref`, `provider_contact_inbox_ref` and `provider_source_ref`. Chatwoot's integer ids are stored as decimal text. | Meta message ids are strings (`wamid` and Instagram `mid`) [I; verify with current Meta developer documentation]. A `bigint` cannot hold them, and the native lane would fail on the first inbound message. Needed only if Option B or C is chosen, but the type should be right for both. | 11 §6.1, §6.2, §6.9; 13; 14; 15 |
| **CR-2** | Add an encrypted credentials table for channel tokens: `inbox_channel_credentials (workspace_id, channel_id, kind, token_enc, key_id, expires_at)`. Conditional on B or C. | §6.2 has no encrypted column for channel access tokens. `inbox_provider_accounts` holds only the webhook secret, and `inbox_agent_identities` holds identity tokens. Native-lane WhatsApp and Instagram tokens have nowhere to live (§7.2 W16, I7). | 11 §6.2; 13; 14; 16; 19 |
| **CR-3** | Add native-lane routes, conditional on B or C: `GET`/`POST /webhooks/meta/whatsapp`, `GET`/`POST /webhooks/meta/instagram` (unscoped, signature-verified), and `GET /integrations/meta/instagram/callback` (SellerDesk-hosted OAuth callback, replacing the Chatwoot edge rewrite). | §6.4 names only `/webhooks/chatwoot/:webhookKey` and the Chatwoot landing path. The native lane needs its own receivers and callback. The SellerDesk-hosted callback also removes the S11 risk. | 11 §6.4; 14; 15; 17; 19 |
| **CR-4** | Add server-side Meta env names to §6.10, conditional on B or C: `META_APP_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, `META_GRAPH_API_VERSION`. Add a Graph budget name only if one is needed. Names only; values never in docs. | §6.10 has client-safe Meta names but no server secrets. The native lane needs the app secret for signature checks and the version pin (M1). | 11 §6.10; 14; 21; 22 |
| **CR-5** | Add loop names to §6.9: `templateSync` and `instagramTokenRefresh`, conditional on B or C. | §6.9 lists `webhookDrain`, `outboxSender`, `attachmentCopier`, `reconciler` and `channelHealth`. Template sync and scheduled token refresh are needed by the native lane (E-B-08, E-B-14). | 11 §6.9; 16; 20 |
| **CR-6** | Specify in §6.3 whether `failed` may overwrite `read` or `delivered`. Proposed default: `failed` applies over `sent` or `failed`. A `failed` after `delivered` or `read` is recorded as a conflict and ignored. Decision needed. | §6.3 says only that `failed` is non-absorbing. Chatwoot lets a late `failed` overwrite `read` (`status_update_service.rb:44`), which would mislabel a delivered message. | 11 §6.3; 14; 15; 18 (ticks) |
| **CR-7** | *Withdrawn.* No change to §6.2. | Was proposed as a SellerDesk `inbox_members` table. F4 and F5 mean Chatwoot's `inbox_members` endpoint, called by the adapter (C-1). The ID is kept so that references to CR-8 to CR-10 stay stable. | — |
| **CR-8** | Add non-secret Meta channel identifiers to `inbox_channels` (§6.2), conditional on B or C: `provider_channel_ref text` (`phone_number_id` or Instagram account id) and `provider_metadata jsonb` (Zod-validated; holds `waba_id` and similar; no secrets). | §6.2 has `provider_inbox_ref`, which is a Chatwoot inbox id, and no place for WABA or phone-number identifiers. | 11 §6.2; 13; 14; 17 |
| **CR-9** | Add a SellerDesk `quick_replies` table, conditional on B or C. Under Option A quick replies stay a Chatwoot pass-through (D17). | Under B there is no engine to hold canned responses. `listCannedResponses`, `upsertCannedResponse` and `deleteCannedResponse` (§6.12) need a store. | 11 §6.2, §6.12; 13; 14 |
| **CR-10** | Restate D1's Option B engine-lane sizing from 9–13 EW to **14.5–22.5 EW** (bottom-up, §7.4), and note that it overlaps Option A's 12.5–17 EW. Option A's figure is not re-derived here. | The D1 figure omits WhatsApp media, template, status and alias work, and test fixtures. On this basis the engine-lane effort does not favour B. The decision then rests on ownership, licence and semantics (D2). Comparison basis: D1's Option A figure (12.5–17 EW) includes the WhatsApp page, attachment copy and webhook ingest, which §7.0 treats as shared; like-for-like, Option A is lower, so the gap is wider than "overlaps" suggests. Per doc 10 §0, a sizing change needs a PR. | 10 §0 (D1 table); 10 §5 (G0 decision) |

**Clarification C-1 (not a contract change).** F4 and F5 in doc 11 §4 say the flow adds member identities to `inbox_members`. That is Chatwoot's endpoint (`POST /inbox_members`, doc 04 §5.5 and §6.3; doc 17 I4), called by the adapter. It is not a SellerDesk table, so §6.2 needs no table for it. Whether the native lane needs any per-inbox membership at all is a visibility question for doc 15.

Not contract changes, but noted: the verification notes suggested `sellerdesk_client_id` as an example key. §6.9 names `sellerdesk_client_message_id`. The §6.9 name is kept.
