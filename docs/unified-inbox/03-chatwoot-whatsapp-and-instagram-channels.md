# SellerDesk Unified Inbox: how Chatwoot implements the WhatsApp Cloud and Instagram channels

> **Status: ANALYSIS — derived from Chatwoot v4.20.2 @ 1d5c836c8f; nothing executed**

**Purpose.** How Chatwoot's WhatsApp Cloud and Instagram channels onboard, receive, send, window, template and report health, so an engineer can decide how SellerDesk connects to them, consumes them, and whether a native adapter is needed later. States facts and consequences. Register decisions are cited by ID, not restated.

**Checkout.** `/Users/p0m072g/Documents/chatwoot`, branch `develop`, HEAD `1d5c836c8f`. Paths are relative to the checkout root; Enterprise paths are under `enterprise/`. **Register:** `/Users/p0m072g/Documents/sellerdesk/docs/unified-inbox/10-architecture-decisions.md` (decisions D1–D24; spikes S1–S18).

| Tag | Meaning |
|---|---|
| [V] | Read in Chatwoot source in this pass; `path:line` given where checked |
| [N] | From the research notes (03, 04, 01, 12); spot-checked only |
| [I] | Inferred from code; not executed |
| [U] | Unverified: not in the checkout, or depends on a gem or external service |
| [S#] | Needs a runtime spike (register §5 ID, or one marked "proposed") |
| **[ENT — do not copy]** | Code under `enterprise/` (commercial licence); not in CE (D2) |

**Platform policy.** Meta, WhatsApp and Instagram policy, error-code meanings and current API limits are not asserted here. Where code encodes a number or meaning, it is cited as "per code at `file:line`; verify with current Meta developer documentation."

## Contents

- [0. Summary](#0-summary) and [0.2 Corrections](#02-corrections-to-the-research-notes) · [1. Implementations](#1-implementations) · [2. Onboarding](#2-onboarding) · [3. WhatsApp inbound](#3-whatsapp-inbound) · [4. Instagram inbound](#4-instagram-inbound) · [5. Outbound](#5-outbound) · [6. Window rules](#6-window-rules)
- [7. WhatsApp templates](#7-whatsapp-templates) · [8. Token lifecycle and health](#8-token-lifecycle-and-health) · [9. Capabilities matrix](#9-capabilities-matrix) · [10. Gotchas](#10-gotchas-for-headless-integration) · [11. Logic worth mirroring](#11-logic-worth-mirroring) · [12. Instagram OAuth landing options](#12-instagram-oauth-landing-options) · [13. Implications](#13-implications-for-sellerdesk) · [14. Open items and spikes](#14-open-items-and-spikes) · [Appendix A. Evidence index](#appendix-a-evidence-index)

---

## 0. Summary

1. **P0 needs only OSS paths.** WhatsApp Cloud and Instagram Login (D23) are implemented in `app/`, `lib/` and `config/`. Enterprise overlays touch the same areas (`enterprise/app/services/enterprise/whatsapp/incoming_message_base_service.rb`, `enterprise/app/models/enterprise/concerns/inbox.rb`); their effect on P0 is not traced here [U]. **[ENT — do not copy]**
2. **Onboarding is partly headless.** WhatsApp can be fully headless (manual connect with a system-user token) or headless with a browser step (Embedded Signup). Instagram Login cannot create a channel from a token: the seller completes Meta consent in a browser, and the callback creates the channel and redirects to `FRONTEND_URL` [V] §2.
3. **Chatwoot does not enforce the window on send.** WhatsApp accepts a closed-window send and marks it `failed` asynchronously with no Meta call. Instagram sends to Meta regardless. SellerDesk must enforce the window before calling Chatwoot (D11) [V] §6.
4. **Inbound acknowledges, then drops silently.** Controllers return 200 before processing. Unknown channels, reauthorization state, blocked contacts, profile-fetch failures and media-download failures lose messages with no signal [V] §3.4, §4.5.
5. **Outbound has no retry and can look like `sent` forever.** Exceptions and Meta errors without a message leave `status` unchanged. Only `POST …/messages/:id/retry` re-sends [V] §5.5.
6. **Secrets are exposed; health is weakly visible; identity is installation-global.** Inbox JSON returns full `provider_config` to administrators. WhatsApp manual reauthorization is invisible, Instagram `expires_at` is hidden, and one error 190 disconnects Instagram inbound. One WhatsApp number and one Instagram account each map to one account per installation [V] G1, §8.6, §2.10.

### 0.2 Corrections to the research notes

This pass re-read the code behind the research notes. Where they disagree, this table governs. Notes 03 §N and 12 remain authoritative for items they cover.

| # | Note says | Code says | Evidence |
|---|---|---|---|
| C1 | 04 §3h, §7.8: inbound Instagram media is **not downloaded**. | Listed types (`image, file, audio, video, share, story_mention, ig_reel, ig_post, ig_story`) **are** downloaded at ingest inside the message transaction, and a failure rolls the message back. `reel`, `location` and `fallback` are not downloaded. | `app/builders/messages/messenger/message_builder.rb:14-19,31-44`; `app/builders/messages/instagram/base_message_builder.rb:11-19` [V] |
| C2 | 04 §3h, §7.8: consumers get a durable copy. | For incoming `Channel::Instagram` messages, `data_url` and `thumb_url` are the **Meta CDN URL**, even when a blob exists. | `app/models/attachment.rb:98,125-138,172-178` [V] |
| C3 | 03 §H: template sync runs for active WhatsApp channels. | The template scheduler is **not** provider-filtered (360dialog included); the health scheduler is. | `app/jobs/channels/whatsapp/templates_sync_scheduler_job.rb:4-9` vs `health_sync_scheduler_job.rb:4-9` [V] |
| C4 | 03 §B5/§I: REST template key is `additional_attributes.template_params`. | Request key is top-level `template_params`; storage is `additional_attributes.template_params`. | `app/builders/messages/message_builder.rb:153-154,177` [V] |
| C5 | 04 §2c, §9g: the Instagram callback lands on one fixed path. | Four path shapes; two are shared with other channels' routes. Invalid state returns a bare 400. | `config/routes.rb:27-36`; `app/controllers/instagram/callbacks_controller.rb:24-32,59-76,138-158` [V] |
| C6 | 04 §6a/§6c: Instagram reauthorization is triggered only by error 190. | Also for `unified_login`: any `access_token` read after `expires_at` prompts reauthorization, on every read. | `app/models/channel/instagram.rb:90-95` [V] |
| C7 | 03 §C2/§K.12: unsigned payloads are accepted only for manual channels with no secret. | Fail-open applies whenever `app_secret_pending?` is true; the mismatch is logged and the request is processed. | `app/controllers/webhooks/whatsapp_controller.rb:52-62`; `app/models/channel/whatsapp.rb:129-131` [V] |
| C8 | 04 §2b: unified pending connection is in Redis for 10 minutes. | Encrypted with `Redis::SecureStorage` (AES-256-GCM); payload includes the Meta token response; deleted only after a successful connect, so replayable until TTL. | `app/services/instagram/pending_connection.rb:2-39`; `lib/redis/secure_storage.rb:4-22` [V] |
| C9 | 03 §G: media failures return nil and save the message without the attachment. | Only the metadata GET failure returns nil. A **download** failure raises and rolls back the message. | `app/services/whatsapp/incoming_message_whatsapp_cloud_service.rb:11-28`; `incoming_message_base_service.rb:29-49` [V]; `Down` 5.4.0 raise semantics [U] |
| C10 | 03 §G/§K: all entries, changes, messages and statuses are processed. | Only `entry[0].changes[0].value`, `messages[0]` and `statuses[0]`. Channel lookup for `whatsapp_business_account` payloads has no URL fallback. | `incoming_message_whatsapp_cloud_service.rb:8`; `incoming_message_base_service.rb:38,52`; `app/jobs/webhooks/whatsapp_events_job.rb:167-182` [V] |
| C11 | 03 §H: WhatsApp reauthorization is visible in inbox JSON. | Shown only when `provider_config.source == 'embedded_signup'`; manual channels always report `false`. | `app/views/api/v1/models/_inbox.json.jbuilder:157-161` [V] |
| C12 | 03 §J.1/§K: the window is 24 h from the newest incoming message. | Anchor = newest `incoming` message **in the same conversation**, by primary key. Clock = Chatwoot ingest `created_at`; Meta's inbound `timestamp` is not mapped. | `app/services/conversations/message_window_service.rb:67-69`; no `external_created_at` in `app/services/whatsapp` [V] |
| C13 | 04 §5: Instagram `can_reply` uses the HUMAN_AGENT flag as the send rule. | With the flag on, `can_reply` is true for 7 days for any sender. The tag applies only to `User` senders whose last incoming message is older than 24 h. Whether Meta accepts untagged bot sends after 24 h: [U]. | `app/services/conversations/message_window_service.rb:55-65`; `app/services/facebook/human_agent_tag_helpers.rb` [V] |
| C14 | 12 claim 5g: inbox events leak channel secrets. | Confirmed, and wider: Instagram and Facebook Page channels have no `serializable_hash` override, so their tokens serialise. Only WhatsApp strips `business_management_token`. | `app/models/channel/whatsapp.rb:87-88`; no override in `channel/instagram.rb`, `channel/facebook_page.rb` [V] |

---

## 1. Implementations

| Implementation | Model and key | New SellerDesk connections? | Graph host and version | Inbound route | Outbound service |
|---|---|---|---|---|---|
| WhatsApp Cloud | `Channel::Whatsapp`, `provider: 'whatsapp_cloud'` | **Yes**: Embedded Signup and manual v2 both write it | `WHATSAPP_CLOUD_BASE_URL` (default `https://graph.facebook.com`); per-operation versions §5.3 [V] `whatsapp_cloud_service.rb:116` | `/webhooks/whatsapp/:phone_number` `config/routes.rb:758-759` | `Whatsapp::Providers::WhatsappCloudService` |
| WhatsApp 360dialog (legacy) | `provider: 'default'` | No | `360DIALOG_BASE_URL` (default `https://waba.360dialog.io/v1`) | Same route; token in `?webhook_token=` | `Whatsapp::Providers::Whatsapp360DialogService` |
| Instagram Login | `Channel::Instagram`, `auth_type: 'instagram_login'` | **Yes** (the installation default) | `graph.instagram.com/{INSTAGRAM_API_VERSION}` (v22.0, locked) `channel/instagram.rb:110-113` | `/webhooks/instagram` `config/routes.rb:760-761` | `Instagram::SendOnInstagramService` |
| Instagram Unified Login | `Channel::Instagram`, `auth_type: 'unified_login'` | Only if `INSTAGRAM_LOGIN_METHOD` is switched; D12 says avoid | `graph.facebook.com/{INSTAGRAM_API_VERSION}` `channel/instagram.rb:111` | `/webhooks/instagram` | Same |
| Instagram via Facebook Page | `Channel::FacebookPage` with `instagram_id` | Via `POST …/callbacks/register_facebook_page` `config/routes.rb:172` | Hard-coded `graph.facebook.com/v11.0/me/messages` `instagram/messenger/send_on_instagram_service.rb:12-17` | IG-linked events on `/webhooks/instagram`; Page events on `/bot`, outside `/webhooks/*` `config/routes.rb:752` | `Instagram::Messenger::SendOnInstagramService` via `SendReplyJob` |

**Routing.** `Webhooks::InstagramEventsJob#find_channel` tries `Channel::Instagram` by `instagram_id`, then `Channel::FacebookPage`. If both exist, the `Channel::Instagram` inbox receives the event (`app/jobs/webhooks/instagram_events_job.rb:117-126`). `SendReplyJob` sends `Channel::FacebookPage` conversations with `additional_attributes.type == 'instagram_direct_message'` through the Instagram Messenger sender [V] `app/jobs/send_reply_job.rb`.

---

## 2. Onboarding

### 2.1 Headless versus browser

| Path | Headless via admin API? | Browser step | Records and when | Notes |
|---|---|---|---|---|
| WhatsApp Embedded Signup | Yes, once the browser has produced `code`, `waba_id` and `phone_number_id` via Meta's JS SDK | Yes: Meta SDK popup on a domain allowed by the Meta app | Channel + Inbox in one transaction; webhook setup afterwards (§2.2) | Chatwoot must hold the same app (`WHATSAPP_APP_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_CONFIGURATION_ID`). Code exchange sends no `redirect_uri` [V] `app/services/whatsapp/facebook_api_client.rb:11-22` |
| WhatsApp manual v2 | Yes: preview, then connect; SellerDesk supplies the system-user token and app secret | No | Channel + Inbox in one transaction; webhook setup explicit and non-fatal (§2.3) | Chatwoot does not check that the token's app matches the secret [N] 03 §N5 |
| Instagram Login | Start call only; consent in browser | Yes: browser lands on `FRONTEND_URL` | Channel + Inbox created **inside the callback**; nothing pending | No token-based create exists |
| Instagram Unified Login | Connect step is API-driven; browser still needed for consent | Yes | Callback stores a pending connection; channel created on `POST …/instagram/connections` | Requires encryption keys |
| Facebook Page (IG-linked) | Yes, given Page and user tokens from a SellerDesk-side Meta login | Yes, for that login | Channel + Inbox via `register_facebook_page` [N] 04 §2d | Page must be linked to an IG professional account |

### 2.2 WhatsApp Embedded Signup

- **Route, auth and gate.** `POST /api/v1/accounts/:account_id/whatsapp/authorization` (`config/routes.rb:455-456`), administrators only (`app/controllers/api/base_controller.rb:18-20`). It applies only when no `inbox_id` is given, `ChatwootApp.chatwoot_cloud?` is true, and the account lacks feature `whatsapp_embedded_signup_inbox_creation` (`authorizations_controller.rb:21-27`).
- **Parameters.** `code` and `waba_id` (required); `phone_number_id` (optional, authoritative match); `is_coexistence` (changes steps 4–5 below); `inbox_id` (reauthorization only; must be a WhatsApp Cloud inbox that is flagged or `whatsapp_cloud`, `:38-55`). `business_id` is accepted but unused [N] 03 §B1.
- **Sequence** [V] `app/services/whatsapp/embedded_signup_service.rb:11-31`:
  1. Exchange `code` at `graph.facebook.com/{WHATSAPP_API_VERSION}/oauth/access_token` with `WHATSAPP_APP_ID` and `WHATSAPP_APP_SECRET`. No `access_token` in the response means failure.
  2. List the WABA's numbers. Match `phone_number_id`; else the reauthorized channel's number; else the only number on the WABA.
  3. `Whatsapp::ChannelCreationService` rejects a number already used by any channel (global). Otherwise it creates the channel (`provider_config.source: 'embedded_signup'`) and an Inbox `"<business name> WhatsApp"` in one transaction. Reauthorization updates the existing channel [N] 03 §B1.
  4. `setup_webhooks(is_coexistence:)`. **A failure is not raised**: the model rescues it and calls `prompt_reauthorization!` (`app/models/channel/whatsapp.rb:151-156`).
  5. Unless reauthorizing or coexisting, run a health check. A `NOT_APPLICABLE` platform or throughput calls `prompt_reauthorization!`; errors are swallowed (`embedded_signup_service.rb:70-86`).
  6. Response: 200 `{success: true, id, name, channel_type: 'whatsapp'}`, or 422 `{success: false, error}` (`authorizations_controller.rb:57-75`).
- **Failure to remember.** Step 4 can fail while the response says `success: true`, with the flag set and no working webhook. The embedded flag then drops all inbound (§3.4). The only API signal is `reauthorization_required` in inbox JSON, which embedded channels show.
- **Records, Meta side and callback.** One channel row and one Inbox. On Meta: a WABA subscription (`messages`, `smb_message_echoes`, plus `calls` where enabled) and a phone-level override `"#{ENV['FRONTEND_URL']}/webhooks/whatsapp/+<digits>"` carrying the channel's verify token [V] `app/services/whatsapp/webhook_setup_service.rb:33-110`. `FRONTEND_URL` is an environment variable, not installation config; if unset the URL is broken [I]. Changing it requires `POST …/inboxes/:id/register_webhook` for every WhatsApp inbox. Reauthorization uses the same endpoint with `inbox_id`; a mismatched number fails with `Phone number mismatch` [N] 03 §H.

### 2.3 WhatsApp manual v2

| Method and path | Body | Result |
|---|---|---|
| `POST /api/v1/accounts/:id/whatsapp/manual/preview` | `waba_id`, `phone_number_id`, `access_token` | Display number, suggested name and checks: number belongs to the WABA, status CONNECTED or verified, global uniqueness, template access, messaging permission granted (`config/routes.rb:457`; [N] 03 §N5) |
| `POST …/whatsapp/manual/connect` | Adds `app_secret` and optional `inbox_name` | 201 `{id, name, number_access, template_access, webhook_setup, webhook_error}`; channel `source: manual_setup_v2`; webhook failure reported, not raised (`config/routes.rb:458`) |
| `GET …/whatsapp/manual/:inbox_id/webhook_status`; `POST …/whatsapp/manual/:inbox_id/setup_webhook` | None | Both require `source == manual_setup_v2`; the POST re-runs webhook setup (`config/routes.rb:459-460`) |

Manual v2 is excluded from automatic model-level setup (`app/models/channel/whatsapp.rb:219-224`) and calls `WebhookSetupService` directly. **A webhook failure does not set the reauthorization flag**; it is only reported in the response [V].

### 2.4 Generic inbox create for WhatsApp (not recommended)

`POST /api/v1/accounts/:id/inboxes` with `type: whatsapp` is allowed (`app/controllers/api/v1/accounts/inboxes_controller.rb:106-108`). In `app/models/channel/whatsapp.rb`:

- `provider_config` accepts any keys, including `source` (`EDITABLE_ATTRS`, line 30).
- Every save calls Meta: a GET of message templates and, when `provider_config` changed, a GET of phone numbers (line 40; `whatsapp_cloud_service.rb:64-76`). Meta or network failures block the save.
- `app_secret` is not required when `source == 'embedded_signup'` (lines 185-195). `after_create :sync_templates` (line 43) is a synchronous Graph call inside the create transaction. `after_commit :setup_webhooks` (line 46) is skipped for `embedded_signup` and `manual_setup_v2` (lines 219-224); a failure there sets the reauthorization flag and still returns 201 (lines 151-156).

**Consequence:** a channel can come back as 201 with no webhook registered and no visible flag. Do not use this path.

### 2.5 Instagram start, mode and state

- **Start.** `POST /api/v1/accounts/:id/instagram/authorization` (`config/routes.rb:441-446`), admin only. Optional body: `inbox_id` (reconnect, same account) and `return_to` (only `onboarding` matters). Response `{success: true, url}`, or 422 [V] `app/controllers/api/v1/accounts/instagram/authorizations_controller.rb:9-31`. `Instagram::LoginConfiguration.login_method` reads `INSTAGRAM_LOGIN_METHOD` through `GlobalConfigService`, defaulting to `instagram_login`. A `configuration_id` (unified only) makes the start call return a Facebook dialog URL (`app/services/instagram/login_configuration.rb:2-12`).
- **`instagram_login` authorize URL.** `https://www.instagram.com/oauth/authorize` with `client_id = INSTAGRAM_APP_ID`, `redirect_uri = ${FRONTEND_URL}/instagram/callback`, scope `instagram_business_basic,instagram_business_manage_messages`, `force_reauth=true` and the signed `state` (`authorizations_controller.rb:16-25`; `app/helpers/instagram/integration_helper.rb:2`).
- **State token.** HS256 JWT signed with `INSTAGRAM_APP_SECRET` (falls back to `INSTAGRAM_UNIFIED_APP_SECRET`). Claims: `sub` (account), `iat`, `exp` (15 minutes), optional `return_to`, `inbox_id` and `configuration_id`. It is not bound to a browser session and not single-use, so a leaked state is replayable for 15 minutes. Risk is low because the attacker also needs a Meta `code` [I]. With no secret the state is nil and the callback returns 400 (`integration_helper.rb:9-24,69-71`).

### 2.6 Instagram callback

Route `GET /instagram/callback` (`config/routes.rb:799`), public, no session. Every redirect uses `FRONTEND_URL` as host through `default_url_options`. Controller: `app/controllers/instagram/callbacks_controller.rb`.

| Condition | Action | Records created | Browser lands on |
|---|---|---|---|
| State missing or invalid | `head :bad_request` | None | Bare 400 on the Chatwoot host (`:24-32`) |
| State expired, or user denied (`error` param) | Redirect with `error_type` (and `error_message` on denial) | None | `…/settings/inboxes/new/instagram?…` (`:115-124`) |
| Unified (`configuration_id` in state) | Code exchange, `me/assigned_instagram_accounts`, store `PendingConnection` (10 min) | **None yet** | `…/onboarding/inbox-setup?connection_token=…` or `…/settings/inboxes/new/instagram?connection_token=…` (`:34-45`) |
| `instagram_login`, existing channel or reauthorization | Token and long-lived exchange, profile fetch, update token, `reauthorized!` | Updates `Channel::Instagram` | `…/onboarding/inbox-setup` or `…/settings/inboxes/:inbox_id` (`:138-180`) |
| `instagram_login`, new | As above, then create `Channel::Instagram` (`expires_at = now + expires_in`) and Inbox (name = username) in one transaction | Channel + Inbox; subscribe after create, errors swallowed (`app/models/channel/instagram.rb:36,51-58`) | `…/onboarding/inbox-setup` or `…/settings/inboxes/new/:inbox_id/agents` (`:182-202`) |
| Any other error | Exception tracker, then redirect with `error_type` (class name) | Transaction rolls back | `…/settings/inboxes/new/instagram?error_type=…` (`:80-86`) |

**Uniqueness and reconnect.** An `instagram_id` owned by another account makes `create!` raise `RecordInvalid`, which the generic error redirect handles (`:80-86,182-186`). On reconnect with `inbox_id`, the new token's user id must equal the inbox's `instagram_id`, otherwise the flow fails with `wrong account` (`:138-142`).

### 2.7 Instagram unified connect

| Method and path | Body | Behaviour |
|---|---|---|
| `POST …/instagram/accounts` | `{connection_token}` | Returns `{accounts: [{id, username}]}` from the pending connection (`config/routes.rb:443`) |
| `POST …/instagram/connections` | `{connection_token, instagram_id}` | Token must be 64 lowercase hex and `instagram_id` must be in the pending list. `UnifiedInboxBuilder` finds or initialises by `instagram_id` in this account and **subscribes before persisting**, so a denied subscription creates nothing. Then it saves, creates the Inbox if new, and calls `reauthorized!`. The pending key is deleted only on success. Returns `{redirect_url}` (`connections_controller.rb`; `pending_connection.rb:26-39`; `unified_inbox_builder.rb:9-22`) |

Unified subscription sends `messages,message_reactions,messaging_seen` (`unified_login_service.rb:27`) with a 30 s timeout (`:60-62`). Unified API calls send the token in an `Authorization` header.

### 2.8 Installation configuration (names only)

Values are secrets and must not be copied into SellerDesk docs or logs.

| Group | Keys | Notes |
|---|---|---|
| WhatsApp | `WHATSAPP_APP_ID`, `WHATSAPP_CONFIGURATION_ID`, `WHATSAPP_APP_SECRET` (not declared `secret`), `WHATSAPP_API_VERSION` (default `v22.0`), `INACTIVE_WHATSAPP_NUMBERS` | App secret is used for code exchange, the global signature candidate and `debug_token` [V] `config/installation_config.yml:166-184,375-379` |
| Instagram | `INSTAGRAM_LOGIN_METHOD`, `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_UNIFIED_APP_ID`, `INSTAGRAM_UNIFIED_APP_SECRET`, `INSTAGRAM_CONFIGURATION_ID`, `INSTAGRAM_VERIFY_TOKEN`, `INSTAGRAM_API_VERSION` (`v22.0`, locked), `ENABLE_INSTAGRAM_CHANNEL_HUMAN_AGENT` | [V] `config/installation_config.yml:564-625` |
| Facebook and IG signature | `FB_APP_ID`, `FB_APP_SECRET`, `FB_VERIFY_TOKEN`, `IG_VERIFY_TOKEN` (legacy name), `FACEBOOK_API_VERSION` (`v18.0`), `ENABLE_MESSENGER_CHANNEL_HUMAN_AGENT` | [V] `config/installation_config.yml:135-164` |
| Kill switches | `DISABLE_META_INBOX_CREATION`, `DISABLE_META_MESSAGE_SENDING` | **Frontend-only.** No send or create service reads them [V] `app/javascript/shared/store/globalConfig.js`; `app/controllers/dashboard_controller.rb:26-27` |
| Environment (not installation config) | `FRONTEND_URL` (callback host, redirect URI, Disk-storage media host, mailer links); `ENABLE_INBOX_EVENTS`; `WHATSAPP_CLOUD_BASE_URL`; `WHATSAPP_MEDIA_UPLOAD_STRATEGY` (`direct` or `link`); the three `ACTIVE_RECORD_ENCRYPTION_*` keys; `SAFE_FETCH_ALLOW_PRIVATE_NETWORK`; `RACK_ATTACK_ALLOWED_IPS`; `CONVERSATION_MESSAGE_PER_MINUTE_LIMIT` | [V] `app/services/whatsapp/media_upload_service.rb:32-34`; `lib/limits.rb:14`; `lib/redis/secure_storage.rb` |

### 2.9 GlobalConfigService caching

`GlobalConfigService.load(key, default)` [V] `lib/global_config_service.rb:2-16`:

1. Reads the Redis-cached `GlobalConfig` value first (`GLOBAL_CONFIG:V1:<key>`, one-day TTL; `lib/global_config.rb`).
2. A **missing DB row is cached as null** for the same TTL, so later DB writes stay invisible until expiry or cache clear.
3. A blank cached value copies the **ENV variable** into `installation_configs` with `first_or_create`. Later ENV edits are ignored while the row exists.
4. Model writes clear the cache (`InstallationConfig` `after_commit`); SQL and `update_column` writes do not. Keys declared `type: boolean` are typecast; undeclared keys are not, so the string `"false"` is truthy.

**Consequence.** Rotate Meta secrets through Super Admin or the model, not the environment, and expect cached reads to lag by up to a day.

### 2.10 Global uniqueness

| Identity | Constraint | Consequence | Evidence |
|---|---|---|---|
| WhatsApp `phone_number` | Unique index and global validation | One number maps to one account | `db/schema.rb:810`; `channel/whatsapp.rb:39` |
| `Channel::Instagram.instagram_id` | Unique index and validation | One IG account maps to one account; re-signup needs the old channel deleted [N] 04 §9c | `db/schema.rb:696`; `channel/instagram.rb:34` |
| `Channel::FacebookPage.page_id` | Unique per `(page_id, account_id)` | The same Page can exist in two accounts | `db/schema.rb:682` |
| Facebook Page `instagram_id` | No index, no uniqueness | One IG account can sit under Pages in several accounts; `find_channel` takes the first match | `app/jobs/webhooks/instagram_events_job.rb:123` |
| `contact_inboxes (inbox_id, source_id)`; `messages.source_id` | Unique; **non-unique** index | Contact identity is per inbox; message dedupe is check-then-insert | `db/schema.rb:839,1545` |

---

## 3. WhatsApp inbound

### 3.1 Routes and handshake

- `GET /webhooks/whatsapp/:phone_number` → `verify`; `POST` → `process_payload` (`config/routes.rb:758-759`).
- `verify` echoes `hub.challenge` with 200 when `hub.verify_token` matches; otherwise 401 `{error: 'Error; wrong verify token'}` (`app/controllers/concerns/meta_token_verify_concern.rb:9-17`).
- The channel is found by URL `phone_number` (`app/controllers/webhooks/whatsapp_controller.rb:30,43`), so the `+` in the path must reach Chatwoot unchanged. The token is compared with plain `==`, not `secure_compare`; a blank token never matches. `hub.mode` is not checked.
- The verify token is generated (`SecureRandom.hex(16)`) on save of a `whatsapp_cloud` channel where it is blank (`channel/whatsapp.rb:35,160-162`).

### 3.2 POST signature (`X-Hub-Signature-256`)

| Aspect | Behaviour | Evidence |
|---|---|---|
| Format and digest | Must start with `sha256=`. HMAC-SHA256 over `request.raw_post`, compared with `secure_compare` against each candidate; any match accepts | `meta_token_verify_concern.rb:28-42` |
| Required? | Yes when the channel is unknown or its provider is `whatsapp_cloud`; not for `default` (360dialog) | `whatsapp_controller.rb:46-50` |
| Candidates | Channel `app_secret`; `provider_config` keys `app_secret_key`, `client_secret`, `api_secret`; global `WHATSAPP_APP_SECRET` | `meta_token_verify_concern.rb:5,52-66`; `whatsapp_controller.rb:35-40` |
| **Fail-open** | If `app_secret_pending?` (manual `whatsapp_cloud`, blank `app_secret`, no other secret key), a failed check is **logged and the request is processed** | `whatsapp_controller.rb:52-62`; `channel/whatsapp.rb:129-131` |
| Fail-closed otherwise | Unknown channel, or a channel with a secret: invalid signature gets 401 | `meta_token_verify_concern.rb:21-26` |

Chatwoot's own spec asserts unsigned acceptance for the fail-open case [N] 03 §K.12, so legacy and transferred channels with no app secret accept unsigned payloads. SellerDesk must not copy this (R14). SellerDesk does not receive Meta webhooks directly (D5; [N] 03 §N3), so these checks protect Chatwoot's ingest only.

**Edge constraint.** Anything in front of `/webhooks/whatsapp/:phone_number` or `/webhooks/instagram` must forward the body byte-for-byte, because the HMAC is computed over `raw_post`, and must keep the `+` literal in the path (§3.1). An edge that re-encodes the body or decodes `+` breaks signature checks or channel lookup.

### 3.3 Controller and job flow

```
Meta POST /webhooks/whatsapp/:phone_number
 -> WhatsappController#process_payload                 [whatsapp_controller.rb:7-20]
    1. signature check; fail-open when app_secret_pending?   [:52-62]
    2. 360dialog token: blank token -> accept with log       [:64-74]
    3. INACTIVE_WHATSAPP_NUMBERS -> 422                      [:88-97]
    4. tracking_events-only payload -> 200, no job           [:22-27]
    5. WhatsappEventsJob.perform_later(params minus webhook_token); 200
 -> WhatsappEventsJob (queue low)                           [app/jobs/webhooks/whatsapp_events_job.rb]
    a. whatsapp_business_account -> WebhookChannelFinderService (display digits, then normalised;
       must match provider_config.phone_number_id); NO URL fallback [:167-182]
       other payloads -> channel from URL :phone_number
    b. drop if: channel blank | account inactive | reauthorization_required && source == embedded_signup   [:148-155]
    c. with_lock("WHATSAPP_MESSAGE_CREATE_LOCK::<inbox_id>::<sender_id>", 30 s)   [:23-24] (no lock without a sender)
    d. smb_message_echoes -> IncomingMessageWhatsappCloudService(outgoing_echo: true); else IncomingMessageWhatsappCloudService
 -> Whatsapp::IncomingMessageBaseService#perform            [:11-18]
    statuses[0] -> process_statuses; dropped if source_id unknown   [:51-59]
    system (identity change) -> UserIdRotationService               [identifier_helper.rb:2-7]
    messages[0] -> process_messages                                 [:29-49]
       reaction | ephemeral | request_welcome -> return, before dedupe      [:32]
       Message.find_by(source_id: wamid) exists -> return                   [:38] (global, not per account)
       SET NX MESSAGE_SOURCE_KEY::<wamid>, 1 day; not acquired -> return    [:39; message_dedup_lock.rb:16-18]
       contact resolution; nil -> return (dedupe key already set)           [:41-42]
       blocked contact and not echo -> return                               [:43]
       transaction { conversation; message; attachments }                   [:45-48]
```

**Retry.** `WhatsappEventsJob` retries only `LockAcquisitionError`: 20 attempts, 2 s apart, about 38 s in total, which covers the 30 s lock TTL. Other exceptions are not retried. The lock is released on success and on exception (`webhooks/whatsapp_events_job.rb:6`; `app/jobs/mutex_application_job.rb:30-56`).

### 3.4 Silent drops (complete list)

| Where | Condition | Result | Recoverable? |
|---|---|---|---|
| Controller | Inactive number (`INACTIVE_WHATSAPP_NUMBERS`) | 422 to Meta | Only by removing it from the list |
| Controller | Bad or missing signature where a secret is required | 401 | Meta retry behaviour: [U] |
| Job | Channel not found (no URL fallback) | Dropped after 200 | No |
| Job | Account inactive | Dropped | Not replayed |
| Job | Embedded channel with reauthorization flag | **All inbound dropped** while flagged (`webhooks/whatsapp_events_job.rb:148-155`) | Not replayed after reauth |
| Base | Reaction, ephemeral, request_welcome; wamid already stored | Skipped by design or as duplicate | n/a |
| Base | Dedupe key set, then failure before commit (no contact, unsupported type that raises, download error) | Message never created; key stays 1 day, so redelivery is dropped | No |
| Base | No `contacts[]` entry; or blocked contact (non-echo) | Dropped after dedupe key set (`identifier_helper.rb:26-27`; `incoming_message_base_service.rb:41-43`) | No; after unblocking, not replayed |
| Base | Unlisted type such as `order` | `attachment_payload` is nil and `[:caption]` raises `NoMethodError`, rolling back the message [I] (`incoming_message_base_service.rb:131-149`) | No |
| Statuses | Status for a wamid not yet stored (`source_id` is written after the send returns) | Dropped, never retried (`:52-53`) | No |

### 3.5 Locks and dedupe keys

| Key | Scope | TTL | Released | Failure mode |
|---|---|---|---|---|
| `WHATSAPP_MESSAGE_CREATE_LOCK::<inbox>::<sender>` | Per inbox and sender | 30 s | After the block, on success or exception | Not owner-checked: a job running past the TTL can release a newer holder's lock. Contention is retried (`mutex_application_job.rb:30-56`; `lib/redis/redis_keys.rb:91`) |
| `MESSAGE_SOURCE_KEY::<wamid>` | Global | 1 day, `NX` | **Never** on failure | A crash or rollback after this point makes the wamid unprocessable for a day (`message_dedup_lock.rb:7,16-18`) |
| DB check on `messages.source_id` | Global | None | n/a | Non-unique index; check-then-insert race covered only by the Redis key (`incoming_message_service_helpers.rb:99-103`) |
| `REAUTHORIZATION_REQUIRED:channel_whatsapp:<id>` | Per channel | None | `reauthorized!` | A Redis flush clears it silently (`reauthorizable.rb:39-48`) |
| `AUTHORIZATION_ERROR_COUNT:channel_whatsapp:<id>` | Per channel | **None** | `reauthorized!` | Counts accumulate across months; `Redis::Alfred.incr` sets no expiry (`reauthorizable.rb:30-35`; `lib/redis/alfred.rb:46-48`) |

### 3.6 Supported inbound types

| WhatsApp type | Chatwoot result | Downloads media? |
|---|---|---|
| `text`; `button` (template quick reply); `interactive` `button_reply` or `list_reply` | Text message; content is the body or reply title (`incoming_message_service_helpers.rb:27-36`) | No |
| `interactive` `nfm_reply` (WhatsApp Flow) | i18n flow text; `content_attributes.whatsapp_flow_response` with parsed JSON (`incoming_message_base_service.rb:185-192`) | No |
| `image`, `sticker` | Attachment `image`; caption becomes content (`incoming_message_service_helpers.rb:45-53`) | Yes |
| `audio`, `voice` | Attachment `audio` (voice notes arrive as `audio`) | Yes |
| `video`; `document` | `video`; `file` with the original filename (`incoming_message_whatsapp_cloud_service.rb:24-26`) | Yes |
| `location`; `contacts` | `location` attachment (coordinates, name and address as title, URL); one message per contact with one `contact` attachment per phone (`incoming_message_base_service.rb:70-79,151-162`) | No |
| `reaction`, `ephemeral`, `request_welcome` | Skipped (`incoming_message_service_helpers.rb:55-57`) | No |
| `unsupported` | Placeholder with i18n text; `content_attributes.is_unsupported = true` (`incoming_message_base_service.rb:84-91`) | No |
| Payload with `errors`; `system` (identity change) | Warning logged, no message; identity change goes to `UserIdRotationService` (`incoming_message_service_helpers.rb:75-81`) | No |
| Other types, such as `order` | See §3.4; behaviour [I] | No |

Chatwoot reads only the first element of `messages` and `statuses` (C10). Whether Meta batches several elements in one POST: [U]; verify with current Meta developer documentation.

### 3.7 WhatsApp inbound media

1. GET `graph.facebook.com/v13.0/{media_id}` with the channel's bearer token (`whatsapp_cloud_service.rb:95-97`; `incoming_message_whatsapp_cloud_service.rb:12-15`).
2. Metadata **401** → `channel.authorization_error!` (counted; §8.3) (`:18`). Any other non-2xx → nil: the message is saved **without** a file (`:20`).
3. `Down.download(url, headers: bearer)` with no rescue, so a download failure raises and rolls back the message (C9). `Down` 5.4.0 raise semantics: [U] (locked gem not re-read). The original filename is preserved (`:22-26`).

**Storage and exposure.** Chatwoot keeps the blob in Active Storage. `data_url` for WhatsApp incoming media is `url_for(file)`, a redirect to the blob (`app/models/attachment.rb:58-60,125-131`). Redirect expiry and Meta media-URL expiry: [U].

### 3.8 Contacts, conversations and statuses

- **Identity.** Sender digits (`wa_id` or `from`, no `+`) are the primary source id; BSUIDs (`user_id`, `parent_user_id`) are aliases (`incoming_message_identifier_helper.rb:53-61`). Phone normalisation exists only for Brazil, Argentina and Mexico; other numbers are stored as-is (`phone_number_normalization_service.rb:74-78`).
- **Lookup order** (`app/builders/contact_inbox_with_contact_builder.rb:16-25,67-74`): (1) `inbox.contact_inboxes.find_by(source_id)`; (2) otherwise, in a `requires_new` transaction, a contact by `identifier`, `email`, then `phone_number` (with BR/AR/MX candidates), then (Instagram only) a Facebook-Page contact with the same source id in the account; else create. (3) Create the contact_inbox. `RecordNotUnique` leads to `update_old_contact_inbox`, which rewrites the colliding source id to `whatsapp:<digits>NN` (G22).
- **Name.** `profile.name`, else `+<digits>`. A later profile name overwrites the stored name only while the stored name still equals the phone number; custom names are kept (`incoming_message_base_service.rb:197-216`).
- **Conversation reuse** (`incoming_message_base_service.rb:108-129`). Candidates are the **contact_inbox's** conversations. With `lock_to_single_conversation`, reuse the last one regardless of status; otherwise reuse the last one not `resolved` (snoozed counts as open); else create.
- **Echoes and replies.** Echoes (`smb_message_echoes`) take the contact from `to`, `to_user_id` or `to_parent_user_id`, are stored outgoing and `delivered` with no sender and `external_echo`, and are deduped by echo wamid (`:164-176`). `context.id` maps to the local message (`in_reply_to`); click-to-WhatsApp referrals go to `content_attributes.referral` (`incoming_message_service_helpers.rb:83-97`).
- **Statuses.** `statuses[0]` only (C10). Lookup is `Message.find_by(source_id:)`, global; unknown ids are dropped. A `failed` status with `errors` sets `external_error = "<code>: <title>"` (`incoming_message_base_service.rb:61-68`). The transition rule is R9 (`app/services/messages/status_update_service.rb:10-45`). There is no status history table.

---

## 4. Instagram inbound

### 4.1 Routes, handshake and signature

| Aspect | Behaviour | Evidence |
|---|---|---|
| `GET /webhooks/instagram` | `hub.verify_token` compared with `secure_compare` to `IG_VERIFY_TOKEN` or `INSTAGRAM_VERIFY_TOKEN`; blank or unset gives 401; `hub.mode` not checked | `app/controllers/webhooks/instagram_controller.rb:38-47`; `meta_token_verify_concern.rb:9-17` |
| `POST /webhooks/instagram` | `events`. The `object` must match `instagram` case-insensitively, else 422. Render `:ok` at once; echoes are enqueued with `set(wait: 2.seconds)` | `instagram_controller.rb:4-36`; `config/routes.rb:761` |
| Signature | HMAC-SHA256 of the raw body; **fails closed** when no candidate secret exists. Candidates: global `INSTAGRAM_APP_SECRET`, `INSTAGRAM_UNIFIED_APP_SECRET`, `FB_APP_SECRET`; per-channel keys are dead today (neither model defines them) | `instagram_controller.rb:4,49-71`; `meta_token_verify_concern.rb:28-38` |

**Consequence.** A payload signed with **any** configured Meta app secret is accepted for **any** Instagram account. There is no per-tenant secret, and each extra Meta app widens the accepted set.

**Facebook Page webhooks** (`/bot`) go to `Integrations::Facebook::WebhookServer`, verified with `FB_APP_SECRET`, and are refused when it is unset (`config/routes.rb:752`; `lib/integrations/facebook/webhook_server.rb:4-11`).

### 4.2 Event job, lock and retry

`Webhooks::InstagramEventsJob` (queue `default`; `app/jobs/webhooks/instagram_events_job.rb`):

- Lock `IG_MESSAGE_CREATE_LOCK::<sender_id>::<ig_account_id>` with a **3 s** TTL (`:19-23`; `redis_keys.rb:86`). `retry_on_lock_conflict wait: executions.seconds, attempts: 3, on_exhaustion: :process_without_lock`: after three conflicts the job runs **unlocked**, so duplicate first-message conversations are possible (`:3-11,28-31`).
- `SUPPORTED_EVENTS = [:message, :read, :postback]`. Reactions, referrals and others are ignored silently. `read` goes to `Instagram::ReadStatusService`; `postback` becomes a text message with the postback title (`:14,60-62,140-151`).
- **Test events.** A payload with `changes` (not `messaging`) goes to `Instagram::TestEventService`, which writes into **`Channel::Instagram.last`, in any tenant**, when the sender is `12334` and the recipient is `23245` (`instagram_events_job.rb:70-82`; `app/services/instagram/test_event_service.rb:16-23`).

### 4.3 Message creation

`Instagram::BaseMessageText` (`app/services/instagram/base_message_text.rb:9-25`):

1. Resolve `instagram_id` and contact id (inbound: `sender.id`; echo: `recipient.id`). Find the inbox; return if none.
2. **If `reauthorization_required?`, return.** The event is dropped and nothing is queued (`:15-18`; also `base_message_builder.rb:12`).
3. `is_deleted` → `unsend_message`: find by mid (inbox-scoped), destroy attachments, set i18n `deleted` content. No new message (`:41-57`).
4. No contact_inbox and the channel has an `instagram_id` → profile fetch (§4.5) (`:46-49`). `create_message` creates nothing when there is no contact_inbox (`app/services/instagram/message_text.rb:86-90`).

`Messages::Instagram::BaseMessageBuilder` (`app/builders/messages/instagram/base_message_builder.rb`): one transaction; a `StandardError` is reported to the exception tracker and the method **returns true**, so failures are silent to the webhook (`:11-19`). Dedupe by `mid` is inbox-scoped for `Channel::Instagram` (`app/models/channel/instagram.rb:103-108`) and global for the Facebook-Page builder (`base_message_builder.rb:175-183`). Skipped when there is no text and every attachment is unsupported (`:101`). Echoes are outgoing, `delivered`, sender nil, `external_echo = true` (`:156-173`). Conversation: with `lock_to_single_conversation`, the latest for (account, inbox, contact) regardless of status; else the latest not-resolved one; else a new one (`:63-80`).

### 4.4 Inbound types and media

| IG attachment type | Stored as | Blob downloaded at ingest? |
|---|---|---|
| `image`, `sticker` (duplicate sticker dedupe), `audio`, `video`, `file` | Same | **Yes** (`app/builders/messages/messenger/message_builder.rb:4-23,46-59`) |
| `share`, `story_mention`, `ig_reel`, `ig_post`, `ig_story` | Same (`ig_story` uses `story_media_url`) | **Yes** (`:50-54`) |
| Story reply (`reply_to.story`) | `ig_story` with `image_type = ig_story_reply` | Yes; a failure is logged and the message survives (`base_message_builder.rb:111-134`) |
| `reel` (Facebook reel); `location`; `fallback` | `ig_reel` with placeholder content; `location`; `fallback` | No (`messenger/message_builder.rb:16-17,52-55,139`) |
| `template`, unsupported, ephemeral | Skipped | No [N] 04 §3h |

**Exposure.** For incoming messages on `Channel::Instagram` inboxes, `data_url` and `thumb_url` are the **Meta CDN URL** even when a blob exists (C2; `app/models/attachment.rb:98,125-138,172-178`). **Consequence:** SellerDesk must copy inbound Instagram media **from the CDN URL promptly** if it needs durable media. CDN expiry: [U]. A failed fetch leaves no durable copy.

**Download failures lose the message.** A `Down` error on a listed type raises inside the transaction and rolls back the whole message (`messenger/message_builder.rb:31-44`; `base_message_builder.rb:17-19`).

### 4.5 Profile fetch and error mapping

`Instagram::MessageText#ensure_contact` calls `GET {base}/{IGSID}?fields=name,username,profile_pic,follower_count,is_user_follow_business,is_business_follow_user,is_verified_user`. The token is in the query string and there is no explicit timeout (`app/services/instagram/message_text.rb:9-18`).

| Error code in code | Action | First message |
|---|---|---|
| Success | Map fields to contact attributes (`:26-38`) | Created |
| `190` | `authorization_error!` (threshold 1, §8.5); returns `{}` (`:46-49`) | **Dropped** |
| `230` | Returns `{}` (`:57`) | **Dropped** |
| `9010` or `100` | Contact named `Unknown (IG: <id>)` (`:64-69,92-97`) | Created |
| Other | Log, capture exception, return `{}` (`:71-79`) | **Dropped** |
| Unparseable body | `JSON.parse` raises out of the job [I] (`:40-44`) | Likely dropped |

Per code comments these codes denote specific Meta conditions; verify with current Meta developer documentation before product behaviour depends on them. **Consequence:** the first message is lost on any profile-fetch failure except `9010`/`100`. Later messages do not retry the fetch, because a contact_inbox now exists (`base_message_text.rb:46-49`).

### 4.6 Contacts and other inbound behaviour

- **Contact.** Contact_inbox by IGSID first; else `ContactInboxWithContactBuilder`. Identifier, email and phone are not used for Instagram. An existing contact with the same IGSID on a `Channel::FacebookPage` in the same account is **reused** (`contact_inbox_with_contact_builder.rb:67-96`). Name: IG `name`, else Haikunator; username and follower count go to additional attributes; the avatar comes from `Avatar::AvatarFromUrlJob` using the time-limited picture URL [I] (`:47-65`). `contact_inbox.source_id` is the IGSID; outbound recipient is `contact.get_source_id(inbox.id)` (`base_send_service.rb:33,44`).
- **Reactions** are subscribed (`message_reactions`) but ignored (`instagram_events_job.rb:60-62`). **Echoes** (`is_echo`) are native-app messages stored as outgoing with `external_echo: true`; `Message#human_response?` counts them as human (`app/models/message.rb:417-427`).
- **Chatwoot's own sends** store the returned mid as `source_id`, so the later echo is deduplicated by mid (`base_send_service.rb:58-69`). **Read receipts:** `read` maps to `Conversations::UpdateMessageStatusJob` for the referenced mid [N] 04 §3b.

---

## 5. Outbound

### 5.1 Enqueue and common gate

- `POST …/conversations/:id/messages` creates and returns the message **before** any provider call, so provider failures are never returned synchronously (`app/controllers/api/v1/accounts/conversations/messages_controller.rb:8-14`). `Message#send_reply` enqueues `SendReplyJob`, after 2 s when attachments exist (`app/models/message.rb:454-458`).
- `SendReplyJob` runs on queue `high` with **no `retry_on`** (`app/jobs/send_reply_job.rb`). A provider exception is not retried. The only retry is `POST …/messages/:id/retry`, which sets a `failed` message back to `sent` and re-enqueues it (`messages_controller.rb:30-36,77`).
- `Base::SendOnChannelService` sends only `outgoing` or `template` messages. It skips private notes, messages that already have a `source_id`, and `voice_call`. It validates the channel class but does **not** check `can_reply?` (`app/services/base/send_on_channel_service.rb:13-19,42-51`).

**Consequence.** An API-created outbound message with a `source_id` is never sent. SellerDesk must not set `source_id` (D14).

### 5.2 WhatsApp Cloud send pipeline

`Whatsapp::SendOnWhatsappService#perform_reply` (`app/services/whatsapp/send_on_whatsapp_service.rb:8-20`):

1. `additional_attributes.template_params` present → template send, **no window check**. Blank name → `failed` with "Template not found or invalid template name" (`:30-51`).
2. `content_attributes.whatsapp_contact_info.type == 'request'` → contact-info request (cloud only).
3. `conversation.can_reply?` → free-form session send.
4. Otherwise `message.update!(status: :failed, external_error: <i18n window text>)` with **no HTTP call** (`:15-17`).

**Session send** (`app/services/whatsapp/providers/whatsapp_cloud_service.rb:128-162,243-258`):

- Interactive (`input_select`): up to 3 items without descriptions → `button`; otherwise `list` (`providers/base_service.rb:104-133`).
- Attachments are uploaded first to `/{phone_number_id}/media`. The default strategy is `direct`; `link` sends by URL. An upload failure falls back to `link: attachment.download_url` (`media_upload_service.rb:32-34,44-60`; `whatsapp_cloud_service.rb:188-195`).
- Type: `image`, `audio` and `video` as-is; anything else is `document` with the filename. Caption except for audio and stickers; `voice: true` for `audio/ogg` with `meta.is_voice_message` (`:144-195`).
- Reply context from `content_attributes.in_reply_to_external_id` → `context.message_id` (`:234-241`). Recipient: BSUID-shaped identifiers go to `recipient` with `recipient_type: individual`; others go to `to` (`providers/base_service.rb:63-69`).

### 5.3 Content, limits and Graph versions

Outbound WhatsApp supports text; image, audio, video and document; buttons or list; template; and reply context. **Not sent:** stickers, locations and contacts (`whatsapp_cloud_service.rb`).

| Limit | Enforced by Chatwoot? | Evidence |
|---|---|---|
| Message content | 150,000 characters (model) | `app/models/message.rb:81-82` |
| Attachment size and type | `MAXIMUM_FILE_UPLOAD_SIZE` (default 40 MB) and the type allowlist run **only for `Channel::WebWidget`** inboxes. No Chatwoot-side check for WhatsApp or Instagram media | `app/models/attachment.rb:187-193,213-214` [V] |
| Per-type media caps, text length | Not enforced; Meta-side limits: verify with current Meta developer documentation | [N] |
| Flood guard | 200 messages per conversation per minute (`CONVERSATION_MESSAGE_PER_MINUTE_LIMIT`) | `lib/limits.rb:14` |
| Rate limit to Meta | None per inbox or channel in the send path | Absence in `send_on_whatsapp_service.rb` and providers [V] |

| Operation (WhatsApp Cloud) | Graph version | Source |
|---|---|---|
| Text, template, interactive, reply | `v13.0` | `whatsapp_cloud_service.rb:120-132,246-249` |
| Attachment send; inbound media metadata | `v24.0` (attachment); `v13.0` (metadata) | `whatsapp_cloud_service.rb:149-150`; `:95-96` |
| Media direct upload; onboarding (exchange, phone list, subscribe, register, `debug_token`) | Global `WHATSAPP_API_VERSION` (default `v22.0`) | [N] 03 §D `media_upload_service.rb:61-65`; `facebook_api_client.rb:8` |
| Template sync and validation; phone list | `v14.0` | `whatsapp_cloud_service.rb:64-76,124-126` |
| Health | `max(WHATSAPP_API_VERSION, v24.0)` | `health_service.rb:18,46-47` |

Changing `WHATSAPP_API_VERSION` does **not** move sends, media metadata or templates [V].

### 5.4 Instagram send pipeline

`Instagram::BaseSendService#perform_reply` (`app/services/instagram/base_send_service.rb:10-15`): attachments first, one call each, then text if content is present (`:17-25`). Any `StandardError` is rescued and reported to the tracker only; **message status is unchanged** (`:13-15,27-29`).

- **Endpoint and payloads.** `POST {channel.base_uri}/{instagram_id}/messages` with `access_token` in the query string (`app/services/instagram/send_on_instagram_service.rb`). `channel.access_token` is read first, which runs the refresh check (§8.4). Text uses `recipient.id` = the contact's IGSID. Attachments use `type` in `image`, `audio`, `video`, `file` (else `file`) and `payload.url = attachment.download_url` (`base_send_service.rb:31-56,83-87`).
- **`download_url`** is the Active Storage URL, with `ActiveStorage::Current.url_options` taken from `FRONTEND_URL` for Disk storage (`app/models/attachment.rb:63-66`). **Meta fetches this URL**, so the Chatwoot host must be publicly reachable.

| Response | Message state | Note |
|---|---|---|
| 2xx, no `error` | `source_id = message_id`; the last successful part wins | Multi-part |
| Error body | `failed`, `external_error = "<code> - <message>"` via `StatusUpdateService` | `base_send_service.rb:58-81` |
| Code `190` | Also `channel.authorization_error!` (§8.5) | Branch on 190 only |
| Exception | Tracker only; status unchanged | Silent `sent` risk (G8) |

Parts continue after a failed part, so a failed attachment can be followed by a successful text, and the message then stays `failed` [I] (`:10-15,58-69`). **Supported:** text; image, audio, video, file. **Not implemented:** quick replies, generic and button templates, cards, carousels, reactions, stickers [N] 04 §4.

**Facebook-Page-based Instagram send** uses `graph.facebook.com/v11.0/me/messages` with `appsecret_proof` from `FB_APP_SECRET` (`instagram/messenger/send_on_instagram_service.rb:12-17`). The version is hard-coded and ignores `FACEBOOK_API_VERSION`.

### 5.5 Outbound failure matrix

| Failure | WhatsApp | Instagram | Retried? | Visible via API? |
|---|---|---|---|---|
| Closed window | `failed` with window text; no HTTP call | Not checked; a Meta error gives `failed` | No | `status`, `external_error` |
| Meta error with message | `failed` with the Meta message | `failed` with `"<code> - <message>"` | No | Yes |
| Meta error without message | **Unchanged** | n/a | No | No (silent) |
| Network or JSON exception | Job error; unchanged | Tracker only; unchanged | No | No (silent) |
| Template name blank | `failed` | n/a | No | Yes |
| Template not approved; media upload failure | Sent with empty components (Meta decides); or falls back to link | n/a | No | Only via the Meta error or send result |
| Token error (190) | No reauthorization | Reauthorization at threshold 1 | No | Inbox JSON only |
| Retry endpoint | Re-enqueued if `failed` | Same | Explicit call only | n/a |

---

## 6. Window rules

### 6.1 WhatsApp

**Rule** (`app/services/conversations/message_window_service.rb:17-38,67-69`). 24 hours. The anchor is the `created_at` of the newest `incoming` message **in the same conversation**, selected with `.last` on an unordered relation, which means primary-key order [I]. `can_reply = anchor present AND now < anchor.created_at + 24h`. `incoming` is `message_type = 0`; outbound messages (including templates and echoes), private notes and activity messages do not count. The clock is Chatwoot ingest time. No inbound path sets `external_created_at`, so Meta's `timestamp` is not mapped (C12).

**Closed window** (`send_on_whatsapp_service.rb:15-17`). The API **accepts** the message (201) and persists it. The job then marks it `failed` with window text and makes **no HTTP call**. Template sends are checked first and are **not blocked** by the window.

**Scope and clock.** The window belongs to a conversation, not to the customer or WABA. A new conversation for a customer whose last incoming message is in another conversation has `can_reply = false`, even when Meta's customer-service window is open [V by logic; N 03 §N2]. The anchor also lags Meta's clock by queue delay and lock retries (up to about 38 s under contention, `whatsapp_events_job.rb:6`), so near the boundary Chatwoot can attempt a send that Meta rejects. Meta's error code: [U].

**Frontend.** `ReplyBox` treats every WhatsApp inbox as within the window regardless of `can_reply`, so the editor stays in reply mode after the window closes (`app/javascript/dashboard/components/widgets/conversation/ReplyBox.vue:243-256`).

### 6.2 Instagram

**Rule** (`message_window_service.rb:55-65`). 24 hours, or **7 days** when `ENABLE_INSTAGRAM_CHANNEL_HUMAN_AGENT` is on, with the same anchor. `can_reply` appears in conversation JSON and event payloads (`app/models/conversation.rb:156-158`). **Enforcement on send: none.** `Instagram::BaseSendService` never checks `can_reply`; Meta decides, and a rejection comes back as `failed` (§5.5) (`base_send_service.rb:10-15,58-81`).

**HUMAN_AGENT tag** (`app/services/facebook/human_agent_tag_helpers.rb`; `instagram/send_on_instagram_service.rb`, `merge_human_agent_tag`):

| Condition | Result |
|---|---|
| Flag off | No tag |
| Flag on; sender is not a `User` (bot, Captain) | No tag |
| Flag on; sender is a `User`; last incoming message younger than 24 h | No tag |
| Flag on; sender is a `User`; last incoming message 24 h old or older | `messaging_type: MESSAGE_TAG`, `tag: HUMAN_AGENT` |

- **Seven-day nuance.** With the flag on, `can_reply` is true for seven days for every sender, but the tag applies only to human senders outside 24 h. A bot or Captain send on day 3 goes out untagged; whether Meta accepts it: [U]. The tag uses the age of the last incoming message, not the window computation. The helper's comment says the tag is for sends "after the standard 24-hour messaging window has closed" (per code at `human_agent_tag_helpers.rb:2`); verify the policy with current Meta developer documentation.
- **Summary.** `can_reply` is Chatwoot's view, not a gate. Nothing prevents a send after the window; Meta decides, and the result arrives later as `failed`.

---

## 7. WhatsApp templates

### 7.1 Storage and read paths

- Stored on the channel as `message_templates` (JSON array) with `message_templates_last_updated` (`whatsapp_cloud_service.rb:35-62`). Contents are exactly what Meta returns, **all statuses** (APPROVED, PENDING, REJECTED and others); nothing is filtered by status or language on store. The status field is uppercase from Meta; the backend compares lowercased values (`app/services/whatsapp/template_processor_service.rb:21-27`).

| Path | Behaviour |
|---|---|
| `GET /api/v1/accounts/:id/inboxes/:id/message_templates` (optional `name`) | Returns `{payload, meta: {last_sync_attempt_at}}` from the cache. No server-side status or language filter; `name` is an exact match (`app/controllers/api/v1/accounts/concerns/inbox_health_management.rb`) |
| `POST …/inboxes/:id/sync_templates` | Enqueues `Channels::Whatsapp::TemplatesSyncJob`; returns 200 at once |
| Scheduler | `TriggerScheduledItemsJob` (`*/5 * * * *`) → `TemplatesSyncSchedulerJob`: channels of **active accounts** whose `message_templates_last_updated` is null or older than **3 h**; nulls first, then oldest; **limit 25 per run**. **Not filtered by provider** (C3). `app/jobs/trigger_scheduled_items_job.rb:17-18`; `templates_sync_scheduler_job.rb:4-9`; `config/schedule.yml` |
| After create | `after_create :sync_templates` runs synchronously inside the create transaction (`channel/whatsapp.rb:43`) |

### 7.2 Sync and staleness

Sync (`whatsapp_cloud_service.rb:35-62`, Graph `v14.0`):

1. Mark `message_templates_last_updated` first, so failures also wait 3 h.
2. Fetch all pages with `template_access_token` (§8.1).
3. A failed page logs a warning and contributes `[]`; earlier pages are kept, so the list can be **partial** (`:47-55,59`).
4. If the final result is blank, **skip the update**; the previous list stays and deleted templates linger (`:38`).
5. Otherwise replace the list, bump the inbox cache key and set the timestamp.

**Outcomes.** A first-page failure keeps the previous cache. A later-page failure saves a partial list as if it were complete. A template deleted at Meta stays until a successful non-empty sync. A scheduler failure retries in 3 h at the earliest. **Failures do not trigger reauthorization:** the template sync code has no `authorization_error!` call [N] 03 §H.

### 7.3 Sendability

- The send path does **not** check approval. `TemplateProcessorService` looks for an `APPROVED` match only to build components. With no match, `processed_parameters` is nil and the template is sent with `components: []`. Meta decides (`template_processor_service.rb:21-35`; `whatsapp_cloud_service.rb:229`, `template_body[:components] = template_info[:parameters] || []`).
- A blank template name fails locally; an unknown name is sent and fails at Meta (`send_on_whatsapp_service.rb:39-42`).
- The frontend picker uses `isSendableTemplate` from `@chatwoot/utils`. The package is not installed in this checkout, so its rules are [U].
- **Instagram** has no template send support; `generic`, `button` and `quick_replies` are not implemented [N] 04 §4.

### 7.4 `template_params` shape

The request key is top-level `template_params` on `POST …/messages` (C4). Storage is `additional_attributes.template_params` (`app/builders/messages/message_builder.rb:153-154,177`). Shape:

```
template_params: { name, namespace, language,
  processed_params: { body: {"1": "<v>"}, header: {media_url, media_type, media_name}, buttons: [{type, parameter}] } }
```

Components are built as header, body, footer and button arrays (`template_processor_service.rb:37-75`; `whatsapp_cloud_service.rb:197-232`). A legacy array format goes through `TemplateParameterConverterService` (not read: [U]).

---

## 8. Token lifecycle and health

### 8.1 WhatsApp Cloud credentials

- `provider_config.api_key` (the system-user access token) is the bearer for all Graph calls (`whatsapp_cloud_service.rb:78-80`). Template sync uses `template_access_token`: for `source == embedded_signup` on Chatwoot Cloud with a business-management token, that token; otherwise `api_key` (`app/models/channel/whatsapp.rb:81-84`).
- **No refresh.** The code does not check expiry; a revoked or expired token shows up as a Meta error on the next call [I]. Validation runs on every save (§2.4), so a revoked token also blocks saves of the channel [V].

### 8.2 WhatsApp health

- `Whatsapp::HealthService#sync_health_status!` reads quality rating, messaging tier, status, code-verification status, account mode, display number, verified name, throughput level, platform type, the biz-app flag and webhook configuration (`app/services/whatsapp/health_service.rb`; [N] 03 §H). Version `max(WHATSAPP_API_VERSION, v24.0)` (`:18,46-47`). Stored in `phone_number_health` (JSON), `phone_number_health_checked_at` and `phone_number_health_error` (500 characters). **Not exposed** in any API view or inbox JSON.
- Risk signals (quality `YELLOW` or `RED`; status `BANNED`, `RESTRICTED`, `RATE_LIMITED`, `FLAGGED`, `DISCONNECTED`, `DELETED`) produce one log line. There is no alert, block or reauthorization (`health_service.rb:39-40,214-226`).
- **Scheduler.** Hourly (`0 * * * *`) through `Internal::TriggerHourlyScheduledItemsJob` → `Channels::Whatsapp::HealthSyncSchedulerJob`: `whatsapp_cloud` channels of active accounts whose check is null or older than **6 h**, oldest first, **limit 25 per run** (`app/jobs/internal/trigger_hourly_scheduled_items_job.rb:5`; `health_sync_scheduler_job.rb:4-12`; `lib/limits.rb:3`). `HealthSyncJob` rescues `ApiError` and `ArgumentError` and returns nil; it does **not** call `authorization_error!`, so a 190 here does not trigger reauthorization (`app/jobs/channels/whatsapp/health_sync_job.rb`).
- **On demand.** `GET …/inboxes/:id/health` is a **live** Meta call. On 190 it returns 422 with `error.type = authorization`. Any user who passes the inbox show check can call it (`inbox_health_management.rb`; `health_service.rb:12-13`).

### 8.3 WhatsApp reauthorization

| Trigger | Where | Threshold | Effect |
|---|---|---|---|
| Inbound media metadata returns 401 | `incoming_message_whatsapp_cloud_service.rb:18` | Counter ≥ 2, **no expiry** | `prompt_reauthorization!`: Redis flag, admin email, `inbox.updated` only if `ENABLE_INBOX_EVENTS` |
| Webhook setup fails in model `setup_webhooks` (generic create, embedded signup) | `channel/whatsapp.rb:151-156` | Immediate | Same |
| Embedded signup health `NOT_APPLICABLE` | `embedded_signup_service.rb:70-86` | Immediate | Same |
| Outbound send error, template sync error, health sync error (including 190) | None | n/a | **No** reauthorization |
| Manual v2 webhook failure | Reported in the response only | n/a | **No** flag |

**Effects.** Inbound for embedded channels is dropped (§3.4); outbound is still attempted. The flag appears in inbox JSON **only for embedded signup** (C11). Recovery: `POST …/whatsapp/authorization` with `inbox_id`. `reauthorized!` clears both Redis keys (`reauthorizable.rb:68-76`).

### 8.4 Instagram token lifecycle

**`instagram_login`** (`app/services/instagram/refresh_oauth_token_service.rb`):

- Connect stores `expires_at = now + expires_in`. The file's own comment says tokens are valid for 60 days (`refresh_oauth_token_service.rb:2`); verify with current Meta developer documentation.
- `access_token` (called on send, profile fetch and subscribe) returns **nil** when `expires_at` is blank or past (`:13,24-29`); the caller then sends with an empty token. Otherwise it refreshes **only if** `updated_at` is at least 24 h old and `expires_at` is within 10 days (`:34-46`), through `graph.instagram.com/refresh_access_token` (`grant_type=ig_refresh_token`) (`:51-66`). On refresh failure it logs and returns the **old** token, with no retry (`:82-90`).
- **Lazy only.** No scheduled job refreshes Instagram tokens, and `config/schedule.yml` has no Meta entries. An idle inbox never refreshes.

**`unified_login`** (`app/models/channel/instagram.rb:90-95`): no refresh exists. Each `access_token` read calls `prompt_reauthorization!` when `expires_at <= now` (C6). `expires_at` is nil when `expires_in` is not positive, which disables the check (`app/services/instagram/unified_inbox_builder.rb:27-34`). Whether `oauth/access_token` returns a long-lived token: [U].

### 8.5 Instagram reauthorization and state

- Threshold `AUTHORIZATION_ERROR_THRESHOLD = 1` (the default is 2), so **one error 190 trips reauthorization** (`app/models/channel/instagram.rb:28`; `reauthorizable.rb:16`).
- Trigger sites branch on 190 only: profile fetch (`instagram/message_text.rb:48`), send (`base_send_service.rb:78`) and story fetch (`app/builders/messages/instagram/message_builder.rb:38`). Facebook-Page-based Instagram code calls `authorization_error!` on some errors without checking the code (`instagram/messenger/message_text.rb:21`; `messenger/message_builder.rb:12`). Other codes do not trip it [V].
- On trip: Redis flag, admin email (`instagram_disconnect`), and `inbox.updated` only with `ENABLE_INBOX_EVENTS` (`reauthorizable.rb:39-48`; `inbox.rb:214-219`). Inbound is dropped (`base_message_text.rb:15-18`); outbound is still attempted and fails at Meta. Recovery: `POST …/instagram/authorization` with `inbox_id`, with the same `instagram_id` enforced by the callback (§2.6).
- **State.** Redis only: `REAUTHORIZATION_REQUIRED:channel_instagram:<id>` and `AUTHORIZATION_ERROR_COUNT:…`, neither with an expiry (`lib/redis/redis_keys.rb:70-71`; `reauthorizable.rb:103-109`). A Redis flush silently clears the flag [I]. Inbox JSON for Instagram inboxes shows `reauthorization_required` and `instagram_id` (`_inbox.json.jbuilder:61-62`). **`expires_at` is not exposed** through any API.

### 8.6 How SellerDesk can learn a channel is disconnected

| Signal | WA manual | WA embedded | IG Login | IG Unified | Facebook Page (IG) |
|---|---|---|---|---|---|
| Inbox JSON `reauthorization_required` | **Always false** (C11) | Visible | Visible | Visible | Visible |
| `inbox.updated` webhook | Only with `ENABLE_INBOX_EVENTS` and a subscription; carries secrets (G1) | Same | Same | Same | Same |
| Health endpoint | Live call; 190 gives `error.type = authorization` | Same | n/a | n/a | n/a |
| Message status after send | `failed` with Meta message; no reauthorization | Same | `failed` with `190 - …`; reauthorization at threshold 1 | Same | `failed` (Page path) |
| Inbound silently dropped | Only if flagged, which is never visible | When flagged | When flagged | When flagged | Page-path semantics [I] |
| Expiry visible before traffic fails | No | No | **No** (`expires_at` hidden) | No | n/a |

**Conclusion.** Inbox JSON alone is not enough for WhatsApp manual channels, and Instagram expiry cannot be seen before traffic fails. SellerDesk must combine periodic health reads (WhatsApp), observed send failures and inbound gaps, and its own Instagram expiry estimate.

---

## 9. Capabilities matrix

| Feature | Supported (OSS)? | How SellerDesk calls or consumes it | Limits and notes |
|---|---|---|---|
| WhatsApp connect, Embedded Signup | Yes; Chatwoot Cloud gate only | Page runs the Meta JS SDK, then `POST …/whatsapp/authorization` (admin) | Needs Chatwoot's Meta app credentials; flag set on webhook failure; `success: true` possible (§2.2) |
| WhatsApp connect, manual | Yes | `POST …/whatsapp/manual/preview`, then `…/manual/connect` | Needs `app_secret`; webhook failure reported, not fatal |
| Webhook (re)registration | Yes | `POST …/inboxes/:id/register_webhook`, or `…/manual/:id/setup_webhook` | Callback = `FRONTEND_URL` + `/webhooks/whatsapp/+E164` |
| Inbound text, location, contacts, interactive, Flow, referral | Yes | Consume messages | Flow response is text plus a JSON attribute |
| Inbound WhatsApp media | Yes (downloaded at ingest) | `data_url` (Chatwoot blob redirect) | A download failure drops the message (C9) |
| Inbound reactions | **No** (skipped) | Do not promise | n/a |
| Delivery and read status | Yes | `message.status`, `external_error`, `message_updated` webhook | Forward-only except `failed`; early statuses can be dropped (§3.8) |
| Free-form reply in window | Yes | `POST …/conversations/:id/messages` | Closed window: 201, then `failed` asynchronously, no Meta call |
| Free-form reply outside window | Accepted, then failed | Do not call; enforce in SellerDesk (D11) | n/a |
| Template send | Yes | `POST …/messages` with top-level `template_params` | Bypasses the window; no approval check (§7.3) |
| Interactive buttons or list | Yes | `content_type = input_select` with `content_attributes.items` | ≤3 buttons without descriptions; otherwise a list |
| Media out (image, audio, video, document) | Yes | Multipart attachments on message create | Direct upload preferred; link fallback; sticker, location and contacts not sent |
| Reply to a specific message | Yes | `content_attributes.in_reply_to_external_id` | Parent must be in the conversation |
| Template list | Yes (cached, all statuses) | `GET …/message_templates`; filter APPROVED and language yourself | 3 h refresh or `sync_templates`; partial-list risk (§7.2) |
| WhatsApp health | Yes | `GET …/health` (live) | Stored fields not exposed (§8.2) |
| WhatsApp reauthorization | Embedded only | `POST …/whatsapp/authorization` with `inbox_id` | Flag hidden for manual channels (C11) |
| Calling and call permissions | **[ENT — do not copy]** | Do not use | `enterprise/app/controllers/concerns/whatsapp_calling_actions.rb` |
| Campaigns (bulk templates) | **[ENT — do not copy]** | Not evaluated | `enterprise/app/services/enterprise/whatsapp/oneoff_campaign_service.rb` |
| Instagram connect, Login or Unified | Browser step required; the start call is API | `POST …/instagram/authorization` (or the unified `accounts` and `connections` calls, relayed server-side); send the seller to `url` | Lands on the Chatwoot host (§12); unified pending token is in the URL with a 10-minute TTL; reconnect uses the same start call with `inbox_id` |
| Instagram inbound text, postback | Yes | Consume messages | First message lost on profile failure (§4.5) |
| Instagram inbound media | Yes (CDN URL in JSON; blob for some types) | Copy promptly from `data_url` | CDN expiry [U] |
| Instagram story reply, mention, reel, post share | Partial: placeholder; story reply downloaded | Show as a typed attachment | Story fetch may fail |
| Instagram reactions | **No** (ignored) | Do not promise | n/a |
| Instagram unsend | Yes | Mirror the `deleted` flag | Only if the original message exists |
| Instagram echo | Yes (`external_echo`) | Ingest as outgoing | Processed after a 2 s delay |
| Instagram send, text and attachments | Yes | SellerDesk → Chatwoot reply | No retry; no window check; Meta fetches the attachment URL |
| Instagram HUMAN_AGENT | Flag and tag | Automatic when the flag is on and conditions match | Policy: verify with Meta docs [U] |
| Instagram quick replies, templates, cards, buttons | **No** | Do not promise | n/a |
| Facebook Page path (IG-linked) | Yes | `POST …/callbacks/register_facebook_page` | Hard-coded v11.0 send; global `FB_APP_SECRET` |

---

## 10. Gotchas for headless integration

"High" means a message or credential can be lost or exposed silently.

| # | Gotcha | Impact | Evidence |
|---|---|---|---|
| G1 | **Admin API tokens read channel secrets.** Inbox JSON includes full `provider_config` (`api_key`, `app_secret`, `verification_pin`, `webhook_verify_token`). `inbox_created` and `inbox_updated` webhooks carry raw channel records when `ENABLE_INBOX_EVENTS` is on; Instagram and Page tokens are serialised, and WhatsApp strips only `business_management_token`. Conversation and contact webhooks carry `pubsub_token` [N] 12 claim 5f. | High | `_inbox.json.jbuilder:151`; `app/presenters/inbox/event_data_presenter.rb:32`; `channel/whatsapp.rb:87-88`; `app/models/inbox.rb:214-255` |
| G2 | **One WhatsApp number and one Instagram account per installation** (§2.10). | High (design) | §2.10 |
| G3 | **Facebook Page `instagram_id` is not unique.** `find_channel` takes the first unscoped match. | Medium | `instagram_events_job.rb:123` |
| G4 | **Generic create lets callers set `provider_config.source`**, which changes the secret requirement, automatic setup and signature strictness. | High | `channel/whatsapp.rb:181-195,219-224` |
| G5 | **Reauthorization state is hidden or fragile.** Embedded signup can return success with no working webhook while the flag drops inbound (`embedded_signup_service.rb:22`; `whatsapp_events_job.rb:148-155`). Manual reauthorization never appears in inbox JSON (C11). Instagram trips on one 190 and drops all inbound until reconnect (§8.5). The WhatsApp media-401 counter has no TTL, so two failures months apart trip it (`reauthorizable.rb:30-35`). | High | §8.3, §8.5, §8.6 |
| G6 | **Instagram `expires_at` is hidden.** Refresh is lazy and runs only when traffic flows, so an idle inbox expires silently. | High | §8.4, §8.6 |
| G7 | **Window not enforced on send** on Instagram. WhatsApp enforcement is asynchronous and per conversation: a second conversation for the same customer has its own window. | High | §6; `message_window_service.rb:67-69` |
| G8 | **Outbound failures can be silent.** Meta errors without a message and any exception leave status unchanged. There is no automatic retry; only the explicit retry endpoint re-sends. | High | `providers/base_service.rb:46-50`; `base_send_service.rb:13-15`; `send_reply_job.rb`; `messages_controller.rb:30-36` |
| G9 | **Early statuses can be dropped, and the forward-only rule lets a late `delivered` overwrite `failed`.** | Medium | `incoming_message_base_service.rb:52-53`; `status_update_service.rb:36-45` |
| G10 | **The WhatsApp dedupe key survives failures for one day.** | Medium | `message_dedup_lock.rb:7`; `incoming_message_base_service.rb:38-39` |
| G11 | **Media download failures lose the message** (WhatsApp downloads; Instagram listed types). | High | §3.7; §4.4 |
| G12 | **First Instagram message is lost on profile-fetch failure** (other than `9010`/`100`). | High | §4.5 |
| G13 | **Instagram media in JSON is the Meta CDN URL** for incoming messages. | High | C2 |
| G14 | **Signature candidates are global.** Any configured Meta app secret validates any Instagram payload. WhatsApp fail-open accepts unsigned payloads for channels with no secret. | High if SellerDesk ever ingests Meta directly | `instagram_controller.rb:49-56`; `whatsapp_controller.rb:52-62` |
| G15 | **Instagram test events write into `Channel::Instagram.last`** (any tenant) for sender `12334` and recipient `23245`. Disable Meta test webhooks. | Medium | `app/services/instagram/test_event_service.rb:16-23` |
| G16 | **`FRONTEND_URL` is baked into Meta's configuration:** the WhatsApp `override_callback_uri` per phone and the Instagram `redirect_uri`. Changing it needs re-registration of every WhatsApp inbox. | High | `webhook_setup_service.rb:105-110`; `app/controllers/concerns/instagram_concern.rb:65-67` |
| G17 | **Outbound Disk-storage media URLs use the `FRONTEND_URL` host,** which Meta must reach. | Medium | `attachment.rb:63-66` |
| G18 | **Kill switches are frontend-only** (`DISABLE_META_MESSAGE_SENDING`, `DISABLE_META_INBOX_CREATION`). | Medium | §2.8 |
| G19 | **Installation config is sticky.** ENV edits are ignored after the first copy, and cached reads persist up to a day. | Medium | §2.9 |
| G20 | **Graph versions are hard-coded per operation** (v13.0, v14.0, v24.0, v11.0) and do not follow `WHATSAPP_API_VERSION`. | Medium | §5.3 |
| G21 | **Phone normalisation only for BR, AR and MX;** India numbers are stored as-is. | Medium | `phone_number_normalization_service.rb:74-78` |
| G22 | **`ContactInboxBuilder` rewrites a colliding WhatsApp source id** to `whatsapp:<digits><nn>`, which breaks the reply address. | Medium | `app/builders/contact_inbox_builder.rb:75-100` |
| G23 | **Template lists can be partial or stale** (§7.2). | Medium | `whatsapp_cloud_service.rb:38,47-62` |
| G24 | **Flood guard:** 200 messages per conversation per minute by default; a bulk writer hits it. | Medium | `lib/limits.rb:14`; [N] 12 claim 6 |
| G25 | **Instagram OAuth state is replayable** for 15 minutes and not single-use. | Low | `integration_helper.rb:18-24` |
| G26 | **`register_facebook_page` swallows unexpected errors** and renders nothing (likely 204). | Medium | `app/controllers/api/v1/accounts/callbacks_controller.rb:24-27`; status [U] |
| G27 | **The unified pending connection holds the Meta token** in encrypted Redis for 10 minutes and is replayable until a successful connect. | Medium | `pending_connection.rb`; `secure_storage.rb` |
| G28 | **Multi-element webhook payloads:** only the first elements are read. | Unknown [U] | C10 |

---

## 11. Logic worth mirroring

Plain-language rules, written so SellerDesk can enforce them or build a native adapter later. The first column is the Chatwoot rule as implemented. The variant column gives the stronger version where Chatwoot's behaviour is weaker. A blank variant means the Chatwoot rule is adequate as written.

| ID | Rule as implemented in Chatwoot | SellerDesk variant | Source |
|---|---|---|---|
| R1 | WhatsApp `can_reply`: a 24 h window from the newest incoming message in this conversation, by ingest time, excluding outbound, template and echo messages. | Compute per customer and WABA; use Meta's inbound timestamp with a margin; require `can_reply` before any free-form send (D11) | `message_window_service.rb:17-38,67-69` |
| R2 | Closed-window free-form send: no Meta call; mark `failed` with the window reason. | Block before calling Chatwoot; offer the template path (D11, D17) | `send_on_whatsapp_service.rb:15-17` |
| R3 | `template_params` present → template send, window not checked; blank name → `failed`. | Require an APPROVED match (name and language, case-insensitive) before sending; reject otherwise (D17) | `send_on_whatsapp_service.rb:8-12,39-42` |
| R4 | Skip private notes, messages with `source_id` and voice-call content. Send only outgoing and template messages. | Never set `source_id` on outbound (D14), or Chatwoot's echo guard suppresses the send | `base/send_on_channel_service.rb:42-51` |
| R5 | Inbound dedupe by wamid: stop if stored; else take a one-day `SET NX`; stop if not acquired. | Idempotent insert keyed on wamid in the same transaction as the write; no TTL-only lock (G10) | `incoming_message_base_service.rb:38-39`; `message_dedup_lock.rb:16-18` |
| R6 | Serialise per (inbox, sender) with a 30 s lock; retry contention for about 38 s; release on exception. | Per-customer serialisation with a database advisory or row lock, not a Redis TTL | `webhooks/whatsapp_events_job.rb:6,23-24`; `mutex_application_job.rb:30-56` |
| R7 | Inbound sender precedence: `from_parent_user_id`, `contact.parent_user_id`, `from_user_id`, `contact.user_id`, `from`. Echoes: `to_parent_user_id`, `to_user_id`, `to`. | Record which identifier matched | `webhooks/whatsapp_events_job.rb:103-137` |
| R8 | Drop inbound when the channel is unknown, the account is inactive, the channel is embedded and flagged, the payload is a reaction, ephemeral or request_welcome, the message is a duplicate, or the contact is blocked (non-echo). | Record each drop with its reason; a dropped inbound is a visible gap, not a no-op (D6) | `whatsapp_events_job.rb:148-155`; `incoming_message_base_service.rb:32,38,43` |
| R9 | Status: look up by wamid, drop if unknown. Rank `sent < delivered < read`; `failed` from any state; any state after `failed`; keep `external_error` only while `failed`. | Forward-only, with `failed` only from `sent` or `delivered`; buffer statuses that arrive before the wamid is stored; keep Meta's error code and title (G9) | `incoming_message_base_service.rb:51-68`; `status_update_service.rb:10-45` |
| R10 | WhatsApp contact: by (inbox, source id); else by identifier, email, then phone (with BR/AR/MX variants); else create. Name = profile name, else `+<digits>`; overwrite only while the name equals the phone number. | Link by `contact_inboxes.id`, not the mutable source id (G22); customers are SellerDesk-native (D16) | `contact_inbox_with_contact_builder.rb:16-25,67-74`; `incoming_message_base_service.rb:197-216` |
| R11 | Instagram contact: by IGSID within the inbox; else reuse a same-IGSID contact from a Page channel in the account; else create. Name = IG name, else random. | n/a | `contact_inbox_with_contact_builder.rb:67-96` |
| R12 | Conversation reuse: with `lock_to_single_conversation`, the last conversation regardless of status; otherwise the last not-resolved one; else create. | Pin `lock_to_single_conversation` (D21) | `incoming_message_base_service.rb:108-129`; `base_message_builder.rb:63-80` |
| R13 | Profile fetch: success → profile fields; `190` → reauthorization and drop; `230` → drop; `9010`/`100` → create "Unknown (IG: <id>)" and keep; other → drop and report. | Retry transient failures before dropping; never drop a message when the contact can be created as unknown | `instagram/message_text.rb:40-80` |
| R14 | Inbound signature: HMAC-SHA256 of the raw body against each candidate secret with constant-time compare; reject a missing `sha256=` prefix or no candidate. | Do not copy the pending-secret pass-through (§3.2) | `meta_token_verify_concern.rb:28-42`; `whatsapp_controller.rb:52-62` |
| R15 | Verify handshake: compare `hub.verify_token` and echo `hub.challenge`. | Compare in constant time and check `hub.mode` (Chatwoot does neither fully) | `meta_token_verify_concern.rb:9-17` |
| R16 | Instagram `can_reply`: 24 h, or 7 days with the human-agent flag, and a last incoming message exists. Not enforced on send. | Enforce 24 h on send (D11); extend to 7 days only after Meta policy is confirmed (U6) | `message_window_service.rb:55-65` |
| R17 | HUMAN_AGENT tag only when the flag is on, the sender is a human `User`, and the last incoming message is older than 24 h. | Same rule; verify with Meta documentation before relying on it | `facebook/human_agent_tag_helpers.rb`; `instagram/send_on_instagram_service.rb` |
| R18 | Unsend: for a known mid, destroy attachments and replace content with the deleted text; keep the row. Unknown mid: nothing. | n/a | `base_message_text.rb:41-57` |
| R19 | Echo (`is_echo`): outgoing, `delivered`, no sender, `external_echo`; deduped by mid; processed after a short delay. | Do not depend on echoes for correlation (D14) | `instagram_controller.rb:11-16`; `base_message_builder.rb:156-173` |
| R20 | Token refresh: refresh only while valid, when the record was last updated at least 24 h ago and expiry is within 10 days. Refresh failure keeps the old token. Missing or past expiry gives nil. | Run refresh on a schedule, not lazily (G6) | `refresh_oauth_token_service.rb:13-46,82-90` |
| R21 | Reauthorization trigger: Instagram on the first 190; WhatsApp on the second media 401 (the counter has no expiry). Only the listed call sites trip it. Once set, inbound is dropped and outbound is still attempted. | Do not rely on inbox JSON for WhatsApp manual channels (C11); poll health and watch send failures (§8.6) | §8.3, §8.5 |
| R22 | Instagram send: attachments first, then text. Each part's response overwrites `source_id`. A failed part marks `failed`, but later parts continue. | Treat the message as partially sent; reconcile by window read (D6) | `base_send_service.rb:10-15,58-69` |
| R23 | Failure record: Meta error with a message → `failed` plus text; error without a message → unchanged; exception → unchanged; no automatic retry. | Treat unchanged messages as unknown and reconcile (D14) | `providers/base_service.rb:34-55`; `base_send_service.rb:13-15,58-81` |
| R24 | Interactive: up to 3 items with no descriptions → reply buttons; otherwise a list with one section. | n/a | `providers/base_service.rb:104-133` |
| R25 | Media send: upload to the phone's media endpoint and send by id; on upload failure fall back to a link. Caption except for audio and stickers; filename for documents; voice flag for `audio/ogg` with `is_voice_message`. | Keep the upload path; review the link fallback for private media | `whatsapp_cloud_service.rb:144-195`; `media_upload_service.rb` |
| R26 | Template components built from `processed_params`; with no approved match, an empty components list is sent. | Do not allow the empty-components fallback (R3) | `template_processor_service.rb:21-75`; `whatsapp_cloud_service.rb:197-232` |
| R27 | Template sync: mark the time first; fetch all pages; a failed page yields no rows for that page; an empty result skips the update; otherwise replace. | Treat any partial fetch as a failure; never replace a good list with a partial one (G23) | `whatsapp_cloud_service.rb:35-62` |
| R28 | Health: check each active WhatsApp Cloud channel at most every 6 h, oldest first, 25 per hourly run; log risk signals. | Persist the outcome and surface it to SellerDesk | `health_sync_scheduler_job.rb`; `health_service.rb:39-40`; `lib/limits.rb:3` |
| R29 | Webhook setup: subscribe the WABA to `messages` and `smb_message_echoes` (plus `calls` when enabled); set the phone-level override to `FRONTEND_URL/webhooks/whatsapp/+E164` with the verify token. Phone registration is optional and non-fatal. | Read the override back from Meta after setup and alert on mismatch | `webhook_setup_service.rb:33-110`; `facebook_api_client.rb:144-175` |
| R30 | Code exchange uses `WHATSAPP_APP_ID` and `WHATSAPP_APP_SECRET`, with no `redirect_uri`. | The code must come from a flow that uses the same Meta app as Chatwoot's configuration | `facebook_api_client.rb:11-22` |
| R31 | Instagram OAuth state: signed, 15-minute expiry, account id, optional return hint and inbox id. Verify signature and expiry before any state change. Reconnect identity: the new user id must equal the inbox's Instagram id, otherwise `wrong account`. | Add single-use tracking if replay matters (G25) | `integration_helper.rb:9-24,69-81`; `callbacks_controller.rb:138-142` |
| R32 | Unified connect: subscribe before persisting; if subscription fails, create nothing; on success persist, create the inbox if new, and clear reauthorization. | n/a | `unified_inbox_builder.rb:9-22` |

---

## 12. Instagram OAuth landing options

**Problem.** `instagram_login` creates the channel inside the callback, then redirects the browser to Chatwoot's dashboard on the `FRONTEND_URL` host. `unified_login` redirects with a `connection_token` and needs a second call. The landing path is Chatwoot's and is not configurable, and the dashboard (`/app/*`) is firewalled under D15 (`callbacks_controller.rb:59-76,34-45`; `config/routes.rb:27-36`). Register D12 describes one fixed landing path; the code has the four shapes below (C5).

| Path shape | Used for | Shared with other channels? |
|---|---|---|
| `/app/accounts/:id/settings/inboxes/new/instagram` | Error redirects; unified `connection_token` landing | Error pattern is Instagram-only; path shared with other channel routes |
| `/app/accounts/:id/settings/inboxes/new/:inbox_id/agents` | New Instagram inbox (`instagram_login`) | Shared with Twitter, email and TikTok routes |
| `/app/accounts/:id/settings/inboxes/:inbox_id` | Existing inbox (`instagram_login`) | Shared with TikTok and email routes |
| `/app/accounts/:id/onboarding/inbox-setup` | Onboarding (`return_to=onboarding`) | Onboarding only |
| Bare 400 | Invalid or missing state | n/a |

| Option | Chatwoot change | SellerDesk work | Key risks | Register fit |
|---|---|---|---|---|
| **1. Edge rewrite on the Chatwoot host.** An edge rule 302s the landing shapes to a SellerDesk landing with `account_id`, `inbox_id` or `connection_token` preserved. `/instagram/callback` stays on Chatwoot. | None | Landing handler; for unified, relay `connection_token` server-side | A path-only rule also catches normal dashboard traffic, so match on query parameters or an allowlist and keep the rest of `/app/*` blocked (D15). `connection_token` in a query string is a bearer-like secret in logs and referrers. The bare-400 case still shows Chatwoot unless handled. Depends on Chatwoot's route contract (upgrade risk) | D12 primary. Verify with S11 (edge rewrite returns to SellerDesk) and S9 (redirect host) |
| **2. Small carried patch.** Accept a signed `return_to` that maps to an allowlisted URL from installation config and use it in every redirect branch. The state JWT already carries `return_to` and `inbox_id` (`integration_helper.rb:18-24`). | Small core change plus contract tests; must be maintained across upgrades (D22) | Landing page for the mapped value; same unified relay | Open-redirect risk if the allowlist is weak. The Meta `redirect_uri` still points to `FRONTEND_URL/instagram/callback` unless `base_url` is also made configurable under the same allowlist. Error branches need the same mapping | D22 candidate 1 |
| **3. Own Meta login plus Facebook Page path.** SellerDesk runs its own login and calls `POST …/callbacks/register_facebook_page` (`page_id`, `page_access_token`, `user_access_token`, `inbox_name`) (`app/controllers/api/v1/accounts/callbacks_controller.rb:7-27,80-96`). | None for the landing; the call is token-based and admin-only | Own Meta OAuth and token storage. The Page must be linked to an IG professional account (`instagram_id` from `instagram_business_account`) [N] 04 §9d | IG DMs arrive on Page webhooks (`/bot`, outside `/webhooks/*`, needs allowlisting) and/or `/webhooks/instagram`. Sends use hard-coded v11.0 with `FB_APP_SECRET`. `page_id` is not globally unique (G3) and `instagram_id` is not indexed. `register_facebook_page` may return an empty success (G26). Meta permissions and review: [U] | Changes the Meta product model; no browser landing on Chatwoot. Not in the register |
| **4. Native Instagram adapter** (D1 Option B or C). SellerDesk implements Login, token exchange and refresh, webhooks, send and profile fetch itself. | None (Chatwoot may be retired for Instagram) | D1 sizes Instagram at 3–4 EW (Option B). SellerDesk must also own scheduled token refresh (R20), fail-closed signature checks (R14, R15), dedupe (R5), profile-error mapping (R13), echo handling (R19), and the window and HUMAN_AGENT rules (R16, R17) | Owns Meta app operations and policy changes. The SellerDesk inbox model must cover Instagram fully | D1 Option C is the pre-approved fallback if S11 fails |

**Trade-offs.** Option 1 is cheapest and fits D12, but it is a path contract on a host SellerDesk does not own. Option 2 is the cleanest seam if the patch can be carried (D22). Option 3 changes the product model and the Meta app. Option 4 is the only option that keeps Chatwoot out of the Instagram path. Option 0 (no patch: SellerDesk returns the start `url` to the seller and polls inbox state) is the lowest-risk fallback with the worst experience; it is the research-note option 5 [N] 04 §9g.

---

## 13. Implications for SellerDesk

These are consequences for decisions already in the register. None creates a new decision. Open questions are in §14.

| Decision | Implication | Refs |
|---|---|---|
| D1 engine | Both channels are complete in OSS, so Option A has no code-level feature gap for WhatsApp Cloud or Instagram Login. The gaps are operational: silent drops, reauthorization visibility, Instagram expiry visibility, and the landing. These feed the G0 evaluation; they do not change the option | §3.4, §4.4–4.5, §8.6, §12 |
| D2 CE only | Every P0 path analysed here is in `app/`, `lib/` and `config/`. Enterprise-only items are **[ENT — do not copy]**: calling; campaigns; the inbox-count limit (`enterprise/app/models/enterprise/concerns/inbox.rb:27-28`); the anonymous-caller `can_reply?` override (`enterprise/app/models/enterprise/conversation.rb:22-25`); and the Cloud-only API and webhook plan gate (`enterprise/app/models/enterprise/account.rb:92-96`). None is needed for P0 | §0, §9 |
| D3 tenancy | Global uniqueness (§2.10) means one account per number and per IG account per installation. The one-account-per-workspace mapping cannot give two workspaces the same number or IG account on one installation. Facebook Page `instagram_id` is not unique (G3), so the Page path does not enforce this | §2.10 |
| D4 source of truth | Chatwoot owns channel credentials and health (register). Chatwoot health is not exposed through the API (§8.2), so the `inbox_channels` status mirror must be fed by SellerDesk's own `GET …/health` polling and by observed send failures | §8.2, §8.6 |
| D5 ingestion | Chatwoot webhooks carry secrets when `inbox_*` events are on (G1) and `pubsub_token` on contact_inboxes. Consistent with D5 and D15: redact before persisting and never subscribe to `inbox_*`. Chatwoot acknowledges before processing and does not replay drops (§3.4) | G1, §3.4 |
| D6 reconciliation | The silent-drop lists (§3.4, §4.4–4.5) and the silent-outbound list (§5.5) define the reconciliation scope. Chatwoot does not replay, so windows must be re-read after reconnect. WhatsApp statuses that arrive before `source_id` is written are lost (G9), so message status must be read from the conversation window | §3.4, §5.5, G9 |
| D9 needs action | Chatwoot's `waiting_since` is not cleared by templates or private notes. Echoes from the WhatsApp Business app do not open the WhatsApp window (§6.1). Both matter for "customer spoke last" logic. Cross-check only, consistent with D9 | §6.1 |
| D10 tabs | Reauthorization-blocked and window-closed states are not in Chatwoot's conversation status; SellerDesk must derive them | §8.6, §6 |
| D11 window enforcement | Chatwoot's WhatsApp check is asynchronous and per conversation; Instagram's is advisory (§6). SellerDesk's server-side block is the only synchronous enforcement. The register's 5-minute default margin is open (U11) | §6, U11 |
| D12 onboarding | Embedded Signup needs Chatwoot to hold the same Meta app and carries the flag-on-failure risk (G5). The manual path needs the app secret and does not verify it belongs to the token's app (§2.3). Register D12 describes one landing path; the code has four (§12, C5), so the edge rule must cover all four. Never set `source = embedded_signup` on manual creates (G4) | §2.2–2.6, §12 |
| D13 attachments | Inbound Instagram media must be copied from the CDN URL promptly (G13). WhatsApp media can be copied from Chatwoot's blob redirect. Outbound Instagram media is fetched by Meta from the Chatwoot host (`download_url`), so Chatwoot, not SellerDesk storage, must serve Instagram sends. The register's Hono-to-Chatwoot multipart path therefore reaches Meta through Chatwoot | §4.4, §5.4 |
| D14 correlation | Never set `source_id` (R4). Chatwoot sends can fail silently (§5.5), so correlation needs reconciliation by window read, as D14 states. Instagram echo dedupe depends on Chatwoot's own `source_id` on sends (§4.6), so SellerDesk must not depend on an echo for correlation. D14 already notes that `echo_id` is not persisted | R4, §5.5, §4.6 |
| D15 security | Admin tokens expose `provider_config` and inbox events expose tokens (G1). Instagram signature candidates are global (G14). Test events write to another tenant (G15). The edge must forward `/webhooks/*` bodies raw and keep `+` literal (§3.2). `/bot` needs allowlisting only if the Page path is used (§4.1). Encryption keys are required for Chatwoot's unified pending connection (C8) and channel token encryption; the three `ACTIVE_RECORD_ENCRYPTION_*` keys are listed in §2.8 | G1, G14, G15, §3.2, §4.1, §2.8 |
| D16 customers | Chatwoot identity is not stable: source ids can be rewritten (G22), and phone normalisation covers only BR, AR and MX (G21). Link identities to `contact_inboxes.id`, as the register already states | G21, G22 |
| D17 templates | Chatwoot does not filter templates by status on send (§7.3), and its list can be stale or partial (§7.2). "Approved only" must be enforced by SellerDesk on a list it validates itself | §7.2–7.3 |
| D21 inbox settings | `lock_to_single_conversation` changes WhatsApp and Instagram reuse (R12). A second conversation for the same customer has its own window (G7) | R12, G7 |
| D22 patch policy | Candidates this analysis supports: (a) the post-connect redirect, which is register item 1 (§12 option 2); (b) webhook payload redaction, which is register item 3 (G1, C14); (c) manual WhatsApp reauthorization exposure (C11); (d) Instagram `expires_at` exposure (§8.5); (e) WhatsApp `phone_number_id` mismatch handling (C10). Items c–e are **not** in the register's D22 list, which also has the SSRF allowlist, onboarding hardening, token-based rate-limit keying and disabling the Hub ping. Each candidate needs an owner and a contract test | §12, G1, C10–C11 |
| D23 P0 scope | WhatsApp Cloud text, media and approved-only templates; Instagram Login text and media. Exclusions: reactions, Instagram templates and quick replies, and **calling [ENT — do not copy]**. Consistent with the analysis | §9 |
| D24 Meta prerequisites | Register D24 names Embedded Signup, Instagram Business Login advanced access, App Review and Business Verification. This analysis adds two points: Chatwoot's global app secrets make one Meta app per installation (D12), and HUMAN_AGENT needs Meta approval [U]. Verify with current Meta developer documentation | §2.8, §6.2 |

D7, D8, D19 and D20 have no channel-specific implication.

---

## 14. Open items and spikes

### 14.1 Unverified and open

| # | Item | Why it matters | How to close |
|---|---|---|---|
| U1 | `Down` 5.4.0 raise semantics on HTTP error status | Whether media download failures raise (C9, §3.7, §4.4) | Read the locked gem source; S-check with a 404 media URL |
| U2 | Meta CDN expiry for Instagram inbound media | How fast SellerDesk must copy (C2, G13) | Measure in staging; verify with Meta docs |
| U3 | Whether Meta batches several `messages`, `statuses` or `entry` items per POST | Impact of first-element-only handling (C10, G28) | Verify with Meta docs; capture real payloads in staging |
| U4 | `register_facebook_page` response on unexpected errors (likely 204) | G26 | Force a failure and read the status |
| U5 | `isSendableTemplate` in `@chatwoot/utils` | Frontend template filter (§7.3) | Install the package in a scratch copy |
| U6 | Meta policy for HUMAN_AGENT (window length, eligible senders) | §6.2; R16–R17 | Verify with current Meta developer documentation |
| U7 | Instagram send with an empty `access_token` (expired, unrefreshed) | §8.4 | Staging test with an expired token; read the Meta error |
| U8 | Whether unified `oauth/access_token` returns a long-lived token | §8.4 | Staging test; read `expires_in` |
| U9 | `attach_files` behaviour for unlisted inbound types such as `order` | §3.4 | Staging test with a crafted payload |
| U10 | Instagram `read` and `messaging_seen` event semantics | §4.6 | Staging test |
| U11 | Safety margin before window expiry (register default 5 min) against Chatwoot ingest lag (C12) | D11 | Measure ingest lag under load and size the margin from it (proposed spike below) |
| U12 | Enterprise overlays on WhatsApp inbound and inbox creation (`enterprise/app/services/enterprise/whatsapp/incoming_message_base_service.rb`, `enterprise/app/models/enterprise/concerns/inbox.rb`) and their effect on P0 | §0 item 1 | Trace the overlay call paths. **[ENT — do not copy]** |

### 14.2 Runtime spikes

The question column uses the register's §5 wording where one exists. Other register spikes (S7, S8, S12, S13, S14, S16–S18) do not concern these channels.

| ID | Question | Sections |
|---|---|---|
| S1, S2 | `pubsub_token` and channel secrets in conversation and `inbox_*` webhook payloads (`ENABLE_INBOX_EVENTS=1`) | G1 |
| S3 | Signature headers; exactly one POST per event; no retry on 5xx | §3.2, §4.1 |
| S4 | Arrival order versus commit order under Sidekiq concurrency 10 | G9 |
| S5 | `provider_config.source = embedded_signup` on a manual create skips the app-secret check but not the Meta check | §2.4 |
| S6 | Webhook registration failure returns 201 with `prompt_reauthorization` (generic create, §2.4). Embedded signup returns `success: true` with the flag set (§2.2) | §2.2, §2.4 |
| S9 | Redirect host equals `FRONTEND_URL` | §2.6, §12 |
| S10 | 201st message per minute per conversation returns 422 | §5.3 |
| S11 | `POST /inboxes {type: instagram}` returns 422, and the edge rewrite of the OAuth landing returns to SellerDesk. The generic Instagram create path is not read in this pass | §2.6, §12 option 1 |
| S15 | `content_attributes.sellerdesk_client_message_id` round-trips into `message_created` | §5.1; D14 |
| Proposed (not in register) | End-to-end Page path for Instagram: page webhooks on `/bot`, v11.0 sends, dedupe | §12 option 3 |
| Proposed (not in register) | Clock lag between Meta's inbound timestamp and Chatwoot `created_at` under load (window margin) | C12; U11 |

---

## Appendix A. Evidence index

Paths are relative to the Chatwoot checkout root. "Tag" gives the strongest evidence type used.

| Area | Evidence (path:line where checked) | Tag |
|---|---|---|
| WhatsApp onboarding | `app/controllers/api/v1/accounts/whatsapp/authorizations_controller.rb:21-86`; `app/services/whatsapp/embedded_signup_service.rb:11-31,70-86`; `channel_creation_service.rb`; `facebook_api_client.rb:8,11-22,144-175`; `webhook_setup_service.rb:33-110`; `config/routes.rb:455-460` | V |
| WhatsApp model | `app/models/channel/whatsapp.rb:30,34-46,73-88,129-131,151-162,175-195,219-224`; `db/schema.rb:810` | V |
| WhatsApp inbound and contacts | `app/controllers/webhooks/whatsapp_controller.rb:7-97`; `app/controllers/concerns/meta_token_verify_concern.rb:9-66`; `app/jobs/webhooks/whatsapp_events_job.rb:6-27,103-182`; `app/services/whatsapp/incoming_message_base_service.rb:11-216`; `incoming_message_service_helpers.rb:27-109`; `incoming_message_identifier_helper.rb:2-131`; `incoming_message_whatsapp_cloud_service.rb:8-28`; `webhook_channel_finder_service.rb`; `app/builders/contact_inbox_with_contact_builder.rb:16-96`; `contact_inbox_builder.rb:43-100`; `phone_number_normalization_service.rb:74-78` | V |
| WhatsApp locks and dedupe | `app/services/whatsapp/message_dedup_lock.rb:5-19`; `app/jobs/mutex_application_job.rb:30-61`; `lib/redis/redis_keys.rb:70-92`; `lib/redis/alfred.rb:46-48` | V |
| WhatsApp outbound | `app/services/whatsapp/send_on_whatsapp_service.rb:8-56`; `app/services/whatsapp/providers/base_service.rb:34-133`; `providers/whatsapp_cloud_service.rb:14-258`; `media_upload_service.rb:32-60`; `app/services/base/send_on_channel_service.rb:13-55` | V |
| Templates and health | `app/services/whatsapp/template_processor_service.rb:21-75`; `app/jobs/trigger_scheduled_items_job.rb:17-18`; `app/jobs/internal/trigger_hourly_scheduled_items_job.rb:5`; `app/jobs/channels/whatsapp/*.rb`; `app/services/whatsapp/health_service.rb:12-47,214-226`; `lib/limits.rb:2-3`; `app/controllers/api/v1/accounts/concerns/inbox_health_management.rb` | V |
| Reauthorization and Redis | `app/models/concerns/reauthorizable.rb:16-110`; `lib/redis/secure_storage.rb:4-66` | V |
| Windows | `app/services/conversations/message_window_service.rb:17-69`; `app/models/conversation.rb:156-158`; `app/javascript/dashboard/components/widgets/conversation/ReplyBox.vue:243-256` | V |
| Instagram onboarding | `app/controllers/api/v1/accounts/instagram/authorizations_controller.rb:9-51`; `app/helpers/instagram/integration_helper.rb:9-81`; `app/services/instagram/login_configuration.rb:2-12`; `app/controllers/instagram/callbacks_controller.rb:5-230`; `app/controllers/concerns/instagram_concern.rb:4-67`; `unified_login_service.rb:1-70`; `pending_connection.rb:1-41`; `unified_inbox_builder.rb:1-37`; `connections_controller.rb:1-29` | V |
| Instagram inbound | `app/controllers/webhooks/instagram_controller.rb:4-71`; `app/jobs/webhooks/instagram_events_job.rb:11-151`; `app/services/instagram/base_message_text.rb:9-98`; `message_text.rb:9-97`; `test_event_service.rb:16-23`; `lib/integrations/facebook/webhook_server.rb:4-11` | V |
| Instagram builders and media | `app/builders/messages/instagram/base_message_builder.rb:11-195`; `app/builders/messages/messenger/message_builder.rb:4-139`; `app/models/channel/instagram.rb:20-114` | V |
| Instagram outbound and tokens | `app/services/instagram/base_send_service.rb:10-87`; `send_on_instagram_service.rb`; `messenger/send_on_instagram_service.rb:12-17`; `refresh_oauth_token_service.rb:2,13-90`; `app/services/facebook/human_agent_tag_helpers.rb:2` | V |
| Attachments, messages and status | `app/models/attachment.rb:51-66,98,125-138,172-193,213-214`; `app/models/message.rb:81-82,209-227,417-427,454-458`; `app/services/messages/status_update_service.rb:10-45`; `app/builders/messages/message_builder.rb:153-154,177` | V |
| Inbox JSON and events | `app/views/api/v1/models/_inbox.json.jbuilder:61-62,148-162`; `app/models/inbox.rb:214-255`; `app/presenters/inbox/event_data_presenter.rb:32` | V |
| Facebook Page registration | `app/controllers/api/v1/accounts/callbacks_controller.rb:7-27,78-96`; `config/routes.rb:172,752` | V |
| Config and cache | `config/installation_config.yml:135-184,375-379,563-625`; `lib/global_config_service.rb:2-16`; `lib/global_config.rb`; `app/models/installation_config.rb`; `app/javascript/shared/store/globalConfig.js`; `app/controllers/dashboard_controller.rb:26-27` | V |
| Outbound job and retry | `app/jobs/send_reply_job.rb`; `app/controllers/api/v1/accounts/conversations/messages_controller.rb:8-14,30-36,77` | V |
| Routes and database indexes | `config/routes.rb:27-36,441-460,752,758-761,799`; `db/schema.rb:682,696,810,839,1545` | V |
| Enterprise overlays | `enterprise/app/models/enterprise/account.rb:92-96`; `enterprise/app/models/enterprise/conversation.rb:22-25`; `enterprise/app/models/enterprise/concerns/inbox.rb:27-28`; `enterprise/app/services/enterprise/whatsapp/oneoff_campaign_service.rb`; `enterprise/app/services/enterprise/whatsapp/incoming_message_base_service.rb`; `enterprise/app/controllers/concerns/whatsapp_calling_actions.rb` | **[ENT — do not copy]** |
| Research notes and register | `tmp/sellerdesk-research/03-whatsapp.md` (incl. §N), `04-instagram.md`, `01-domain-model.md`, `12-verification.md`; `sellerdesk/docs/unified-inbox/10-architecture-decisions.md` | N |
