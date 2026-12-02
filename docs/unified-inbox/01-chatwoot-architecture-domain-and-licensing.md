# 01. Chatwoot architecture, domain model and licensing

**Status: ANALYSIS — derived from Chatwoot v4.20.2 @ 1d5c836c8f; nothing executed.**

- **Subject:** Chatwoot v4.20.2, branch `develop`, HEAD `1d5c836c8f`.
- **Checkout:** `/Users/p0m072g/Documents/chatwoot` (read-only for this analysis).
- **Decisions:** [10-architecture-decisions.md](10-architecture-decisions.md) is the authoritative register. This document cites decisions as D1–D24 and spikes as S1–S18 and does not restate them. Where this analysis and the register differ, the difference is listed as a finding (§1.2).
- **Legal:** Not legal advice. The licence sections are analysis for counsel.

## Contents

1. [Method, evidence tags and findings from this pass](#1-method-evidence-tags-and-findings-from-this-pass)
2. [What Chatwoot is and how the codebase is organised](#2-what-chatwoot-is-and-how-the-codebase-is-organised)
3. [Runtime and dependency picture](#3-runtime-and-dependency-picture)
4. [Domain model](#4-domain-model)
5. [Editions and licensing](#5-editions-and-licensing)
6. [Configuration and operations](#6-configuration-and-operations)
7. [docs/production-reliability.md, section by section](#7-docsproduction-reliabilitymd-section-by-section)
8. [Implications for SellerDesk](#8-implications-for-sellerdesk)
9. [Evidence index](#9-evidence-index)

---

## 1. Method, evidence tags and findings from this pass

### 1.1 Method and tags

- **Sources.** Research notes `tmp/sellerdesk-research/01-domain-model.md` (domain), `10-platform-ops-licensing.md` (operations and licence) and `12-verification.md` (independent re-derivation). Note 12 governs where it corrects 01 or 10. SellerDesk context comes from `/Users/p0m072g/Documents/sellerdesk/AGENTS.md` (§1, §4, §7) and the register.
- **Re-checks.** Key claims were re-checked with read-only `rg` and `sed` against the checkout; results are in §1.2. The runtime was not booted, no spec was run, and no `.env*` file or credential was read.
- **Tags.**
  - `[V]` verified in source: re-checked in this pass, or cited with path and line by note 12 or note 01. The path is given.
  - `[I]` inferred: a Rails or gem default, or reasoning not confirmed by running code.
  - `[NF]` not found in this checkout.
  - `[S#]` requires runtime spike S# from register §5.
  - **[ENT — do not copy]** marks any file under `enterprise/`, any `spec/enterprise/` path, any `Enterprise::` overlay, and any behaviour that exists only through the enterprise overlay. These are read for integration points only. The enterprise licence forbids copying outside development and testing.
- **Platform rules.** This document does not state Meta, Instagram or WhatsApp platform policy as fact. Windows such as 24 hours appear as Chatwoot code constants. Verify any Meta-facing rule with current Meta documentation.

### 1.2 Findings from this pass (corrections and confirmations)

| # | Claim as stated | Finding | Evidence |
|---|---|---|---|
| F1 | Note 10 §5.3: `X-Chatwoot-Delivery` is a "UUID per delivery" | **Corrected.** The id is generated inside the endpoint loop, once per `perform_later` call: one id per event per endpoint. It is not a dedupe key across retries. Note 12 §4 is right. | [V] `app/listeners/webhook_listener.rb:134-144` (`SecureRandom.uuid` at :142) |
| F2 | Note 12 §10: Rack::Attack reads its flag with `ENV.fetch` | **Refined.** The value goes through a Boolean cast, so `ENABLE_RACK_ATTACK=false` disables it in production. It is enabled only in production. | [V] `config/initializers/rack_attack.rb:455` |
| F3 | Register D22 and note 10 §7.5: about 107 prepend/include sites in about 93 files | **Recount:** `rg` for `prepend_mod_with` or `include_mod_with` over `app`, `lib` and `config` gives 133 lines. Two are the helper `def` lines, leaving **131 call sites in 115 files**. The method behind the ~107 figure is not recorded. Correct the rationale figure in D22; its conclusion stands. | [V] `config/initializers/01_inject_enterprise_edition_module.rb:24,40` (definitions) |
| F4 | Register D2: account limits are not enforced in CE | **Refined.** OSS `Account#usage_limits` returns the constant 100,000 for agents and inboxes, effectively unbounded for SellerDesk. Plan-based limits exist only in the enterprise overlay. **[ENT — do not copy]** | [V] `app/models/account.rb:164-169`; `lib/chatwoot_app.rb:10-12`; **[ENT — do not copy]** `enterprise/app/models/enterprise/account/plan_usage_and_limits.rb:9` |
| F5 | Register §1 and D14: Liquid is rendered on every outgoing message, including API sends | **Confirmed with precision.** `Liquidable` is included in `Message` and renders `content` for outgoing and template messages before create. Syntax errors are swallowed (`rescue Liquid::Error`), so the content is stored unrendered. S16 must test malformed input as well as valid `{{` and `{%`. | [V] `app/models/message.rb:45`; `app/models/concerns/liquidable.rb` (`liquid_processable_message?`, `process_liquid_in_content`) |
| F6 | Register §1 and D3: canned responses have no RBAC in Chatwoot | **Confirmed for the controller.** `Api::V1::Accounts::CannedResponsesController` makes no `authorize` call, and `app/policies/` has no canned-response policy (only `macro_policy.rb`). The base class was not read. | [V] `app/controllers/api/v1/accounts/canned_responses_controller.rb`; `app/policies/` |
| F7 | Register D8: `agent_last_seen_at` is one shared, throttled cursor | **Confirmed.** Writes use `update_columns` (silent), guarded by a one-hour throttle. The `unread` action moves the cursor back to before the last incoming message, for every agent. The register's "capped at 10" is not verified here and is dropped. | [V] `app/controllers/api/v1/accounts/conversations_controller.rb:128-132, 154-160, 168` |
| F8 | Note 01 §6: unscoped `Message.find_by(source_id:)` | **Confirmed** on three paths. | [V] `app/services/whatsapp/incoming_message_service_helpers.rb:102`; `app/builders/messages/instagram/base_message_builder.rb:182`; `app/services/tiktok/messaging_helpers.rb:74` |
| F9 | Note 01 §5: a builder rewrites a colliding `contact_inboxes.source_id` | **Confirmed.** On a unique collision, `update_old_contact_inbox` writes a new `source_id` to the existing row. | [V] `app/builders/contact_inbox_builder.rb:75-94` |
| F10 | Note 01 §9.1 and §9.4 suggest subscribing to `inbox_updated` | **Conflicts with D5 item 8**, which forbids `inbox_*` subscriptions. The register governs; the conflict is recorded, not resolved here. | [V] `app/models/inbox.rb:215, 247-256` (dispatch gated by `ENABLE_INBOX_EVENTS`) |
| F11 | Note 10 §4.1: the Hub ping carries metrics unless `DISABLE_TELEMETRY` is set | **Confirmed, with a detail.** With telemetry disabled, the ping still posts identifiers, version, `installation_host` (the host of `FRONTEND_URL`), environment and edition. It runs only in production. | [V] `lib/chatwoot_hub.rb:85-99`; `app/jobs/internal/check_new_versions_job.rb:5` |
| F12 | Note 10 §3.1 and D12: env changes are ignored after first read | **Confirmed.** `GlobalConfigService.load` copies the env value into `installation_configs` on first read, and it preserves `false`. | [V] `lib/global_config_service.rb:2-16` |
| F13 | Note 10 §8.5 patch list vs register D22 | **Two items in note 10 are absent from D22:** a webhook retry and delivery log (item 2), and an OAuth base-URL split (item 5). D22 item 1 covers the post-connect landing redirect, not the `redirect_uri` host. The register should decide whether each is a patch or adapter work. | [V] both documents |
| F14 | Register D2: `DISABLE_ENTERPRISE` | **Confirmed.** It changes `ChatwootApp.enterprise?`, but enterprise initializers and eager-load paths are still added unconditionally. **[ENT — do not copy]** | [V] `lib/chatwoot_app.rb:14-18`; `config/application.rb:44-56`; **[ENT — do not copy]** the loaded paths |
| F15 | Note 10 §0.1: the stock compose file pulls the EE image | **Confirmed.** The EE image is **[ENT — do not copy]**. | [V] `docker-compose.production.yaml:5`; `.github/workflows/publish_ee_docker.yml:48`; `.github/workflows/publish_foss_docker.yml:46-49` |

---

## 2. What Chatwoot is and how the codebase is organised

### 2.1 Product in brief

Chatwoot is a Rails application that places conversations from several channels into shared inboxes worked by agents. The channels are a web widget, a custom API, email, WhatsApp, Instagram, Facebook Page, Telegram, LINE, SMS, Twilio SMS, TikTok and X/Twitter (§2.4). It also provides a Help Center, automation rules, macros, canned responses, reporting and a Super Admin console. [V] `app/models/channel/`; `app/models/inbox.rb:124-170`

### 2.2 Top-level layout

| Path | Contents | Edition | Evidence |
|---|---|---|---|
| `app/` | Models 120 `.rb` files (46 concerns); controllers 214; services 324; jobs 116; listeners 12; builders 38; finders 7; policies 28; dispatchers 4; presenters 8; mailers 14; actions 2; Administrate dashboards; about 289 jbuilder views (note 10 §1.1) | OSS | [V] `find app/<dir> -name '*.rb'` |
| `lib/` | Edition detection, Hub client, `global_config*.rb`, `safe_fetch/`, `webhooks/`, `redis/`, `custom_exceptions/` | OSS | [V] `lib/chatwoot_app.rb`, `lib/chatwoot_hub.rb` |
| `config/` | `installation_config.yml`, `features.yml` (81 flags), `schedule.yml`, `sidekiq.yml`, `routes.rb` (883 lines), `initializers/`, `llm.yml` | OSS | [V] |
| `db/` | `schema.rb` (version `2026_11_25_100456`); 227 migrations | OSS | [V] `db/schema.rb:13` |
| `app/javascript/` | Eleven front-end folders (§2.5) | OSS | [V] directory listing |
| `swagger/`, `docs/` | OpenAPI sources; `docs/production-reliability.md` (79 lines); upgrade notes | OSS | [V] |
| `docker/`, `docker-compose*.yaml`, `Procfile*`, `app.json`, `deployment/` | Deployment artefacts (images may include EE, §5.3) | OSS | [V] |
| `enterprise/` | 630 `.rb` files, `LICENSE`, `app/`, `config/`, `lib/`, `tasks_railtie.rb` | **[ENT — do not copy]** | [V] `find enterprise -name '*.rb'` |
| `spec/` | 714 OSS spec files | OSS | [V] |
| `spec/enterprise/` | 417 spec files | **[ENT — do not copy]** | [V] |

### 2.3 Where the logic lives

- **Models** hold most business rules. Callbacks run the message pipeline (§4.5).
- **Builders** create records from requests. `Messages::MessageBuilder` and `ContactInboxWithContactBuilder` are the main entry points.
- **Services** wrap provider calls (`app/services/whatsapp/`, `app/services/instagram/`) and status transitions. **Listeners** subscribe to dispatched events (§2.6). **Finders** implement list and message queries.
- **Policies** (Pundit) gate some actions; not every controller calls them (F6). **Presenters** build push and webhook payloads.

### 2.4 Channel types

| Class (`app/models/channel/`) | `channel_type` | Creatable via `POST /api/v1/accounts/:id/inboxes` | Notes |
|---|---|---|---|
| `WebWidget` | `web_widget` | Yes | Website live chat |
| `Api` | `api` | Yes | Custom API inbox: `webhook_url`, `secret`, `hmac_token` |
| `Email` | `email` | Yes | IMAP and SMTP |
| `Line`, `Telegram`, `Sms` | `line`, `telegram`, `sms` | Yes | Telegram bot token sits in the webhook path |
| `Whatsapp` | `whatsapp` | Yes | Providers `default` (360dialog) and `whatsapp_cloud` (`app/models/channel/whatsapp.rb:34`) |
| `Instagram` | `instagram` | **No.** OAuth only | Created in the OAuth callback (D12) |
| `FacebookPage` | `facebook_page` | **No** | Messenger and Instagram-via-Page; created through the Facebook flow |
| `TwilioSms`, `Tiktok`, `TwitterProfile` | `twilio_sms`, `tiktok`, `twitter_profile` | Not in the API allowlist | Creation paths not traced |

Allowlist: `app/controllers/api/v1/accounts/inboxes_controller.rb:106-108` is `%w[web_widget api email line telegram whatsapp sms]`. A disallowed type fails with `ActiveRecord::RecordInvalid`, rendered as 422 (note 12 §1). Enterprise adds `voice` **[ENT — do not copy]** (`enterprise/app/controllers/enterprise/api/v1/accounts/inboxes_controller.rb:60-62`).

### 2.5 JavaScript applications (`app/javascript/`)

| Folder | Purpose (note 10 §1.2) |
|---|---|
| `dashboard` | Agent single-page application (`/app/*`) |
| `widget`, `sdk` | Website chat widget and its SDK |
| `portal`, `survey` | Help Center; CSAT survey pages |
| `superadmin`, `superadmin_pages` | Super Admin console |
| `v3` | Not characterised in this pass |
| `shared`, `design-system`, `entrypoints` | Shared code, component library, bundle entry points |
| `histoire.setup.ts` | Component documentation setup (a file) |

### 2.6 Event flow

```text
inbound channel request ─► controller ─► builder / service ─► Message / Conversation save
                                                                   │ after_commit callbacks
                                                                   ▼
                                                              Dispatcher
                        ┌───────────────────────────────┴────────────────────────────────┐
                 SyncDispatcher (request thread)                        AsyncDispatcher
          ActionCableListener, AgentBotListener               EventDispatcherJob (queue: critical)
                                                               └─ 10 listeners; WebhookListener last
                                                                      └─ WebhookJob (queue: medium) per webhook
```

Evidence: `app/dispatchers/dispatcher.rb:11-22`; `app/dispatchers/async_dispatcher.rb:2-22`; `app/jobs/event_dispatcher_job.rb:1-6` (note 12 §4). The async listeners are `AutomationRuleListener`, `CampaignListener`, `CsatSurveyListener`, `HookListener`, `InstallationWebhookListener`, `NotificationListener`, `ParticipationListener`, `Conversations::UnreadCounts::Listener`, `ReportingEventListener` and `WebhookListener` (note 10 §2.5).

### 2.7 HTTP surfaces

| Surface | Path | Auth | Evidence and notes |
|---|---|---|---|
| Agent API | `/api/v1/accounts/:account_id/...` | `api_access_token` header (user token) | `config/routes.rb:48`; note 10 §6.5 |
| Platform API | `/platform/api/v1/...` | Platform app token; permissible scoping | `config/routes.rb:679`; note 12 §11 |
| Public API | `/public/api/v1/...` | Contact or inbox identity; HMAC when `hmac_mandatory` | `config/routes.rb:705`; note 10 §5.1 |
| Inbound channel webhooks | `/webhooks/instagram` (`:760-761`), `/webhooks/whatsapp/:phone_number` (`:758-759`), `/webhooks/tiktok`, `/webhooks/line/...`, `/webhooks/telegram/...`, `/webhooks/sms/...`, `/webhooks/twitter`, `/bot` (Messenger) | Per provider | note 10 §5.1, §6.2 |
| OAuth callbacks | `/instagram/callback` (`config/routes.rb:799`), `/google/callback`, `/microsoft/callback`, `/tiktok/callback`, `/notion/callback`, `/linear/callback` | Provider state | note 12 §2 |
| Installation onboarding | `/installation/onboarding` | Public while the Redis flag is set (§6.7) | note 10 §0.8 |
| Health | `GET /health` (`config/routes.rb:45`) | None | §6.8 |
| Super Admin | `/super_admin/*`; `/monitoring/sidekiq` | Devise super-admin session | note 10 §2.4 |
| Dashboard and sign-in | `/app/*`; `/auth/*` | Session or token | `config/routes.rb:27-36` |

---

## 3. Runtime and dependency picture

| Component | Version or setting | Evidence | Notes |
|---|---|---|---|
| Ruby | 3.4.13 | [V] `.ruby-version` | `docs/rails_upgrades/8_0.md` says 3.4.4; the pin governs (note 10 §10.11) |
| Rails | 8.0.5.2; `load_defaults 7.0` | [V] `Gemfile:8`; `config/application.rb:39` (note 12 §1) | Framework defaults intentionally not activated (note 10 §2.1) |
| Rails 8.0 support | Repository document gives 2026-11-07 as the end of security support for 8.0 | [V] quote from `docs/rails_upgrades/8_0.md:34`; not verified externally | As of 2026-12-02 that date has passed. Affects upgrade timing (§8 row 41) |
| Node, pnpm | Node 24.22.1; pnpm 10.x | [V] `.nvmrc`; note 10 §2.1 | |
| PostgreSQL | 16 with pgvector image | [V] `docker-compose.production.yaml:38` | Extensions `pg_stat_statements`, `pg_trgm`, `pgcrypto`, `plpgsql`, `vector` ([V] `db/schema.rb:15-19`) |
| Redis | ActionCable adapter; Sidekiq; `$alfred` pool (GlobalConfig cache, onboarding flag, locks); `$velma` pool (Rack::Attack counters); `Redis::LockManager` with 1 s default TTL | [V] note 10 §2.3; `config/cable.yml` | Redis holds the Sidekiq queues; losing Redis loses queued jobs [I] |
| Sidekiq | Concurrency 10 per process; timeout 25 s; `max_retries: 3`; 18 queues | [V] `config/sidekiq.yml` | No `strict:` option; the priority comment is unverified (note 10 §2.4) |
| Puma | `~> 7.2` | note 10 §2.1 | Web process |
| ActiveStorage | `local` default; `amazon`, `google`, `microsoft`, `s3_compatible` | [V] note 10 §2.6; `config/storage.yml` | `ACTIVE_STORAGE_SERVICE` selects the service |
| Cache | Rails default store (production cache store commented out) | [I] `config/environments/production.rb:55-56` | Per host, not Redis; used by Super Admin stats |
| Search | Basic in OSS; advanced search needs OpenSearch and enterprise **[ENT — do not copy]** | `lib/chatwoot_app.rb:50-52` | |
| Captain (AI) | Gems present; most flows premium **[ENT — do not copy]** | note 10 §2.1, §7.4 | Not used by SellerDesk |
| Mail | SMTP, or sendmail when `SMTP_ADDRESS` is blank | [V] note 10 §2.7 | |

**Process topology.** `Procfile`: `release` runs `db:chatwoot_prepare` with a 600 s statement timeout; `web` runs Puma; `worker` runs Sidekiq (note 10 §2.8). ActionCable runs inside the web process over Redis pub/sub. Scheduled jobs run in the worker through `sidekiq-cron`.

### 3.1 Scheduled jobs (selected, from `config/schedule.yml`)

| Cron | Job | Queue | Note |
|---|---|---|---|
| `* * * * *` | `Internal::DispatchConversationMonitorsJob` **[ENT — do not copy]** | `scheduled_jobs` | Conversation monitors |
| `*/5 * * * *` | `TriggerScheduledItemsJob`, which enqueues `Conversations::ReopenSnoozedConversationsJob` | `scheduled_jobs`, `low` | 3-day snooze lookback (§4.5) |
| `AUTO_RESOLVE_CRON` (default `*/5 * * * *`) | `Account::ConversationsResolutionSchedulerJob` | `scheduled_jobs` | At most 100 resolutions per account per run (§4.5) |
| `0 0 * * *` | `Internal::TriggerDailyScheduledItemsJob` (Hub check; production only) | `scheduled_jobs` | §5.4 |
| `*/1 * * * *` | `Inboxes::FetchImapEmailInboxesJob` | `scheduled_jobs` | Email channel polling |
| `*/30 * * * *` | `AutoAssignment::PeriodicAssignmentJob` | `scheduled_jobs` | |
| `0 1 * * *` | `Internal::DeleteAccountsJob` | `scheduled_jobs` | Deletes accounts marked for deletion |
| `30 22 * * *` | `Internal::RemoveStaleContactInboxesJob`, `Internal::RemoveStaleRedisKeysJob`, `Notification::RemoveOldNotificationJob` | `scheduled_jobs`, `purgable` | |
| `0 */12 * * *` | `Internal::RemoveOrphanConversationsJob` | `housekeeping` | Effect on SellerDesk-linked records not read in this pass [I] |

Evidence: `config/schedule.yml`; `app/jobs/trigger_scheduled_items_job.rb:12` (note 12 §14).

---

## 4. Domain model

### 4.1 Core tables

| Table (schema line) | Role | Tenant scope | Key columns | Constraints and notes |
|---|---|---|---|---|
| `accounts` (`db/schema.rb:66`) | Tenant root | Itself | `status` int (active 0, suspended 1); `feature_flags`; `settings`, `limits` jsonb | No FKs. Per-account sequences created by trigger, dropped on delete. [V] `db/schema.rb:1910-1915`; `app/models/account.rb:242-245` |
| `users` (`db/schema.rb:1820`) | Human and super-admin identity (STI `SuperAdmin`) | Global; no `account_id` | `pubsub_token` (unique); OTP columns encrypted | Membership via `account_users`. [V] note 01 §1.1 |
| `account_users` | Membership and role | `account_id`, `user_id` | `role` int (agent 0, administrator 1); `availability` int (online 0, offline 1, busy 2); unique (`account_id`, `user_id`) | [V] `app/models/account_user.rb:36-37`. **[ENT — do not copy]** custom role, capacity and call columns |
| `inboxes` | Container for one channel | `account_id` | `channel_id` and `channel_type` (polymorphic, no FK); `lock_to_single_conversation` (default false); `enable_auto_assignment` (default true); `allow_messages_after_resolved` (default true); `portal_id` (FK) | `belongs_to :channel` is required. [V] `app/models/inbox.rb:64` |
| `channel_*` (12 provider tables) | Channel credentials and provider identifiers | `account_id` on most | e.g. `channel_whatsapp.phone_number`, `channel_instagram.instagram_id`, `channel_facebook_pages` (`page_id`, `account_id`) | Installation-wide unique: `channel_whatsapp.phone_number` (`:810`), `channel_instagram.instagram_id` (`:696`), `channel_sms.phone_number`, `channel_api.identifier`. [V] `db/schema.rb:686-697, 796-811` |
| `contacts` (`db/schema.rb:845`) | Customer record | `account_id` | `email` (downcased); `phone_number` (E.164 check); `identifier`; `contact_type` int (visitor 0, lead 1, customer 2); `blocked` | Unique (`email`, `account_id`) and (`identifier`, `account_id`). Phone uniqueness is app-level only. [V] `app/models/contact.rb:50-56, 72` |
| `contact_inboxes` (`db/schema.rb:829`) | A contact's identity on one inbox | **No `account_id`**; scoped through `inbox` | `source_id` (NOT NULL, mutable); `pubsub_token` (unique); `hmac_verified` | Unique (`inbox_id`, `source_id`) at `:839`. [V] |
| `conversations` (`db/schema.rb:1033`) | Central entity | `account_id`, `inbox_id` | `display_id` (per account); `uuid` (unique); `status` int (open 0, resolved 1, pending 2, snoozed 3); `priority` int (low 0 to urgent 3, nullable); `waiting_since`; `last_activity_at`; `last_message_at`; `first_reply_created_at`; `snoozed_until`; `agent_last_seen_at`; `contact_last_seen_at`; `cached_label_list` | Unique (`account_id`, `display_id`) at `:1063`. [V] `app/models/conversation.rb:92-93` |
| `messages` (`db/schema.rb:1513`) | Message | `account_id`, `inbox_id`, `conversation_id` | `id` serial int4 (global); `message_type` int (incoming 0, outgoing 1, activity 2, template 3); `content_type` int (13 values); `status` int (sent 0, delivered 1, read 2, failed 3); `private`; `content` (150,000-character cap); `source_id` (text, not unique); `content_attributes` **json** (not jsonb); `additional_attributes` jsonb; `sender_type`, `sender_id` | `default_scope` orders by `created_at` ascending. No FKs. [V] `db/schema.rb:1525`; `app/models/message.rb:89, 105, 135` |
| `attachments` | Media on a message | `account_id`, `message_id` | `file_type` int (image 0 to embed 12); `external_url`; `meta` jsonb | Backed by an ActiveStorage `file`. [V] `app/models/attachment.rb:43, 48-49` |
| `labels`, `taggings`, `tags` | Label vocabulary | `labels` has `account_id`; `taggings` does not | `tags.name` unique across the installation (`db/schema.rb:1774`) | [V] note 01 §1.2 |
| `teams`, `team_members`, `inbox_members` | Routing | `teams` has `account_id`; `inbox_members` does not | | [V] note 01 §1.1 |
| `canned_responses`, `notes` | Quick replies; contact notes | `account_id` (and `contact_id` for notes) | `short_code`, `content`; `content`, `user_id` | No uniqueness index on canned responses. [V] note 01 §1.3 |
| `webhooks` | Outbound endpoints | `account_id`; nullable `inbox_id` | `url`; `subscriptions` jsonb; `secret` (`has_secure_token`) | Unique (`account_id`, `url`). Subscriptions must come from a 15-event allowlist. [V] `app/models/webhook.rb:33-36` |
| `access_tokens` | API tokens | Polymorphic owner; no `account_id` | `token` (unique) | Plaintext (§6.3). [V] `app/models/access_token.rb` |
| `platform_apps`, `platform_app_permissibles` | Platform API access | None | Polymorphic permissible | [V] note 01 §1.3 |
| `agent_bots`, `agent_bot_inboxes` | Bot integration | Nullable `account_id` | `bot_config` jsonb; `secret` | [V] note 01 §1.3 |
| Enterprise tables: SLA, custom roles, capacity, SAML, calls, campaigns, Captain, Copilot, monitors, article embeddings | Commercial features | Varies | Also `conversations.sla_policy_id` | **[ENT — do not copy]** [V] note 01 §0 |

### 4.2 Identifiers

| Identifier | Scope and type | Where it appears | Use and risk |
|---|---|---|---|
| `conversations.display_id` | Unique per account; int4 | REST `:id` in `/conversations/:display_id`; push and webhook `id`; message `conversation_id` (push, REST); `conversation.id` inside message webhooks | **The conversation key in the API.** A BEFORE INSERT trigger assigns it from `conv_dpid_seq_<account_id>` and overwrites any supplied value, so import cannot preserve numbers. [V] `db/schema.rb:1917-1922`; `app/controllers/api/v1/accounts/conversations_controller.rb:189-192` |
| `conversations.id` | Global; int4 serial | Not in REST, push or webhook conversation payloads. Appears in `Notification` `primary_actor_id` and internal `CONVERSATION_DELETED` events. [V] note 01 §2 | Not a REST key. Avoid as a SellerDesk key. |
| `conversations.uuid` | Global; unique uuid | REST conversation partial; CSAT survey links. Not in push or webhook. [V] `app/views/api/v1/conversations/partials/_conversation.json.jbuilder:44` | Optional; REST only |
| `messages.id` | Global; int4 serial | REST and webhook `id`. Addressed as a sub-resource: `conversation.messages.find(id)` (`app/controllers/api/v1/accounts/conversations/messages_controller.rb:70`) | Store as bigint. int4 ceiling is 2,147,483,647. |
| `messages.source_id` | Provider message id; text; not unique | Webhook and REST | Also the echo and loop guard (§4.5). Dedupe is app-level and racy. [V] `db/schema.rb:1545` |
| `contacts.id` | Global; int4 | REST `/contacts/:id`; webhook `id`; `meta.sender` in conversation payloads | Customer key on the Chatwoot side |
| `contact_inboxes.id` | Global | Embedded `contact_inbox` object in conversation push and webhook payloads | Channel identity key (D16) |
| `contact_inboxes.source_id` | Per inbox; mutable | Reply address for outbound sends | Not a stable key. The builder can rewrite it (F9). D16 |
| `contact_inboxes.pubsub_token` | Global; unique bearer | Embedded in conversation payloads through `contact_inbox` (S1) | Credential for an ActionCable stream. Must not be stored or forwarded. [V] note 01 §2; `app/channels/room_channel.rb:38-62` |
| `users.id`, `users.pubsub_token` | Global | REST `assignee`; agent realtime stream | `users.id` maps to SellerDesk identity (D3). `pubsub_token` is a credential. |
| API access token | `api_access_token` header; per user or platform app | Authorisation | Credential. A user token is valid for every account that user belongs to (D3). |
| Channel identifiers | `phone_number` (WhatsApp), `instagram_id`, `page_id`, SMS `phone_number`, API `identifier` | Channel records | Several are installation-wide unique (§4.7; D12, D24) |
| `contacts.identifier` | Per account; external id | Contact payloads; SDK identify; importer | Used in contact matching (§4.6) |
| `conversations.identifier` | Importer only | Not accepted by `ConversationBuilder` | Not usable through the API. [V] note 01 §2 |

### 4.3 Enumerations (integer values)

| Model.attribute | Values | Evidence and notes |
|---|---|---|
| `Conversation.status` | open 0, resolved 1, pending 2, snoozed 3 | [V] `app/models/conversation.rb:92` |
| `Conversation.priority` | low 0, medium 1, high 2, urgent 3 | [V] `app/models/conversation.rb:93` |
| `Message.message_type` | incoming 0, outgoing 1, activity 2, template 3 | [V] `app/models/message.rb:89`. Integer in REST and push; string label in webhooks (§4.4) |
| `Message.content_type` | text 0, input_text 1, input_textarea 2, input_email 3, input_select 4, cards 5, form 6, article 7, incoming_email 8, input_csat 9, integrations 10, sticker 11, voice_call 12 | [V] `app/models/message.rb:90-104` |
| `Message.status` | sent 0, delivered 1, read 2, failed 3 | [V] `app/models/message.rb:105`; transitions are forward-only except to or from `failed` (`app/services/messages/status_update_service.rb`) |
| `Attachment.file_type` | image 0, audio 1, video 2, file 3, location 4, fallback 5, share 6, story_mention 7, contact 8, ig_reel 9, ig_post 10, ig_story 11, embed 12 | [V] `app/models/attachment.rb:48-49` |
| `Contact.contact_type` | visitor 0, lead 1, customer 2 | [V] `app/models/contact.rb:72` |
| `AccountUser.role`, `AccountUser.availability` | agent 0, administrator 1; online 0, offline 1, busy 2 | [V] `app/models/account_user.rb:36-37` |
| `Inbox.sender_name_type` | friendly 0, professional 1 | [V] `app/models/inbox.rb:83` |
| `Webhook.webhook_type` | account_type 0, inbox_type 1 | [V] `app/models/webhook.rb:31` |
| `Channel::Instagram.auth_type` | `instagram_login`, `unified_login` (string-valued) | [V] `app/models/channel/instagram.rb:30` |
| `Account.status` | active 0, suspended 1 | [V] `app/models/account.rb:116` |

### 4.4 Payload shapes: REST, realtime push and webhook

This is the table that matters most for mapping. Push is the ActionCable payload. Webhook is the account webhook body.

| Field | REST agent API | Realtime push (ActionCable) | Account webhook |
|---|---|---|---|
| Conversation `id` | `display_id` (int) | `display_id` (int) | `display_id` (int) |
| Conversation global id | Absent | Absent | Absent |
| Conversation `uuid` | Present | Absent | Absent |
| `account` | `account_id` only | Absent | `account: {id, name}` |
| Inbox | `inbox_id` | `inbox_id`, `channel` (type string) | Same as push; message webhook adds `inbox: {id, name}` |
| Message direction | `message_type` int | `message_type` int | `message_type` **string** label |
| Message `status`, `content_type` | Labels (strings) | Labels (strings) [I] | Labels (strings) |
| Message to conversation | `conversation_id` = `display_id` | `conversation_id` = `display_id` | Nested `conversation` object with `id` = `display_id`; no top-level `conversation_id` |
| `echo_id` | Present in POST response only when supplied | Present on the in-memory object (sync listener only) | Absent: not persisted, and the webhook is rebuilt from a reloaded record [V] note 12 §6 |
| `content_attributes` | Persisted; any key accepted | Included whole | Included whole |
| Private notes | Visible to agents | Visible | Delivered as outgoing with `private: true` [V] `app/models/concerns/message_filter_helpers.rb:8-10` |
| Activity messages | Visible | Not evaluated [I] | Not delivered (not `webhook_sendable?`) |
| `waiting_since` | Epoch int; null serialises as 0 | `waiting_since.to_i` (0 for null) | Same as push [V] `app/presenters/conversations/event_data_presenter.rb:19` |
| `contact_inbox` | Not in conversation REST (only `meta.sender`) [V] note 01 §7.3 | Whole `ContactInbox` object, including `pubsub_token` [V] presenter line 7 | Same as push; byte-level confirmation pending S1 |
| `unread_count` | Present | Present | Present, but most events do not refresh it (§4.5) |
| Timestamps | `created_at` epoch int; `updated_at` float | Same as REST | `created_at` as a Time value (ISO-8601 string in JSON [I]) |
| Attachments | `data_url` (redirect URL), `thumb_url` | Same | Same [V] note 01 §4 |
| Channel secrets | Not evaluated in REST output [I] | None | `inbox_created` and `inbox_updated` only when `ENABLE_INBOX_EVENTS` is set; then the channel record, including secrets, is included [V] `app/models/inbox.rb:247-256`; note 12 §5g |

Sources: REST `app/views/api/v1/conversations/partials/_conversation.json.jbuilder` and `app/views/api/v1/models/_message.json.jbuilder`; push `app/presenters/conversations/event_data_presenter.rb:2-21` and `app/models/message.rb:157-167`; webhook `event_data_presenter.rb:25-30` and `app/models/message.rb:209-226`.

### 4.5 Message and conversation semantics

- **Direction and sender.** `incoming` is from the contact. `outgoing` is from an agent, a bot, an API sender or a system send. `activity` is a system line. `template` marks system-generated template messages. WhatsApp template sends arrive as `outgoing` with `additional_attributes.template_params` [I] note 01 §3. Do not map `message_type = template` to WhatsApp HSM sends.
- **Private notes** have `private = true`. They are never sent to a channel (note 12 §7) and are delivered to webhooks as outgoing (§4.4).
- **`source_id`.** For incoming messages and echoes it is the provider id. An outgoing message with a `source_id` is treated as already sent and is not re-sent (`outgoing_message_originated_from_channel?`, `app/services/base/send_on_channel_service.rb:35-50`). This applies to every `Base::SendOnChannelService` subclass, not to `Channel::Api` or `Channel::WebWidget` (note 12 §7).
- **`content_attributes`** is a json column. The REST path takes the whole nested hash (`app/builders/messages/message_builder.rb:41-49`), so any top-level key persists. Some names change behaviour: `automation_rule_id` and `external_echo` affect `human_response?` and therefore `waiting_since` (`app/models/message.rb:417-427`); `forwarded_message_id` excludes the message from human-reply logic (`message.rb:253-255`); `in_reply_to` drives threading; `translation_pending` triggers translation before send (`app/jobs/send_reply_job.rb:22`). [V] note 12 §6
- **`additional_attributes`** is dropped from REST create input (`message_builder.rb:163-177`). **`echo_id`** is an `attr_accessor` only (`app/models/message.rb:85`). [V] note 12 §6
- **Flood guard.** A message is rejected when the conversation already has at least 200 messages in the last minute (`app/models/message.rb:344-352`; `lib/limits.rb:13-15`; env `CONVERSATION_MESSAGE_PER_MINUTE_LIMIT`). [V]
- **Message windows.** `Conversations::MessageWindowService` computes the window from the last incoming message. WhatsApp 24 hours. Instagram and Messenger 24 hours, or 7 days when `ENABLE_*_CHANNEL_HUMAN_AGENT` is set. TikTok 48 hours. API inboxes use `agent_reply_time_window` (`app/services/conversations/message_window_service.rb:17-68`). Enforcement differs: a closed-window WhatsApp free-form send is marked `failed` asynchronously with `message_outside_messaging_window` (`app/services/whatsapp/send_on_whatsapp_service.rb:9-18`); Instagram is not enforced on send (`app/services/instagram/base_send_service.rb:10-15`). These are Chatwoot constants; verify Meta-facing rules with current Meta documentation. [V] note 12 §8
- **`waiting_since`** is set at creation, always, and by an incoming message when blank. It is cleared by a human outgoing reply (`app/models/message.rb:399-405`), by a bot reply unless preserved, by the first valid human reply, and by resolve through `update_column`, which skips callbacks and emits no separate event (`app/models/conversation.rb:294-300`). Templates and private notes do not clear it. [V] note 12 §9
- **`conversation_updated`** fires only when one of these keys changes: `team_id`, `assignee_id`, `assignee_agent_bot_id`, `ai_assignee_type`, `status`, `snoozed_until`, `custom_attributes`, `label_list`, `waiting_since`, `first_reply_created_at`, `priority`, or when one of two `additional_attributes` keys changes, `conversation_language` or `auto_translate_disabled` (`app/models/conversation.rb:354-372`; list at `:363-366`; constant at `:74`). `last_activity_at`, the unread count, the seen timestamps and `updated_at` do not trigger it [V] note 12 §9. **[ENT — do not copy]** The enterprise overlay adds `sla_policy_id` (`enterprise/app/models/enterprise/conversation.rb:28-30`).
- **Activity timestamps.** `last_message_at` moves only for public, non-activity messages. `last_activity_at` moves for every message. Both are monotonic (`app/models/concerns/conversation_message_activity.rb:19-40`). [V] note 01 §3
- **Auto-resolve.** One job per account with `auto_resolve_after` set runs every 5 minutes by default. Each run resolves at most 100 conversations per account (`app/jobs/conversations/resolution_job.rb:6`; `lib/limits.rb:2`). Unless `auto_resolve_ignore_waiting` is set, waiting conversations are resolved too (`resolution_job.rb:19-22`; `app/models/concerns/account_settings_schema.rb:13`). The minimum delay is 10 minutes (`lib/limits.rb:22-23`). Conversations without a contact are excluded. [V] note 12 §14
- **Snooze.** `Conversations::ReopenSnoozedConversationsJob` wakes conversations whose `snoozed_until` lies between now minus 3 days and now (`app/jobs/conversations/reopen_snoozed_conversations_job.rb:5`). A snooze older than 3 days never wakes. Whether the API accepts a past `snoozed_until` is untested [S7]. [V] note 12 §14
- **Blocked contacts.** A new conversation for a blocked contact is created `resolved` (`app/models/conversation.rb:327-328`). [V] note 01 §5

### 4.6 Contacts, channel identity and merges

| Channel | `contact_inboxes.source_id` | Evidence |
|---|---|---|
| WhatsApp | Digits-only `wa_id`, or a BSUID (a longer business-scoped identifier) | [V] `app/builders/contact_inbox_builder.rb:14-48`; `lib/regex_helper.rb:18-24` |
| SMS, Twilio SMS | E.164 phone; Twilio WhatsApp uses `whatsapp:+…` or `whatsapp:<BSUID>` | [V] `contact_inbox_builder.rb:50-59` |
| Email | Address | [V] `contact_inbox_builder.rb:31-35` |
| API, web widget | Random UUID unless supplied | [V] `contact_inbox_builder.rb:24-25` |
| Instagram | Platform-scoped sender id | [V] `app/services/instagram/webhooks_base_service.rb:14-27` |
| Facebook Page | Platform-scoped sender id (naming inferred) | [I] `app/models/channel/facebook_page.rb:41-47` |

- **Lookup order.** `ContactInboxWithContactBuilder` first finds a `contact_inbox` by `source_id` on the inbox. Otherwise it finds a contact by identifier, then email, then phone (including BR, AR and MX aliases), and for Instagram by a Facebook Page contact in the same account. A `RecordNotUnique` retries once (`app/builders/contact_inbox_with_contact_builder.rb:16-25, 67-74`). [V] note 01 §5
- **Multi-alias WhatsApp identity.** One contact can hold several `contact_inboxes` in one inbox (phone `wa_id` and BSUID aliases). A BSUID-only contact is promoted to `lead` (`app/services/whatsapp/identifier_sync_service.rb`). [V] note 01 §5
- **Merges.** `app/actions/contact_merge_action.rb` moves conversations, notes, messages and `contact_inboxes` to the base contact and destroys the merged one. `contact_merged` is not in the webhook allowlist (`app/models/webhook.rb:33-36`), so merges are invisible to webhooks and a conversation's `contact_id` can change without a webhook event. [V] note 01 §5, §10.14
- **Visibility.** `GET /contacts` hides contacts with no email, phone or identifier. Search and show do not. [V] note 12 §15
- **Profile fields.** Instagram writes `additional_attributes.social_profiles.instagram` and `social_instagram_user_name`. Any non-blank `social_*` key promotes a visitor to `lead` (`app/services/contacts/sync_attributes.rb`). [V] note 01 §5

### 4.7 Tenancy and scoping

**Enforced by the database (unique indexes).**

- Conversations (`account_id`, `display_id`) at `db/schema.rb:1063`. Contacts (`email`, `account_id`) and (`identifier`, `account_id`) at `:871-872`. Contact inboxes (`inbox_id`, `source_id`) at `:839`. Labels (`title`, `account_id`) at `:1467`; teams (`name`, `account_id`) at `:1797`; webhooks (`account_id`, `url`) at `:1871`.
- Installation-wide: `channel_whatsapp.phone_number` (`:810`), `channel_instagram.instagram_id` (`:696`), `channel_sms.phone_number`, `channel_api.identifier`, `tags.name` (`:1774`), `users.pubsub_token`, `contact_inboxes.pubsub_token`. [V] note 01 §6

**Not enforced by default.**

| Gap | Consequence | Evidence |
|---|---|---|
| No foreign keys on core tables | Integrity relies on `belongs_to` and async dependent destroy. Only `inboxes.portal_id`, `user_sessions.user_id` and ActiveStorage have FKs (plus some enterprise tables **[ENT — do not copy]**). | [V] note 01 §10.4; `db/schema.rb:1890-1909` |
| No tenant default scope | Each query scopes through `Current.account` or the account association | [V] note 01 §6 |
| `messages.source_id` not unique | Dedupe is racy and unenforced; three unscoped lookups (F8) | [V] `db/schema.rb:1545` |
| `contacts.phone_number` not unique in the database | Uniqueness is app-level only | [V] `db/schema.rb:874`; `app/models/contact.rb:54-56` |
| `taggings` has no `account_id`; `tags.name` is global | Tag isolation depends on the taggable's account | [V] note 01 §1.2 |
| Attachment size and type validation only for the web widget | Dashboard, API and channel uploads are not checked by the model | [V] `app/models/attachment.rb:187-193` |
| Unattached blob signed ids accepted by any account | `AccountBlobFinder` returns true for unattached blobs | [V] `app/finders/account_blob_finder.rb` (note 01 §4, §6) |
| `display_id` cannot be preserved on import | The trigger overwrites it | [V] `db/schema.rb:1917-1922` |
| `api_and_webhooks` always true on CE | Cloud gating is **[ENT — do not copy]** (`enterprise/app/models/enterprise/account.rb:92-96`) | [V] `app/models/account.rb:171-173` |
| Account limits are a 100,000 constant on CE | See F4 | [V] `app/models/account.rb:164-169` |

**Enforced in code.** Controllers resolve conversations with `Current.account.conversations.find_by!(display_id:)`, which returns 404 when absent (`app/controllers/concerns/request_exception_handler.rb:21-23`; note 12 §13). Contact show uses `Current.account.contacts.find` (note 12 §15).

### 4.8 Realtime authorisation (brief)

- `RoomChannel` authorises by `pubsub_token`: a contact subscription looks up a `ContactInbox`; an agent subscription looks up a `User` (`app/channels/room_channel.rb:38-62`). [V] note 01 §2
- The agent broadcast audience is the inbox members plus administrators (`app/listeners/action_cable_listener.rb:182-204`). [V] note 01 §8
- Custom-role filtering of conversation events is **[ENT — do not copy]** (`enterprise/app/listeners/enterprise/action_cable_listener.rb`; commit `279690a0de`). [V] note 01 §6

---

## 5. Editions and licensing

### 5.1 How the edition is detected and loaded

- `ChatwootApp.enterprise?` is `root.join('enterprise').exist?`, unless `DISABLE_ENTERPRISE` is set to any non-nil value, including `"false"` (`lib/chatwoot_app.rb:14-18`). [V]
- Enterprise eager-load paths, view paths and initializers are added whenever the directory exists (`config/application.rb:44-56`). **[ENT — do not copy]** The loaded files are enterprise code. [V]
- Enterprise modules attach to OSS classes through `prepend_mod_with` and `include_mod_with` (`config/initializers/01_inject_enterprise_edition_module.rb:24,40`). **[ENT — do not copy]** for the modules themselves. OSS call sites: 131 in 115 files (F3). [V]
- The same OSS class name behaves differently by edition, so every test must state its edition (note 10 §7.5). [I] for the reasoning
- The edition is reported to the Hub as `CW_EDITION` (`lib/chatwoot_hub.rb`). [V]

### 5.2 What `enterprise/` contains **[ENT — do not copy]**

| Area | Representative paths | Premium flag | Touches a SellerDesk-relevant surface? |
|---|---|---|---|
| SLA policies **[ENT — do not copy]** | `enterprise/app/models/sla_policy.rb`, `applied_sla.rb`, `sla_event.rb` | `sla` | Conversation SLA fields; not in SellerDesk P0 |
| Custom roles **[ENT — do not copy]** | `enterprise/app/models/custom_role.rb`, `enterprise/app/policies/enterprise/conversation_policy.rb` | `custom_roles` | Yes: per-role visibility of conversation events |
| Audit logs **[ENT — do not copy]** | `enterprise/app/models/enterprise/audit_log.rb` | `audit_logs` | OSS has no audit trail for configuration or agent changes (note 10 §6.6) |
| Captain AI **[ENT — do not copy]** | `enterprise/app/models/captain/*` | `captain_*` | Not used by SellerDesk |
| SAML SSO **[ENT — do not copy]** | `enterprise/app/models/account_saml_settings.rb` | `saml` | Login only |
| Agent and inbox capacity **[ENT — do not copy]** | `enterprise/app/models/agent_capacity_policy.rb`, `inbox_capacity_limit.rb` | None listed | Plan-based seat limits (§5.6) |
| Voice and calls **[ENT — do not copy]** | `enterprise/app/models/call.rb`, `enterprise/app/services/voice/*` | `channel_voice` | Adds the `voice` inbox type and `voice_call` payloads |
| Copilot **[ENT — do not copy]** | `enterprise/app/models/copilot_*.rb` | None listed | Recent commit `1d5c836c8f` adds an administrator settings page |
| Monitors, campaign analytics, advanced search, custom domains, billing and plan usage, Stripe webhooks, Hub plan sync **[ENT — do not copy]** | Under `enterprise/app/` | Various | Not in SellerDesk scope |

**Overlays that change OSS behaviour** (note 12 §16):

- `api_and_webhooks` gating on cloud: `enterprise/app/models/enterprise/account.rb:92-96` **[ENT — do not copy]**.
- Anonymous-caller reply validation on create: `enterprise/app/models/enterprise/message.rb:34-38` **[ENT — do not copy]**.
- `can_reply?` false for anonymous callers: `enterprise/app/models/enterprise/conversation.rb:22-26` **[ENT — do not copy]**.
- Inbox limit check on create: `enterprise/app/models/enterprise/concerns/inbox.rb:27-29` **[ENT — do not copy]**.

**Size.** 630 `.rb` files under `enterprise/` and 417 spec files under `spec/enterprise/` (both by `find`) **[ENT — do not copy]**. Per-area counts in note 10 §1.1 (models 73, controllers 74, services 273, jobs 78) were not re-counted.

### 5.3 How code reaches deployments

| Route | Image or tree | Includes `enterprise/`? **[ENT — do not copy]** | Evidence |
|---|---|---|---|
| `chatwoot/chatwoot:latest` | EE image built with `CW_EDITION=ee` | **Yes** | `.github/workflows/publish_ee_docker.yml:48,54` |
| `chatwoot/chatwoot:latest-ce` | CE image; CI runs `rm -rf enterprise` and `rm -rf spec/enterprise` **[ENT — do not copy]** | No | `.github/workflows/publish_foss_docker.yml:46-49,59` |
| `docker-compose.production.yaml` | Pulls `chatwoot/chatwoot:latest` (EE) | **Yes** | `docker-compose.production.yaml:5` |
| Linux installer | Clones the full repository and checks out a branch | **Yes** | `deployment/setup_20.04.sh:472-473` (note 10 §4.1) |
| Heroku | `app.json` deploys the repository | Yes | `app.json:5` (note 10 §0.1) |
| Source build | `docker/Dockerfile` has no strip step | Yes, unless removed | note 10 §0.1 |

`:latest-ce` is a floating tag. Pin a release tag or digest (D22).

### 5.4 Hub ping, telemetry and push relay

- **Daily ping.** `Internal::TriggerDailyScheduledItemsJob` enqueues `Internal::CheckNewVersionsJob` (`app/jobs/internal/trigger_daily_scheduled_items_job.rb:14-16`). That job calls `ChatwootHub.sync_with_hub` (`app/jobs/internal/check_new_versions_job.rb:5-7`), and both jobs return early outside production. It posts to `https://hub.2.chatwoot.com/ping` (`lib/chatwoot_hub.rb:3, 9-10`). [V]
- **Body.** Installation identifier, installation version, `installation_host` (the host of `FRONTEND_URL`), `installation_env` and `edition`. With telemetry enabled, it adds counts of accounts, users, inboxes, conversations and incoming and outgoing messages (`model.last&.id`). `DISABLE_TELEMETRY` removes only those metrics (`lib/chatwoot_hub.rb` `sync_with_hub`). [V] (F11)
- **No switch for the ping.** No environment variable was found that suppresses the daily ping itself [I]. Register D2 and note 12 §8.5 agree. Patch candidate D22 item 6.
- **Plan sync.** The enterprise overlay writes plan values from the Hub reply and disables premium features on the community plan. **[ENT — do not copy]** (`enterprise/app/jobs/enterprise/internal/check_new_versions_job.rb:14-15`; `enterprise/app/services/internal/reconcile_plan_config_service.rb`). [V] note 10 §0.3
- **Push relay.** `ENABLE_PUSH_RELAY_SERVER` defaults to true. Subscriptions without local Firebase credentials relay the device token and notification payload through `ChatwootHub.send_push` (`app/services/notification/push_notification_service.rb:108-121`). [V]

### 5.5 Licence terms (analysis for counsel; not legal advice)

| Source | What it says (summary) | Note |
|---|---|---|
| Root `LICENSE` (`LICENSE:1-7`) | Copyright 2017–2026 Chatwoot Inc. Three regimes: content under the `enterprise/` directory "if that directory exists" is under `enterprise/LICENSE` **[ENT — do not copy]**; third-party components keep their own licences; everything else is MIT (Expat). | [V] |
| Root `LICENSE` (MIT text, `LICENSE:9-17`) | Permits use, copying, modification, merging, publication, distribution, sublicensing and sale. Requires the copyright and permission notices in all copies or substantial portions. | [V] |
| Trademarks | The text grants no trademark right. The README says MIT. | [I] for counsel and brand review |
| `enterprise/LICENSE` **[ENT — do not copy]** (`enterprise/LICENSE:6-24`) | Production use only if the user (and any entity they represent) has agreed to the Chatwoot Subscription Terms or another agreement and holds a valid Enterprise License "for the correct number of user seats". Modification and patch publication are allowed, but Chatwoot retains rights in modifications and patches, usable only under a valid subscription. Copying and modifying for development and testing needs no subscription. Otherwise copying, merging, publishing, distributing, sublicensing and selling are forbidden. | [V] |

**Points for counsel.**

- Enterprise code running in SellerDesk production needs a subscription sized by "user seats". The licence does not define a seat for a multi-tenant product whose end users are not Chatwoot users (D2 open). **[ENT — do not copy]**
- The licence forbids porting or re-implementing enterprise behaviour outside development and testing. Reading `enterprise/` for integration points is permitted in that sense only. [I] note 10 §7.3 **[ENT — do not copy]**
- A CE-only deployment is `:latest-ce`, or a tree with `enterprise/` and `spec/enterprise/` removed (**[ENT — do not copy]** for those paths). Keep the root copyright notice when copying MIT code (D2).
- Open questions: the meaning of "user seat" in multi-tenant SaaS; whether `spec/enterprise/` is MIT or enterprise-licensed (CI removes it for CE only) **[ENT — do not copy]**; whether the Hub plan write-back has any licence relevance; whether SellerDesk's use counts as "production" use.
- Branding. Removing the widget's "powered by" text is gated by `disable_branding` **[ENT — do not copy]** (`enterprise/config/premium_features.yml:2`). The installation name and logo are configurable in OSS (note 10 §7.1).

### 5.6 Seat and plan implications

- **CE.** Agent and inbox limits are the constant 100,000 (F4). CE does not count seats. [V]
- **Platform membership.** `POST /platform/api/v1/accounts/:id/account_users` finds or initialises an `AccountUser` and sets its role. It does not go through `AgentBuilder`, which runs the agent-limit and invitation-capacity checks, so it bypasses both. [V] note 12 §11; `app/controllers/platform/api/v1/account_users_controller.rb:9-13`
- **Enterprise.** Plan-based limits are defined in `enterprise/app/models/enterprise/account/plan_usage_and_limits.rb:9, 11-20` **[ENT — do not copy]**. The enforcement path was not traced (note 10 §10.5).
- **Consequence.** No CE-side seat control exists, and Platform API membership is not a licence control. [V] (bears on D2 and D3)

### 5.7 Edition differences that affect SellerDesk

| Behaviour | CE (OSS) | Enterprise **[ENT — do not copy]** | Evidence |
|---|---|---|---|
| Inbox types on API create | Seven types (§2.4) | Adds `voice` | `app/controllers/api/v1/accounts/inboxes_controller.rb:106-108`; **[ENT — do not copy]** `enterprise/app/controllers/enterprise/api/v1/accounts/inboxes_controller.rb:60-62` |
| Webhook gating | Always on | Cloud: plan feature `api_and_webhooks`; self-hosted: on | `app/models/account.rb:171-173`; **[ENT — do not copy]** `enterprise/app/models/enterprise/account.rb:92-96` |
| Anonymous-caller messages | No overlay | Create validation; `can_reply?` false | **[ENT — do not copy]** `enterprise/app/models/enterprise/message.rb:34-38`; `enterprise/app/models/enterprise/conversation.rb:22-26` |
| `conversation_updated` keys | 11 keys, plus two `additional_attributes` keys | Adds `sla_policy_id` and call attributes | `app/models/conversation.rb:363-366`; **[ENT — do not copy]** `enterprise/app/models/enterprise/conversation.rb:28-37` |
| Search | Basic | Advanced search needs `OPENSEARCH_URL` | `lib/chatwoot_app.rb:50-52` **[ENT — do not copy]** for the advanced gate |
| Scheduler | Auto-resolve and snooze | Adds Captain resolution, SLA and campaign recovery | note 12 §14; **[ENT — do not copy]** `enterprise/app/jobs/enterprise/account/conversations_resolution_scheduler_job.rb:2-14` |
| Conversation visibility by role | Inbox members and administrators | Custom-role filtering **[ENT — do not copy]** | §4.8 |

---

## 6. Configuration and operations

### 6.1 Configuration sources and traps

- **Three sources.** ENV is read on each boot. SEED keys go through `GlobalConfigService.load`: the env value is copied into `installation_configs` on first read, and later env changes are ignored. DB keys are edited in Super Admin or written directly. [V] `lib/global_config_service.rb:2-16` (F12)
- **`false` is preserved.** `return config if config.present? || config == false` (`lib/global_config_service.rb`). [V]
- **Cache.** `GlobalConfig.get_value` reads Redis `V1:GLOBAL_CONFIG:<KEY>` (TTL one day), then the database. [V] `lib/global_config.rb` (`DEFAULT_EXPIRY = 1.day`)
- **Whole-keyspace scan on write.** `GlobalConfig.clear_cache` runs `SCAN MATCH V1:GLOBAL_CONFIG:*` with count 1000 across the Redis keyspace, after every `InstallationConfig` commit (`app/models/installation_config.rb:53, 77-78`). Each configuration write is therefore a keyspace scan. [V]
- **`WEBHOOK_TIMEOUT` is DB-only.** It is read through `GlobalConfig.get_value`, default 5 seconds (`lib/webhooks/trigger.rb:118-123`). The environment variable of the same name has no effect (note 10 §3.1). [V]
- **`FRONTEND_URL` is read two ways.** OSS uses `ENV.fetch` for OAuth redirect URIs, mail links and `default_url_options`. The enterprise SAML and Google paths use `GlobalConfigService` **[ENT — do not copy]** (`enterprise/config/initializers/omniauth_saml.rb:31`). Changing the domain means updating both. [V] note 10 §3.1
- **Reconciliation.** `ConfigLoader` reconciles `config/installation_config.yml` and `config/features.yml` on migrate and on seed. The default `reconcile_only_new` mode leaves existing values alone (`lib/config_loader.rb`). [V] note 10 §3.1
- **Locked keys** (`locked: true` is the default when absent) are hidden from Super Admin (`config/installation_config.yml:10-11`). **Restart-required keys:** CAPTAIN model keys, `LANGFUSE_*`, `OTEL_PROVIDER` (`app/models/installation_config.rb:13-19`). [V]
- **Notable defaults** (`config/installation_config.yml`). `ENABLE_ACCOUNT_SIGNUP` false; `WEBHOOK_TIMEOUT` 5; `MAXIMUM_FILE_UPLOAD_SIZE` 40 MB; `INSTAGRAM_LOGIN_METHOD` `instagram_login`; `INSTALLATION_PRICING_PLAN` `community`; `DISABLE_META_INBOX_CREATION` and `DISABLE_META_MESSAGE_SENDING` both true (`:283-294`). Note 10 §3.2 says the UI applies the Meta flags only on Chatwoot Cloud and the backend does not enforce them; not re-checked here. [V] for the defaults

### 6.2 Environment variable names by purpose

Names only. Defaults come from code. "Referencing files" counts how many files under `app/`, `config/`, `lib/` or `enterprise/` mention the name (checked in this pass). No values are given.

| Purpose | Names | Notes |
|---|---|---|
| URLs and process | `FRONTEND_URL` (62 referencing files), `PORT`, `RAILS_MAX_THREADS` (5), `WEB_CONCURRENCY` (0), `SIDEKIQ_CONCURRENCY` (10), `FORCE_SSL` (false), `LOG_LEVEL`, `RAILS_LOG_TO_STDOUT`, `DEFAULT_LOCALE`, `INSTALLATION_ENV`, `CW_EDITION` | `SECRET_KEY_BASE` is required by Rails and is not referenced in `app`, `config` or `lib` [V grep; [I] Rails default] |
| Database | `POSTGRES_HOST` (localhost), `POSTGRES_PORT` (5432), `POSTGRES_DATABASE`, `POSTGRES_USERNAME`, `POSTGRES_PASSWORD`, `POSTGRES_STATEMENT_TIMEOUT` (14 s), `DB_POOL_REAPING_FREQUENCY` (30) | Production has non-empty fallback values for name, user and password (`config/database.yml:29-31`). Set all three explicitly. Values are not reproduced here. |
| Redis | `REDIS_URL`, `REDIS_PASSWORD`, `REDIS_SENTINELS`, `REDIS_SENTINEL_MASTER_NAME`, `REDIS_SENTINEL_PASSWORD`, `REDIS_OPENSSL_VERIFY_MODE` (`none` disables peer verification), `REDIS_DISABLE_CLIENT_COMMAND`, `REDIS_ALFRED_SIZE` (5), `REDIS_VELMA_SIZE` (10) | [V] note 10 §2.3 |
| Encryption | `ACTIVE_RECORD_ENCRYPTION_PRIMARY_KEY`, `ACTIVE_RECORD_ENCRYPTION_DETERMINISTIC_KEY`, `ACTIVE_RECORD_ENCRYPTION_KEY_DERIVATION_SALT` | `config/application.rb:107-115`; see §6.3 |
| Mail | `SMTP_ADDRESS` (blank selects sendmail), `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_AUTHENTICATION`, `SMTP_DOMAIN`, `SMTP_ENABLE_STARTTLS_AUTO`, `SMTP_OPENSSL_VERIFY_MODE`, `MAILER_SENDER_EMAIL`, `MAILER_INBOUND_EMAIL_DOMAIN`, `RAILS_INBOUND_EMAIL_SERVICE` (`relay`) | `SMTP_ADDRESS` referenced in 2 files [V] note 10 §2.7 |
| Storage | `ACTIVE_STORAGE_SERVICE` (`local`), `S3_BUCKET_NAME`, `AWS_*`, `STORAGE_ENDPOINT`, `STORAGE_FORCE_PATH_STYLE`, `STORAGE_*`, `GCS_*`, `AZURE_STORAGE_*` | [V] note 10 §2.6 |
| Rate limit and SSRF | `ENABLE_RACK_ATTACK` (Boolean cast; production only), `RACK_ATTACK_LIMIT` (3000), `RACK_ATTACK_ALLOWED_IPS`, `SAFE_FETCH_ALLOW_PRIVATE_NETWORK` (Boolean cast; default false; global), `ENABLE_RACK_ATTACK_WIDGET_*`, `RATE_LIMIT_*` | Each of the first three referenced in one file |
| Meta, Instagram, WhatsApp (mostly SEED) | `FB_APP_ID`, `FB_APP_SECRET`, `FB_VERIFY_TOKEN`, `IG_VERIFY_TOKEN`, `INSTAGRAM_LOGIN_METHOD`, `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_UNIFIED_APP_*`, `INSTAGRAM_CONFIGURATION_ID`, `INSTAGRAM_VERIFY_TOKEN`, `INSTAGRAM_API_VERSION`, `WHATSAPP_APP_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_CONFIGURATION_ID`, `WHATSAPP_API_VERSION` | First read copies the env value into the database; rotate in Super Admin (D12). [V] `lib/global_config_service.rb` |
| Inbox events and webhooks | `ENABLE_INBOX_EVENTS` (blank means off), `WEBHOOK_TIMEOUT` (DB only; env ignored) | `ENABLE_INBOX_EVENTS` referenced in 3 files [V] `app/models/inbox.rb` |
| Telemetry, edition, push | `DISABLE_TELEMETRY`, `DISABLE_ENTERPRISE` (any non-nil value), `ENABLE_PUSH_RELAY_SERVER` (default true), `FIREBASE_*`, `VAPID_*` | `DISABLE_TELEMETRY` does not stop the ping (§5.4) |
| Conversation limits | `CONVERSATION_MESSAGE_PER_MINUTE_LIMIT` (200), `CONVERSATION_RESULTS_PER_PAGE` (25), `AUTO_RESOLVE_CRON` (`*/5 * * * *`), `AUTO_RESOLVE_MIN_MINUTES` (10), `SEARCH_TIME_RANGE_LIMIT_DAYS` (90) | [V] `lib/limits.rb`; `app/finders/conversation_finder.rb:197`; `config/schedule.yml` |
| Sessions and API | `MAX_USER_SESSIONS` (25), `ENABLE_API_CORS` (false), `CW_API_ONLY_SERVER` (false), `ENABLE_ACCOUNT_SIGNUP` (SEED; false) | [V] note 10 §3.3, §6.5 |
| Observability | `SENTRY_DSN`, `DD_TRACE_AGENT_URL`, `NEW_RELIC_LICENSE_KEY`, `ELASTIC_APM_SECRET_TOKEN`, `SCOUT_KEY`, `JUDOSCALE_URL`, `ENABLE_SIDEKIQ_CLOUDWATCH`, `IP_LOOKUP_API_KEY` | Each loads only when present (`config/application.rb:15-34`) |
| AI **[ENT — do not copy]** for most flows | `CAPTAIN_OPEN_AI_*`, `CAPTAIN_OPENROUTER_*`, `CAPTAIN_FIRECRAWL_API_KEY`, `OTEL_PROVIDER`, `LANGFUSE_*` | Captain is premium (note 10 §7.4) |
| Search **[ENT — do not copy]** | `OPENSEARCH_URL`, `OPENSEARCH_API_KEY`, `OPENSEARCH_AWS_*` | Advanced search needs enterprise and `OPENSEARCH_URL` (`lib/chatwoot_app.rb:50-52`) |
| Onboarding | Redis key `CHATWOOT_INSTALLATION_ONBOARDING` (not an environment variable) | §6.7 |

### 6.3 Encryption

| Data | Encrypted when | Evidence |
|---|---|---|
| Channel tokens and secrets (Instagram `access_token`, WhatsApp `business_management_token`, Telegram `bot_token`, Twilio `auth_token`, Facebook page tokens, TikTok, Twitter, email passwords, LINE) | Only when all three `ACTIVE_RECORD_ENCRYPTION_*` keys are present | `config/application.rb:107-115`; `app/models/channel/*.rb` (note 10 §6.4) |
| Webhook and API channel secrets | Only when configured | `app/models/concerns/webhook_secretable.rb:6` (note 10 §6.4) |
| `installation_configs` values (`FB_APP_SECRET`, `WHATSAPP_APP_SECRET`, `INSTAGRAM_*_SECRET` and others) | Never; no `encrypts` call | `app/models/installation_config.rb` (note 10 §6.4) |
| `AccessToken.token` (API tokens) | Never | `app/models/access_token.rb` (note 10 §6.4) |
| User OTP secrets and backup codes | Always; MFA is disabled without the keys | `app/models/user.rb:84-85`; `config/application.rb:117-119` |
| Legacy plaintext | Still readable (`support_unencrypted_data = true`) | `config/application.rb:86` (note 10 §6.4) |

**Finding.** Encryption fails open. When the keys are absent, `encryption_configured?` returns false and tokens are stored in plaintext without raising (`config/application.rb:107-115`). This bears on D15's "set all three keys on day one". [V]

### 6.4 Rack::Attack

- **Enabled only in production.** `Rack::Attack.enabled` is `Rails.env.production?` combined with a Boolean cast of `ENABLE_RACK_ATTACK` (default true). Setting it false disables it in production (`config/initializers/rack_attack.rb:455`). [V] (F2)
- **Main throttle.** `req/ip` allows `RACK_ATTACK_LIMIT` requests per minute (default 3000) per client IP. It is keyed on IP, not token, and applies to `/api/*` (`config/initializers/rack_attack.rb:144`). [V]
- **Allowlist.** `127.0.0.1` and `::1` are always allowed. `RACK_ATTACK_ALLOWED_IPS` adds a comma-separated list, matched on `remote_ip` (`config/initializers/rack_attack.rb:24-31, 122`). `/health` is safelisted (note 12 §10). [V]
- **Other throttles.** Login, password reset, MFA, account creation, widget and some API routes (note 10 §6.3). Counters live in Redis `$velma`. [V] note 12 §10
- **Consequence.** All SellerDesk backend traffic from one egress IP shares one bucket of 3,000 requests per minute, about 50 per second (note 12 §10). D6 and D15 address this.

### 6.5 SSRF and outbound fetches

- **Default.** `SafeFetch` routes outbound requests through `SsrfFilter` and blocks private, loopback and metadata destinations. Specs assert this (`spec/lib/safe_fetch_spec.rb:212-233`; note 10 §5.3). [V]
- **Global relaxation.** `SAFE_FETCH_ALLOW_PRIVATE_NETWORK` (Boolean cast, default false) switches every `SafeFetch` caller, including webhooks, Twilio media and branding, to a path with no blocklist. There is no per-URL allowlist (`lib/safe_fetch.rb:36-38`; note 10 §0.6). [V]
- **Timeouts and size.** Webhook open and read timeouts are `WEBHOOK_TIMEOUT`. The body cap is `MAXIMUM_FILE_UPLOAD_SIZE` (note 10 §5.3). Non-2xx responses raise `SafeFetch::HttpError` (note 12 §4). [V]

### 6.6 Webhook delivery semantics (operator view)

- **Signature.** `X-Chatwoot-Signature: sha256=` plus HMAC-SHA256 over `"<timestamp>.<raw body>"` with the per-webhook secret. `X-Chatwoot-Timestamp` is unix seconds. `X-Chatwoot-Delivery` is one id per event per endpoint (F1). The signature header is sent whenever a secret is present, and webhooks always have one. [V] `lib/webhooks/trigger.rb:54-63`; `app/listeners/webhook_listener.rb:142`
- **Timeout.** `WEBHOOK_TIMEOUT` applies to open and read. [V] `lib/webhooks/trigger.rb:118-123`
- **No HTTP retry.** `Webhooks::Trigger#execute` rescues `StandardError` and logs it. Only agent-bot 429 and 500 responses are re-raised, so account webhooks take the log-only path (`lib/webhooks/trigger.rb:26-38`). [V] note 12 §4
- **API-inbox side effect.** For API-inbox webhooks only, a failed `message_created` or `message_updated` marks the message `failed` (`lib/webhooks/trigger.rb:65-102`). [V] note 10 §0.5
- **No delivery log.** Deliveries are not persisted, so there is no audit trail to query (note 10 §6.6). [V]
- **Two async hops.** `EventDispatcherJob` on `critical`, then `WebhookJob` on `medium`. Payloads are rebuilt at job run time, not at event time (note 12 §4). [V]

### 6.7 Onboarding and bootstrap

- Production seeds set the Redis flag `CHATWOOT_INSTALLATION_ONBOARDING` (`db/seeds.rb:6-10`). While it is set, `POST /installation/onboarding` creates the first account and a super admin with no other authentication (note 10 §0.8). [V]
- The web onboarding path deletes the flag. A `rails runner` bootstrap does not, so the flag must be deleted explicitly or the public form stays open (note 10 §3.4). [V] code path; [I] runtime effect
- Bootstrap entry point: `db:chatwoot_prepare` loads the schema on a fresh database, runs seeds and migrates (`lib/tasks/db_enhancements.rake:17-33`; note 10 §3.4). Development seed data is skipped in production. [V]

### 6.8 Health and observability

- `GET /health` returns `{"status":"woot"}`. It is liveness only, with no database or Redis check (`app/controllers/health_controller.rb`; `config/routes.rb:45`; note 10 §4.3). [V]
- `sidekiq_alive` is in the Gemfile with no configuration [NF]. No Prometheus or StatsD endpoint was found [NF].
- Sidekiq Web UI is mounted at `/monitoring/sidekiq` behind super-admin authentication (note 10 §2.4). Logs are JSON in production with `request_id` tags; Rack::Attack logs blocked requests with `remote_ip` (note 10 §4.8). [V]

### 6.9 Deployment shapes

| Shape | Components | Notes | Evidence |
|---|---|---|---|
| Docker Compose (production) | `rails`, `sidekiq`, `postgres` (pgvector pg16), `redis`; image `chatwoot/chatwoot:latest` **[ENT — do not copy]** (EE) | Ports bound to `127.0.0.1`; `storage_data` volume at `/app/storage` | `docker-compose.production.yaml` [V] |
| Heroku | `web` and `worker` formations; `Procfile` | `app.json` still names `SECRET_TOKEN`, which no code reads | `app.json`, `Procfile` [V] note 10 §3.3 |
| Linux single host | `cwctl` installer; Postgres 16 with pgvector; Redis; nginx; certbot; systemd units `chatwoot-web.1`, `chatwoot-worker.1` | Clones the full repository, including `enterprise/` **[ENT — do not copy]** | `deployment/setup_20.04.sh` [V] note 10 §4.1 |
| Kubernetes | Helm chart referenced in README | Not in checkout [NF] | note 10 §4.1 |

### 6.10 Backup, restore and sizing

- **Runbook.** No backup or restore procedure in the repository [NF] (note 10 §4.7).
- **State to back up.** PostgreSQL; ActiveStorage (local volume or object storage); Redis (queued Sidekiq jobs, rate-limit counters, onboarding flag; otherwise rebuildable) [I]; and `ACTIVE_RECORD_ENCRYPTION_*` with `SECRET_KEY_BASE`, because encrypted columns cannot be read without them [I].
- **Sizing.** No guidance was found [NF]. The knobs are `WEB_CONCURRENCY`, `RAILS_MAX_THREADS`, `SIDEKIQ_CONCURRENCY`, `REDIS_ALFRED_SIZE` and `REDIS_VELMA_SIZE`. Postgres connections are roughly processes times pool size [I].

### 6.11 Upgrade strategy

- **Releases.** Tags `vX.Y.Z`; latest `v4.20.2`, matching `config/app.yml`. Default branch `develop`; release branch `master`. Images are built on pushes and tags (note 10 §8.1; `publish_*` workflows). [V]
- **Release notes.** No release notes or CHANGELOG in the checkout [NF]; the upgrade diff must be read from git.
- **Migrations.** 227 files; latest `20261125100456` (`db/schema.rb:13`). Triggers are managed with `hairtrigger`; the schema dumper is custom (note 10 §8.2). [V]
- **Rails.** Pinned to 8.0.5.2 with `load_defaults 7.0`. Upgrade notes exist for 7.2 and 8.0, and an 8.1 assessment exists (`docs/rails_upgrade_assessment.md`). [V] note 10 §2.1, §8.1
- **Pinning.** Pin a release tag or image digest, not `develop` or `latest` (D22). Commit lockfiles only in a controlled fork (note 10 §8.3).
- **Before each upgrade.** Read the diffs of `config/`, `db/migrate/`, `swagger/`, `app/controllers/{platform,public,api}`, `lib/webhooks/`, `lib/safe_fetch*`, `config/installation_config.yml`, `config/features.yml`, and the enterprise `premium_*.yml` files **[ENT — do not copy]** (note 10 §8.3).
- **Contract tests.** Note 10 §8.4 lists ten, covering the Platform API, agent API, public API, webhook envelope and failure behaviour, Meta webhook verification, OAuth redirect URIs, rate limits, `/health` and OpenAPI. Register G0 covers part of this.
- **Patch candidates.** See F13 and D22.

---

## 7. docs/production-reliability.md, section by section

`docs/production-reliability.md` is 79 lines. It is a review discipline, not runtime configuration (note 10 §9). Note 10 §9 recommends applying sections 3, 5 and 6 to the webhook receiver and the Platform API client, and section 7 to the Chatwoot upgrade and the onboarding flag.

| § | Title | What it requires | Use for SellerDesk |
|---|---|---|---|
| 1 | Trace the behaviour that will run | Name the changed contract; follow entry points, source of truth, side effects and consumers, including enterprise overlays **[ENT — do not copy]**; inspect old helpers reached by new defaults; preserve legacy configurations; carry deferred concerns through stacked PRs | Apply to every Chatwoot contract and to each upgrade |
| 2 | Keep reads and disabled features inexpensive | Distinguish `false` from missing; test configured, disabled and absent values with warm and cold cache; reads must not write or invalidate shared caches; inspect disabled paths through serialisers, callbacks and jobs | `clear_cache` is a keyspace scan on every config write (§6.1); check every disabled-flag path |
| 3 | Bound work and contention | Estimate events per second times recipients times work times retry multiplier; Redis `SCAN` is not bounded by prefix; invalidation plus refetch can loop; include provider callbacks and frontend refreshes in fanout; never hold DB rows or connections across network calls | Bounds the receiver, the reconciler budget (D6) and the Platform client |
| 4 | Validate database behaviour at scale | Inspect the generated query and index column order per role; use representative tenant size and skew; use plans and timings; verify identity uniqueness scope and migration backfills | Message cursor and `updated_within` queries (note 12 §12; S13) |
| 5 | Test temporal state and recovery | Review failure, success, failure sequences; a refreshed token must equal the new token; bound scheduled wakeups per item; jitter spreads work but does not deduplicate | Snooze lookback and auto-resolve cap (§4.5); token rotation |
| 6 | Exercise real boundaries and clients | Send real request formats through middleware; distinguish issuance, enqueue, provider acceptance, delivery and use; test authentic provider payload variants and real redirects; test frontend loading, error and empty states | Webhook signature vectors; Instagram landing redirect (S9, S11) |
| 7 | Include existing state in rollout and rollback | Identify the affected population and cold-start cases; record what disabling stops; name cleanup and backfill, including lookback limits; code rollback does not repair state written by the previous version | Chatwoot upgrade; onboarding flag; webhook outage recovery (D6 mode 4) |
| 8 | Close findings with evidence | Record scenario, reviewed commit, disposition (Fixed, Not applicable, Accepted risk, Open) and evidence; recheck when the head changes; a resolved thread is not proof | The register's spike evidence and gate discipline (register §5) |

---

## 8. Implications for SellerDesk

Factual consequences only. Each row names the decision or spike it bears on. None of the rows is a new decision.

| # | Fact (section) | Bears on | Consequence |
|---|---|---|---|
| 1 | Conversation key is (`account_id`, `display_id`). `display_id` is trigger-assigned and cannot be preserved on import. The global `conversations.id` is not in normal payloads (§4.2, §4.7). | D3, D4 | A mapping stores the Chatwoot account id with `display_id`. The global id is not usable as a key. |
| 2 | `message_type` is an int in REST and push, and a string label in webhooks. `status` and `content_type` are labels in webhooks (§4.4). | D5, D14 | Webhook mapping must parse labels. REST, push and webhook shapes need separate contract tests (G0). |
| 3 | `echo_id` is not persisted and is absent from webhooks. `content_attributes` accepts any key and round-trips into `message_created` (§4.4, §4.5). | D14; S15 | The correlation key must sit in `content_attributes`. The reserved names in §4.5 must not be reused. |
| 4 | A non-empty `source_id` on an outgoing message suppresses the provider send for WhatsApp, Instagram, Facebook and others (§4.5). | D14 | Never set `source_id` on outbound creates. |
| 5 | Liquid renders in the model for outgoing and template messages, including API sends. Syntax errors leave content unrendered (F5). | D14; S16 | Escaping must be tested on malformed as well as valid template syntax. |
| 6 | Flood guard: 200 messages per conversation per minute (§4.5). | D14; S10 | Bulk writes need a typed error path. |
| 7 | Private notes arrive in webhooks as outgoing with `private: true`. Activity messages do not arrive (§4.4). | D5 item 9 | Private-note handling must rely on the `private` flag, not on message type. |
| 8 | Conversation and message payloads embed the whole `contact_inbox`, including `pubsub_token`. `ENABLE_INBOX_EVENTS` adds channel secrets to `inbox_*` events (§4.4, §6.2). | D5, D15; S1, S2 | Redact before persisting. The code path is confirmed; byte-level confirmation waits for S1. |
| 9 | Account webhooks: no HTTP retry, two async hops, payloads rebuilt at job time, one delivery id per enqueue per endpoint (§6.6, F1). | D5, D6; S3, S4, S14 | Durable receipt and reconciliation are required. The delivery id cannot serve as a dedupe key. |
| 10 | No sequence or version field was found in the presenter, trigger or message builder code. The ordering signals are timestamps only (`created_at`, `updated_at`, `last_activity_at`, `timestamp`), at mixed precision (integer seconds or float). `waiting_since` and `unread_count` can be stale between events (§4.4, §4.5). | D5, D8, D9 | Ordering must come from timestamps and reconciliation, not arrival order. |
| 11 | `conversation_updated` fires only for a fixed key list. `last_activity_at`, unread and seen timestamps are excluded (§4.5). | D6, D8 | Unread and activity projections need reconciliation. The register already treats unread as SellerDesk-owned. |
| 12 | `agent_last_seen_at` is one shared cursor with a one-hour throttle. Unread moves it backwards for every agent, silently (F7). | D8 | Chatwoot seen-state cannot drive per-member unread. This matches D8. |
| 13 | The message REST API has no `show` route and no changed-since filter. `message_updated` carries no `changed_attributes` (note 12 plan-breaker 1). | D6, D14 | Status changes need periodic re-reads of message windows. |
| 14 | `updated_within` is unpaginated. The default conversation status filter is `open` (note 12 §12). | D6 | Reconciliation must use paginated listing. Do not use `updated_within` at scale. |
| 15 | Message windows: latest 20, before 20, after 100, between 1,000, using an id cursor with `created_at` ordering (note 12 §12). | D6; S13 | Window sizes and ordering need `EXPLAIN` evidence on a production-sized replica (S13). |
| 16 | Auto-resolve runs every 5 minutes, at most 100 per account per run. The default also resolves waiting conversations (§4.5). | D9, D21 | Resolution can change under SellerDesk. D21 pins auto-resolve settings. The reconciler must tolerate bulk resolution. |
| 17 | Snooze wake-up has a 3-day lookback (§4.5). | D9, D10; S7 | Older snoozes stay snoozed. S7 must confirm before snooze drives Needs Action. |
| 18 | `waiting_since` serialises null as 0, is cleared silently on resolve, and is not cleared by templates (§4.5). | D9 | Chatwoot `waiting_since` remains a cross-check only, as the register says. |
| 19 | The Instagram window is advertised (`can_reply`) but not enforced on send. WhatsApp is enforced asynchronously with an ingestion-time clock (§4.5). | D11 | SellerDesk must enforce windows before calling Chatwoot. Verify Meta's rules with current Meta documentation. |
| 20 | Instagram `instagram_login` creates the channel and inbox in the OAuth callback, then redirects to fixed dashboard paths on the `FRONTEND_URL` host. There is no return-URL parameter (note 12 §2). | D12; S9, S11 | The landing path is the only point to rewrite. `unified_login` uses a pending connection instead. |
| 21 | WhatsApp create accepts any `provider_config` key, including `source`. `source = embedded_signup` skips the app-secret check and automatic webhook setup. Meta validation runs on create. A webhook failure does not fail the create (note 12 §3). | D12; S5, S6 | Keep `source` unset on manual creates. Treat a 201 as not proof that the webhook is registered. |
| 22 | Platform user creation returns `access_token` and sends no email. Platform membership bypasses the agent-limit and invitation checks (note 12 §11; §5.6). | D2, D3 | The token is retrievable through `show` and the token endpoint, so store it encrypted. Platform membership is not a licence control. |
| 23 | App secrets are installation-wide SEED values (§6.1). `phone_number` and `instagram_id` are unique across the installation (§4.7). Secret rotation happens in Super Admin, not through env (`lib/global_config_service.rb`). | D12, D24 | One Meta app serves all SellerDesk workspaces. One number or Instagram account belongs to one installation inbox. Verify Meta rules with current Meta documentation. |
| 24 | `data_url` is a redirect URL. Instagram incoming media are expiring CDN URLs. Attachment validation applies only to the widget. Unattached blob ids are accepted across accounts (§4.5, §4.7). | D13 | SellerDesk must validate size and type itself, and copy media at ingest. |
| 25 | `GET /contacts` hides contacts with no email, phone or identifier. Show and search do not. Merges are not webhook events (§4.6). | D16 | SellerDesk must not rely on Chatwoot contact lists for completeness, and must reconcile merges. |
| 26 | `tags.name` is unique across the installation. `taggings` has no `account_id` (§4.7). | D16 | Customer tags stay SellerDesk-native, as D16 states. Do not rely on Chatwoot tag names for isolation. |
| 27 | Canned responses: the controller makes no `authorize` call, and there is no policy file (F6). | D3, D17 | SellerDesk must enforce RBAC for canned responses. |
| 28 | Unscoped `Message.find_by(source_id:)` on three channel paths (F8). | D5, D14 | A cross-account collision on one provider id is possible in principle [I]. SellerDesk dedupe must be tenant-scoped. |
| 29 | Encryption fails open to plaintext when the three keys are absent (§6.3). | D15 | Verify the keys at bootstrap. Chatwoot does not raise an error. |
| 30 | Rack::Attack is production-only, keyed by IP, 3,000 per minute, with an env allowlist (§6.4). | D6, D15 | One SellerDesk egress IP shares its bucket with all tenants. Allowlist the IP or raise the limit, and budget the D6 calls. |
| 31 | SafeFetch blocks private destinations by default. `SAFE_FETCH_ALLOW_PRIVATE_NETWORK` is global (§6.5). | D15; D22 item 2 | Development receivers need a tunnel or the global flag. A per-URL allowlist is a patch candidate. |
| 32 | The onboarding endpoint is public while the Redis flag is set. The runner bootstrap does not clear the flag (§6.7). | D15; D22 item 4 | Clear the flag during bootstrap and firewall the path. |
| 33 | Redis is a Chatwoot dependency regardless of SellerDesk's stack: Sidekiq, ActionCable, rate-limit counters and the GlobalConfig cache. Queued jobs are lost if Redis is lost [I] (§3). | D20, D6 | SellerDesk's "no Redis or BullMQ in MVP" choice does not remove Redis from the deployment. Chatwoot's queued `SendReplyJob` and `WebhookJob` are at risk on Redis loss. |
| 34 | Sidekiq concurrency is 10 per process. Queues have no `strict` flag. The priority comment is unverified (§3). | D20 | Do not rely on queue priority for Chatwoot send latency without a spike. |
| 35 | The Hub ping runs daily in production and posts the `FRONTEND_URL` host and the edition. `DISABLE_TELEMETRY` removes metrics only (§5.4; F11). | D2; D22 item 6 | A CE deployment still contacts `hub.2.chatwoot.com`. Disabling it needs a patch or a network policy. |
| 36 | Push relay is on by default for subscriptions without local Firebase credentials (§5.4). | D15 | Applies to Chatwoot's own notification subscriptions. SellerDesk's push (P1) is outside this document. |
| 37 | Account limits are 100,000 on CE. Plan limits are **[ENT — do not copy]** (F4). | D2 | SellerDesk enforces its own plan limits, as D2 states. |
| 38 | Compose and Heroku default to the EE image or the full repository. `:latest-ce` floats (§5.3). | D2; D22 | Pin a CE tag or digest. Build without `enterprise/` **[ENT — do not copy]**. |
| 39 | Edition is directory presence. `DISABLE_ENTERPRISE` is not a CE equivalent (§5.1; F14). | D2; S17 | S17 must test a tree without `enterprise/` **[ENT — do not copy]**, not an environment flag. |
| 40 | `enterprise/LICENSE` **[ENT — do not copy]** permits production use only with a seat-sized subscription. MIT parts require notice retention (§5.5). | D2 | Counsel must decide before any enterprise code runs. The register already blocks on this. |
| 41 | The Rails 8.0 end-of-support date (2026-11-07) is a repository claim, not verified externally, and as of 2026-12-02 it has already passed (§3). Each upgrade needs a schema and trigger diff, plus contract tests, across 227 migrations and `hairtrigger` triggers (§6.11). | D22; G0 | The framework is past its stated support date. The upgrade path is for the register to decide. |
| 42 | Note 01 §9 suggests subscribing to `inbox_updated` (F10). | D5 | D5 governs. Note 01 is not an input to design. |

---

## 9. Evidence index

Paths are relative to the Chatwoot checkout unless absolute. Enterprise entries are marked.

**Chatwoot: edition, configuration, runtime**

- `lib/chatwoot_app.rb:10-18, 50-52`: `max_limit`; `enterprise?`; advanced-search gate **[ENT — do not copy]**.
- `config/application.rb:39, 44-56, 86, 107-119`: load defaults; enterprise paths **[ENT — do not copy]**; legacy plaintext; encryption keys; MFA.
- `config/initializers/01_inject_enterprise_edition_module.rb:24,40`: `prepend_mod_with` and `include_mod_with` definitions (OSS).
- `config/installation_config.yml:10-11, 283-294, 564-572`; `config/features.yml`; `config/schedule.yml`; `config/sidekiq.yml`.
- `config/routes.rb:27-36, 45, 48, 679, 705, 758-761, 799`.
- `config/initializers/rack_attack.rb:24-31, 122, 144, 455`.
- `lib/global_config.rb`; `lib/global_config_service.rb:2-16`.
- `lib/chatwoot_hub.rb:3, 9-10, 85-99`.
- `lib/webhooks/trigger.rb:26-38, 54-63, 65-102, 118-123`.
- `lib/safe_fetch.rb:36-38`; `lib/limits.rb:2, 13-15, 22-23`.
- `db/schema.rb:13, 15-19, 66, 829-843, 845-875, 1033-1085, 1513-1546, 1774, 1890-1922`.
- `docker-compose.production.yaml:5, 38`; `Procfile`; `app.json`; `deployment/setup_20.04.sh:472-473` **[ENT — do not copy]** (full-repository clone).
- `docs/production-reliability.md`: section summaries (§7); `docs/rails_upgrades/8_0.md:34` (Rails 8.0 support date, §3).

**Chatwoot: domain, messaging and webhook code**

- `app/models/conversation.rb:74, 92-93, 294-300, 327-328, 354-372`.
- `app/models/message.rb:45, 85, 89-105, 135, 157-167, 209-226, 253-255, 344-352, 399-405, 417-427`.
- `app/models/concerns/liquidable.rb`; `app/models/concerns/message_filter_helpers.rb:8-10`; `app/models/concerns/conversation_message_activity.rb:19-40`.
- `app/presenters/conversations/event_data_presenter.rb:2-30`.
- `app/models/webhook.rb:31, 33-36`; `app/models/inbox.rb:64, 83, 124-170, 215, 247-256`.
- `app/models/account.rb:116, 164-173, 242-245`; `app/models/contact.rb:50-56, 72`; `app/models/account_user.rb:36-37`.
- `app/models/attachment.rb:43, 48-49, 187-193`; `app/models/channel/instagram.rb:30`; `app/models/channel/whatsapp.rb:30, 34, 40`.
- `app/controllers/api/v1/accounts/inboxes_controller.rb:106-108`.
- `app/controllers/api/v1/accounts/conversations_controller.rb:128-132, 154-160, 168, 189-192`.
- `app/controllers/api/v1/accounts/conversations/messages_controller.rb:70`.
- `app/controllers/api/v1/accounts/canned_responses_controller.rb`.
- `app/controllers/instagram/callbacks_controller.rb:59-76, 182-200`.
- `app/controllers/platform/api/v1/users_controller.rb:10-18`; `app/controllers/platform/api/v1/account_users_controller.rb:9-13`.
- `app/controllers/concerns/request_exception_handler.rb:21-23`; `app/controllers/health_controller.rb`.
- `app/builders/messages/message_builder.rb:41-49, 163-177, 192-239`.
- `app/builders/contact_inbox_builder.rb:14-94`; `app/builders/contact_inbox_with_contact_builder.rb:16-25, 67-74`.
- `app/services/base/send_on_channel_service.rb:35-50`; `app/services/messages/status_update_service.rb`.
- `app/services/conversations/message_window_service.rb:17-68`; `app/services/whatsapp/send_on_whatsapp_service.rb:9-18`; `app/services/instagram/base_send_service.rb:10-15`.
- `app/services/notification/push_notification_service.rb:108-121`.
- `app/jobs/conversations/resolution_job.rb:6, 19-27`; `app/jobs/conversations/reopen_snoozed_conversations_job.rb:5`; `app/jobs/internal/check_new_versions_job.rb:5-7`; `app/jobs/internal/trigger_daily_scheduled_items_job.rb:14-16`.
- `app/dispatchers/dispatcher.rb:11-22`; `app/dispatchers/async_dispatcher.rb:2-22`; `app/jobs/event_dispatcher_job.rb:1-6`.
- `app/listeners/webhook_listener.rb:134-144`; `app/channels/room_channel.rb:38-62`; `app/finders/account_blob_finder.rb`.
- `db/seeds.rb:6-10`; `lib/tasks/db_enhancements.rake:17-33`.

**Chatwoot: licence and enterprise (all marked)**

- `LICENSE:1-17` (OSS).
- `enterprise/LICENSE:6-24` **[ENT — do not copy]**.
- `enterprise/app/models/enterprise/account.rb:92-96` **[ENT — do not copy]**.
- `enterprise/app/models/enterprise/account/plan_usage_and_limits.rb:9, 11-20` **[ENT — do not copy]**.
- `enterprise/app/models/enterprise/message.rb:34-38` **[ENT — do not copy]**.
- `enterprise/app/models/enterprise/conversation.rb:22-37` **[ENT — do not copy]**.
- `enterprise/app/models/enterprise/concerns/inbox.rb:27-29` **[ENT — do not copy]**.
- `enterprise/app/controllers/enterprise/api/v1/accounts/inboxes_controller.rb:60-62` **[ENT — do not copy]**.
- `enterprise/app/jobs/enterprise/internal/check_new_versions_job.rb:14-15` **[ENT — do not copy]**; `enterprise/app/services/internal/reconcile_plan_config_service.rb` **[ENT — do not copy]**.
- `enterprise/config/premium_features.yml:2` **[ENT — do not copy]**; `enterprise/config/initializers/omniauth_saml.rb:31` **[ENT — do not copy]**.
- `enterprise/app/listeners/enterprise/action_cable_listener.rb` **[ENT — do not copy]**.
- `spec/enterprise/` (417 files) **[ENT — do not copy]**; licence status unresolved.
- `.github/workflows/publish_ee_docker.yml:48,54` (EE image) and `.github/workflows/publish_foss_docker.yml:46-49,59` (CE image, which strips `enterprise/`) **[ENT — do not copy]** for the EE content they ship.

**SellerDesk**

- `/Users/p0m072g/Documents/sellerdesk/docs/unified-inbox/10-architecture-decisions.md`: decision register (D1–D24; S1–S18).
- `/Users/p0m072g/Documents/sellerdesk/AGENTS.md`: §1 purpose; §4 API and data; §7 Unified Inbox specification.
- `/Users/p0m072g/Documents/chatwoot/tmp/sellerdesk-research/01-domain-model.md`, `10-platform-ops-licensing.md`, `12-verification.md`: research notes used as pointers and cross-checked.
