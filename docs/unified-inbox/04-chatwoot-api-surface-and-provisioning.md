# 04 — Chatwoot API surface and provisioning (SellerDesk unified inbox)

Status: ANALYSIS — derived from Chatwoot v4.20.2 @ 1d5c836c8f; nothing executed

Checkout: `/Users/p0m072g/Documents/chatwoot` (branch `develop`, HEAD `1d5c836c8f`). This document analyses the REST surfaces that a SellerDesk server-side integrator (the Hono API and reconciler) would use. It is an analysis input for the decision register, not a decision record. Decision IDs (D1-D24) refer to `10-architecture-decisions.md`.

## Contents

0. Banner and contents (this section)
1. Scope, method and corrections to earlier notes
2. Authentication and authorization model
3. Provisioning via the Platform API
4. Installation configuration (Meta, WhatsApp, Instagram)
5. Inboxes
6. Endpoint matrix (SellerDesk need to Chatwoot call)
7. Limits and conventions
8. Plan-breakers and gaps (ranked)
9. Swagger versus code mismatches
10. Provisioning a workspace, step by step
11. Contract tests to keep per Chatwoot upgrade
12. Implications for SellerDesk
13. Runtime spikes and open items
- Appendix: Evidence index

## Legend

| Tag | Meaning |
|---|---|
| [V] | Verified in code this pass; `path:line` given |
| [V-note] | Taken from research note 06 or 12 with `path:line`; verification note 12 wins where they differ; not re-read this pass |
| [I] | Inferred from code; not executed |
| [S#] | Needs a runtime spike; see section 13 |
| **[ENT — do not copy]** | Code under `enterprise/` (commercial licence). Mentioned for behaviour only |

Paths are relative to the Chatwoot checkout unless they start with `/`.

---

## 1. Scope, method and corrections to earlier notes

Sources: `tmp/sellerdesk-research/06-api-surface.md` (endpoint inventory), `12-verification.md` (authoritative corrections), `10-platform-ops-licensing.md` (sections 3 and 8.4). Notes 01-05 and 07-11 were not used for this document.

Re-checked in source for this document (not only copied): the bot endpoint allowlist, Platform controller permissibles, Platform user, account and account-user actions, Application API token and account gating, Pundit error mapping, Rack::Attack throttles and enablement, conversation and message finders, contact search, filter and visibility, canned responses, contact merge, `toggle_status`, message sender attribution, ContactInbox source-id generation, the `lock_to_single_conversation` lookup, webhook model and views, GlobalConfig caching, the Super Admin route scope, the profile reset path, and the password rules.

### 1.1 Corrections to note 06 (and where note 12 already applies)

| # | Topic | Note 06 said | This pass | Evidence |
|---|---|---|---|---|
| N1 | Contact search, blank `q` | `q` required, 422 otherwise | The 422 line is `render ... if params[:q].blank? && return`. When `q` is blank the `return` runs before `render`, so no 422 is rendered. Rails then implicit-renders `search.json.jbuilder` with `@contacts` nil. Expected: a 200 with an empty payload, not a 422. Runtime status is [S19] | `app/controllers/api/v1/accounts/contacts_controller.rb:27`; `app/views/api/v1/accounts/contacts/search.json.jbuilder` |
| N2 | Contact visibility | Hidden in list, search and filter | Only `GET /contacts` (index) applies `resolved_contacts`. Search does not (note 12). Filter does not call `resolved_contacts` at all; it uses `Contacts::FilterService` | `contacts_controller.rb:22`, `:26-33`, `:65-69`, `:125-131` [V] |
| N3 | Message cursor boundary | `after` up to 100 newer | `after` alone is exclusive (`id > after`, `limit 100`). `after` plus `before` is inclusive on the lower bound (`id >= after`, `id < before`, `limit 1000`). Using the last id received as `after` returns only newer messages, with no repeats; combining `after` with `before` returns the `after` message again | `app/finders/message_finder.rb:39-40`, `:50-53` [V] |
| N4 | Member token rotation | Only the user can rotate; SellerDesk cannot without the member's session | SellerDesk holds each member token server-side (D3). It can call `POST /api/v1/profile/reset_access_token` with that member's current token. The profile controller inherits token auth (`Api::BaseController`) and `set_user` is `current_user`. The replacement token can then be read through the Platform token endpoint. The gap that remains is narrower: no Platform-side rotation or revocation without holding a live member token. See 3.5 | `app/controllers/api/v1/profiles_controller.rb:1,4,53-56,60-61`; `config/routes.rb:559` [V]; response behaviour [S21] |
| N5 | `toggle_status` assignee | Opening sets assignee to caller | Confirmed, and stronger: the assignee is overwritten unconditionally for any open transition by an agent-role `User`, even if someone else is assigned. `User#agent?` is the caller's account-user role, so administrators are not affected | `app/controllers/api/v1/accounts/conversations_controller.rb:93`, `:181-187`; `app/models/concerns/user_attribute_helpers.rb:38-40` [V] |
| N6 | `echo_id` | Appears in responses and realtime | Confirmed: `attr_accessor` only, so it is in the POST response and not persisted or in webhooks (note 12 claim 6) | `app/models/message.rb:85` [V]; `_message.json.jbuilder` [V-note] |
| N7 | `message_type` encoding | Not specified | REST returns an integer (`message_type_before_type_cast`); webhooks return a string label | note 12 claim 6 [V-note]; `app/models/message.rb:89` [V] |
| N8 | Webhook delivery id | Per event | Per enqueue per endpoint (`SecureRandom.uuid` inside the per-webhook loop). Not a dedupe key on retry | note 12 claim 4 [V-note]; `webhook_listener.rb:142` (cited by note 12) |
| N9 | Instagram OAuth | Authorize URL and callback | Default `instagram_login` URL host is `www.instagram.com`; the callback creates the channel and inbox before the dashboard redirect. Redirect host comes from `FRONTEND_URL`; paths are fixed dashboard routes | note 12 claim 2 [V-note] |
| N10 | WhatsApp create | 201 on success | 201 is returned even when webhook setup fails (`setup_webhooks` rescues and does not raise). The caller's `provider_config.source` is accepted | note 12 claims 3 and 16 [V-note]; `app/models/channel/whatsapp.rb:151-156` [V-note] |
| N11 | Platform user create for an existing user | 401 for a foreign email | Confirmed. `validate_platform_app_permissible if @resource.persisted?` runs before the save. An app-owned existing user returns 200 with the record (including `access_token`); a foreign existing user gets 401 `Non permissible resource` | `app/controllers/platform/api/v1/users_controller.rb:11-17` [V]; `platform_controller.rb:28-31` [V] |
| N12 | Rate-limit key | Per token for conversation endpoints | Confirmed: the per-token throttles key on the bearer token value (dashboard-style credentials use their UID); the global `req/ip` throttle keys on IP | `config/initializers/rack_attack.rb:53-63` (`api_user_identifier`), `:144` [V] |
| N13 | Webhook timeout | "5 s" | Configurable, but only through the installation config row. The env var of the same name is not read. Default 5 | `lib/webhooks/trigger.rb:119` (`GlobalConfig.get_value`) [V]; note 10 section 3.1 [V-note] |
| N14 | Conversation list default | Not stated | Default `status=open`; `status=all` removes the filter. `updated_within` bypasses pagination | `app/finders/conversation_finder.rb:4,139,194-197` [V] |

Correction IDs (N1-N14) are cited throughout. Matrix rows in section 6 use their own prefixes (A, B, K, CV, M, F, G, H, I, J), so the two sets do not collide. New findings from this pass that are not in notes 06 or 12 are: N1 (search 422 unreachable), N2 (filter path), N3 (cursor boundary), N5 (overwrite), and the global uniqueness of WhatsApp `phone_number` (section 5.2).

---

## 2. Authentication and authorization model

### 2.1 Credential types

| Credential | Presented as | Owner model | Allowed on Application API | Notes |
|---|---|---|---|---|
| User access token | `Authorization: Bearer <token>` or legacy `api_access_token` header | `User` via `AccessToken` (`has_secure_token :token`) | Yes | One token per user, created after create. Not account-scoped (2.2) |
| Agent-bot token | same | `AgentBot` | Yes, but only the allowlist in 2.4 | Not viable as a headless principal |
| Platform app token | same | `PlatformApp` | No. `allowed_current_user_type?` returns true only for `User` or `AgentBot` | Platform endpoints only (section 3) |
| DeviseTokenAuth session | dashboard only | `User` | Not for integrators | Dashboard bearer triples are routed away from token auth |

Evidence: `app/controllers/concerns/access_token_auth_helper.rb:13-15` (`AccessToken.find_by(token:)`), `:18-20` (legacy header), `:48-53` (type gate) [V]; `app/models/access_token.rb` [V-note]; `app/controllers/platform_controller.rb:20` [V].

### 2.2 Token scope and tenancy

- A user token is not bound to an account. The request is accepted for any account where the token's user has an `account_users` row. Membership is the only tenant boundary for user tokens: `account.account_users.find_by(user_id: current_user.id)` or `render_unauthorized` (`app/controllers/concerns/ensure_current_account_helper.rb:11,15-18` [V]).
- Consequence: one token leak exposes every workspace that user belongs to (note 06 plan-breaker 3; D3 "tokens server-side only").
- A suspended account returns 401 `Account is suspended` for every Application API call (`ensure_current_account_helper.rb:11` [V]).
- Rate limiting on per-token routes keys on the bearer token value (dashboard-style credentials use their UID) (`rack_attack.rb:53-63` [V]), so one token has its own bucket across workspaces.

### 2.3 Account gating

- OSS: `Account#api_and_webhooks_enabled?` returns `true` (`app/models/account.rb:171-173` [V]). Self-hosted OSS is never gated here.
- **[ENT — do not copy]** `enterprise/app/models/enterprise/account.rb:92-96` returns `true` unless on Chatwoot Cloud; on Cloud it requires the `api_and_webhooks` feature flag. Relevant only if SellerDesk ever targets Cloud (D2).

### 2.4 Agent-bot allowlist

`BOT_ACCESSIBLE_ENDPOINTS` (`access_token_auth_helper.rb:2-7` [V]):

| Controller | Allowed actions |
|---|---|
| `api/v1/accounts/conversations` | `show toggle_status toggle_typing_status toggle_priority create update custom_attributes` |
| `api/v1/accounts/conversations/messages` | `create` |
| `api/v1/accounts/conversations/assignments` | `create` |
| `api/v1/accounts/conversations/labels` | `index create` |

Everything else is rejected with 401 `Access to this endpoint is not authorized for bots`. Bot tokens cannot list conversations, read messages, list contacts or manage inboxes, so they are not a headless principal for SellerDesk.

### 2.5 Sender attribution

- For outgoing messages, `sender` is `message_sender` (only when `sender_type == 'AgentBot'`, looked up in `AgentBot` where `account_id` is nil or this account) and otherwise `Current.user`, the token owner (`app/builders/messages/message_builder.rb:137-161` [V]).
- A user token therefore always attributes the message to that user. There is no `sender_id` override for users.
- Any user token can send `sender_type=AgentBot` with `sender_id`, which changes attribution to a bot (global bots are accepted too). SellerDesk must never send these two fields (note 06 section 10 item 17 [V-note]).

### 2.6 Administrator versus agent

| Area | Administrator | Agent (role `agent`) | Enforcement | Evidence |
|---|---|---|---|---|
| Conversations visible | all in account | inboxes they are members of, plus teams | Finder and `ConversationPolicy#show?` | note 06 section 1.4 [V-note] |
| Conversation action | yes | yes if inbox or team member | `show?` before action | `conversations_controller.rb` [V-note] |
| Delete conversation | yes | no | `ConversationPolicy#destroy?` | note 06 [V-note] |
| Inboxes create/update/destroy, members mutate, sync templates, reset secret, health | yes | no | `InboxPolicy` | `app/policies/inbox_policy.rb` [V-note] |
| Inbox show / list | all | assigned only | `User#assigned_inboxes` | note 06 section 4.2 [V-note] |
| Contacts CRUD (not delete) | yes | yes | `check_authorization` at `contacts_controller.rb:16` [V] + `ContactPolicy` | `contact_policy.rb` [V-note] |
| Contact delete, import, export | yes | no | `ContactPolicy#destroy?` | [V-note] |
| Webhooks (index, create, update, destroy) | yes | no | `WebhookPolicy` (admin only) via `webhooks_controller.rb:2` | `app/policies/webhook_policy.rb` [V] |
| Reports | yes | no | `ReportPolicy#view?` | note 06 [V-note] |
| Labels create/update/destroy | yes | index only | `LabelPolicy` | note 06 section 7 [V-note] |
| Teams create/update/destroy | yes | read | `TeamPolicy` | [V-note] |
| Agents create/update/destroy, bulk create | yes | no | `UserPolicy` | [V-note] |

Pundit denials map to **401** `{error: "You are not authorized to do this action"}`, not 403 (`app/controllers/concerns/request_exception_handler.rb:24-26` [V]). `RecordNotFound` maps to 404 (`:21-23` [V]). Clients that expect 403 for permissions will misclassify these responses.

### 2.7 Actions without a policy check

These were checked in code. Any account member with a token can perform them, regardless of role.

| Action | Route | Evidence | Consequence for SellerDesk |
|---|---|---|---|
| Canned responses create, update, destroy, index | `/canned_responses` | `app/controllers/api/v1/accounts/canned_responses_controller.rb` has no `authorize` or `check_authorization` [V] | SellerDesk must gate writes itself (D17) |
| Contact merge (irreversible) | `POST /actions/contact_merge` | `app/controllers/api/v1/accounts/actions/contact_merges_controller.rb` has no authorization [V] | SellerDesk must restrict to administrators in its own RBAC |
| Message delete (soft delete) | `DELETE /conversations/:cid/messages/:id` | Only the conversation lookup (`show?`) applies (`messages_controller.rb` [V-note]; no admin gate) [I] | Any inbox member can delete any message in that inbox |
| Contact notes and labels | `/contacts/:id/notes`, `/contacts/:id/labels` | Notes controller has no policy call [I]; contact-level `check_authorization` does not apply to the nested controller | Treat as member-writable |
| Conversation assignment | `POST /conversations/:id/assignments` | Assignee is any account user; no inbox-membership check (note 06 [V-note]) | SellerDesk validates assignee against its own membership |

### 2.8 Public (client) API recap

`/public/api/v1/inboxes/:inbox_identifier/contacts|conversations|messages` is the widget and SDK surface. Contact identity is `contact_identifier`, with optional HMAC (`identifier_hash`) when `hmac_mandatory` is set. Not used by SellerDesk. The `inbox_identifier` of an API inbox is visible to admins and is only needed for a client that sends messages as the customer. SellerDesk ingests customer messages through the Application API `message_type=incoming` path on API inboxes instead (section 6.5, row M7).

---

## 3. Provisioning via the Platform API

### 3.1 Platform authentication

- `PlatformController < ActionController::API` includes `RequestExceptionHandler` and `AccessTokenAuthHelper`, not the Application base (`app/controllers/platform_controller.rb:1-3` [V]).
- The token owner must be a `PlatformApp`, else 401 `Invalid access_token` (`:20` [V]).
- Show, update, destroy and the user login and token actions require a `PlatformAppPermissible` row for the requested resource, else 401 `Non permissible resource` (`:8`, `:28-31` [V]).
- Platform permissibles are the only account-scoping mechanism for platform apps. Account create adds a row (`app/controllers/platform/api/v1/accounts_controller.rb:15` [V]); user create adds a row (`users_controller.rb:17` [V]); account list is filtered to permissible accounts (`accounts_controller.rb:2-6` [V]).
- Platform app records are created in the Super Admin dashboard (note 06 section 1.5 [V-note]). No token-regeneration action was found for `PlatformApp` (note 06 [V-note]).

### 3.2 Endpoint table

Base `/platform/api/v1` (`config/routes.rb:679-701` [V]). Header: `Authorization: Bearer $PA_TOKEN`.

| # | Operation | Route | Permitted params | Response | Idempotency and side effects |
|---|---|---|---|---|---|
| P1 | Create account | `POST /accounts` | `name, locale, domain, support_email, status, features{}, limits{}, custom_attributes{}` (`accounts_controller.rb:48`) | account partial: `id, name, locale, domain, support_email, features, custom_attributes, limits, status` | Not idempotent (`Account.create!`, `:12`). No users or memberships created. No `ENABLE_ACCOUNT_SIGNUP`, captcha or `accounts/ip` throttle check (see 3.4) |
| P2 | List accounts | `GET /accounts` | none | array of account partials | Filtered to permissible accounts (`:2-6`) |
| P3 | Show account | `GET /accounts/:id` | none | account partial | 401 if not permissible |
| P4 | Update account | `PATCH /accounts/:id` | same as P1 | account partial | `status` writable; `suspended` makes every Application API call 401 |
| P5 | Delete account | `DELETE /accounts/:id` | none | `200` empty | Asynchronous `DeleteObjectJob` (`:24-25`) |
| P6 | Create user | `POST /users` | `name, display_name, email, password, custom_attributes{}` (`users_controller.rb`) | user partial incl. `access_token`, `id`, `account_id` (null until a membership), `role`, `accounts[]`, `confirmed`, `pubsub_token` (`app/views/platform/api/v1/models/_user.json.jbuilder` [V]) | Uses `User.from_email` (existing record) or `User.new`. Existing app-owned user returns 200 with the record; existing foreign user returns 401 (N11). `skip_confirmation!` (`:15`), so no confirmation mail. Saves with `save!` |
| P7 | Show user | `GET /users/:id` | none | user partial (includes `access_token`) | Permissible check |
| P8 | Update user | `PATCH /users/:id` | `name, display_name, email, password, custom_attributes` | user partial | `skip_reconfirmation!` [V-note] |
| P9 | Delete user | `DELETE /users/:id` | none | `200` empty | Global and asynchronous (`DeleteObjectJob`); removes the user from every account. Not a per-workspace removal |
| P10 | Read member token | `POST /users/:id/token` | none | `{access_token, expiry: null, user{id,name,display_name,email,pubsub_token}}` (`app/views/platform/api/v1/users/token.json.jbuilder` [V]) | Returns the current token. Does not rotate |
| P11 | SSO link | `GET /users/:id/login` | none | `{url}` | Browser login link. Not for integrators |
| P12 | Add or update membership | `POST /accounts/:account_id/account_users` | `user_id, role` (`agent` or `administrator`) | account_user row | Upsert: `find_or_initialize_by` then `update!` (`account_users_controller.rb:10-11` [V]). Bypasses `AgentBuilder`: no agent cap and no invitation email |
| P13 | List memberships | `GET /accounts/:account_id/account_users` | none | raw `account_users` rows | Permissible account check (`:3`) |
| P14 | Remove membership | `DELETE /accounts/:account_id/account_users/destroy` | `user_id` | `200` empty | Synchronous; `find_by(...)&.destroy!` (`:15-18` [V]) so repeating it is safe. Membership removal triggers `Agents::DestroyJob` [V-note]. The user's token keeps working for other workspaces |
| P15 | Email channel migration | `POST /accounts/:account_id/email_channel_migrations` | not read | not read | Not used by the D23 P0 table [I] |
| P16 | Platform agent bots | `/agent_bots` CRUD | not read | not read | Not needed |

Permissible scoping means a SellerDesk platform app can see only the accounts it created or was granted (note 06 [V-note]).

### 3.3 Account and user lifecycle, verified

- Account create adds a permissible row and no members. The account has zero users until P12 runs (`accounts_controller.rb:11-15` [V]).
- Platform user create does not send mail (`skip_confirmation!`, `users_controller.rb:15` [V]). Note that `User#send_devise_notification` delivers any Devise notification (note 12 claim 11 [V-note]); the protection is specific to the on-create confirmation.
- Platform membership add skips the agent cap and the invitation path. In OSS the cap is checked only in `AgentBuilder#can_add_agent?` (`app/builders/agent_builder.rb:40-41` [V]); the Platform path does not call it. Enterprise plan limits are **[ENT — do not copy]**.
- The Application API agent path does send mail: for a new email, `AgentBuilder` creates a user with a random temporary password (`agent_builder.rb:52`), sets `skip_confirmation_notification!` (`:54`), then calls `send_confirmation_instructions` (`:34`) [V]. Existing users get no mail (note 06 section 7 [V-note]).

### 3.4 ENABLE_ACCOUNT_SIGNUP and the Platform path

- Default `ENABLE_ACCOUNT_SIGNUP` is `false` (`config/installation_config.yml:61-63` [V]). It controls Application API `POST /api/v1/accounts` (404 when off) and the captcha path (note 06 section 1.7 [V-note]).
- `POST /platform/api/v1/accounts` does not read `ENABLE_ACCOUNT_SIGNUP` at all, so the flag is irrelevant to Platform provisioning (`accounts_controller.rb:11-15` [V]). Confirm with [S28].

### 3.5 Token retrieval, rotation and revocation

| Question | Answer | Evidence |
|---|---|---|
| Is the token returned at creation? | Yes, in the P6 response | `_user.json.jbuilder` [V] |
| Can the token be read later? | Yes: P7 (show) and P10 (token endpoint). Both return the current token | `token.json.jbuilder` [V] |
| Does the Platform API rotate a member token? | No | No rotation action in `platform/api/v1/users_controller.rb` [V] |
| Can SellerDesk rotate a member token it holds? | Yes, with the member's current token: `POST /api/v1/profile/reset_access_token` regenerates it. The old token stops working. The response renders the user partial, which includes `access_token` for an authenticated request. Then P10 returns the same new token | `profiles_controller.rb:4,53-56,60-61` [V]; `reset_access_token.json.jbuilder` [V]; behaviour [S21] |
| Can SellerDesk revoke a token it does not hold? | No. There is no Platform-side revoke. A token that leaked to a third party stays valid until someone with a live copy rotates it | [I] from the above |
| Can SellerDesk deactivate a user? | No. User update does not accept an active flag. The only removal is a global async delete (P9) | `users_controller.rb` [V]; note 06 [V-note] |
| Per-workspace removal | P14 only. The user's token keeps working for other workspaces | `account_users_controller.rb:15-18` [V] |

The rotation path is a two-call workaround: call the profile reset with the current token, then call P10 with the Platform token to read the replacement. If the second call fails, the new token is still recoverable through P10, so the reset itself is not a one-way loss.

### 3.6 Idempotency and retry matrix for provisioning

| Operation | Safe to retry? | Why | What to persist |
|---|---|---|---|
| P1 account create | No | Each call creates a new account; no name uniqueness on the path [I] | Account `id` immediately; on a timeout, search P2 by name before retrying [I] |
| P6 user create, app-owned email | Yes | Existing app-owned user returns 200 with the record and its token (N11) | `id`, `access_token` (encrypted) |
| P6 user create, foreign email | No | 401 `Non permissible resource` | Use a different service email |
| P12 membership add | Yes | Upsert (`find_or_initialize_by`) | Membership is idempotent |
| P14 membership remove | Yes | `&.destroy!` is a no-op when absent | None |
| Profile token reset | No | Each call invalidates the previous token (N4) | New token before discarding the old one |

---

## 4. Installation configuration (Meta, WhatsApp, Instagram)

### 4.1 Where the values live

- Storage: the `InstallationConfig` table (name, value, locked). Reads go through `GlobalConfigService.load(key, default)` (`lib/global_config_service.rb:2-16` [V]).
- Order of precedence: a non-blank DB value wins. If the DB value is blank, `ENV[key]` is read and copied into `InstallationConfig` with `first_or_create` (`:8`, `:12` [V]).
- Gotcha: `first_or_create` only sets `value` when it creates the row. If a row already exists with a blank value (for example, created by Super Admin or a seed without a value), `load` returns that blank value and the env var is ignored. The copy is one-time. Note 10 classifies these keys as SEED keys [V-note section 3.1]; the shadowing case is [S22].
- Super Admin is the only documented editor. Routes: `resource :app_config` and `resources :installation_configs` are under the Super Admin namespace (`config/routes.rb:822,843` [V]). No Application or Platform API route exposes `InstallationConfig`. The `installation` namespace at `routes.rb:870` is onboarding, not configuration.

### 4.2 Caching gotcha

- `GlobalConfig.get` caches each key in Redis under `V1:GLOBAL_CONFIG:<KEY>` for 1 day (`lib/global_config.rb:4,40-50` [V]). A blank DB value is cached as `{"value":null}` (note 10 [V-note]).
- `InstallationConfig` has `after_commit :clear_cache` (`app/models/installation_config.rb:53,77` [V]), which calls `GlobalConfig.clear_cache`. That method runs `SCAN MATCH` over the whole Redis keyspace (`lib/global_config.rb:23-26` [V]). Each commit is therefore a keyspace scan, which matters if SellerDesk writes installation config often.
- Writes that bypass the model (SQL, direct `update_all`, or rake tasks that do not clear the cache) leave the cached value in place for up to a day [I].
- Changing an env var after the first read has no effect for SEED keys (note 10 section 3.1 [V-note]).

### 4.3 Key names (names only; values are never recorded here)

| Purpose | Key names | Notes |
|---|---|---|
| Facebook Messenger | `FB_APP_ID`, `FB_APP_SECRET`, `FB_VERIFY_TOKEN`, `FACEBOOK_API_VERSION`, `ENABLE_MESSENGER_CHANNEL_HUMAN_AGENT` | OAuth-based connect; browser flow (D12, D23) |
| Instagram | `INSTAGRAM_LOGIN_METHOD`, `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_APP_NAME`, `INSTAGRAM_UNIFIED_APP_ID`, `INSTAGRAM_UNIFIED_APP_SECRET`, `INSTAGRAM_UNIFIED_APP_NAME`, `INSTAGRAM_CONFIGURATION_ID`, `INSTAGRAM_VERIFY_TOKEN`, `INSTAGRAM_API_VERSION` (locked, `v22.0`), `ENABLE_INSTAGRAM_CHANNEL_HUMAN_AGENT`, `IG_VERIFY_TOKEN` | Login method defaults to `instagram_login` (`installation_config.yml:564-572` [V-note]). `unified_login` requires `INSTAGRAM_CONFIGURATION_ID` (note 12 claim 2 [V-note]) |
| WhatsApp Embedded Signup | `WHATSAPP_APP_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_CONFIGURATION_ID`, `WHATSAPP_API_VERSION` (`v22.0`) | Needed only for Embedded Signup; manual Cloud and Twilio need none (4.4) |
| Incident switches | `DISABLE_META_INBOX_CREATION`, `DISABLE_META_MESSAGE_SENDING` | Both default to `true` (`config/installation_config.yml:283-294`; the inbox-creation value re-checked at `:284` [V]). Per note 10, the UI applies them only on Cloud and the backend does not enforce them [V-note]. Do not rely on them as a kill switch on a self-hosted install |
| Webhooks | `WEBHOOK_TIMEOUT` (DB only), default 5 | `lib/webhooks/trigger.rb:119` [V] |
| Uploads | `MAXIMUM_FILE_UPLOAD_SIZE` (default 40 MB) | note 10 section 3.2 [V-note] |
| Signup | `ENABLE_ACCOUNT_SIGNUP` (default `false`) | `installation_config.yml:61-63` [V] |
| URLs | `FRONTEND_URL` (env read for OAuth redirects and mail; SEED elsewhere) | section 4.5 |
| Inbox events | `ENABLE_INBOX_EVENTS` (env; blank means off) | `app/models/inbox.rb:247-256` [V-note]; enables secret-bearing `inbox_*` events (5.4) |
| Outbound fetch | `SAFE_FETCH_ALLOW_PRIVATE_NETWORK` (env, default false) | Blocks webhook delivery to private networks unless set (note 12 claim 4 [V-note]) |
| Rate limits | `ENABLE_RACK_ATTACK`, `RACK_ATTACK_LIMIT`, `RACK_ATTACK_ALLOWED_IPS`, `RATE_LIMIT_*` | Section 7.1 |

### 4.4 Which flows need installation-level Meta configuration

| Flow | Installation config needed | Headless? | Evidence |
|---|---|---|---|
| WhatsApp manual Cloud (preview and connect) | None; credentials are per channel (`provider_config`) | Yes (admin token) | note 06 section 4.1 [V-note]; `manual_setup_controller.rb` [V-note] |
| WhatsApp generic create with `provider_config` | None | Yes; Meta live check on every create | `app/models/channel/whatsapp.rb:39-41` [V] |
| Twilio (SMS or WhatsApp medium) | None | Yes; live Twilio check | `routes.rb:200-201` [V] |
| WhatsApp Embedded Signup | `WHATSAPP_APP_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_CONFIGURATION_ID` | Browser for the Meta dialog; token exchange server-side | note 12 claim 3 [V-note] |
| Instagram (`instagram_login` or `unified_login`) | `INSTAGRAM_*` as above | No; browser OAuth and a Chatwoot dashboard redirect | note 12 claim 2 [V-note] |
| Facebook Messenger | `FB_*` | No; page-token OAuth flow | note 06 section 4.1 [V-note] |

### 4.5 Redirect host and FRONTEND_URL

- The OAuth callback URL and the post-login redirect host come from `FRONTEND_URL` (`instagram_concern.rb:65-67` [V-note]; `config/environments/production.rb:105` [V-note]). The redirect paths are fixed Chatwoot dashboard routes (note 12 claim 2).
- Changing the public domain requires updating `FRONTEND_URL` and the Meta app redirect settings together. Enterprise SAML and Google OAuth read `FRONTEND_URL` through `GlobalConfigService`, so the two readers can disagree after an edit (note 10 section 3.1 [V-note]).

---

## 5. Inboxes

### 5.1 Create allowlist

`POST /api/v1/accounts/:account_id/inboxes` (`app/controllers/api/v1/accounts/inboxes_controller.rb:35-48` [V-note]; `allowed_channel_types` at `:106-108` [V]):

| Channel type | Creatable via `POST /inboxes` | Evidence and notes |
|---|---|---|
| `web_widget` | Yes | `allowed_channel_types` [V] |
| `api` | Yes | [V] |
| `email` | Yes (channel attributes not traced) | [V] allowlist only |
| `line` | Yes | [V] allowlist; not in the D23 P0 table, so out of P0 scope [I] |
| `telegram` | Yes | [V] allowlist; not in the D23 P0 table, so out of P0 scope [I] |
| `whatsapp` | Yes, with `provider_config` (see 5.2) | [V] |
| `sms` | Yes (Bandwidth-style `provider_config`) | [V-note] |
| `voice` | **[ENT — do not copy]** only (`enterprise/app/controllers/enterprise/api/v1/accounts/inboxes_controller.rb:60-62`) | note 12 claim 1 [V-note] |
| `instagram`, `facebook`, `tiktok`, `twitter`, `twilio_sms`, `microsoft`, `google` | No | Not in the list. `create_channel` returns nil (`:100-103` [V]), then the `belongs_to :channel` requirement fails (note 12 claim 1 [V-note]) |

Expected failure for an unlisted type: 422 with the "Channel must exist" message (the exact text was not executed) [I] [S11 in note 12]. Headless routes outside the allowlist: manual WhatsApp Cloud preview and connect with webhook repair (K3); Twilio (K4). Instagram and Facebook OAuth are browser flows (4.4).

### 5.2 WhatsApp details that affect provisioning

- `Channel::Whatsapp::EDITABLE_ATTRS` includes `provider_config: {}`, so any key is accepted (`app/models/channel/whatsapp.rb:30` [V-note]). The `source` key is therefore caller-controlled. With `source: embedded_signup`, the `app_secret` requirement and automatic webhook setup are skipped, but the Meta credential check still runs (note 12 claim 3 [V-note]).
- `validate_provider_config` runs on every create and calls Meta synchronously (`whatsapp.rb:40-41` [V-note]).
- `phone_number` is validated `presence: true, uniqueness: true` with no account scope (`app/models/channel/whatsapp.rb:39` [V]). Two workspaces cannot connect the same WhatsApp number on one Chatwoot installation. This is a cross-tenant constraint for D3 that note 06 did not record. Spike [S25].
- `after_commit :setup_webhooks` rescues errors and does not raise (`whatsapp.rb:151-156` [V-note]). A 201 can therefore come back without the webhook registered.

### 5.3 API inbox (SellerDesk-hosted channel)

- Channel attributes: `webhook_url`, `hmac_mandatory`, `additional_attributes{}` (`app/models/channel/api.rb:26` [V-note]). Creation generates `identifier` (`inbox_identifier`), `hmac_token` and `secret` (note 06 section 4.1 [V-note]).
- Admin responses include `hmac_token` and `secret` (`app/views/api/v1/models/_inbox.json.jbuilder:134-140` [V-note]).
- The API channel is the only type where SellerDesk controls both directions: `incoming` messages are allowed (`message_type` is validated for API inboxes only), and status can be updated through `PATCH` (section 6.5, rows M7-M8).
- An API channel's `webhook_url` receives every event for that inbox, without subscription filtering, signed with the channel `secret` (`app/listeners/webhook_listener.rb:146-152` [V-note]). This path is separate from account webhooks and is subject to the same no-retry rule (7.8).

### 5.4 Inbox settings relevant to SellerDesk

All of these are in the inbox partial and are writable through `PATCH /inboxes/:id` (admin) unless stated.

| Setting | Effect | Evidence | Relevance (decision) |
|---|---|---|---|
| `lock_to_single_conversation` | `ConversationBuilder#look_up_exising_conversation` returns `@contact_inbox.conversations.last` regardless of status. A new "conversation" request reuses the most recent conversation, even a resolved one | `app/builders/conversation_builder.rb:10-16` [V] | Conflicts with a "new conversation per request" model; D21 pins the setting |
| `allow_messages_after_resolved` | Documented for web widget only; enforcement not traced | note 06 section 4.1 [V-note] | Not relied on |
| `greeting_enabled`, `greeting_message` | Automated greeting on new conversations | [V-note] | D21: off |
| `working_hours_enabled`, `working_hours`, `timezone`, `out_of_office_message` | `working_hours` is accepted only on update (`update_inbox_working_hours`) | note 06 section 4.1 [V-note] | D21: off |
| `enable_auto_assignment`, `auto_assignment_config` | Automatic assignment on create | [V-note] | D21: off; SellerDesk assigns explicitly |
| `sender_name_type`, `business_name` | Display name on outbound messages | note 06 section 4.1 [V-note] | Only if SellerDesk shows sender names |
| `csat_survey_enabled`, `csat_config`, `enable_email_collect` | Surveys and email capture | [V-note] | Off |

### 5.5 Inbox reads, members and templates

| Operation | Route | Admin | Notes | Evidence |
|---|---|---|---|---|
| List inboxes | `GET /inboxes` | No (agent sees assigned only) | Unpaginated, ordered by name | `policy_scope` = `user.assigned_inboxes` [V-note] |
| Show inbox | `GET /inboxes/:id` | Membership required | 403 path not traced | `InboxPolicy#show?` [V-note] |
| Update inbox | `PATCH /inboxes/:id` | Yes | Channel attributes updatable with the inbox | [V-note] |
| Delete inbox | `DELETE /inboxes/:id` | Yes | Asynchronous (`DeleteObjectJob`) | [V-note] |
| Add members | `POST /inbox_members` with `{inbox_id, user_ids[]}` | Yes | Adds only | `routes.rb:390-395` [V] |
| Replace members | `PATCH /inbox_members/update` with `{inbox_id, user_ids[]}` | Yes | Full desired list; adds and removes the diff | [V-note] |
| Remove members | `DELETE /inbox_members/destroy` with `{inbox_id, user_ids[]}` | Yes | | [V-note] |
| List members | `GET /inbox_members/:inbox_id` | Yes (membership read) | Returns `{payload:[agent]}` | [V-note] |
| WhatsApp templates | `GET /inboxes/:id/message_templates`; `POST /inboxes/:id/sync_templates` | Sync: yes | Returns 422 for non-WhatsApp | note 06 section 4.2 [V-note] |
| Channel health | `GET /inboxes/:id/health`, `POST /inboxes/:id/register_webhook` | Register: yes | Health only for WhatsApp Cloud and Twilio | [V-note] |
| Secret rotation | `POST /inboxes/:id/reset_secret` (API or SMS), `POST /inboxes/:id/rotate_hmac_token` (web widget or API) | Yes | | [V-note] |

Membership drives visibility: an agent-role member sees only conversations in inboxes they belong to (plus teams and, in Enterprise, custom-role rules **[ENT — do not copy]**). Provisioning must add each member to every inbox that member should see (section 10, step 8).

---

---

## 6. Endpoint matrix (SellerDesk need to Chatwoot call)

Notation: **AA** = `/api/v1/accounts/:account_id` (Application API); **PA** = `/platform/api/v1` (Platform API). "Admin" means an administrator member token; "member" means any member token for that workspace. Limits shown are per the throttle names in 7.1. Rows marked [V-note] are carried from notes 06 and 12 and were not re-read this pass.

### 6.1 Workspace and platform

| # | SellerDesk need | Method and path | Key params | Response (key fields) | Limits and notes |
|---|---|---|---|---|---|
| A1 | Provision workspace | PA `POST /accounts` | `name, locale, domain, support_email, status, features{}, limits{}, custom_attributes{}` | `id, name, locale, domain, support_email, features, custom_attributes, limits, status` | Not idempotent. Permissible row added. No members. No signup gate or captcha (3.4) [V] |
| A2 | Read, update, suspend workspace | PA `GET`/`PATCH /accounts/:id` | as A1 | account partial | 401 if not permissible. `status` suspended makes every AA call 401 `Account is suspended` [V] |
| A3 | Delete workspace | PA `DELETE /accounts/:id` | none | `200` | Asynchronous `DeleteObjectJob` [V] |
| A4 | List my workspaces | PA `GET /accounts` | none | array of account partials | Permissible accounts only [V] |

### 6.2 Members and identities

| # | SellerDesk need | Method and path | Key params | Response (key fields) | Limits and notes |
|---|---|---|---|---|---|
| B1 | Create member or service identity | PA `POST /users` | `name, email, password, display_name?, custom_attributes?` | `access_token, id, account_id, role, accounts[], confirmed, pubsub_token` [V] | No mail. Existing app-owned email returns the record; foreign email 401 (N11). Password rules: section 3 [V] |
| B2 | Update identity | PA `PATCH /users/:id` | `name, display_name, email, password, custom_attributes` | user partial | No active flag [V-note] |
| B3 | Delete identity | PA `DELETE /users/:id` | none | `200` | Global and asynchronous; not per workspace [V-note] |
| B4 | Read member token | PA `POST /users/:id/token` | none | `access_token, expiry: null, user{...}` [V] | Returns the current token. No rotation |
| B5 | Add member to workspace | PA `POST /accounts/:id/account_users` | `user_id, role` (agent or administrator) | account_user row | Upsert. Bypasses agent cap and invitation mail (3.3) [V] |
| B6 | List workspace memberships | PA `GET /accounts/:id/account_users` | none | raw account_user rows | Permissible account required [V] |
| B7 | Remove member from workspace | PA `DELETE /accounts/:id/account_users/destroy` | `user_id` | `200` | Idempotent. Token stays valid in other workspaces [V] |
| B8 | Rotate a member token | AA `POST /api/v1/profile/reset_access_token` | none; made with that member's current token | user partial (new `access_token` for an authenticated caller) | Old token stops working. Two-call pattern with B4 (3.5). Behaviour [S21] |
| B10 | List workspace members | AA `GET /agents` | none | agent partials: `id, email, name, role, availability_status, auto_offline, confirmed, thumbnail, custom_attributes` | Unpaginated; all account users [V-note] |
| B11 | Add agent through Application API | AA `POST /agents` with `{agent:{email, name, role, ...}}` | admin | agent partial | Invitation mail for a new email (`agent_builder.rb:34,52-54` [V]). 402 at cap. 100 per day per account (`rack_attack.rb:328` [V]). D3 uses B1 and B5 to avoid mail |
| B12 | Bulk add agents | AA `POST /agents/bulk_create` with `{emails[]}` | admin | none beyond status | Same mail and cap rules; cap check at `agents_controller.rb:82` [V] |
| B13 | Update or remove agent | AA `PATCH`/`DELETE /agents/:id` | admin | agent partial | Delete 50 per day per account (`rack_attack.rb:337` [V]) |

### 6.3 Inboxes and membership

| # | SellerDesk need | Method and path | Key params | Response (key fields) | Limits and notes |
|---|---|---|---|---|---|
| K1 | List or show inboxes | AA `GET /inboxes`, `GET /inboxes/:id` | none | inbox partial | Agents see assigned inboxes only; list unpaginated; show needs membership [V-note] |
| K2 | Create API inbox | AA `POST /inboxes` with `{name, channel:{type:"api", webhook_url, hmac_mandatory, additional_attributes{}}}` | admin | inbox partial incl. `inbox_identifier`, `hmac_token`, `secret` (admin only) | Not idempotent. Secrets in response (5.3) [V-note] |
| K3 | Connect WhatsApp Cloud (manual) | AA `POST /whatsapp/manual/preview`, then `POST /whatsapp/manual/connect` with `waba_id, phone_number_id, access_token, app_secret, inbox_name` | admin | 201 `{id, name, number_access, template_access, webhook_setup, webhook_error}` [V-note] | Meta checks at create. Global phone-number uniqueness (5.2; [S25]). Webhook repair: `POST /whatsapp/manual/:inbox_id/setup_webhook` [V] |
| K4 | Connect Twilio | AA `POST /channels/twilio_channel` with `{twilio_channel:{name, medium, phone_number, account_sid, auth_token, ...}}` | admin | inbox | Live Twilio check; creates webhooks (`routes.rb:200-201` [V]) |
| K5 | WhatsApp through generic inbox create | AA `POST /inboxes` with `channel{type:"whatsapp", provider:"whatsapp_cloud", phone_number, provider_config{...}}` | admin | inbox | Accepts caller-set `provider_config.source` (N10). Avoid in favour of K3 [V-note] |
| K6 | Update inbox settings | AA `PATCH /inboxes/:id` | settings in 5.4; `working_hours` only on update | inbox partial | Admin. D21 values in step 7 of section 10 [V-note] |
| K7 | Delete inbox | AA `DELETE /inboxes/:id` | none | `{message}` | Asynchronous [V-note] |
| K8 | Add inbox members | AA `POST /inbox_members` with `{inbox_id, user_ids[]}` | admin | `{payload:[agent]}` | Adds only (`routes.rb:390-395` [V]) |
| K9 | Replace inbox members | AA `PATCH /inbox_members/update` with `{inbox_id, user_ids[]}` | admin | `{payload:[agent]}` | Full desired list; idempotent [V-note] |
| K10 | Remove inbox members | AA `DELETE /inbox_members/destroy` with `{inbox_id, user_ids[]}` | admin | `{payload:[agent]}` | [V-note] |
| K11 | List inbox members | AA `GET /inbox_members/:inbox_id` | member with inbox access | `{payload:[agent]}` | [V-note] |
| K12 | WhatsApp templates | AA `GET /inboxes/:id/message_templates`; `POST /inboxes/:id/sync_templates` | sync: admin | template list | WhatsApp only; 422 otherwise [V-note] |

### 6.4 Conversations

| # | SellerDesk need | Method and path | Key params | Response (key fields) | Limits and notes |
|---|---|---|---|---|---|
| CV1 | List conversations (paged) | AA `GET /conversations` | `status` (default open; `all`), `assignee_type` (me, unassigned, assigned), `inbox_id`, `team_id`, `labels[]`, `q`, `source_id`, `conversation_type`, `sort_by`, `page` | `{data:{meta:{mine_count, assigned_count, unassigned_count, all_count}, payload:[conv]}}` | 25 per page (`conversation_finder.rb:197` [V]). 1000 per minute per token (`rack_attack.rb:401` [V]). Offset paging only |
| CV2 | Changed since (time) | AA `GET /conversations?updated_within=<seconds>` | as CV1 | `payload` | Returns every match, unpaginated (`conversation_finder.rb:194-195` [V]). Do not use at scale (N14) |
| CV3 | Counts | AA `GET /conversations/meta` | as CV1 | `{meta:{mine_count, assigned_count, unassigned_count, all_count}}` | 30 per minute per token (`rack_attack.rb:391` [V]) |
| CV5 | Advanced filter | AA `POST /conversations/filter` with `{payload:[{attribute_key, filter_operator, values[], query_operator}], page?, sort_by?}` | as in payload | as CV1 | 1000 per minute per token (`rack_attack.rb:410-411` [V]) |
| CV6 | Read conversation | AA `GET /conversations/:display_id` | none | conversation partial: `meta{sender, channel, assignee, team}`, `labels`, `status`, `priority`, `can_reply`, `unread_count`, `last_activity_at`, `custom_attributes`, `muted`, `snoozed_until` | Keyed by `display_id`, not `uuid` (note 12 claim 13 [V-note]) |
| CV7 | Create conversation | AA `POST /conversations` with `{inbox_id, contact_id, source_id?, status?, assignee_id?, team_id?, snoozed_until?, additional_attributes?, custom_attributes?, message?{...}}` | caller needs inbox access | conversation partial | `source_id` generated for Api, WebWidget, WhatsApp, Email, SMS and TwilioSms; other types raise (`contact_inbox_builder.rb:14-27` [V]). `lock_to_single_conversation` reuses the last conversation (5.4). D14: never set `source_id` |
| CV8 | Update priority | AA `PATCH /conversations/:id` | `priority` only | conversation partial | Other fields not permitted [V-note] |
| CV9 | Assign or unassign | AA `POST /conversations/:id/assignments` with `{assignee_id}` or `{team_id}` | `assignee_id: null` unassigns | agent partial or `null` | Assignee is any account user; no inbox check [V-note] |
| CV10 | Change status or snooze | AA `POST /conversations/:id/toggle_status` with `{status, snoozed_until?}` | `status`: open, resolved, pending, snoozed | `{meta:{}, payload:{success, conversation_id, current_status, snoozed_until}}` | Opening as an agent-role user overwrites the assignee to the caller (N5; `conversations_controller.rb:93,181-187` [V]) |
| CV11 | Change priority | AA `POST /conversations/:id/toggle_priority` with `{priority}` | low, medium, high, urgent, or null | `200` | [V-note] |
| CV12 | Labels read and replace | AA `GET`/`POST /conversations/:id/labels` with `{labels:[titles]}` | list of titles | `{payload:[titles]}` | Replace-all on POST [V-note] |
| CV13 | Mute or unmute | AA `POST /conversations/:id/mute`, `POST /conversations/:id/unmute` | none | `200` | [V-note] |
| CV14 | Last seen and unread | AA `POST /conversations/:id/update_last_seen`; `POST /conversations/:id/unread` | none | conversation partial | `update_last_seen` throttled to 1 hour unless unread messages exist (`conversations_controller.rb:113-126` [V-note]). D8: SellerDesk owns unread state, so these calls change shared state Chatwoot uses |
| CV15 | Typing indicator | AA `POST /conversations/:id/toggle_typing_status` with `{typing_status: on or off, is_private?}` | as listed | `200` | Fires typing webhooks [V-note] |
| CV16 | Custom attributes | AA `POST /conversations/:id/custom_attributes` with `{custom_attributes{}, merge?}`; `POST .../destroy_custom_attributes` with `{custom_attributes[]}` | as listed | conversation partial | Default replaces all keys; `merge=true` merges [V-note] |
| CV17 | Delete conversation | AA `DELETE /conversations/:id` | none | `200` | Admin only (`ConversationPolicy#destroy?`). 60 per minute per account (`rack_attack.rb:319` [V]) |
| CV18 | Email transcript | AA `POST /conversations/:id/transcript` with `{email}` | `email` | `200` | 1000 per hour per account (`rack_attack.rb:312` [V]). Plan-gated on Cloud [V-note] |

### 6.5 Messages and attachments

| # | SellerDesk need | Method and path | Key params | Response (key fields) | Limits and notes |
|---|---|---|---|---|---|
| M1 | Message history | AA `GET /conversations/:cid/messages` | `before=<id>`, `after=<id>`, `filter_internal_messages` | `{meta:{labels, additional_attributes, contact, assignee, agent_last_seen_at, assignee_last_seen_at}, payload:[message]}` | No `page`. Cursor is message id. No params: latest 20. `before`: 20. `after`: up to 100, exclusive. `after` plus `before`: up to 1000, inclusive of `after` (N3; `message_finder.rb:26-57` [V]). Private notes and activity are visible to agents (note 12 claim 12 [V-note]) |
| M2 | Send text or private note | AA `POST /conversations/:cid/messages` (JSON) with `{content, private?, content_type?, content_attributes?, echo_id?, template_params?}` | member token | message partial: `id, content, inbox_id, conversation_id` (display id), `message_type` (integer), `content_type`, `status` (string), `content_attributes`, `created_at` (integer), `private`, `source_id`, `sender`, `attachments`; `echo_id` only in this response | `sender` is the token owner (2.5). Flood guard: 200 per conversation per minute (7.2). Content up to 150,000 characters [V-note]. D14 correlation key goes in `content_attributes` |
| M3 | Reply or quote | AA `POST` messages with `content_attributes{in_reply_to}` or `{in_reply_to_external_id}` | as M2 | as M2 | Resolved by `InReplyToMessageBuilder` [V-note] |
| M4 | Send with files (multipart) | AA `POST /conversations/:cid/messages` as multipart with `content`, `attachments[]` | member token | message partial | Up to 15 files; 40 MB each by default (7.5). `/upload` has its own cap (M6) [V-note] |
| M5 | Send with pre-uploaded blob | AA `POST /conversations/:cid/direct_uploads` returns `signed_id`; then M2 with `attachments:[signed_id]` | member token | ActiveStorage direct-upload JSON | Blob must belong to the account (`attachment.rb:202-204` [V-note]). Direct uploads use the ActiveStorage base lookup, not the conversation lookup (note 12 claim 13) |
| M6 | Upload from URL or file | AA `POST /upload` with `attachment` or `external_url` | member token | `{file_url, blob_id}` | 60 per hour per account, hard-coded (`rack_attack.rb:345-348` [V]) |
| M7 | Record a customer message | AA `POST /conversations/:cid/messages` with `message_type: incoming` | member token | message partial | API inboxes only; other types fail with "Incoming messages are only allowed in Api inboxes" [V-note] |
| M8 | Delivery status on API inbox | AA `PATCH /conversations/:cid/messages/:id` with `{status: sent, delivered, read or failed, external_error?}` | member token | message partial | API inboxes only; 403 otherwise (`messages_controller.rb:101-103` [V]). No show route (`routes.rb:212` [V]) |
| M9 | Retry failed send | AA `POST /conversations/:cid/messages/:id/retry` | none | message partial | Only when `failed`; enqueues `SendReplyJob` [V-note] |
| M10 | Delete message | AA `DELETE /conversations/:cid/messages/:id` | member with conversation access | soft-deleted message | No admin gate (2.7) [I] |
| M11 | Attachments of a conversation | AA `GET /conversations/:id/attachments?page=` | page | `{payload:[attachment]}` | 100 per page [V-note] |

### 6.6 Contacts

| # | SellerDesk need | Method and path | Key params | Response (key fields) | Limits and notes |
|---|---|---|---|---|---|
| F1 | List contacts | AA `GET /contacts` | `page`, `labels[]` | `{meta:{count, current_page}, payload:[contact]}` | 15 per page (`contacts_controller.rb:14` [V]). Hides contacts with no email, phone or identifier unless `crm_v2` (N2) |
| F2 | Search contacts | AA `GET /contacts/search?q=&page=` | `q` (see N1 for blank `q`) | `{meta:{count, current_page, has_more}, payload}` | 100 per minute per account (`rack_attack.rb:351` [V]). ILIKE on name, email, phone and identifier. Not subject to the F1 visibility rule (N2) |
| F3 | Filter contacts | AA `POST /contacts/filter` with `{payload[...], page?}` | filter payload | `{meta, payload}` | 15 per page. Not subject to the F1 rule (`contacts_controller.rb:65-69` [V]) |
| F4 | Read, create, update contact | AA `GET /contacts/:id`; `POST /contacts` with `{name, identifier, email, phone_number (E.164), avatar_url, blocked, additional_attributes{}, custom_attributes{}, company_id?, inbox_id?, source_id?}`; `PATCH /contacts/:id` | as listed | create: `{payload:{contact, contact_inbox}}`; read and update: `{payload: contact}` | Unique email (case-insensitive), identifier and phone per account; violations 422 with `attributes` [V-note]. `avatar_url` fetched asynchronously |
| F5 | Delete contact | AA `DELETE /contacts/:id` | none | `200` | Admin only (`ContactPolicy#destroy?`). 422 if the contact is online (`contacts_controller.rb:110` [V]) |
| F6 | Bind channel id to contact | AA `POST /contacts/:id/contact_inboxes` with `{inbox_id, source_id}` | as listed | contact inbox | On conflict, `ContactInboxBuilder` may rewrite another contact's `source_id` for Email, SMS, Twilio and WhatsApp (note 12 [V-note]) |
| F7 | Find contact by channel id | AA `POST /contact_inboxes/filter` with `{inbox_id, source_id}` | as listed | `{payload: contact}` or 404 | `routes.rb:163-166` [V] |
| F9 | Merge contacts | AA `POST /actions/contact_merge` with `{base_contact_id, mergee_contact_id}` | ids | none beyond status | Irreversible. Any member, no policy (2.7) [V] |
| F10 | Contact notes | AA `GET`/`POST /contacts/:id/notes` (`{note:{content}}`); `PATCH`/`DELETE /contacts/:id/notes/:note_id` | as listed | note rows; author is the caller | Unpaginated; no policy (2.7) [V-note] |
| F11 | Contact labels | AA `GET`/`POST /contacts/:id/labels` with `{labels:[titles]}` | list of titles | `{payload:[titles]}` | Replace-all [V-note] |
| F12 | Conversations of a contact | AA `GET /contacts/:id/conversations` | page | `{payload:[conversation]}` | 25 per page [V-note] |

### 6.7 Canned responses, teams, labels, custom attributes

| # | SellerDesk need | Method and path | Key params | Response (key fields) | Limits and notes |
|---|---|---|---|---|---|
| G1 | Canned responses | AA `GET /canned_responses?search=`; `POST`, `PATCH`, `DELETE /canned_responses[/:id]` with `{canned_response:{short_code, content}}` | `search` | raw rows | No policy on any action (2.7) [V]. Unpaginated [V-note]. D17 gates writes in SellerDesk |
| G2 | Teams | AA `GET /teams`; `POST`, `PATCH`, `DELETE /teams[/:id]` with `{team:{name, description, allow_auto_assign, icon, icon_color}}`; `/teams/:id/team_members` with `user_ids` | as listed | team rows | Admin for writes (`TeamPolicy`) [V-note]. Team on conversation via CV9 |
| G3 | Label catalogue | AA `GET /labels`; `POST`, `PATCH`, `DELETE /labels[/:id]` with `{label:{title, description, color, show_on_sidebar}}` | as listed | label rows | Admin for writes; index for agents [V-note] |

### 6.8 Webhooks

| # | SellerDesk need | Method and path | Key params | Response (key fields) | Limits and notes |
|---|---|---|---|---|---|
| H1 | Create account webhook | AA `POST /webhooks` with `{webhook:{url, name?, subscriptions[], inbox_id?}}` | admin | `{payload:{webhook:{id, name, url, account_id, subscriptions, secret, inbox?}}}` (`create.json.jbuilder`, `_webhook.json.jbuilder` [V]) | `url` is unique per account and must be http or https (`webhook.rb:29` [V]). Subscriptions limited to the list in 7.6 [V] |
| H2 | List, update, delete webhooks | AA `GET /webhooks`; `PATCH`/`DELETE /webhooks/:id` | admin | index returns the same partial, including `secret` (`index.json.jbuilder` [V]) | Used to recover a webhook after a failed create (section 10, step 5) |
| H3 | Channel-level push | Set `webhook_url` on an API inbox (K2) | admin | every event for that inbox, signed with the channel secret | No subscription filter; no retry [V-note] |

### 6.9 Reports, notifications, automation, enterprise-only

| # | SellerDesk need | Method and path | Key params | Response (key fields) | Limits and notes |
|---|---|---|---|---|---|
| I1 | Reports | AA-v2 `GET /api/v2/accounts/:id/reports/summary` (and agents, inboxes, conversations_summary, drilldown, others) | `type, id, since, until, group_by, business_hours, timezone_offset` | report JSON | Admin only (`ReportPolicy`). 100 per minute per token; 1000 per minute per account [V-note] |
| I2 | Notifications | AA `GET /notifications` (15 per page); `GET /notifications/unread_count`; `POST /notifications/read_all` | as listed | notification rows | Not needed if webhooks are used [V-note] |
| I3 | Macros, automation rules, campaigns | AA `/macros`, `/automation_rules`, `/campaigns` | admin | not read beyond routes | Outside the D23 table [I] [V-note] |
| J1 | SLA policies, custom roles, agent capacity, audit logs, SAML, applied SLAs | Routes at `config/routes.rb:155` (saml_settings), `:169` (audit_logs), `:185-187` (sla_policies, custom_roles, agent_capacity_policies), `:329` (applied_slas), with no edition guard | none | none | Controllers exist only under `enterprise/` (note 06 section 8.7 [V-note]). **[ENT — do not copy]**. On the CE build these routes have no controller; the failure mode is expected to be an error [I] [S20]. Do not depend on them |

---

## 7. Limits and conventions

### 7.1 Rate limiting (Rack::Attack)

- Enabled by default in production only (`config/initializers/rack_attack.rb:455` [V]). Off in development, test and staging.
- Global throttle `req/ip`: 3000 per minute by default (`:144` [V]). Keyed on the client IP. Applies to Application, Platform and webhook routes [V-note]. All SellerDesk egress traffic shares one bucket (section 8, item 4).
- Safelist: `RACK_ATTACK_ALLOWED_IPS` (comma-separated; `127.0.0.1` and `::1` always) (`:28-30`, `:122` [V]). `/health` is safelisted (`:126` [V]).
- Per-token throttles, keyed on the bearer token value (dashboard-style credentials use their UID) (`:53-63` [V]): conversations list 1000 per minute (`:401`), filter 1000 per minute (`:410-411`), meta 30 per minute (`:391`). Reports 100 per minute per token [V-note].
- Per-account throttles: contacts search 100 per minute (`:351`), conversation delete 60 per minute (`:319`), transcript 1000 per hour (`:312`), agent create 100 per day (`:328`), agent delete 50 per day (`:337`), `/upload` 60 per hour (`:345-348`) [V]. Reports account level 1000 per minute [V-note].
- Not throttled beyond the global ceiling: message create, update and delete; contact create and update; inbox create; direct uploads; all Platform endpoints [V-note].
- Throttled responses are 429 with `{error, retry_after}` and a `retry-after` header [V-note].

### 7.2 Message flood guard

More than 200 messages in a conversation within the last minute fails validation with "Too many messages" (`CONVERSATION_MESSAGE_PER_MINUTE_LIMIT`; note 12 claim 6 [V-note]). Bulk backfills into a single conversation need pacing [I] [S10].

### 7.3 Pagination and cursors

| Surface | Mechanism | Size | Notes |
|---|---|---|---|
| Conversations list | `page` (offset) | 25, set by `CONVERSATION_RESULTS_PER_PAGE` (`conversation_finder.rb:197` [V]) | `updated_within` bypasses paging (`:194-195` [V]) |
| Conversation counts | One aggregate with the same filters | n/a | `conversation_finder.rb:161-171` [V-note] |
| Contacts list and filter | `page` | 15 (`contacts_controller.rb:14` [V]) | Not configurable |
| Contact search | `page` with `has_more` | 15 | Fetches 16 rows to compute `has_more` [V-note] |
| Messages | `before` and `after` by message id | 20, 100 (exclusive), 1000 (inclusive with `before`) | No time cursor. Ordered by `created_at` but cursored by `id`; ids may not follow `created_at` [V-note] |
| Notifications, attachments, contact conversations | `page` | 15 notifications; 100 attachments; 25 contact conversations | [V-note] |
| Not paginated | Inboxes, agents, labels, teams, canned responses, webhooks, contact notes, inbox members, custom attribute definitions | n/a | [V-note] |

### 7.4 Error envelopes

| Status | When | Body | Evidence |
|---|---|---|---|
| 401 | Invalid token; bot not allowed; account suspended; Pundit denial; Platform non-permissible resource or invalid token | `{error}` | `request_exception_handler.rb:24-26,38-39` [V]; `ensure_current_account_helper.rb:11` [V]; `platform_controller.rb:20,31` [V] |
| 402 | Agent cap reached | `{error}` | `agents_controller.rb:21-22` [V] |
| 403 | Message status update on a non-API inbox; API access disabled (Enterprise cloud gate) | `{error}` | `messages_controller.rb:101-103` [V]; Enterprise gate [V-note] |
| 404 | `RecordNotFound` (also `contact_inboxes/filter` miss) | `{error: "Resource could not be found"}` | `request_exception_handler.rb:21-23` [V]; message text [V-note] |
| 422 | `RecordInvalid` (`{message, attributes}`), missing parameters, custom errors | `{message, attributes}` or `{error}` | [V-note]; the blank-`q` case (N1) does not produce this |
| 429 | Rack::Attack | `{error, retry_after}` | [V-note] |

### 7.5 File and content limits

- Up to 15 attachments per message (`app/models/message.rb:46` [V-note]).
- File size from `MAXIMUM_FILE_UPLOAD_SIZE`, default 40 MB (`attachment.rb:213-218` [V-note]; `installation_config.yml:92-96` [V-note]).
- Content up to 150,000 characters (`message.rb:81` [V-note]).
- Avatars up to 15 MB, image types only (`avatarable.rb:33-35` [V-note]).
- Types: image, video and audio, plus a list including pdf, csv, txt, json, xml, Office documents, zip, 7z, rar, tar and pfx (`attachment.rb:27-40` [V-note]).

### 7.6 Account webhook delivery

- Headers: `Content-Type: application/json`, `X-Chatwoot-Delivery` (per enqueue per endpoint; not a dedupe key), `X-Chatwoot-Timestamp` (unix seconds), and `X-Chatwoot-Signature: sha256=` followed by HMAC-SHA256 of `"<timestamp>.<raw body>"` with the webhook secret (`lib/webhooks/trigger.rb:54-63` [V-note]).
- Timeout: `WEBHOOK_TIMEOUT` (installation config, default 5 seconds) (`trigger.rb:119` [V]).
- No retry for account or API-inbox webhooks. Agent-bot webhooks retry only on 429 and 500 (`trigger.rb:14,27-29,65-78` [V-note]).
- Delivery is two asynchronous hops (`EventDispatcherJob`, then `WebhookJob`). The payload is rebuilt at job run time, not at event time (note 12 claim 4 [V-note]).
- Outbound requests go through SafeFetch. Private networks are blocked unless `SAFE_FETCH_ALLOW_PRIVATE_NETWORK` is set (`lib/safe_fetch.rb:36-38` [V-note]).
- Subscription allowlist (`app/models/webhook.rb:33-36` [V]): `conversation_created`, `conversation_status_changed`, `conversation_updated`, `contact_created`, `contact_updated`, `message_created`, `message_updated`, `webwidget_triggered`, `inbox_created`, `inbox_updated`, `conversation_typing_on`, `conversation_typing_off`, `article_created`, `article_updated`, `article_deleted`. There is no assignment-specific event; `conversation_updated` fires on a fixed key list (`conversation.rb:354-372` [V-note]).
- Payload facts (note 12 claim 5 [V-note]): the conversation `id` is the display id; a message payload carries the display id under `conversation.id` and has no top-level `conversation_id`; `message_type` is a string label; private notes are delivered and activity messages are not (`message_filter_helpers.rb:8-10` [V-note]); `contact_inbox` embeds `pubsub_token`; inbox events embed channel secrets when `ENABLE_INBOX_EVENTS` is set.

---

## 8. Plan-breakers and gaps (ranked)

Severity: **P** = plan-breaker for a P0 flow as scoped; **G** = gap that SellerDesk must control; **R** = risk to manage. Decision IDs are cross-references, not new decisions.

| Rank | Sev | Gap | Trigger and impact | Evidence | Decision link |
|---|---|---|---|---|---|
| 1 | P | Instagram inboxes cannot be created through the API | `POST /inboxes` excludes `instagram`. OAuth ends on Chatwoot dashboard paths at the `FRONTEND_URL` host with no caller return URL. A headless flow must host or rewrite the redirect | 5.1; N9; note 12 claims 1, 2 and plan-breaker 5 | D12, D22 (candidate patch 1), D23, D24 |
| 2 | P | Outbound webhooks are fire-and-forget | 5 s timeout, no retry, no sequence, no dedupe. The payload is built at job time. An exception in an earlier listener makes Sidekiq retry the whole job and mints new delivery ids. Ordering is not guaranteed | 7.6; note 12 plan-breaker 2; spikes [S3], [S4], [S14] | D5, D6 |
| 3 | P | No delta read for message status | Message routes have no show. `message_updated` carries no changed attributes. Only a window re-read shows `sent` to `delivered`, `read` or `failed`. Re-reads scale with conversation length | `routes.rb:212` [V]; `webhook_listener.rb:35-42` (note 12 plan-breaker 1) | D6, D14 |
| 4 | P | One global IP ceiling shared by all tenants | 3000 per minute per IP covers the SellerDesk egress for every workspace. Production only. Self-hosted can raise the limit or allowlist the egress IP. Cloud is operator-controlled | `rack_attack.rb:144,455` [V]; 7.1 | D15, D20 |
| 5 | G | Tokens are not account-scoped | A token leak exposes every workspace the user belongs to. Per-workspace removal is B7 only | 2.2; 3.5 | D3 |
| 6 | G | No Platform-side rotation or deactivation | Rotation needs the current member token (profile reset, two calls with B4; N4). No deactivate. User delete is global | 3.5 | D3, D15 (encryption at rest) |
| 7 | G | Admin-only operations need an administrator token | Webhooks, inbox create and update, membership, reports, contact delete, teams and labels need administrator. The service identity must be an administrator | 2.6 | D3 |
| 8 | G | Message attribution needs per-member user tokens | Agent-bot tokens cannot list conversations or messages. `sender` is the token owner | 2.4; 2.5 | D3, D14 |
| 9 | G | Assignment is not validated against inbox membership; `toggle_status` overwrites | Any account user can be the assignee. Opening as an agent-role user overwrites the existing assignee | `conversations_controller.rb:181-187`; 2.7 | D4, D9 |
| 10 | G | Several member actions have no policy | Canned responses, contact merge (irreversible), message delete, notes and labels | 2.7 | D3, D16, D17 |
| 11 | G | Contact visibility differs by endpoint | Contacts with only a name are hidden from the list, but search and show find them. SellerDesk must store phone or identifier on every linked contact | `contact.rb:181-185` (note 12 claim 15); N2 | D16 |
| 12 | G | `lock_to_single_conversation` reuses the last conversation regardless of status | A create request can return a resolved conversation. D21 pins this setting, so the SellerDesk conversation model must accept reuse | `conversation_builder.rb:10-16` [V] | D21, D9, D10 |
| 13 | G | Time-based list is unpaginated; pages are offset-based | Reconciliation by `updated_within` is unbounded. Offset paging drifts under concurrent writes. Needs per-inbox windows and an explicit budget | `conversation_finder.rb:194-197` [V] | D6, D20 |
| 14 | G | WhatsApp create can return 201 without a webhook; phone number uniqueness is global | A workspace can appear connected with no webhook. A number already on another workspace cannot be connected | `whatsapp.rb:39` [V]; note 12 claim 3 | D3, D24 |
| 15 | G | Caller-controlled `provider_config.source` on WhatsApp create | A caller can skip the app-secret check and automatic webhook setup | note 12 claim 3 [V-note] | D15 (never expose the field) |
| 16 | G | Contact search with blank `q` returns no 422 | A client bug returns an empty 200, not an error | `contacts_controller.rb:27` [V]; [S19] | D18 (client contract tests) |
| 17 | G | Message flood guard at 200 per conversation per minute | Bulk backfills into one conversation fail | note 12 claim 6 [V-note]; [S10] | D5, D13 |
| 18 | G | Enterprise routes have no CE controllers | Expected failures if SellerDesk calls them on CE | `routes.rb:155,169,185-187,329` [V]; [S20] | D2 |
| 19 | G | Installation Meta credentials are Super Admin only | No API sets Embedded Signup or Instagram app config. Super Admin must be done before the first workspace. SEED shadowing and the Redis cache apply | 4.1; 4.2 | D12, D15 (Super Admin behind allowlist), D24 |
| 20 | R | Webhook payloads carry secrets | `pubsub_token` appears in conversation payloads via `contact_inbox`. Channel secrets appear in `inbox_*` events when `ENABLE_INBOX_EVENTS` is set | note 12 plan-breaker 4 | D5 (redact before persisting), D15 |
| 21 | R | Message cursor boundary differs between `after` and `after` plus `before` | Off-by-one duplicates or gaps in a reconciler | N3; `message_finder.rb:39-40,51` [V] | D6 |
| 22 | R | Creates are not idempotent | Account, inbox and webhook creates can duplicate on retry. Duplicate webhook URL returns 422 | 3.6; `webhook.rb:29` [V] | D18, D20 |

---

## 9. Swagger versus code mismatches (code treated as truth)

| # | Topic | Swagger says | Code does | Evidence | Effect |
|---|---|---|---|---|---|
| 1 | Conversation create `source_id` | Required | Optional for Api, WebWidget, WhatsApp, Email, SMS and TwilioSms (generated); other types raise | `swagger/definitions/request/conversation/create_payload.yml:2-3` [V]; `contact_inbox_builder.rb:14-27` [V] | Follow the code; never set `source_id` on outbound (D14) |
| 2 | Message create `content` | Required (`create_message_payload.yml:52`) | No presence validation; attachment-only messages are accepted | [V-note] | Do not rely on swagger validation |
| 3 | Webhook subscription enum | Omits `inbox_created` and `inbox_updated` | Accepted | `webhook.rb:33-36` [V] | Not used (D15) |
| 4 | Message `message_type` in REST | Not specified | Integer | note 12 claim 6 [V-note] | Map on read |
| 5 | Message `message_type` in webhook | String | String | note 12 claim 5 [V-note] | Two encodings for one field |
| 6 | Access header | Bearer preferred; `api_access_token` deprecated | Both accepted; Bearer wins when both are present | `swagger/index.yml` [V-note] | Use Bearer |
| 7 | Platform user password | Devise complexity described | Length 6 to 128; at least one upper, lower, digit and special character | `config/initializers/devise.rb:157`; `config/initializers/secure_password.rb` [V] | Generate passwords that meet the rules; they match the swagger description |
| 8 | Contact search without `q` | 422 (note 06) | Blank `q` bypasses the 422 render | `contacts_controller.rb:27` [V] | N1; [S19] |

---

## 10. Provisioning a workspace, step by step

**Preconditions.** Installation-level Meta app configuration is set in Super Admin if Embedded Signup or Instagram is used (4.1 and 4.2). A Platform app token is held only by the SellerDesk backend. Passwords are generated by SellerDesk, meet the rules in section 3, and are never logged.

**Placeholders.** `$CW` is the Chatwoot base URL; `$PA` is the Platform app token; `$ACC` is the account id; `$ADMIN` is the service administrator token; `<SVC_ID>`, `<MEMBER_ID>`, `<INBOX_ID>` are numeric ids; `<...>` values are supplied by SellerDesk at runtime. No real values appear in this document.

**Step 1. Create the workspace account.**

```
curl -sS -X POST "$CW/platform/api/v1/accounts" -H "Authorization: Bearer $PA" -H "Content-Type: application/json" -d '{"name":"<workspace name>","locale":"en","features":{},"limits":{}}'
```

Persist the returned `id` before the next step. Not idempotent (3.6). After a timeout, list accounts with `GET $CW/platform/api/v1/accounts` and match by the name SellerDesk stored before creating again [I].

**Step 2. Create the service identity (one per workspace).**

```
curl -sS -X POST "$CW/platform/api/v1/users" -H "Authorization: Bearer $PA" -H "Content-Type: application/json" -d '{"name":"<service name>","email":"<internal alias>","password":"<generated password>"}'
```

Persist `id` and `access_token` (encrypted). Retry: the same app-owned email returns the existing record and its token (N11). A foreign email returns 401, so use an alias SellerDesk owns.

**Step 3. Make the service identity an administrator of the workspace.**

```
curl -sS -X POST "$CW/platform/api/v1/accounts/$ACC/account_users" -H "Authorization: Bearer $PA" -H "Content-Type: application/json" -d '{"user_id":<SVC_ID>,"role":"administrator"}'
```

Retry: upsert (3.2 P12). No agent cap or invitation mail on this path in OSS.

**Step 4. Confirm the administrator token (read-only check).**

```
curl -sS "$CW/api/v1/accounts/$ACC/agents" -H "Authorization: Bearer $ADMIN"
```

Expect the service identity in the list with role `administrator`. Retry: safe read.

**Step 5. Create the account webhook (administrator token).**

```
curl -sS -X POST "$CW/api/v1/accounts/$ACC/webhooks" -H "Authorization: Bearer $ADMIN" -H "Content-Type: application/json" -d '{"webhook":{"url":"<receiver URL>","name":"sellerdesk","subscriptions":["conversation_created","conversation_updated","conversation_status_changed","message_created","message_updated"]}}'
```

Persist `payload.webhook.id` and `secret` (encrypted). The subscription list is an example subset of the allowlist in 7.6 and is a SellerDesk design choice [I]; it excludes `inbox_*` events (D15). `conversation_updated` is the only route to assignment changes (8, item 9). Retry: a duplicate URL returns 422; recover by listing `GET $CW/api/v1/accounts/$ACC/webhooks` as an administrator, which returns `secret` (H2).

**Step 6. Create the channel inbox.** Choose one path.

(a) WhatsApp Cloud (manual):

```
curl -sS -X POST "$CW/api/v1/accounts/$ACC/whatsapp/manual/preview" -H "Authorization: Bearer $ADMIN" -H "Content-Type: application/json" -d '{"waba_id":"<waba id>","phone_number_id":"<phone number id>","access_token":"<meta token>"}'
curl -sS -X POST "$CW/api/v1/accounts/$ACC/whatsapp/manual/connect" -H "Authorization: Bearer $ADMIN" -H "Content-Type: application/json" -d '{"waba_id":"<waba id>","phone_number_id":"<phone number id>","access_token":"<meta token>","app_secret":"<app secret>","inbox_name":"<name>"}'
```

The 201 response carries `id`, `webhook_setup` and `webhook_error`. If `webhook_setup` is false, call `POST $CW/api/v1/accounts/$ACC/whatsapp/manual/<INBOX_ID>/setup_webhook`. Retry: a second connect for the same number is expected to fail the global phone-number uniqueness (5.2; [S25]) [I].

(b) API inbox (SellerDesk-hosted channel):

```
curl -sS -X POST "$CW/api/v1/accounts/$ACC/inboxes" -H "Authorization: Bearer $ADMIN" -H "Content-Type: application/json" -d '{"name":"<name>","channel":{"type":"api","webhook_url":"<receiver URL>","hmac_mandatory":true}}'
```

Persist `id`, `channel_id`, `inbox_identifier`, `hmac_token` and `secret` (encrypted). Not idempotent (5.3). Before a retry, list `GET $CW/api/v1/accounts/$ACC/inboxes`. Use this path only if the design needs SellerDesk-owned inbound (D13, D14); its channel webhook is not retried either (7.6). `hmac_mandatory` is a SellerDesk choice [I].

**Step 7. Pin the inbox settings (values from D21, status Proposed).**

```
curl -sS -X PATCH "$CW/api/v1/accounts/$ACC/inboxes/<INBOX_ID>" -H "Authorization: Bearer $ADMIN" -H "Content-Type: application/json" -d '{"lock_to_single_conversation":true,"allow_messages_after_resolved":true,"greeting_enabled":false,"working_hours_enabled":false,"enable_auto_assignment":false,"csat_survey_enabled":false}'
```

Idempotent. Read the lock behaviour in 5.4 before relying on it: with `lock_to_single_conversation` on, a create request reuses the latest conversation even when it is resolved.

**Step 8. Add members and their inbox memberships.** For each member:

(a) `POST $CW/platform/api/v1/users` (step 2 pattern; no mail). Persist `id` and `access_token` (encrypted). This is the member's agent identity (D3).

(b) `POST $CW/platform/api/v1/accounts/$ACC/account_users` with `{"user_id":<MEMBER_ID>,"role":"agent"}`.

(c) Inbox membership, full list, for each inbox the member should see:

```
curl -sS -X PATCH "$CW/api/v1/accounts/$ACC/inbox_members/update" -H "Authorization: Bearer $ADMIN" -H "Content-Type: application/json" -d '{"inbox_id":<INBOX_ID>,"user_ids":[<MEMBER_ID>]}'
```

Idempotent full replacement (K9). Without (c), an agent sees no conversations in that inbox (5.5).

**Step 9. Verify.**

- `GET $CW/api/v1/accounts/$ACC/inboxes` with the member's token shows the expected inboxes.
- `GET $CW/api/v1/accounts/$ACC/conversations?status=all&page=1` with the member's token returns at most 25 items.
- `GET $CW/api/v1/accounts/$ACC/inbox_members/<INBOX_ID>` with `$ADMIN` lists the members.
- `GET $CW/api/v1/accounts/$ACC/webhooks` with `$ADMIN` shows one webhook with the expected URL and subscriptions.

**Revocation (D3).** `DELETE $CW/platform/api/v1/accounts/$ACC/account_users/destroy` with `{"user_id":<MEMBER_ID>}`, then delete SellerDesk's stored token. The Chatwoot user row remains, and the token keeps working in the member's other workspaces (3.5).

---

## 11. Contract tests to keep per Chatwoot upgrade

Note 10 section 8.4 lists the baseline; the remaining items are additions from this analysis.

1. Platform: create, show, update and delete an account; list is permissible-scoped; foreign account and foreign user return 401 `Non permissible resource` (N11).
2. Platform user: create returns `access_token`; an existing app-owned email returns the same record; the token endpoint returns the current token; membership add and remove are idempotent.
3. Profile reset: the old token returns 401 after a reset; the replacement works from the reset response or from the Platform token endpoint (S21).
4. Application API auth: Bearer and legacy header both work; a Platform app token is rejected; the bot allowlist is unchanged; a suspended account returns 401.
5. Conversations: default `status=open`; `status=all`; page size 25; `updated_within` response shape; meta counts; filter payload shape.
6. Messages: `before` 20; `after` 100 and exclusive; `after` plus `before` 1000 and inclusive (N3); `sender` equals the token owner; a namespaced `content_attributes` key round-trips; `echo_id` appears only in the POST response; REST `message_type` is an integer and webhook `message_type` is a string.
7. Message status `PATCH` works on an API inbox and returns 403 on other types.
8. Contacts: list hides contacts without email, phone or identifier; search and filter visibility (N2); blank `q` behaviour (S19), pinned as current behaviour so a change is flagged.
9. Inbox create: `instagram` is rejected; WhatsApp manual connect body and 201 shape, including `webhook_setup`; Twilio route present.
10. Webhooks: subscription allowlist; header names and the signature input `"<timestamp>.<raw body>"`; no retry on a 500 receiver (S3); duplicate URL returns 422; index returns `secret` only for administrators.
11. Installation config: `GlobalConfigService` shadowing behaviour (S22) and cache clearing on commit.
12. Rack::Attack: the `req/ip` threshold and safelist on a production-like host (S8); per-token throttles.
13. Swagger build (note 10 section 8.4 item 10) diffed against the expected JSON and section 9; Enterprise-only routes on CE must stay failures (S20); the OAuth redirect host comes from `FRONTEND_URL` (note 10 section 8.4 item 7).

---

## 12. Implications for SellerDesk

These are factual consequences for the decision register. They do not add decisions.

- **D1, D2 (engine, CE-only).** Every OSS route in section 6 is available without Enterprise code. The CE build has no `voice` inbox and no Enterprise routes (J1). OSS usage caps default to 100000 (note 06 [V-note]), so SellerDesk must enforce its own member and inbox caps. Any `enterprise/` code is **[ENT — do not copy]**.
- **D3 (tenancy and identities).** The service identity needs the administrator role (step 3). Each member's agent identity is a separate Chatwoot user per workspace whose token is the sender identity. One user token spans every workspace that user belongs to (2.2), so tokens stay encrypted and per-workspace users stay distinct, as D3 already requires. Per-workspace removal is B7 (3.5). Platform rotation is unavailable, so rotation uses the profile reset path (N4; [S21]). Phone numbers are unique across the whole installation (5.2), so one WhatsApp number can belong to one workspace only.
- **D4 (source of truth).** Commands (send, assign, status, labels) go through the Application API. Reads from the projection depend on webhooks plus windowed reads, because conversation lists are offset-paged and `updated_within` is unbounded (7.3; section 8, items 3 and 13). `toggle_status` and assignment side effects (N5, 8 item 9) must be modelled as commands with explicit follow-up writes.
- **D5 and D6 (ingestion and reconciliation).** Account webhooks have no retry and no sequence, and `X-Chatwoot-Delivery` is not a dedupe key (7.6). The receiver persists before acknowledging and reconciles by reading windows. Message status changes have no delta read (8, item 3).
- **D7 (realtime).** SellerDesk's realtime is its own. Chatwoot's ActionCable is not part of the surface analysed here [I]. Webhook payloads include `pubsub_token`, so redaction is required before any broadcast (8, item 20).
- **D8 (unread).** Chatwoot's `agent_last_seen_at` moves on agent reads and does not trigger `conversation_updated` for last-seen fields (note 12 section 9 [V-note]). D8 says SellerDesk ignores that state, so CV14's `update_last_seen` and `unread` calls should not be made as side effects.
- **D9 (needs action).** `waiting_since` serialises NULL as 0 (note 12 claim 9 [V-note]). It is a cross-check only, as D9 says. Assignment (CV9 endpoint) is unvalidated, so SellerDesk validates assignees against its own membership (8, item 9).
- **D10 (tabs).** The default conversation list is `status=open` (N14), so an "All" tab needs `status=all`. The counts endpoint (CV3) follows the same filters.
- **D11 (24h window).** Chatwoot enforces the WhatsApp window on send (async `failed`) but not Instagram; `can_reply` is advisory for Instagram (note 12 claim 8 [V-note]). SellerDesk enforces both server-side.
- **D12 (onboarding).** WhatsApp manual and Twilio are API-provisionable. Embedded Signup needs Super Admin app config (4.4). Instagram is browser-only and returns to Chatwoot dashboard paths (N9; 8, item 1). The edge rewrite in D12 is consistent with these redirect facts; the register's patch alternative appears in D22 as candidate patch 1.
- **D13 (attachments).** `/upload` is capped at 60 per hour per account, so media goes through direct uploads or the multipart message path. The defaults are 15 attachments per message and 40 MB per file (7.5). Blob ownership is enforced.
- **D14 (outbound correlation).** `source_id` on an outgoing message suppresses the provider send for WhatsApp, Instagram and others (note 12 claim 7 [V-note]); never set it. `content_attributes` accepts any key and round-trips through the POST response and `message_created` webhooks. `echo_id` does not round-trip to webhooks (N6). Use a namespaced key such as the register's `sellerdesk_client_message_id`, and avoid Chatwoot's reserved keys (note 12 claim 6 [V-note]).
- **D15 (security boundaries).** No `inbox_*` subscriptions. Redact `pubsub_token` and channel secrets before persistence (8, item 20). The shared Rack::Attack ceiling needs an egress allowlist or a raised limit (8, item 4). `RACK_ATTACK_*` and `SAFE_FETCH_ALLOW_PRIVATE_NETWORK` are edge configuration. Super Admin sits behind the allowlist, as D15 already states.
- **D16 (customers).** Chatwoot contacts are linked, not authoritative. Store phone or identifier on every linked contact (8, item 11). Contact merge is irreversible and unguarded (2.7), so SellerDesk restricts it.
- **D17 (canned responses).** Chatwoot has no policy on canned responses (2.7). SellerDesk gates writes. Reads are unpaginated (7.3).
- **D18 (foundations).** Provisioning needs a Platform token and a stable service identity before any workspace is created (section 10). Section 11's contract tests are the CI scope for the Chatwoot client.
- **D20 (runtime).** The budget inputs are the 3000 per minute shared ceiling and the per-token caps (7.1). The installation-config write path scans the whole Redis keyspace on each commit (4.2), a cost on the Chatwoot side if SellerDesk writes installation config.
- **D21 (inbox settings).** Every pinned value is writable through PATCH (step 7). `lock_to_single_conversation=true` reuses the latest conversation regardless of status (5.4). The SellerDesk design treats this as expected behaviour.
- **D22 (patch policy).** Gaps that could justify a candidate patch: Platform token rotation and deactivation (8, item 6), member-action authorization (8, item 10), message status delta (8, item 3), and the Instagram redirect (N9). Each would be a core change and would need the contract test and owner D22 requires.
- **D23 (P0 channels).** The P0 WhatsApp and Instagram scope includes Instagram, which the API cannot create (8, item 1). Email, LINE, Telegram and SMS are API-creatable but outside the D23 table (5.1).
- **D24 (Meta prerequisites).** WhatsApp manual connect needs an app secret and live Meta checks (5.2). Embedded Signup and Instagram need the installation Meta app config in Super Admin (4.4). The `DISABLE_META_*` switches are not enforced on self-hosted installs (4.3). These are day-one items.

---

## 13. Runtime spikes and open items

Spikes have not been run. Each needs a non-production Chatwoot instance and a test workspace. Use placeholders; keep tokens out of shell history. The spike IDs S19 to S28 are new; S1 to S14 are from note 12 and remain open.

| Spike | Question | Procedure (sketch) | Expected result or decision it informs |
|---|---|---|---|
| S19 | Does blank `q` on contact search return 422? | `curl -sS -o /dev/null -w '%{http_code}' "$CW/api/v1/accounts/$ACC/contacts/search" -H "Authorization: Bearer $TOKEN"` | Expect 200 with an empty payload, not 422 (N1). If 422, N1 is wrong |
| S20 | What does a CE build return for an enterprise-only route? | `GET $CW/api/v1/accounts/$ACC/sla_policies` on a CE build | Expect a non-200 error. Record the status (8, item 18) |
| S21 | Does profile reset rotate the token and return the new one? | With a test member token T1: `POST $CW/api/v1/profile/reset_access_token`; then call with T1; then `POST $CW/platform/api/v1/users/<ID>/token` | Expect a new token in the reset response; T1 then returns 401; the Platform token endpoint returns the new token (3.5, B8) |
| S22 | Does a blank `InstallationConfig` row shadow the env var? | Create a blank row for a test key; set the matching env var; read through `GlobalConfigService.load` | Expect the blank value and no env copy (4.1). Also confirm a Super Admin save clears the Redis cache |
| S23 | Message cursor boundaries | Create messages m1, m2, m3. `GET .../messages?after=<m1>` should exclude m1. `GET .../messages?after=<m1>&before=<m3>` should include m1 | Confirms N3 |
| S24 | Assignment overwrite by `toggle_status` | Agent-role member B calls `toggle_status` with `status=open` on a conversation assigned to member A | Expect the assignee to become B (N5) |
| S25 | Global WhatsApp phone uniqueness | Connect the same test number in two accounts | Expect 422 on the second (5.2) |
| S26 | Webhook secret visibility and duplicate URL | As administrator: create a webhook; create it again with the same URL; list it. As an agent-role member: list webhooks | Duplicate returns 422; administrator list shows `secret`; member list returns 401 (2.6, H2) |
| S27 | Foreign platform user | Create a user in platform app A; call P6 with the same email from platform app B | Expect 401 (N11) |
| S28 | Platform path and signup gate | With `ENABLE_ACCOUNT_SIGNUP` at its default (false), call P1 | Expect the account to be created (3.4) |
| S1 to S14 | From note 12 | Contact-inbox `pubsub_token` (S1); inbox secrets (S2); webhook headers and no retry (S3); ordering and Wisper semantics (S4, S14); WhatsApp `source` and webhook (S5, S6); snooze lookback (S7); Rack::Attack enforcement (S8); redirect host (S9); flood guard (S10); Instagram 422 (S11); platform token in response (S12); EXPLAIN on large tables (S13) | As listed in note 12 |

**Open items (not verified in this pass).**

- Blank `q` runtime status (S19).
- Whether the profile reset response includes the new token for an API-token caller (the partial's `authenticated_resource` branch) (S21).
- Whether `POST /inboxes` with `instagram` returns 422 (note 12, S11).
- Whether `Account` names are unique (affects P1 retry) [I].
- Token-call MFA enforcement (`check_account_mfa_enforcement`) and `validate_token_api_access` (the 403 gate) were not re-read.
- `GET /api/v1/profile` contents (note 06 section 12).
- `ContactMergeAction` internals and what it moves.
- `ReportPolicy`, `LabelPolicy`, `TeamPolicy` and `UserPolicy` bodies (taken from notes).

---

## Appendix: Evidence index

Paths are relative to the Chatwoot checkout unless they start with `/`. "Re-checked" means read in source during this pass. "Note" means taken from the cited note with its own `path:line`.

| ID | Claim | Tag | Source | Re-checked |
|---|---|---|---|---|
| E1 | Bot endpoint allowlist | V | `app/controllers/concerns/access_token_auth_helper.rb:2-7` | Yes |
| E2 | Platform app rejected on Application API | V | `access_token_auth_helper.rb:48-53` | Yes |
| E3 | Membership is the tenant boundary for user tokens; suspension | V | `app/controllers/concerns/ensure_current_account_helper.rb:11,15-18` | Yes |
| E4 | Pundit maps to 401; RecordNotFound maps to 404 | V | `app/controllers/concerns/request_exception_handler.rb:21-26,38-39` | Yes |
| E5 | Platform controller base, token owner, permissibles | V | `app/controllers/platform_controller.rb:1-3,8,20,28-31` | Yes |
| E6 | Platform account create, list, destroy | V | `app/controllers/platform/api/v1/accounts_controller.rb:2-6,11-15,24-25,48` | Yes |
| E7 | Platform user create: existing user, permissible, no confirmation | V | `app/controllers/platform/api/v1/users_controller.rb:11-17` | Yes |
| E8 | Platform user partial fields | V | `app/views/platform/api/v1/models/_user.json.jbuilder` | Yes |
| E10 | Platform membership upsert and removal | V | `app/controllers/platform/api/v1/account_users_controller.rb:3,9-18` | Yes |
| E11 | Platform routes | V | `config/routes.rb:679-701` | Yes |
| E12 | Profile reset: token auth, current user, regenerate | V | `app/controllers/api/v1/profiles_controller.rb:1,4,53-56,60-61`; `config/routes.rb:559` | Yes |
| E13 | Reset response renders user partial | V | `app/views/api/v1/profiles/reset_access_token.json.jbuilder`; `app/views/api/v1/models/_user.json.jbuilder:8` | Yes |
| E15 | Agent builder: mail, temporary password, cap, 402 | V | `app/builders/agent_builder.rb:24-41,52-54,66-69`; `app/controllers/api/v1/accounts/agents_controller.rb:21-22,82` | Yes |
| E17 | Rate-limit throttles and enablement | V | `config/initializers/rack_attack.rb:28-30,53-63,122,126,144,312,319,328,337,345-348,351,391,401,410-411,455` | Yes |
| E19 | Meta incident switches default true | V | `config/installation_config.yml:283-294` (value at 284 re-checked) | Partly |
| E20 | GlobalConfig cache TTL, blank caching, clear on commit, keyspace scan | V | `lib/global_config.rb:4,23-26,40-50`; `app/models/installation_config.rb:53,77` | Partly (scan detail from note 10) |
| E21 | GlobalConfigService load, ENV copy, shadowing | V | `lib/global_config_service.rb:2-16` (lines 8, 12, 14 re-checked) | Yes |
| E22 | Super Admin configuration routes; `installation` namespace is onboarding | V | `config/routes.rb:822,843,870-873` | Yes |
| E24 | Inbox create allowlist and channel creation | V | `app/controllers/api/v1/accounts/inboxes_controller.rb:100-103,106-108` | Yes |
| E25 | Inbox, WhatsApp manual, Twilio, members, messages, contact inbox routes | V | `config/routes.rb:163-166,200-201,212,390-395,457-460` | Yes |
| E26 | `lock_to_single_conversation` lookup | V | `app/builders/conversation_builder.rb:10-16` | Yes |
| E27 | Sender attribution | V | `app/builders/messages/message_builder.rb:137-161` | Yes |
| E28 | Message status update is API-inbox only | V | `app/controllers/api/v1/accounts/conversations/messages_controller.rb:2,101-103` | Yes |
| E29 | `echo_id` is an accessor | V | `app/models/message.rb:85` | Yes |
| E31 | Message cursors | V | `app/finders/message_finder.rb:26-57` | Yes |
| E32 | Conversation default status, page size, `updated_within` | V | `app/finders/conversation_finder.rb:4,139,194-197` | Yes |
| E33 | `toggle_status` open handling | V | `app/controllers/api/v1/accounts/conversations_controller.rb:93,177-187` | Yes |
| E34 | `User#agent?` is the membership role | V | `app/models/concerns/user_attribute_helpers.rb:38-40` | Yes |
| E35 | Contact search blank `q` path and view | V | `app/controllers/api/v1/accounts/contacts_controller.rb:26-27`; `app/views/api/v1/accounts/contacts/search.json.jbuilder` | Yes |
| E36 | Contact index, filter, search visibility, per-page size, online delete | V | `contacts_controller.rb:14,16,22,65-69,110,125-131` | Yes |
| E37 | Canned responses have no authorization | V | `app/controllers/api/v1/accounts/canned_responses_controller.rb` | Yes |
| E38 | Contact merge has no authorization | V | `app/controllers/api/v1/accounts/actions/contact_merges_controller.rb` | Yes |
| E39 | ContactInbox source-id generation | V | `app/builders/contact_inbox_builder.rb:14-27,31-51` | Yes |
| E40 | Webhook URL uniqueness, event allowlist, views with `secret` | V | `app/models/webhook.rb:29,33-36`; `app/views/api/v1/accounts/webhooks/_webhook.json.jbuilder`, `index.json.jbuilder`, `create.json.jbuilder` | Yes |
| E41 | Webhook authorization is admin only | V | `app/policies/webhook_policy.rb`; `app/controllers/api/v1/accounts/webhooks_controller.rb:2` | Yes |
| E42 | WhatsApp phone number uniqueness has no account scope | V | `app/models/channel/whatsapp.rb:39` | Yes |
| E43 | Password length and content rules | V | `config/initializers/devise.rb:157`; `config/initializers/secure_password.rb` | Yes |
| E45 | Enterprise API and webhook gate **[ENT — do not copy]** | V | `enterprise/app/models/enterprise/account.rb:92-96` | Note (12) |
| E46 | Endpoint inventory, auth model, plan-breakers | V-note | `tmp/sellerdesk-research/06-api-surface.md` | Partly |
| E47 | Verified corrections (claims 1 to 16) | V-note | `tmp/sellerdesk-research/12-verification.md` | Partly |
| E48 | Configuration sections 3.1 to 3.3 and contract tests 8.4 | V-note | `tmp/sellerdesk-research/10-platform-ops-licensing.md` | Yes (read this pass) |
| E49 | Decision register D1 to D24; D3, D14, D21 and D23 re-read | Decision | `docs/unified-inbox/10-architecture-decisions.md` | Partly |
