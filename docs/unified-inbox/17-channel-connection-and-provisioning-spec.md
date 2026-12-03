# 17 — Channel Connection and Provisioning Spec

> Status: PLAN — specification; nothing implemented.
> Binding inputs: [10 — decision register](10-architecture-decisions.md) (D1–D24, Gate G0 spikes) and [11 — naming contract](11-target-architecture-and-naming-contract.md) (flows F4, F5, F7; §6 names). Where this spec needs a name or behaviour the contract does not provide, it is listed in §11.4 (Contract change requests) and not silently invented.

**Evidence legend.** `[V]` read in source during this pass, as `path:line` in the Chatwoot checkout (`develop` @ `1d5c836c8f`, v4.20.2 per doc 10). `[V-doc NN]` carried from analysis doc NN and not re-read here. `[I]` inferred. `[S#]` depends on a spike that has not been run. `[NR]` not run. `[ENT — do not copy]` Enterprise overlay, reference only. Meta policy, review, lead-time, limit and pricing statements are **verify with current Meta developer documentation**.

**Placeholders.** `$CW` = `CHATWOOT_BASE_URL` (API origin used by SellerDesk). `$CW_PUBLIC` = `FRONTEND_URL` (public Chatwoot origin used by browsers and Meta). `$API` = `PUBLIC_API_URL` (SellerDesk API origin). `$PA_TOKEN` Platform app token, `$SVC_TOKEN` service identity token, `$MEMBER_TOKEN` member identity token, `$ACC` Chatwoot account id, `$INBOX` Chatwoot inbox id. No secret value appears in this document.

## Contents

0. Summary and scope
1. Preconditions: Meta prerequisites checklist (D24)
2. Chatwoot installation configuration and bootstrap runbook
3. Workspace provisioning (F7)
4. Member identities
5. WhatsApp connect (F4): path A and path B
6. Instagram connect (F5)
7. Health, status derivation and reconnect
8. Disconnect and delete
9. WhatsApp templates
10. Public surface of the Chatwoot host
11. Spike preconditions, acceptance criteria, open questions, contract change requests

---

## 0. Summary and scope

- **Provisioning (F7)** creates one Chatwoot account per workspace (D3) through the Platform API, one service administrator, one account webhook with the seven D5 subscriptions, and one member identity per (workspace, member) with email notifications muted.
- **WhatsApp:** path A (SellerDesk-hosted Embedded Signup, then Chatwoot `whatsapp/authorization`) is the default per D12 and F4. Path B (SellerDesk exchanges the code, then `manual/preview` and `manual/connect`) is the fallback. Neither path calls generic `POST /inboxes` for WhatsApp.
- **Instagram:** `instagram_login` only (D12). Chatwoot creates the channel inside its own callback. An edge rule rewrites the post-callback dashboard redirects to one SellerDesk landing (S11). Fallbacks follow D12 and D22.
- **Findings that change the runbook** (all verified in code): `PATCH inbox_members/update` replaces the whole member list; the WhatsApp authorization endpoint returns success even when webhook setup failed; Chatwoot's reauthorization email goes only to Chatwoot administrators; deleting a Chatwoot user nulls its message senders; a new agent user gets assignment email switched **on** by default.
- Scope excludes message sending (doc 14), the inbox UI (doc 16) and the auth model (doc 19), except where this spec depends on them.

---

## 1. Preconditions: Meta prerequisites checklist (D24)

Verify each row against current Meta developer documentation at kickoff. The lead-time and risk columns are planning judgements, not statements of Meta policy. Owners are roles.

| #   | Artifact                                                                                                                                                                                                                                                                                                   | Why this flow needs it (code reference)                                                                                                                                             | Owner (role)                      | Lead time · risk (judgement)    | Verify                                                     |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------- | ---------------------------------------------------------- |
| M1  | Meta Business Portfolio with **Business Verification**                                                                                                                                                                                                                                                     | Required before advanced access and production Embedded Signup                                                                                                                      | Meta admin (company)              | Long · High                     | verification steps and documents                           |
| M2  | **One** installation-wide Meta app (D12, D24). App ID and secret live only in Chatwoot Super Admin (path A) and in SellerDesk server config (path B only)                                                                                                                                                  | Chatwoot reads `WHATSAPP_APP_ID`, `WHATSAPP_APP_SECRET`, `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` from installation config (`config/installation_config.yml:167-183`, `:564-625`) | Meta admin · Eng (secrets)        | Low · Medium                    | app types and products allowed for the two channels        |
| M3  | Embedded Signup enabled on the app: Configuration ID (`WHATSAPP_CONFIGURATION_ID`), plus any partner or Tech Provider status Meta requires                                                                                                                                                                 | Code exchange uses `WHATSAPP_APP_ID`/`WHATSAPP_APP_SECRET` (`app/services/whatsapp/token_exchange_service.rb`, `app/services/whatsapp/embedded_signup_service.rb:11-31`)            | Meta admin                        | Long · High                     | partner requirements; Embedded Signup configuration fields |
| M4  | JS SDK allowed domain for the SellerDesk signup page origin                                                                                                                                                                                                                                                | Path A runs `FB.login` on SellerDesk's web origin (§5.2)                                                                                                                            | Meta admin · Eng                  | Low · Medium                    | allowed domains and HTTPS rules for the JS SDK             |
| M5  | Instagram Business Login on the same app; OAuth redirect URI `$CW_PUBLIC/instagram/callback` registered                                                                                                                                                                                                    | `redirect_uri = ${FRONTEND_URL}/instagram/callback` (`app/controllers/api/v1/accounts/instagram/authorizations_controller.rb:18`)                                                   | Meta admin                        | Low · Medium                    | Business Login redirect URI rules                          |
| M6  | Scopes `instagram_business_basic`, `instagram_business_manage_messages`; **App Review / advanced access** for users outside the app's roles                                                                                                                                                                | Scopes in `app/helpers/instagram/integration_helper.rb:2`                                                                                                                           | Meta admin · Product (submission) | Long · High                     | scope review requirements and required submission material |
| M7  | Webhook callbacks on the Chatwoot host: WhatsApp `$CW_PUBLIC/webhooks/whatsapp/<number>` (Chatwoot sets the per-number callback from `FRONTEND_URL`, [V-doc 03 §2.2]); Instagram `$CW_PUBLIC/webhooks/instagram` with verify token and fields `messages,message_reactions,messaging_seen` ([V-doc 04 §2f]) | Inbound path into Chatwoot (D15)                                                                                                                                                    | Eng (Chatwoot host) · Meta admin  | Low · Medium                    | webhook handshake and field names                          |
| M8  | Data-deletion instructions or callback URL, privacy policy, terms and data-use disclosure, hosted on the **SellerDesk** public site                                                                                                                                                                        | Meta review and user consent. Chatwoot must not host these                                                                                                                          | Legal · Product                   | Medium · High                   | required URL fields and content rules                      |
| M9  | Test users, test WABA and test phone numbers, test Instagram professional accounts with app roles                                                                                                                                                                                                          | Tests and demos. AGENTS §10.4 forbids real customer accounts in fixtures                                                                                                            | Eng · Ops                         | Low · Medium                    | test-role and test-number rules                            |
| M10 | At least one approved WhatsApp template on each test WABA                                                                                                                                                                                                                                                  | Template read path and template sends (§9; D17, D23)                                                                                                                                | Ops                               | Medium (approval time) · Medium | template review and category rules                         |
| M11 | Messaging tier and throughput for the production WABA                                                                                                                                                                                                                                                      | Limits send volume (doc 14)                                                                                                                                                         | Ops                               | Unknown · Medium                | current tier and throughput rules                          |
| M12 | `ENABLE_INSTAGRAM_CHANNEL_HUMAN_AGENT`: **keep off** unless separately approved (D23 excludes it)                                                                                                                                                                                                          | Chatwoot applies the HUMAN_AGENT tag when the flag is on ([V-doc 03 §9])                                                                                                            | Product · Legal                   | —                               | confirm policy before any change                           |
| M13 | Named Meta admin owners for the app, the Business Portfolio and the webhooks; break-glass access                                                                                                                                                                                                           | Secret rotation and review follow-ups need an accountable owner                                                                                                                     | Eng lead                          | Low · High if missing           | role and access rules                                      |

- AC-PRE-1: every row has an owner and a recorded verification date.
- AC-PRE-2: no app ID, secret, token or live number is written to the repository or to docs.

---

## 2. Chatwoot installation configuration and bootstrap runbook

### 2.1 Keys (names only; values are never recorded here)

| Key                                                                                           | Used by                                                                                             | Set via                                   | Code reference and note                                                                                                                  |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `WHATSAPP_APP_ID`, `WHATSAPP_CONFIGURATION_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_API_VERSION` | Embedded Signup exchange (path A)                                                                   | Super Admin                               | `config/installation_config.yml:167-183`. `WHATSAPP_APP_SECRET` has **no `type: secret`**, so Super Admin displays it as plaintext [V]   |
| `INSTAGRAM_LOGIN_METHOD`                                                                      | must be `instagram_login`                                                                           | Super Admin                               | default `instagram_login` (`app/services/instagram/login_configuration.rb:2-4`)                                                          |
| `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` (secret)                                           | authorize URL, token exchange, **state JWT signing**                                                | Super Admin                               | `app/helpers/instagram/integration_helper.rb:69-71`. Rotating the secret invalidates in-flight states (≤ 15 min)                         |
| `INSTAGRAM_VERIFY_TOKEN` (secret)                                                             | Meta webhook handshake                                                                              | Super Admin                               | `config/installation_config.yml:609-613`                                                                                                 |
| `INSTAGRAM_API_VERSION` (locked `v22.0`)                                                      | Graph version                                                                                       | —                                         | `config/installation_config.yml:620-624`                                                                                                 |
| `INSTAGRAM_CONFIGURATION_ID`, `INSTAGRAM_UNIFIED_APP_*`                                       | unified login only: **leave empty**                                                                 | —                                         | `Instagram::LoginConfiguration.configuration_id` returns a value only when the method is `unified_login` (`login_configuration.rb:6-12`) |
| `ENABLE_INBOX_EVENTS`                                                                         | must stay blank                                                                                     | env                                       | enables `inbox_*` events that carry channel secrets ([V-doc 04 §4.3])                                                                    |
| `WEBHOOK_TIMEOUT`                                                                             | default 5 s                                                                                         | Super Admin (DB only)                     | an env var of the same name is ignored ([V-doc 10 §3.1])                                                                                 |
| `DISABLE_META_INBOX_CREATION`, `DISABLE_META_MESSAGE_SENDING`                                 | none. **Not a kill switch**                                                                         | —                                         | enforced only in the frontend ([V-doc 03 §2.8])                                                                                          |
| `WHATSAPP_MEDIA_UPLOAD_STRATEGY`                                                              | default `direct`                                                                                    | env                                       | `app/services/whatsapp/media_upload_service.rb:33-35` [V]                                                                                |
| `FRONTEND_URL`                                                                                | callback host, OAuth redirect URI, mail links, route host                                           | **env** (absent from installation config) | `app/controllers/concerns/instagram_concern.rb:65-67`; `config/environments/production.rb:105` [V]                                       |
| `ACTIVE_RECORD_ENCRYPTION_PRIMARY_KEY`, `..._DETERMINISTIC_KEY`, `..._KEY_DERIVATION_SALT`    | encrypts channel tokens (`app/models/channel/instagram.rb:26`, `app/models/channel/whatsapp.rb:30`) | env                                       | without them, tokens are stored in plaintext ([V-doc 10 §3.3])                                                                           |
| `ENABLE_RACK_ATTACK`, `RACK_ATTACK_LIMIT`, `RACK_ATTACK_ALLOWED_IPS`                          | edge budget                                                                                         | env                                       | production only; `127.0.0.1` and `::1` always allowed ([V-doc 04 §7.1])                                                                  |
| `SAFE_FETCH_ALLOW_PRIVATE_NETWORK`                                                            | keep `false`                                                                                        | env                                       | blocks webhook delivery to private networks ([V-doc 04 §7.6])                                                                            |
| `ENABLE_ACCOUNT_SIGNUP`                                                                       | keep `false`                                                                                        | Super Admin                               | not read by Platform account create (`app/controllers/platform/api/v1/accounts_controller.rb:11-15`) [V]                                 |
| `ACTIVE_STORAGE_SERVICE`                                                                      | `local` or an S3-compatible service                                                                 | env                                       | decides whether `download_url` is a Chatwoot path (§10)                                                                                  |

**GlobalConfigService rule.** A non-blank DB value wins. A missing or blank row is copied from ENV once, by `first_or_create`. Later ENV edits are ignored while the row exists (`lib/global_config_service.rb:2-16`, [V-doc 04 §4.1]). Missing and blank values are cached in Redis for one day, and model writes clear the cache by scanning the keyspace ([V-doc 04 §4.2]). **Rotate Meta secrets in Super Admin only**, and verify the value Chatwoot reads rather than the env file.

### 2.2 Bootstrap runbook (operator outline; no secrets)

1. Pin the CE image or release tag (D2, D22). Confirm that no `enterprise/` directory exists, so `ChatwootApp.enterprise?` is false (`lib/chatwoot_app.rb`, [V-doc 10 D2]). Then `chatwoot_cloud?` is false, and the embedded-signup gate is open: `ensure_embedded_signup_enabled` returns unless cloud (`app/controllers/api/v1/accounts/whatsapp/authorizations_controller.rb:21-27`) [V].
2. Set the names in §2.1, plus the Chatwoot-side names in D15: `FORCE_SSL=true`, the three encryption keys, `ACTIVE_STORAGE_SERVICE`, and `RACK_ATTACK_ALLOWED_IPS` set to SellerDesk's egress IPs.
3. `bundle exec rails db:chatwoot_prepare`. On a fresh database this loads the schema and seeds. Production seeds set the onboarding flag (`db/seeds.rb:8`) [V-doc 10 §3.4].
4. Create the first super admin non-interactively. The password comes from the secret store at run time and is never echoed.

   Sketch (not executed):

   ```text
   bundle exec rails runner "AccountBuilder.new(account_name: 'bootstrap', user_full_name: 'bootstrap', email: ENV.fetch('CW_ADMIN_EMAIL'), user_password: ENV.fetch('CW_ADMIN_PASSWORD'), super_admin: true, confirmed: true).perform"
   ```

   `AccountBuilder` takes these keyword arguments and sets `type = 'SuperAdmin'` when `super_admin` is set (`app/builders/account_builder.rb:5,82`) [V].

5. Clear the public onboarding flag. The web onboarding path deletes it; a runner does not. Delete `Redis::Alfred::CHATWOOT_INSTALLATION_ONBOARDING` (constant at `lib/redis/redis_keys.rb:74`; used at `app/controllers/installation/onboarding_controller.rb:30,41`). Then check that `GET $CW_PUBLIC/installation/onboarding` redirects to `/` [S9-adjacent, NR].
6. Create the Platform app with `PlatformApp.create!(name: 'sellerdesk')` (`app/models/platform_app.rb`) or through Super Admin Platform Apps (`config/routes.rb:847`). Copy its token into the SellerDesk secret store as `CHATWOOT_PLATFORM_APP_TOKEN`. Never paste it into chat, tickets or logs. `PlatformAppPermissible` rows are created automatically by Platform account create (`accounts_controller.rb:15`) and user create, so bootstrap does not write them.
7. Set the Super Admin installation values from §2.1 **before the first workspace**. Path A and Instagram both need them. Use Super Admin, not env (§2.1).
8. Config-drift check: compare the non-secret IDs `WHATSAPP_APP_ID`, `WHATSAPP_CONFIGURATION_ID` and `INSTAGRAM_APP_ID` in Chatwoot against SellerDesk's `EXPO_PUBLIC_META_APP_ID` and `EXPO_PUBLIC_WHATSAPP_CONFIG_ID` (contract §6.10). Record pass or fail only. A mismatch makes the code exchange fail at Chatwoot. Also confirm `INSTAGRAM_LOGIN_METHOD` is `instagram_login`.
9. Apply the edge rules in §6.3 and the allow/deny table in §10. Run S9 and S11 in staging.

- AC-BOOT-1: after step 9, the installation onboarding path, `/super_admin` and `/installation/*` are unreachable from the public internet.

---

## 3. Workspace provisioning (F7)

Trigger: `POST /workspaces/:workspaceId/inbox/setup` (contract §6.4). Authorization: `owner` or `admin` (`MemberRole`, §6.3; role matrix in doc 19). Other roles get `403 forbidden`. Setup is also refused for workspaces outside `INBOX_ENABLED_WORKSPACES` (§6.10; pilot gate).

### 3.1 States of `inbox_provider_accounts.status`

Contract §6.3 has no enum for this column (CR-01). Proposed values:

| Value             | Meaning                                                                                                                                           | Entered when        | Leaves to                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ------------------------------------- |
| `pending`         | row exists; no Chatwoot object yet                                                                                                                | setup accepted      | `provisioning`                        |
| `provisioning`    | a worker holds the lease and is running steps                                                                                                     | lease acquired      | `ready`, `failed`, `needs_attention`  |
| `ready`           | every step in §3.2 is recorded                                                                                                                    | last step recorded  | terminal; a repeated setup returns it |
| `failed`          | a retryable step failed; refs recorded so far are kept                                                                                            | transient error     | `provisioning` on retry               |
| `needs_attention` | an operator must act: foreign email (`401 Non permissible resource`), account suspended or deleted outside SellerDesk, administrator check failed | non-retryable error | operator action                       |

### 3.2 Steps

Every step is an **ensure** operation keyed by stored refs, so re-running from the top is safe. Secrets (service and member tokens, webhook secret) are encrypted with `INBOX_SECRETS_ENCRYPTION_KEY` and `INBOX_SECRETS_KEY_ID` (§6.10).

Concurrency: a compare-and-set lease on the provisioning row. A worker takes it only from `pending`, `failed`, or a stale `provisioning` whose `updated_at` is older than 10 minutes. Two setup requests therefore cannot run steps at once (CR-02). The HTTP request enqueues and returns `202`; a `provisioner` loop does the work (CR-08).

| #   | Chatwoot call (verified path)                                                                        | Params (keys only)                                                                                                | Persist                                                                                                   | Idempotency and retry                                                                                                                                                                                                                                                               | Failure → status                                                   |
| --- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| S1  | `POST $CW/platform/api/v1/accounts` (`app/controllers/platform/api/v1/accounts_controller.rb:11-15`) | `name`, `locale`, `custom_attributes: {sellerdesk_provisioning_id: <row id>}`, `features: {}`, `limits: {}`       | `provider_account_ref` = returned `id`                                                                    | **Not idempotent** (`Account.create!`). After a timeout, list `GET $CW/platform/api/v1/accounts` and match the custom attribute. That list is unpaginated (`accounts_controller.rb:2-7`), so use it only on this ambiguous path                                                     | timeout → `failed`; 4xx → `needs_attention`                        |
| S2  | `POST $CW/platform/api/v1/users` (`app/controllers/platform/api/v1/users_controller.rb:11-17`)       | `name`, `email` = `svc.<workspaceId>@sellerdesk.invalid`, `password` = generated (never stored)                   | `inbox_agent_identities` row, kind `service`: `provider_user_ref`, `token_enc`, `key_id`                  | The response carries `access_token`. An app-owned email returns the existing record and token (N11, [V-doc 04 §3.2]). Re-store the token. Read it with `POST $CW/platform/api/v1/users/<id>/token` only if the response lacks it                                                    | `401 Non permissible resource` → `needs_attention`; 5xx → `failed` |
| S3  | `POST $CW/platform/api/v1/accounts/$ACC/account_users`                                               | `user_id`, `role: "administrator"`                                                                                | —                                                                                                         | Upsert (`find_or_initialize_by`, [V-doc 04 §3.2 P12]). Creates the notification row (`app/models/account_user.rb:41,51-56`)                                                                                                                                                         | `failed`                                                           |
| S3b | `PUT $CW/api/v1/accounts/$ACC/notification_settings` with `$SVC_TOKEN`                               | `{notification_settings: {selected_email_flags: [], selected_push_flags: []}}`                                    | —                                                                                                         | Idempotent. See §4.2 I3 and S12                                                                                                                                                                                                                                                     | `failed`                                                           |
| S4  | `GET $CW/api/v1/accounts/$ACC/agents` with `$SVC_TOKEN`                                              | —                                                                                                                 | —                                                                                                         | Read-only check that the service identity appears with role `administrator` [V-doc 04 §10 step 4]                                                                                                                                                                                   | not administrator → `needs_attention`                              |
| S5  | `POST $CW/api/v1/accounts/$ACC/webhooks` with `$SVC_TOKEN`                                           | `{webhook: {url: "$API/webhooks/chatwoot/<webhookKey>", name: "sellerdesk", subscriptions: [seven names below]}}` | `webhook_id`, `webhook_secret_enc`, `webhook_key` (generated before the call: 32 random bytes, base64url) | URL is unique per account (`app/models/webhook.rb:29`). A duplicate returns 422. Recover with `GET $CW/api/v1/accounts/$ACC/webhooks` (administrator only; returns `secret`) and match the URL. `secret` is set by `has_secure_token` (`app/models/concerns/webhook_secretable.rb`) | 422 with no match → `failed`                                       |
| S6  | Read-only: account setting `auto_resolve_after` is absent (D21)                                      | —                                                                                                                 | —                                                                                                         | Verify only. P0 writes no account-level settings                                                                                                                                                                                                                                    | present → `needs_attention`                                        |
| S7  | —                                                                                                    | —                                                                                                                 | `status = ready`, `provisioned_at`                                                                        | —                                                                                                                                                                                                                                                                                   | —                                                                  |

The seven subscriptions (D5 #8): `conversation_created`, `conversation_updated`, `conversation_status_changed`, `message_created`, `message_updated`, `contact_created`, `contact_updated`. None is an `inbox_*` event, which D15 excludes. The subscription allowlist is `app/models/webhook.rb:33-36` [V]. Doc 04 §10 step 5 lists only five; this spec supersedes it (CR-13).

```mermaid
sequenceDiagram
  participant Own as Owner or admin
  participant API as SellerDesk API
  participant DB as Postgres
  participant CP as Chatwoot Platform API
  participant CA as Chatwoot Application API
  Own->>API: POST inbox setup
  API->>DB: insert pending row and take lease
  API->>CP: POST accounts with provisioning id
  API->>DB: store account ref
  API->>CP: POST users for service alias
  API->>DB: store encrypted service token
  API->>CP: POST account_users as administrator
  API->>CA: PUT notification_settings with service token
  API->>CA: POST webhooks with seven subscriptions
  API->>DB: store webhook id and encrypted secret and mark ready
```

### 3.3 Rollback, rotation and removal

- **Do not delete a Chatwoot account automatically** when a later step fails. It may hold data and cannot be undone. A failed run keeps `failed` or `needs_attention` and the refs recorded so far. Operator removal is `DELETE $CW/platform/api/v1/accounts/$ACC` (asynchronous `DeleteObjectJob`, [V-doc 04 §3.2 P5]) and needs explicit approval (AGENTS §4).
- **Webhook secret rotation** has no endpoint (the webhook routes offer index, create, update and destroy only, `config/routes.rb:463`; [V-doc 04 §6.8]). Rotate with overlap: create a second webhook with a new `webhookKey` URL, switch the stored key and secret, then delete the old webhook. Duplicate deliveries during overlap are safe because the drain is idempotent (D5 step 7).

- AC-PROV-1: two concurrent setup calls run S1 once. The second returns the current status.
- AC-PROV-2: a timeout after S1 followed by a retry finds the existing account through `custom_attributes` and creates no second one.
- AC-PROV-3: a retry after S5 reuses the existing webhook. No duplicate webhook exists.
- AC-PROV-4: `status` is `ready` only after S4 confirms `administrator` and S3b confirms muted notifications.
- AC-PROV-5: no token, secret, password or full webhook URL appears in a log line or in any response.

---

## 4. Member identities

### 4.1 Model

One Chatwoot **user** per (workspace, member), kind `member`, Chatwoot role **`agent` always**, including for SellerDesk admins. An agent cannot manage webhooks, inboxes or memberships (`InboxPolicy`, `WebhookPolicy`, [V-doc 04 §2.6]), which keeps the blast radius of a leaked member token small.

A user token is accepted for every account its user belongs to, and the only check is membership (`app/controllers/concerns/ensure_current_account_helper.rb:9-26`) [V]. Per-(workspace, member) users make that set exactly one workspace.

### 4.2 Ensure (member joins, or a new channel needs identities)

| Step | Call                                                                                                                                                      | Notes                                                                                                                                                                                                                                                                                                                         |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1   | `POST $CW/platform/api/v1/users` (service-side)                                                                                                           | email `m.<memberId>.<workspaceId>@sellerdesk.invalid` (non-routable). Password generated with a CSPRNG, at least 32 characters, meeting the complexity rules ([V-doc 04 §9 #7]), used only in this request and never stored or logged. The response `access_token` is encrypted into `inbox_agent_identities` (kind `member`) |
| I2   | `POST $CW/platform/api/v1/accounts/$ACC/account_users` `{user_id, role: "agent"}`                                                                         | creates the notification row with `email_conversation_assignment` and `push_conversation_assignment` **on** by default (`app/models/account_user.rb:52-54`). That is why step I3 is required                                                                                                                                  |
| I3   | `PUT $CW/api/v1/accounts/$ACC/notification_settings` with `$MEMBER_TOKEN`: `{notification_settings: {selected_email_flags: [], selected_push_flags: []}}` | the controller loads the **current user's** row for the account and requires the `notification_settings` key (`app/controllers/api/v1/accounts/notification_settings_controller.rb`) [V]. Whether an empty array clears the flags is proven in S12                                                                            |
| I4   | `POST $CW/api/v1/accounts/$ACC/inbox_members` with `$SVC_TOKEN`: `{inbox_id: $INBOX, user_ids: [<memberUserId>]}`                                         | **add-only**. `user_ids` must be JSON integers that belong to the account (`app/controllers/api/v1/accounts/inbox_members_controller.rb`, `valid_member_ids?`) [V]                                                                                                                                                            |

**Pitfall (verified).** `PATCH $CW/api/v1/accounts/$ACC/inbox_members/update` **replaces** the list. The removal set is `current - params[:user_ids]` (`inbox_members_controller.rb:64-66`), so sending one member removes every other agent from that inbox. Doc 04 §10 step 8(c) uses this call with one member. This spec uses `POST` for adds and allows `PATCH` only with the complete intended list (CR-13).

Administrators see every inbox without membership ([V-doc 04 §2.6]), so the service identity needs no inbox memberships. Member tokens are used for `notification_settings` (I3) and for sends (doc 14). Nothing else.

### 4.3 Revoke (member removed or left)

| Step | Call                                                                                                                                                                                                | Effect                                                                                                                                                                                |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1   | `DELETE $CW/platform/api/v1/accounts/$ACC/account_users/destroy` `{user_id}` (`config/routes.rb:692-695`; `app/controllers/platform/api/v1/account_users_controller.rb:15-18`, [V-doc 04 §3.2 P14]) | Synchronous and idempotent. Afterwards the token authenticates to **no** account, so every Application API call returns 401 for that token (`ensure_current_account_helper.rb:15-18`) |
| R2   | Chatwoot, asynchronous: `Agents::DestroyJob` (`app/jobs/agents/destroy_job.rb:4-12`)                                                                                                                | Destroys the member's notification row, team memberships and inbox memberships, and **unassigns** the member's conversations                                                          |
| R3   | SellerDesk                                                                                                                                                                                          | Clear `token_enc`, set `revoked_at` (CR-03), keep the row so that `provider_user_ref` → member mapping survives for attribution                                                       |
| R4   | SellerDesk                                                                                                                                                                                          | Expect `conversation_updated` events that clear the assignee. The projection follows them, and Needs Action is recomputed                                                             |

**Do not revoke with Platform `DELETE /users/:id` (P9).** It is global and asynchronous, and `User has_many :messages, as: :sender, dependent: :nullify` (`app/models/user.rb:101`) would erase the sender on every historical outgoing message. Keep the Chatwoot user row (D3).

**Token rotation without revocation** (suspected leak, member still active): `POST $CW/api/v1/profile/reset_access_token` with the current `$MEMBER_TOKEN`, then `POST $CW/platform/api/v1/users/<id>/token` to read the replacement ([V-doc 04 §3.5]; behaviour [S21]). The old token stops working at once, so store the new token before discarding the old.

### 4.4 Attribution and side effects

- Outgoing messages record the token owner as `sender` (`app/builders/messages/message_builder.rb`, [V-doc 04 §2.5]). SellerDesk maps `provider_user_ref` to a member for "Sent by" labels. After R3 the label reads "Former member" (copy in doc 16).
- `POST …/conversations/:id/toggle_status` overwrites the assignee with the caller for any open transition by an agent-role user (`app/controllers/api/v1/accounts/conversations_controller.rb:181-187`, [V-doc 04 N5]). A member-issued status change therefore silently reassigns the conversation. Doc 14 must decide whether status commands use the member token with an explicit follow-up assignment, or the service token (OQ-11).

- AC-MEM-1: a new member gets one Chatwoot user with role `agent`, membership in every active inbox, and assignment email and push flags both off (S12).
- AC-MEM-2: after R1 the member's token returns 401 on every Application API call for that workspace. The Chatwoot user row still exists and historical messages keep their sender.
- AC-MEM-3: every channel created by F4 or F5 contains every active member identity (add-only calls).
- AC-MEM-4: no member token is returned to a client, logged, or left in `token_enc` after R3.

---

## 5. WhatsApp connect (F4): path A and path B

### 5.1 Start and attempt state (both paths)

`POST /workspaces/:workspaceId/inbox/channels/whatsapp/connect` (contract §6.4). Body: `{reconnectChannelId?: string, returnTo: "web" | "native"}`. The fields are proposed (CR-06).

Server steps:

1. Authorize `owner` or `admin`. For reconnect, `reconnectChannelId` must be a WhatsApp channel of this workspace (otherwise `channel_not_found`).
2. **New connect:** insert an `inbox_channels` row with `status = connecting`, type `whatsapp`, and no `provider_inbox_ref`, and link it to the attempt as `channel_id`. This is the only row the attempt fills. **Reconnect:** do not change the existing channel row's status. Its status stays as shown to the user (for example `reauthorization_required`) until the attempt succeeds.
3. Insert an attempt in `inbox_connect_attempts` (CR-05): `ticket_hash` (SHA-256 of a 32-byte random ticket), `expires_at` = now + 10 min, `return_target`, `channel_id`, `member_id`, `status = open`, `consumed_at` null. At most one open attempt exists per (workspace, channel type). Starting a new one sets older open attempts to `cancelled`. A cancelled or expired attempt whose pre-created row still has no `provider_inbox_ref` removes that row in the same transaction, so no `connecting` ghost remains.
4. Return `ChannelConnectStart` (sketch): `{state: <ticket>, appId, configurationId, apiVersion, expiresAt}`. `appId` and `configurationId` are client-safe (`EXPO_PUBLIC_META_APP_ID`, `EXPO_PUBLIC_WHATSAPP_CONFIG_ID`). Returning them lets the server check drift as well.

The ticket is the F4 `state`. It is single-use, short-lived and bound to one attempt. It is required because the native auth-session browser has no SellerDesk session to present (CR-05).

### 5.2 Path A (default): SellerDesk-hosted Embedded Signup, then Chatwoot authorization

**Signup page.** A public Expo web route, proposed as `apps/expo/src/app/connect/whatsapp.tsx` (CR-09). The ticket travels in the URL fragment (`#state=…`), so it is not sent to the server in request logs. Native opens the page in an auth session and receives the return through the deep link in §5.4. Whether the Meta popup works inside iOS `ASWebAuthenticationSession` and Android Custom Tabs is **unverified** (OQ-01).

**Client logic.** Chatwoot's OSS dashboard is the reference. SellerDesk reads it and does not copy it.

- `FB.login` options: `config_id`, `response_type: 'code'`, `override_default_response_type: true`, and `extras: {setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3'}` ([V] `app/javascript/dashboard/routes/dashboard/settings/inbox/channels/whatsapp/utils.js:117-137`). Verify `featureType` and `sessionInfoVersion` with current Meta developer documentation.
- The code and the `WA_EMBEDDED_SIGNUP` message (with `waba_id`, `phone_number_id`, optional `business_id`) can arrive in either order. Hold both before posting (`app/javascript/dashboard/composables/useWhatsappEmbeddedSignup.js:46-57` [V]).
- **Origin check.** Chatwoot tests `event.origin.endsWith('facebook.com')` (`utils.js:96`), which also accepts `evilfacebook.com`. SellerDesk must accept only the host `www.facebook.com` or a host ending in `.facebook.com` with the dot boundary.
- Events (`utils.js:52-92`): `FINISH` completes the flow. `CANCEL` without an error message is a dismissal. `ERROR`, or `CANCEL` with `error_message`, is a failure. P0 passes `isCoexistence: false` (OQ-12).
- Page sends `POST $API/workspaces/:workspaceId/inbox/channels/whatsapp/complete` with `{state, code, wabaId, phoneNumberId, isCoexistence: false}`. The `state` ticket authenticates the call (CR-05). No session is required, so native works.

**Server `complete` (path A).**

1. Look up the ticket by digest within the workspace. Unknown, cross-workspace, or expired (still `open` past `expires_at`): return `connect_attempt_invalid` (409, CR-10). Consumed with a stored outcome: return that outcome again without calling Chatwoot (AC-WA-2). Consumed without a stored outcome (an earlier call is still running or timed out): return `202 {status: "pending"}`. Otherwise, in one transaction **before** calling Chatwoot, set the attempt to `calling_chatwoot` and set `consumed_at`, so a replay cannot call Chatwoot again.
2. Call `POST $CW/api/v1/accounts/$ACC/whatsapp/authorization` with `$SVC_TOKEN` and `{code, waba_id, phone_number_id, is_coexistence: false}`, plus `inbox_id` when reconnecting. The endpoint is administrator-only, requires `code` and `waba_id`, and exchanges the code with the Chatwoot Meta app (`app/controllers/api/v1/accounts/whatsapp/authorizations_controller.rb:2,9-17,77-85`; `app/services/whatsapp/embedded_signup_service.rb:11-31`) [V]. The code is single-use, so **never retry this call**. Store its outcome in `result_body` and set the attempt to `completed` or `failed`. On a timeout or 5xx the attempt becomes `unknown`, and the `channelConnect` job resolves it. For a reconnect, the inbox ref is already known, so the job reads that inbox's flag and health (§5.5). For a new connect, the job lists `GET $CW/api/v1/accounts/$ACC/inboxes` (unpaginated, as in §6.4) and matches the WhatsApp inbox whose identifier equals the signup `phone_number_id`. That identifier must appear in the inbox JSON. Verify it (OQ-18). If it does not, the attempt becomes `needs_attention` and the seller starts again, which repeats Embedded Signup because the code is spent.
3. Success: `200 {success: true, id, name, channel_type: "whatsapp"}` (`authorizations_controller.rb:57-66`). Failure: `422 {success: false, error}` (`:68-75`).
4. Post-connect checks (§5.5).

**Path A pitfalls (verified or cited):**

- **Success is not health.** `setup_webhooks` rescues every error and calls `prompt_reauthorization!` (`app/models/channel/whatsapp.rb:151-156`), and the embedded flow ignores that outcome. A bad WABA can return `200 success: true` with the flag set. Inbox JSON shows the flag only for this source (`app/views/api/v1/models/_inbox.json.jbuilder:157-161`). Read the inbox after every connect (S6).
- **Embedded channels drop all inbound while flagged** (`app/jobs/webhooks/whatsapp_events_job.rb:148-155`, [V-doc 03 §3.4]). Chatwoot never creates those messages, so reconciliation cannot recover them.
- **Strict signature check against the global secret** for this source ([V-doc 03 N4]). Planning a rotation of `WHATSAPP_APP_SECRET` must include a short inbound check afterwards.
- **Phone-number uniqueness is global** (`app/models/channel/whatsapp.rb:39`, [V-doc 04 §5.2]). A number on another workspace fails. SellerDesk must not reveal which workspace holds it.
- **Meta is called on every save** (`app/models/channel/whatsapp.rb` validation of the provider config, [V-doc 03 §2.4]). A Meta outage also blocks later channel updates.

### 5.3 Path B (fallback): SellerDesk exchanges the code

Use only if S5 or S6 show path A cannot be used, for example if the Chatwoot authorization endpoint is gated or changed. Path B moves the code exchange into SellerDesk:

1. `complete` exchanges `code` at Meta with the **SellerDesk** app credentials: server-only `META_APP_ID` and `META_APP_SECRET` (CR-07). They are never sent to the client and never placed in `EXPO_PUBLIC_*`.
2. Take `waba_id` and `phone_number_id` from the signup payload. Confirm the number belongs to the WABA (Chatwoot repeats the check).
3. `POST $CW/api/v1/accounts/$ACC/whatsapp/manual/preview` with `$SVC_TOKEN` and `{waba_id, phone_number_id, access_token}` (`app/controllers/api/v1/accounts/whatsapp/manual_setup_controller.rb:5-9,52-58`). A `200` is a check result, not a connection.
4. `POST $CW/api/v1/accounts/$ACC/whatsapp/manual/connect` with `{waba_id, phone_number_id, access_token, app_secret, inbox_name}`. Result: `201 {id, name, number_access, template_access, webhook_setup, webhook_error}` (`manual_setup_controller.rb:11-18,60-74`). The stored source is `manual_setup_v2` (`app/services/whatsapp/manual_setup_service.rb:44`).
5. If `webhook_setup` is false, call `POST $CW/api/v1/accounts/$ACC/whatsapp/manual/$INBOX/setup_webhook` once. If that fails too, the channel becomes `error` with reason `webhook_unregistered` (§7).

**Path B facts:**

- `number_access` and `template_access` in the 201 are **hard-coded `true`** (`manual_setup_controller.rb:69-70`). They are not checks. Do not display them as checks.
- Chatwoot does not verify that `access_token` and `app_secret` belong to the same Meta app. A mismatch makes every signed webhook fail for the channel with 401 ([V-doc 03 N5]). Confirm with a test webhook after connect (S5).
- Manual endpoints return `422 {message}` on error (`manual_setup_controller.rb:76-79`), and Pundit denials return **401** `{error}`, not 403 (`app/controllers/concerns/request_exception_handler.rb:24-26`, [V-doc 04 §2.6]). Map both shapes in one adapter.
- The access token and app secret are stored in Chatwoot's `provider_config`, and admin reads of an inbox expose them ([V-doc 03 G1]). Only the service identity can read them. They never reach SellerDesk clients or logs.
- **Reconnect (token rotation) on a manual channel:** `PATCH $CW/api/v1/accounts/$ACC/inboxes/$INBOX` with `{channel: {provider_config: {...}}}`. The controller runs `channel.update!` and then `reauthorized!` (`app/controllers/api/v1/accounts/inboxes_controller.rb:114-137`) [V]. Send the **complete** `provider_config` with `source: manual_setup_v2` preserved. Whether a partial hash replaces the stored one is OQ-15. The save runs the Meta check.
- Never send `provider_config.source = embedded_signup` on any manual call. That value skips the app-secret requirement and automatic webhook setup, and it routes inbound through the strict path ([V-doc 03 N4]).

### 5.4 Return to the app

The return target comes from the attempt row (`return_target`), never from a query parameter. `complete` returns its result to the page. The page then navigates to the app return URL: a native deep link on `SELLERDESK_APP_SCHEME`, or a web route on `SELLERDESK_WEB_URL` (CR-07). The app refetches `GET …/channels` under the key `['inbox','channels', workspaceId]` (§6.8). It does not trust the return URL for the result.

### 5.5 Post-connect (both paths)

1. `GET $CW/api/v1/accounts/$ACC/inboxes/$INBOX` with `$SVC_TOKEN`. Read `channel_id`, `channel_type` and `reauthorization_required` (for embedded signup only, `_inbox.json.jbuilder:157-161`).
2. `GET $CW/api/v1/accounts/$ACC/inboxes/$INBOX/health`, which is a **live** Meta call and supports WhatsApp Cloud and Twilio only (`app/controllers/api/v1/accounts/concerns/inbox_health_management.rb:84-86`). A `422` with `error.type = authorization` means reauthorization (§7). The shape of the webhook fields is OQ-18.
3. Update the attempt's pre-created row (`channel_id`; for a reconnect, the existing row). Set `provider_inbox_ref` = inbox id, `display_name`, `handle` (the displayed number), `connected_at`, and a status from §7.1. Do not insert a second row.
4. Add every active member identity to the inbox with add-only calls (§4.2 I4). The service identity needs no membership.
5. Apply the D21 settings: `PATCH $CW/api/v1/accounts/$ACC/inboxes/$INBOX` with `{lock_to_single_conversation: true, allow_messages_after_resolved: true, greeting_enabled: false, working_hours_enabled: false, enable_auto_assignment: false, csat_survey_enabled: false}`. A settings-only PATCH does not reach the channel update path (`inboxes_controller.rb:114-116`), so it makes no Meta call [V]. `lock_to_single_conversation` reuses the latest conversation even when it is resolved (`app/builders/conversation_builder.rb:10-16`, [V-doc 04 §5.4]), so the projection must accept reuse (D21).
6. `POST $CW/api/v1/accounts/$ACC/inboxes/$INBOX/sync_templates` to warm the template cache. It is asynchronous (§9).
7. Publish `inbox.channel.status_changed {channelId, status}` after commit (contract §6.7).

- AC-WA-1 (path A): a fresh connect ends with one `inbox_channels` row, every active member in `inbox_members`, the D21 values read back, and status `connected` only after a successful health read and a false reauthorization flag.

### 5.6 Error UX (WhatsApp)

| Condition                          | Trigger and evidence                                                                           | Code (contract §6.5)                          | Copy (proposed, i18n) and action                                                                           |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Seller closed the Meta dialog      | `CANCEL` with no error (`utils.js:85-88`)                                                      | none                                          | return to the channel list; no error shown                                                                 |
| Meta dialog failed                 | `ERROR`, or `CANCEL` with `error_message`                                                      | `provider_rejected`                           | "WhatsApp setup didn't finish. Try again." · Retry                                                         |
| Signup payload unusable            | `FINISH` without a valid `waba_id` (`INVALID_BUSINESS_DATA` in `useWhatsappEmbeddedSignup.js`) | `validation_failed`                           | "We didn't receive the account details. Try again."                                                        |
| Ticket expired or unknown          | no matching open attempt in this workspace, or `expires_at` past                               | `connect_attempt_invalid` (CR-10)             | "This setup link has expired. Start again."                                                                |
| Number already connected elsewhere | Chatwoot 422 (global uniqueness)                                                               | `provider_rejected`                           | "This number can't be connected here. Check the number or contact support." Never name the other workspace |
| Webhook not registered             | `200 success` with flag (path A), or `webhook_setup: false` (path B)                           | channel `reauthorization_required` or `error` | "Reconnect WhatsApp to resume receiving messages."                                                         |
| Meta or Chatwoot unreachable       | timeouts, `5xx`                                                                                | `provider_unavailable`                        | "We can't reach WhatsApp right now. Try again shortly."                                                    |
| Not owner or admin                 | role check                                                                                     | `forbidden`                                   | "Only workspace owners and admins can connect channels."                                                   |

- AC-WA-2: a replayed `complete` never calls Chatwoot a second time. It returns the stored outcome, or `202 pending` while the first call is unresolved.
- AC-WA-3: a 422 for uniqueness leaks no identity of any other workspace.

---

## 6. Instagram connect (F5)

### 6.1 Start

`POST /workspaces/:workspaceId/inbox/channels/instagram/connect` (owner or admin). Optional `reconnectChannelId`.

1. **New connect:** insert an `inbox_channels` row (type `instagram`, status `connecting`, no ref) and an attempt in `inbox_connect_attempts` (CR-05) with `return_target` and `channel_id` pointing at that row. **Reconnect:** leave the existing row's status unchanged, and do not create a row.
2. Call `POST $CW/api/v1/accounts/$ACC/instagram/authorization` with `$SVC_TOKEN`. Send `{inbox_id}` **only** for reconnect. Never send `return_to`, because it switches the landing to onboarding (§6.2). Administrator only (`app/controllers/api/v1/accounts/oauth_authorization_controller.rb`). Response `{success: true, url}` (`app/controllers/api/v1/accounts/instagram/authorizations_controller.rb:9-31`) [V].
3. Return `{authorizeUrl}` to the client. **Never log the URL**: it contains Chatwoot's `state`, a JWT whose `sub` is the Chatwoot account id, valid for 15 minutes (`app/helpers/instagram/integration_helper.rb:9-24`).
4. The browser opens the URL: an auth session on native, a new tab on web.

The authorize URL is `https://www.instagram.com/oauth/authorize` with `client_id`, `redirect_uri = ${FRONTEND_URL}/instagram/callback`, `scope = instagram_business_basic,instagram_business_manage_messages`, `force_reauth=true` and `state` (`authorizations_controller.rb:16-25`) [V-doc 03 §2.5].

### 6.2 Chatwoot callback: what is created, and when

`GET $CW_PUBLIC/instagram/callback` (`config/routes.rb:799`) is public and runs on the Chatwoot host. The `instagram_login` branch works as follows ([V] `app/controllers/instagram/callbacks_controller.rb`):

| Condition                                                                                                                                     | Records created                                                       | Browser lands on (path after `/app/accounts/:account_id`)                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| New Instagram account on this installation                                                                                                    | `Channel::Instagram` and inbox, in one transaction (`:182-202`)       | `/settings/inboxes/new/:inbox_id/agents` (`:74`; route `config/routes.rb:31`)                   |
| Channel already exists for this account (reconnect)                                                                                           | updates the token and `expires_at`, then `reauthorized!` (`:164-180`) | `/settings/inboxes/:inbox_id` (`:72`; route `:33`)                                              |
| `return_to=onboarding`                                                                                                                        | as above                                                              | `/onboarding/inbox-setup` (`:69`; route `:36`). **Not produced by SellerDesk**                  |
| User denied (`error` parameter)                                                                                                               | none                                                                  | `/settings/inboxes/new/instagram?error_type=…&code=…&error_message=…` (`:115-136`; route `:27`) |
| Expired but validly signed state                                                                                                              | none                                                                  | same error path with `error_type=authorization_expired` (`:24-31`)                              |
| Invalid or unsigned state, or no account id                                                                                                   | none                                                                  | **bare `400` on the Chatwoot host, no redirect** (`:5-6,24-26`)                                 |
| Any other exception, including `ActiveRecord::RecordInvalid` from the global `instagram_id` uniqueness (`app/models/channel/instagram.rb:34`) | rolled back                                                           | error path; `error_type` = exception class, `code` = 500 (`:80-86`)                             |
| Reconnect with a different Instagram account                                                                                                  | none                                                                  | error path with `wrong account` (`:138-142`)                                                    |

The token exchange also uses `${FRONTEND_URL}/instagram/callback` as `redirect_uri` (`:62`). Paths in the table are relative to `/app/accounts/:account_id` and are the only landings this flow produces (§6.3).

`unified_login` (not used) redirects to `…/settings/inboxes/new/instagram?connection_token=…` or `…/onboarding/inbox-setup?connection_token=…` (`:40-44`). It keeps a pending connection for ten minutes, encrypted, but replayable until the TTL (C8, [V-doc 03]). It is avoided (§6.6).

### 6.3 Landing paths the edge must intercept

All of these sit under the `/app/*` catch-all (`config/routes.rb:24`), which serves the dashboard.

| #   | Path expression (edge form)                                   | Produced by                      | Edge action (proposed)                                                                                                                                   |
| --- | ------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | `^/app/accounts/([0-9]+)/settings/inboxes/new/instagram$`     | error and expired-state outcomes | 302 to landing with `account=$1&result=failed`                                                                                                           |
| L2  | `^/app/accounts/([0-9]+)/settings/inboxes/new/[0-9]+/agents$` | new Instagram channel            | 302 to landing with `account=$1&result=completed`                                                                                                        |
| L3  | `^/app/accounts/([0-9]+)/settings/inboxes/[0-9]+$`            | existing channel (reconnect)     | 302 to landing with `account=$1&result=completed`. This also matches an ordinary dashboard link, which then gets the generic landing response (harmless) |
| L4  | `^/app/accounts/([0-9]+)/onboarding/inbox-setup$`             | not produced by SellerDesk       | **no rule**; the `/app/*` block answers                                                                                                                  |
| L5  | bare `400` on `/instagram/callback`                           | invalid state                    | intercept the 400 and 302 to landing with `result=failed` (no account). No attempt can be resolved; see AC-IG-2                                          |

The edge forwards **only** `account` (a numeric Chatwoot account id) and `result` (`completed` or `failed`). It never forwards `error_type`, `error_message` or `connection_token`, which avoids reflecting untrusted text (OQ-04).

Order: NGINX gives regex locations precedence over prefix locations unless `^~` is used, and WAF rules must sit above the `/app/*` deny. **Verify in S11.**

Sketch (illustrative; hostnames are placeholders; not executed):

```text
location = /instagram/callback {
    proxy_pass http://chatwoot_web;
    proxy_intercept_errors on;
    error_page 400 = @ig_landing_no_account;
}
location @ig_landing_no_account {
    return 302 https://$API_HOST/integrations/chatwoot/instagram/landing?result=failed;
}
location ~ ^/app/accounts/([0-9]+)/settings/inboxes/new/instagram$ {
    return 302 https://$API_HOST/integrations/chatwoot/instagram/landing?account=$1&result=failed;
}
location ~ ^/app/accounts/([0-9]+)/settings/inboxes/(new/[0-9]+/agents|[0-9]+)$ {
    return 302 https://$API_HOST/integrations/chatwoot/instagram/landing?account=$1&result=completed;
}
```

Generic WAF (vendor-neutral): match the same four path expressions. Action: redirect 302 to the same landing URL with the captured account id, dropping every other query parameter. Priority above the `/app/*` deny. Redact query strings in edge logs, because the source request carries `error_message` and `connection_token`.

### 6.4 Landing (SellerDesk, unauthenticated)

`GET $API/integrations/chatwoot/instagram/landing?account=<number>&result=<completed|failed>` (contract §6.4; query parameters proposed in CR-06).

- **Unauthenticated**, because the browser has no SellerDesk session. Rate-limit per IP and per account.
- Resolve the workspace from `inbox_provider_accounts.provider_account_ref = account`. If there is no match, or no unexpired `connecting` Instagram attempt exists, return a generic page and write nothing. Never disclose whether the account exists.
- Writes are limited to an **idempotent sync** of that account's Instagram inboxes, run by a `channelConnect` job (CR-08) rather than inline. The job makes one call, `GET $CW/api/v1/accounts/$ACC/inboxes` with `$SVC_TOKEN` (unpaginated). For each `channel_type = Channel::Instagram` inbox, an inbox whose `provider_inbox_ref` is already tracked updates that row (keyed by `provider_inbox_ref`, CR-09). A new inbox with no tracked ref fills the open attempt's pre-created row (`channel_id`) when exactly one such inbox exists. If several new inboxes appear, the attempt becomes `needs_attention` and the job guesses no row. The job then sets the status from `reauthorization_required` (§7.1), adds member identities (§4.2 I4) and applies D21 (§5.5 step 5).
- The attempt becomes `completed` when its inbox is filled, or `failed` (with `failure_reason`) when `result=failed` and no new inbox appears. An open attempt that expires (15 min) or is cancelled removes its pre-created row when that row has no ref (§5.1 step 3).
- Response: 302 to the attempt's `return_target` (a native deep link or a web route), with only fixed parameters such as `connect=instagram`. The app refetches channels rather than trusting `result`, which is advisory.
- Publish `inbox.channel.status_changed` after commit.

The Chatwoot account id in the landing URL is acceptable. It is a number, not a credential, and the landing grants no access. Any valid request can cause only the idempotent sync above.

```mermaid
sequenceDiagram
  participant App as Expo app
  participant API as SellerDesk API
  participant CW as Chatwoot host
  participant Edge as Edge rules
  participant Meta as Instagram login
  participant Land as SellerDesk landing
  App->>API: POST channels instagram connect
  API->>CW: POST instagram authorization with service token
  CW-->>API: success and authorize URL with state
  API-->>App: authorize URL
  App->>Meta: open authorize URL in auth session
  Meta-->>CW: browser redirect to callback with code and state
  CW-->>Edge: 302 to dashboard landing path
  Edge-->>Land: 302 to landing with account and result
  Land->>CW: GET inboxes with service token
  Land-->>App: 302 to return target
```

### 6.5 Reconnect and errors

- **Reconnect:** `POST $CW/api/v1/accounts/$ACC/instagram/authorization` with `{inbox_id}`. The callback enforces the same Instagram account (`:138-142`). On success the channel token is updated, `reauthorized!` clears the Chatwoot flags, and the browser lands on L3.
- **Global uniqueness** (`instagram_id`): an Instagram account already on another installation account fails with L1 and `error_type = ActiveRecord::RecordInvalid`. Copy: "This Instagram account can't be connected here. It may already be connected to another account." Do not add other tenant detail.
- **Consent denied** (`error` parameter): L1 with `result=failed`. Copy: "Instagram connection was cancelled."
- **Invalid state:** L5. Copy: "We couldn't confirm that connection. Start again."

**State and CSRF.** The Chatwoot state is signed (HS256 with `INSTAGRAM_APP_SECRET`) but is not bound to a browser session and is not single-use (`integration_helper.rb:9-24`, [V-doc 03 §2.5]). A login-CSRF attack would need a victim's state and a Meta code for the attacker's own account. SellerDesk mitigations: never log the authorize URL; keep the attempt TTL at 15 minutes to match the state; the landing creates no channel itself; the seller sees the connected handle before continuing. A stronger, workspace-bound nonce would need a Chatwoot change, which D22 does not allow by default (OQ-02 covers the nonce question for WhatsApp).

### 6.6 Why not `unified_login`

- It needs the three ACTIVE_RECORD_ENCRYPTION keys, otherwise it fails with `encryption_required` ([V-doc 03 §2.7]). Chatwoot encrypts `access_token` only when encryption is configured (`app/models/channel/instagram.rb:26`).
- The Meta token response sits in Redis for 10 minutes, encrypted, but replayable until the TTL. The connection token appears in the browser URL ([V-doc 03 C8]).
- It needs an extra Chatwoot connect step (`POST …/instagram/accounts`, then `…/connections`) and a Login-for-Business configuration on Meta.
- `expires_at` is checked on every token read and prompts reauthorization on each read (`app/models/channel/instagram.rb:90-95`, [V-doc 03 C6]). There is no refresh.
- It runs only when `INSTAGRAM_LOGIN_METHOD = unified_login`. The edge rules would still match its error redirect, so a wrong method shows up as L1 failures. The §2.2 step 8 check covers it.

### 6.7 Fallbacks and triggers (S11)

Order (D12, D22):

1. **Edge rewrite** (this section). Leave it if S11 fails: the rewrite cannot carry the result, or it cannot coexist with the dashboard block, or the edge cannot match the four paths reliably on the pinned Chatwoot version.
2. **Configurable-redirect patch** (D22 candidate 1): a small core change that makes the post-connect landing configurable. Use it if the edge cannot be deployed and the team accepts a core patch with a contract test. Its cost recurs on every Chatwoot upgrade.
3. **Native Instagram adapter** (D1 option C): SellerDesk's own OAuth and webhook code for Instagram. Use it if the patch is rejected or Chatwoot's Instagram path breaks on upgrade.

No option is chosen here. Each trigger is evaluated only after S11 runs in staging with real Meta test accounts.

- AC-IG-1: after S11, a new Instagram account ends with one `inbox_channels` row, a status from §7.1, members added, and the result visible in the app without a manual refresh.
- AC-IG-2: a bare `400` on `/instagram/callback` shows the generic failure page from the landing (L5), with a "Return to SellerDesk" control, and changes no channel row. The open attempt then expires and its empty row is removed. Automatic return to a native auth session is **not guaranteed** for this case, because no account id resolves the attempt. Accepted limitation: owner Product, rationale that a bare 400 needs an invalid or forged state, mitigation the generic page, follow-up S11 (OQ-05).
- AC-IG-3: an unexpected `result` or a missing account returns the generic page and writes nothing.

---

## 7. Health, status derivation and reconnect

### 7.1 `ChannelStatus` derivation (contract values only)

| Status                     | WhatsApp (path A and B)                                                                                      | Instagram                                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connecting`               | attempt open and no `provider_inbox_ref`                                                                     | attempt open and no `provider_inbox_ref`                                                                                                                                              |
| `connected`                | health read succeeds, no reauthorization flag, webhook registered                                            | inbox `reauthorization_required` is false **and** a positive signal exists within the window (an inbound message, an accepted send, or the successful callback at connect, see notes) |
| `reauthorization_required` | inbox flag true (path A only), **or** health returns `422` with `error.type = authorization`                 | inbox `reauthorization_required` true, **or** a send fails with error 190 (`app/services/instagram/base_send_service.rb:78`, [V-doc 03 §8.5])                                         |
| `disconnected`             | a disconnect completed (§8), or the inbox returns 404 on the next sweep                                      | same                                                                                                                                                                                  |
| `error`                    | three consecutive verification failures (proposed threshold), or webhook still unregistered after one repair | same rule, with send failures other than 190                                                                                                                                          |

Notes:

- Chatwoot keeps the reauthorization flag in Redis with no expiry, and a Redis flush clears it silently (`lib/redis/redis_keys.rb:70-71`, [V-doc 03 §8.5]). **Absence of the flag is not recovery.** Clearing `reauthorization_required` requires a positive signal: a healthy health read, a successful send, or inbound traffic seen after the flag.
- Manual WhatsApp channels never expose the flag (`_inbox.json.jbuilder:157-161`), so health is their only signal.
- Instagram has no health endpoint (`inbox_health_management.rb:84-86`), and `expires_at` is hidden from the API ([V-doc 03 §8.6]). Expiry is found by failure, not in advance.
- A just-connected channel has no inbound message or send yet. A successful callback (a new inbox, or `reauthorized!`, §6.2) is the positive signal at that moment, and a healthy WhatsApp health read is one too. Without this rule a fresh Instagram channel fits no row.

### 7.2 Polling budget (proposed)

`channelHealth` loop (contract §6.9):

- **WhatsApp:** one live health call per connected channel every 30 minutes. For 500 channels that is about 17 calls per minute to Chatwoot, each of which also calls Meta. This stays inside the shared `req/ip` budget (Rack::Attack, 3000/min, [V-doc 04 §7.1]). S8 validates it behind the edge.
- **Instagram:** one `GET $CW/api/v1/accounts/$ACC/inboxes` per account per cycle (every 15 minutes, proposed). The response includes every inbox's flag, so there is no per-channel call.
- Chatwoot's own sweeps are a separate budget. Template and health syncs process 25 channels per run (`lib/limits.rb:3`). The health sync runs hourly (`config/schedule.yml:29-30`) and refreshes only channels older than six hours (`app/jobs/channels/whatsapp/health_sync_scheduler_job.rb:8`), so it covers about 150 channels per six hours. SellerDesk does not depend on it.

### 7.3 Silent loss while disconnected (product copy)

- Inbound on a flagged WhatsApp embedded channel is dropped (`app/jobs/webhooks/whatsapp_events_job.rb:148-155`). Instagram inbound is dropped while flagged (`base_message_text.rb:15-18`, [V-doc 03 §8.5]). **Neither can be recovered by SellerDesk reconciliation**, because Chatwoot never created those messages.
- UI copy: "Messages that arrived while this channel was disconnected may be missing. Check the original app." Never imply that a resync will recover them.
- Outbound while disconnected: the composer is blocked server-side with `channel_disconnected` (409, contract §8) before Chatwoot is called.

### 7.4 UI states (AGENTS §7)

| State                      | Badge and banner (i18n)                                     | Action                                               |
| -------------------------- | ----------------------------------------------------------- | ---------------------------------------------------- |
| `connecting`               | "Connecting…"                                               | none; poll the channel list                          |
| `connected`                | channel badge                                               | none                                                 |
| `reauthorization_required` | "Reconnect {channel} to resume messages"                    | Reconnect (§5 or §6 start with `reconnectChannelId`) |
| `disconnected`             | "Disconnected"                                              | Reconnect, or remove from the list                   |
| `error`                    | "We can't check this channel right now. We'll keep trying." | Retry the check                                      |

Use `replaceInstallationName` only where the copy names the product (doc 16).

### 7.5 Notifications to workspace admins

Chatwoot's reauthorization email goes to the **administrators of the Chatwoot account**: `Current.account.administrators.pluck(:email)` (`app/mailers/administrator_notifications/base_mailer.rb:25`), used by `instagram_disconnect` (`channel_notifications_mailer.rb:7-9`, `app/models/concerns/reauthorizable.rb:58-60,91`) [V]. In this design the only Chatwoot administrator is the non-routable service alias. **SellerDesk owners and admins receive nothing from Chatwoot** (OQ-10).

- AC-HEALTH-1: a flushed Redis flag does not mark a channel `connected`. The next positive signal does.
- AC-HEALTH-2: a WhatsApp channel created with `200 success` and the embedded flag shows `reauthorization_required` on the next read.
- AC-HEALTH-3: no per-channel polling for Instagram.

---

## 8. Disconnect and delete

Endpoint: `DELETE $CW/api/v1/accounts/$ACC/inboxes/$INBOX` (administrator; `app/controllers/api/v1/accounts/inboxes_controller.rb:82-83`). It returns `200` and enqueues `DeleteObjectJob`, so completion is not visible in the response. The inbox's conversations, messages, contact-inboxes and inbox members are destroyed asynchronously (`app/models/inbox.rb:66-74`) [V].

Side effects by channel:

- **Instagram:** `before_destroy :unsubscribe` calls Meta and **swallows errors** (`app/models/channel/instagram.rb:37,76-86`). The delete proceeds even if the Meta subscription remains.
- **WhatsApp:** `before_destroy :teardown_webhooks` (`app/models/channel/whatsapp.rb:45`) calls `Whatsapp::WebhookTeardownService`. Its failure behaviour is OQ-16.

SellerDesk sequence:

1. Confirm in the UI (destructive action, AGENTS §9). The copy says the channel stops, Chatwoot deletes its copy of the conversations, and SellerDesk keeps its history until the retention date (OQ-06).
2. Set `inbox_channels.status = disconnected` and `status_reason = removed_by_user` **before** calling Chatwoot. From then on the drain ignores events for that inbox and sends are refused.
3. `DELETE` the inbox. A `404` counts as done (idempotent).
4. The `channelHealth` sweep confirms that `GET $CW/api/v1/accounts/$ACC/inboxes/$INBOX` returns 404. Only then is the channel row final.
5. Projection history stays read-only for the retention period. Attachments in SellerDesk Storage (D13) are purged at the end of that period (proposed; OQ-06).

**Reconnect after disconnect.** Global uniqueness (`instagram_id`, WhatsApp phone number) still holds until `DeleteObjectJob` finishes, so the first retry can fail. Return `provider_rejected` with copy "This channel is still being removed. Try again in a few minutes." Never disclose the other holder.

- AC-DEL-1: a delete sets `disconnected` before the Chatwoot call, and a repeated call has no second effect.
- AC-DEL-2: after the sweep, no webhook event for that inbox writes to the projection.

---

## 9. WhatsApp templates

- **Read:** `GET $CW/api/v1/accounts/$ACC/inboxes/$INBOX/message_templates` (optional exact `name`). It returns the cached list for **all** statuses, with `meta.last_sync_attempt_at` and no server-side filter ([V-doc 03 §7.1]). SellerDesk keeps only `status` equal to `APPROVED`, compared case-insensitively (Meta uppercases the value; Chatwoot compares lowercase, N6), and matches the conversation language.
- **Staleness:** the scheduler refreshes a channel whose list is older than 3 hours (`app/jobs/channels/whatsapp/templates_sync_scheduler_job.rb:4-12`). It is not filtered by provider (C3). Cadence: the `*/5` trigger (`config/schedule.yml:17-18`) times 25 channels per run (`lib/limits.rb:3`) gives at most about 300 channels per hour, or about **900 channels per 3-hour window**. Above that, lists go stale, and the oldest channels are refreshed last.
- **Partial lists:** a failed later page saves a partial list as if it were complete (`whatsapp_cloud_service.rb:47-59`, [V-doc 03 §7.2]). Chatwoot does not flag this. SellerDesk shows `last_sync_attempt_at` and offers "Refresh templates".
- **Refresh action:** `POST $CW/api/v1/accounts/$ACC/inboxes/$INBOX/sync_templates` (administrator; asynchronous, returns `200` at once). Poll `meta.last_sync_attempt_at` to confirm completion.
- **Client shape** (`WhatsAppTemplate`, contract §6.6): `{name, language, category, bodyParamCount, status: "approved"}`. Approved templates only.
- **Send-side validation** (doc 14): `template_not_approved` (422) when the name or language is not in SellerDesk's approved cache, because Chatwoot's send path does not check approval ([V-doc 03 §7.3]). `template_params_invalid` (422) when the parameter count differs from the body placeholders.
- **Params shape.** Chatwoot's REST key is top-level `template_params` on `POST …/messages`. It is stored under `additional_attributes.template_params` ([V-doc 03 §7.4]; `app/builders/messages/message_builder.rb:153-154,177`). Sketch, not executed:

  ```text
  template_params: {
    name: "<template name>",
    namespace: "<from list>",
    language: "<language code>",
    processed_params: { body: { "1": "<value>" } }
  }
  ```

  SellerDesk's `SendMessageInput` template variant carries an ordered `bodyParams` array. The adapter maps it to `body: {"1": …}` on the server.

- Template policy and categories: verify with current Meta developer documentation.

- AC-TPL-1: an unapproved or wrong-language template cannot be sent (422 `template_not_approved`).
- AC-TPL-2: a refresh counts as complete only when `last_sync_attempt_at` changes.

---

## 10. Public surface of the Chatwoot host

Chatwoot's webhooks are **Meta-facing on the Chatwoot host**. They are not SellerDesk's own webhooks. SellerDesk's account-webhook receiver (`$API/webhooks/chatwoot/:webhookKey`) is the other direction, Chatwoot to SellerDesk. The table below is the concrete rule set for D15, verified against `config/routes.rb`. It **refines** D15's wording of `/webhooks/*` (CR-12). Anything not listed is denied by default.

| Path (verified route)                                                                                                | Who needs it                                                                                                                                                                                 | Decision                                                                                                                                                                                                 | Evidence                                                                               |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `GET,POST /webhooks/whatsapp/:phone_number`                                                                          | Meta to Chatwoot (WhatsApp)                                                                                                                                                                  | **Allow** (public)                                                                                                                                                                                       | `config/routes.rb:758-759`                                                             |
| `GET,POST /webhooks/instagram`                                                                                       | Meta to Chatwoot (Instagram Login)                                                                                                                                                           | **Allow** (public)                                                                                                                                                                                       | `config/routes.rb:760-761`                                                             |
| `GET /instagram/callback`                                                                                            | browser to Chatwoot (OAuth)                                                                                                                                                                  | **Allow** (public), with the L1–L5 intercepts (§6.3)                                                                                                                                                     | `config/routes.rb:799`                                                                 |
| `/rails/active_storage/*` (blob redirect and disk)                                                                   | Instagram outbound media: Chatwoot sends `download_url` (`app/services/instagram/base_send_service.rb:49`), which Meta must be able to fetch [I]. SellerDesk also copies inbound media (D13) | **Allow only when storage is `local`**, because the URL is then a Chatwoot path. With S3-compatible storage the URL points at the bucket, and the rule is unnecessary (`app/models/attachment.rb:63-65`) | Rails default engine routes, not overridden in `config/routes.rb` [I]                  |
| `/api/*` (Application API, `namespace :api` at `config/routes.rb:48`)                                                | SellerDesk API only                                                                                                                                                                          | **Allow** from SellerDesk egress IP(s) only                                                                                                                                                              | `config/routes.rb:48`                                                                  |
| `/platform/*` (Platform API, `config/routes.rb:679-680`)                                                             | SellerDesk API only                                                                                                                                                                          | **Allow** from egress IP(s) only                                                                                                                                                                         | `config/routes.rb:679-701` [V-doc 04 §3.2]                                             |
| `/health`                                                                                                            | load balancer and SellerDesk health checks                                                                                                                                                   | **Allow**                                                                                                                                                                                                | `config/routes.rb:45`                                                                  |
| `/app/*` (dashboard), including landing paths after L1–L3                                                            | nobody (sellers use SellerDesk)                                                                                                                                                              | **Deny**, after the L1–L3 intercepts                                                                                                                                                                     | `config/routes.rb:24`                                                                  |
| `/super_admin/*` and `/monitoring/sidekiq`                                                                           | operators                                                                                                                                                                                    | **Deny**; allowlist operator IPs or VPN only                                                                                                                                                             | `config/routes.rb:815-822`, `:866`                                                     |
| `/installation/*` (onboarding)                                                                                       | nobody after bootstrap                                                                                                                                                                       | **Deny**; the flag must be cleared first (§2.2 step 5)                                                                                                                                                   | `config/routes.rb:870-873`; `app/controllers/installation/onboarding_controller.rb:41` |
| `/auth/*` (Devise token auth for dashboard sign-in)                                                                  | nobody (SellerDesk uses tokens)                                                                                                                                                              | **Deny**                                                                                                                                                                                                 | `config/routes.rb:3`                                                                   |
| `/cable` (ActionCable; Rails default mount, not overridden)                                                          | nobody (D7 uses Supabase Realtime)                                                                                                                                                           | **Deny**                                                                                                                                                                                                 | `config/initializers/cors.rb:29-35`; Rails default [I]                                 |
| `/bot` (Facebook Messenger webhook server)                                                                           | not used. Instagram Login uses `/webhooks/instagram`                                                                                                                                         | **Deny** unless the Facebook Page path is adopted                                                                                                                                                        | `config/routes.rb:752`                                                                 |
| Other `/webhooks/*` (`twitter`, `line`, `telegram`, `sms`, `tiktok`, `shopify`, `stripe`, `stripe_app`, `firecrawl`) | not used                                                                                                                                                                                     | **Deny**                                                                                                                                                                                                 | `config/routes.rb:672-673`, `:753-765`                                                 |
| `/public/api/*` (`namespace :public`, `config/routes.rb:705`), `/hc/*`, `/survey/*`, `/widget`                       | widget, portal and survey surfaces, not used                                                                                                                                                 | **Deny**                                                                                                                                                                                                 | `config/routes.rb:38-39`, `:705-706`, `:740` [V-doc 04 §2.8]                           |
| Other OAuth callbacks (`/microsoft`, `/google`, `/tiktok`, `/notion`, `/twitter`, custom)                            | not used                                                                                                                                                                                     | **Deny**                                                                                                                                                                                                 | `config/routes.rb:767-802`                                                             |
| `/captain/*`, `/robots.txt`                                                                                          | not used                                                                                                                                                                                     | **Deny** (robots optional)                                                                                                                                                                               | `config/routes.rb:21-24`, `:46`                                                        |

Rules that keep the table honest:

- Rule order: L1–L3 intercepts first, then the `/app/*` deny.
- Egress allowlists and Rack::Attack must see SellerDesk's real egress and Meta's source addresses. If the proxy hides client addresses, every request shares one per-IP bucket (S8).

- AC-EDGE-1: each denied path returns the edge's error, not a Chatwoot response, when requested from the public internet.
- AC-EDGE-2: each allowed Meta path answers Meta's GET handshake in staging (`/webhooks/whatsapp/...`, `/webhooks/instagram`).

---

## 11. Spike preconditions, acceptance criteria, open questions, contract change requests

### 11.1 Spike preconditions

Run each spike before the flow that depends on it is built. Record results in the G0 report (doc 10 §5).

| Spike   | Gates                                                      | Procedure note                                                                                                               | Pass means                                                                                                                                                                |
| ------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S5**  | path A versus path B choice; no caller-controlled `source` | `curl` against the manual and embedded endpoints with a test WABA (placeholders)                                             | the source is not caller-controlled on the paths used; Meta's check still runs                                                                                            |
| **S6**  | path A UX (§5.2, §5.6)                                     | run `POST $CW/api/v1/accounts/$ACC/whatsapp/authorization` against a WABA whose webhook setup fails                          | **expect `200 success:true` and `reauthorization_required` in inbox JSON.** If the status is 201 or no flag is set, §5 changes and doc 10 S6 wording is corrected (CR-11) |
| **S9**  | Meta redirect host and edge host                           | runner check of `FRONTEND_URL` and the registered redirect URI                                                               | redirect host equals `FRONTEND_URL`                                                                                                                                       |
| **S11** | Instagram (§6)                                             | `POST /inboxes {type: instagram}` returns 422; OAuth round trip through the edge                                             | the edge returns the user to SellerDesk on L1, L2, L3 and L5                                                                                                              |
| **S12** | identities (§4)                                            | `POST $CW/platform/api/v1/users` for a new alias; then `PUT notification_settings` with empty arrays; then a test assignment | `access_token` returned; no mail sent; the assignment email flag reads false; the `.invalid` alias is accepted                                                            |

Checks added inside the named spikes (no new IDs): S12 also proves that empty arrays clear the notification flags (`params.require(:notification_settings)` with `selected_email_flags: []`). S11 also proves the bare-400 intercept and the `inbox_members/update` replacement behaviour. S6 also records the `manual/connect` 201 shape.

### 11.2 Acceptance criteria index

| Flow              | Criteria                   |
| ----------------- | -------------------------- |
| Prerequisites     | AC-PRE-1, AC-PRE-2         |
| Bootstrap         | AC-BOOT-1                  |
| Provisioning (F7) | AC-PROV-1 to AC-PROV-5     |
| Members           | AC-MEM-1 to AC-MEM-4       |
| WhatsApp (F4)     | AC-WA-1 to AC-WA-3         |
| Instagram (F5)    | AC-IG-1 to AC-IG-3         |
| Health            | AC-HEALTH-1 to AC-HEALTH-3 |
| Disconnect        | AC-DEL-1, AC-DEL-2         |
| Templates         | AC-TPL-1, AC-TPL-2         |
| Edge              | AC-EDGE-1, AC-EDGE-2       |

Test layers for doc 20: contract tests against the pinned Chatwoot image for each endpoint named here; tenant-isolation tests for the landing and `complete` (a valid ticket from workspace A must not bind a channel to workspace B); and a replay test for `complete` and the landing.

### 11.3 Open questions

- **OQ-01** Does the Meta popup (`FB.login`) run inside iOS `ASWebAuthenticationSession` and Android Custom Tabs? If not, native path A needs another surface. Test it; do not assume.
- **OQ-02** Can Embedded Signup carry a nonce that comes back in its result? If not, the ticket binds only through the page. Verify with current Meta developer documentation.
- **OQ-03** Deep link or universal link for native return (docs 16 and 19).
- **OQ-04** Should an allowlisted `error_type` be forwarded so the landing can say "already connected elsewhere"? Default: no.
- **OQ-05** Does the chosen edge (NGINX or WAF) support the intercept of the bare 400 without breaking other callbacks? Answer in S11.
- **OQ-06** Retention and visibility of a disconnected channel's history: how long, hidden or read-only, and when attachments are purged. Product decision.
- **OQ-07** Copy for reconnect versus new connect on Instagram (how the seller knows it is "the same" account).
- **OQ-08** Acceptable disclosure for messages lost while disconnected (copy approval).
- **OQ-09** Meta lead times, review rules and limits (M1–M11). Calendar and rate statements need current Meta documentation first.
- **OQ-10** Who in SellerDesk receives reauthorization and disconnect notices (in-app, email, or both). Chatwoot mails only its administrators (§7.5).
- **OQ-11** Member status commands: member token with an explicit assignment, or service token? (`toggle_status` overwrites the assignee, §4.4.)
- **OQ-12** `is_coexistence` and WhatsApp Business app coexistence flows are assumed out of P0 because D23 omits them. Confirm.
- **OQ-13** Platform `GET /accounts` is unpaginated. At what workspace count is the ambiguous-timeout lookup no longer acceptable? Measure at pilot scale.
- **OQ-14** Does `PATCH /inboxes/:id` with settings only ever touch the channel model? The code path says no (`inboxes_controller.rb:114-116`). Confirm with a test.
- **OQ-15** Does a partial `provider_config` PATCH replace the stored hash? Affects §5.3 reconnect.
- **OQ-16** Failure behaviour of `Whatsapp::WebhookTeardownService` during disconnect. Not read in this pass.
- **OQ-17** Instagram token lifetime. The code comment says 60 days (`app/services/instagram/refresh_oauth_token_service.rb:2`); verify with current Meta documentation before showing any expiry estimate.
- **OQ-18** Shape of `GET …/inboxes/:id/health` for webhook fields. Read a live response in staging before coding.
- **OQ-19** Confirm on the CE build (S17) that the embedded gate is open and `chatwoot_cloud?` is false.

### 11.4 Contract change requests

| ID    | Proposal                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Reason                                                                                                                                       | Affected docs         |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| CR-01 | Add `ProviderAccountStatus` to §6.3: `pending` · `provisioning` · `ready` · `failed` · `needs_attention`, for `inbox_provider_accounts.status`                                                                                                                                                                                                                                                                                                                       | F7 sets `ready`, but §6.3 has no enum for it (§3.1)                                                                                          | 11, 13, 14, 19        |
| CR-02 | Add to §6.9 a per-workspace provisioning lease: compare-and-set on `status` with `updated_at` staleness, or advisory lock `inbox:provision:{workspaceId}`                                                                                                                                                                                                                                                                                                            | Concurrency control for F7 (§3.2). §6.9 lists only the reconciler and conversation locks                                                     | 11, 16, 20            |
| CR-03 | `inbox_agent_identities` gains nullable `revoked_at`. Revocation clears `token_enc` and keeps the row                                                                                                                                                                                                                                                                                                                                                                | Attribution after removal needs `provider_user_ref` → member. "Delete the stored token" alone loses the mapping (§4.3)                       | 11, 13, 14, 16        |
| CR-04 | Persist provisioning progress: a `last_completed_step` text column on `inbox_provider_accounts`, or derive progress only from non-null refs                                                                                                                                                                                                                                                                                                                          | F7 promises resumability, but nothing records the step (§3.2)                                                                                | 11, 13                |
| CR-05 | New table `inbox_connect_attempts`: `workspace_id`, `channel_id`, `member_id`, `channel_type`, `ticket_hash`, `return_target`, `expires_at`, `status` (`open`, `calling_chatwoot`, `unknown`, `completed`, `failed`, `cancelled`, `expired`), `failure_reason`, `consumed_at`, `result_ref`, `result_body` (the outcome a repeated `complete` returns). The single-use ticket is the Embedded Signup `state`. `…/whatsapp/complete` authenticates by ticket, not JWT | F4's `complete` is workspace-scoped in §6.4, but a native auth-session browser cannot send a JWT. Without this, native connect cannot finish | 11, 14, 16, 19        |
| CR-06 | Document query and body parameters: landing `GET /integrations/chatwoot/instagram/landing?account=<number>&result=completed\|failed` (no inbox id, no error text), plus the bare-400 variant. Connect bodies: `returnTo: web\|native` and optional `reconnectChannelId`. `ChannelConnectStart` fields: `state`, `expiresAt`, and `appId`, `configurationId`, `apiVersion` (WhatsApp) or `authorizeUrl` (Instagram)                                                   | §6.4 names the routes without parameters, and doc 14 needs the DTO fields                                                                    | 11, 14, 16            |
| CR-07 | Add env names to §6.10: `SELLERDESK_WEB_URL` and `SELLERDESK_APP_SCHEME` (return targets), and server-only `META_APP_ID` and `META_APP_SECRET` (path B only; never `EXPO_PUBLIC_*`)                                                                                                                                                                                                                                                                                  | §6.10 has no return-target names and no server-side Meta names                                                                               | 11, 14, 19, 20        |
| CR-08 | Add loop names to §6.9: `provisioner` (F7 steps) and `channelConnect` (landing sync and post-connect work)                                                                                                                                                                                                                                                                                                                                                           | Work that follows HTTP responses needs named, bounded loops (§7 rule 9)                                                                      | 11, 16, 20            |
| CR-09 | Add canonical unique key `inbox_channels (workspace_id, provider, provider_inbox_ref)` to §6.2. Add Expo route `apps/expo/src/app/connect/whatsapp.tsx` to §5                                                                                                                                                                                                                                                                                                        | Discovery and landing sync must be idempotent per Chatwoot inbox; the signup page route is not named in §5                                   | 11, 13, 16            |
| CR-10 | Add error code `connect_attempt_invalid` (409) to §6.5 for expired, consumed or cross-workspace tickets and attempts                                                                                                                                                                                                                                                                                                                                                 | No existing code fits. Reusing `validation_failed` would hide replays                                                                        | 11, 14, 19            |
| CR-11 | Doc 10 S6 wording: the expected result depends on the endpoint. `whatsapp/authorization` returns 200 `success:true` with the flag set (embedded). `manual/connect` returns 201 with `webhook_setup:false` and no flag. Generic `POST /inboxes` returns 201 and sets the flag. Reword S6 as "test the endpoint in use"                                                                                                                                                | Three endpoints produce three outcomes (§5.2, §5.3; `app/models/channel/whatsapp.rb:151-156`)                                                | 10, 12, 20            |
| CR-12 | Doc 10 D15 precision: replace `/webhooks/*` with the two Meta paths; add `/rails/active_storage/*`, conditional on local storage; deny `/bot`, `/cable`, `/public/api/*`, `/hc/*`, unused callbacks, `/monitoring/sidekiq` and `/installation/*` (§10)                                                                                                                                                                                                               | D15 reads as if all `/webhooks/*` should be reachable, which exposes several unused receivers                                                | 10, 19                |
| CR-13 | Correct doc 04 §10: step 5 uses the seven D5 #8 subscriptions; step 8(c) uses `POST /inbox_members` (add-only). `PATCH …/inbox_members/update` removes every member not in the list                                                                                                                                                                                                                                                                                  | Verified replacement behaviour (`app/controllers/api/v1/accounts/inbox_members_controller.rb:64-66`)                                         | 04 (analysis), 14, 20 |
| CR-14 | Extend S12 (doc 10 §5) to prove that empty arrays clear notification flags and that `.invalid` aliases are accepted                                                                                                                                                                                                                                                                                                                                                  | Identity muting depends on both (§4.2)                                                                                                       | 10, 20                |

Process check: this spec introduces no product requirement. Product questions appear only in §11.3.
