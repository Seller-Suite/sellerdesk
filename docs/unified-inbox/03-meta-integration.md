# Meta native reference: WhatsApp Cloud and Instagram for the SellerDesk Unified Inbox

Status: implementer reference for the native build. Nothing is implemented, and nothing has been run against Meta. Every Meta behaviour in this file is a claim to check against Meta's current developer documentation before a task depends on it (tagged `[verify]`).

Scope: SellerDesk calls Meta directly. Chatwoot (Rails, `/Users/p0m072g/Documents/chatwoot`, MIT core only) is a reference for logic and field names only. Nothing under its `enterprise/` directory is used or copied. Chatwoot paths below are relative to `/Users/p0m072g/Documents/chatwoot/`.

Companion docs in this set: `01-architecture` (system shape), `02-database-and-semantics` (tables, status and window algorithms, outbox), `04-frontend` (error display), `05-implementation-tasks` (tasks and spike gates), `06-open-questions` (cross-cutting questions). Meta-specific open questions are listed here in section I as Q-META-n. Where this file and 02 differ on schema or state machines, 02 wins and the difference is recorded in section H.

## 0. Legend and IDs

| Tag or ID | Meaning |
|---|---|
| `[CW path:line]` | Chatwoot code does or assumes this. Evidence of field names and flows, not Meta confirmation. |
| `[V]` | Verified against the Chatwoot source in the earlier verification pass (section J). Lines re-read in the current pass are listed there. |
| `[verify]` | Check against Meta's current developer docs before a task depends on it. Each is tied to a G-unknown or a Q-META item. |
| `[proposal]` | A default chosen by this file. Change it through the decision process, not silently. |
| `W1`-`W16` | WhatsApp rules, defined in section B. |
| `IG1`-`IG7` | Instagram rules, defined in section C. |
| `M1`-`M3` | Shared Meta rules (Graph client, budgets, errors), defined in section D1. |
| `DEF-1`-`DEF-32` | Chatwoot behaviours not to copy (section E). |
| `PP-1`-`PP-8` | Meta program prerequisites, non-engineering (section A1). |
| `SP-01`, `SP-02`, `SP-03`, `SP-04`, `SP-05`, `SP-09` | Spikes that close unknowns (section G1). |
| `G1`-`G31` | Unknowns (section G2). |
| `Q-META-1`-`Q-META-12` | Open questions, each with a proposed default (section I). |
| `§X` | A section of this file. |

## A. Meta program prerequisites and app configuration

### A1. Meta program prerequisites (non-engineering, start day one)

These gate launch, not code. Owners are roles. Record the named person and the verification date for each row in the program tracker, not in this repository.

| ID | Prerequisite | Owner (role) | Gates | Closes |
|---|---|---|---|---|
| PP-1 | Meta app with the WhatsApp and Instagram products added; one app per installation (section H). Development mode for spikes; live mode only after PP-2 to PP-4 are complete | Meta app owner (engineering lead as admin) | Webhook and send testing on live numbers or accounts | G29 |
| PP-2 | Business Portfolio with Business Verification. Required before advanced access and before production signup. Lead time unknown | Portfolio admin (finance or legal) | PP-3; production signup | G20 |
| PP-3 | App Review for the WhatsApp messaging permissions and the Instagram scopes `instagram_business_basic` and `instagram_business_manage_messages`, for users outside app roles. Requires PP-2 and PP-4 | Meta app owner with product owner | Non-role users in production | G20 |
| PP-4 | Privacy policy, terms of service, data-deletion instructions and a data-deletion callback URL. All hosted by SellerDesk, not Chatwoot. Content must meet Meta's current rules | Legal and privacy owner; engineering hosts the pages | PP-3 review | G21 |
| PP-5 | WhatsApp Embedded Signup enabled; Configuration ID created; partner or Tech Provider status confirmed. JS SDK allowed domain set to the SellerDesk signup origin (HTTPS) `[verify]` | WhatsApp partner manager | SP-04; any signup test | G19 |
| PP-6 | Test users and assets: a test WABA and test numbers, an approved template on the test WABA, Instagram professional test accounts with app roles. No real customer data in fixtures or CI | QA lead | SP-01, SP-02, SP-03 | G29 |
| PP-7 | Production WABA: messaging tier and throughput known; production templates approved. These figures set the M2 budgets | WhatsApp operations owner | Production sends | G27 |
| PP-8 | Named owners for the app, portfolio and webhook configuration. Owner and verification date per row. No app ID, secret, token or live number in this repository or its docs | Product owner | All rows above | Program governance |

The lead times for PP-2 and PP-3 are the largest schedule risk. Production signup and non-role access cannot ship before approval, whatever the code state. Measure both in week one.

### A2. App configuration (engineering checks)

- Embedded Signup JS SDK: allowed domain is the SellerDesk signup page origin, HTTPS only `[verify]`.
- Instagram Business Login on the same app. OAuth redirect URI: `https://<SellerDesk host>/integrations/meta/instagram/callback`. Chatwoot used a per-frontend path with an edge rewrite `[CW app/controllers/api/v1/accounts/instagram/authorizations_controller.rb:16-25]`. Not copied.
- Webhook callback URLs on the SellerDesk public host: `/webhooks/meta/whatsapp` and `/webhooks/meta/instagram` (section A4). Chatwoot's per-number path is not used.
- Verify token generated, stored in the secret store, handshake tested (SP-01).
- Scopes: `instagram_business_basic`, `instagram_business_manage_messages` `[CW app/helpers/instagram/integration_helper.rb:2]`. Non-role users need App Review or advanced access (PP-3).
- Subscribed fields: WhatsApp `messages` only in P0 (echo fields out of P0, G5). Instagram fields in §C3.

### A3. Environment variables (values are never recorded here)

| Name | Scope | Use |
|---|---|---|
| `META_APP_ID` | server | Graph app calls; code exchange |
| `META_APP_SECRET` | server, secret | Signature verification (W2, IG1); code exchange |
| `META_WEBHOOK_VERIFY_TOKEN` | server, secret | GET handshake for both products (section H) |
| `META_GRAPH_API_VERSION` | server | The single Graph version constant (M1; G22) |
| `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` | server, secret | Only if Q-META-1 resolves to a separate Instagram app. Not configured by default |
| `EXPO_PUBLIC_META_APP_ID`, `EXPO_PUBLIC_WHATSAPP_CONFIG_ID` | client-safe | Embedded Signup `FB.login` (§B9 step 1) |
| `INBOX_SECRETS_ENCRYPTION_KEY`, `INBOX_SECRETS_KEY_ID`, `INBOX_SECRETS_PREVIOUS_KEYS` | server, secret | Credential envelope (section F) |
| `INBOX_WINDOW_SAFETY_MARGIN_SECONDS` (300) | server | Safety margin on the 24 h window (W10) |
| `INBOX_WINDOW_CLOSING_SOON_SECONDS` (7200) | server | "Closing soon" state before window expiry (W10) |
| `INBOX_WEBHOOK_MAX_BYTES` (2 MiB `[proposal]`, SP-01) | server | Receiver body cap (§D2) |
| `INBOX_ATTACHMENT_LIMITS` | server | Per-type size caps, validated by Zod (section F) |
| `STORAGE_BUCKET` · `STORAGE_ENDPOINT` (optional; set for Cloudflare R2/MinIO) · `STORAGE_REGION` (`auto` for R2) · `STORAGE_ACCESS_KEY_ID` · `STORAGE_SECRET_ACCESS_KEY` · `STORAGE_FORCE_PATH_STYLE` (optional) | server (the two keys are secret) | Configure the S3-compatible `AttachmentStorage` adapter. Any S3-compatible provider works by changing these values; the user adds them later |
| `SELLERDESK_APP_SCHEME`, `SELLERDESK_WEB_URL` | server | Connect return targets (§B9, §C1) |

Register new names in `turbo.json` `globalEnv` before use. No server secret goes into an `EXPO_PUBLIC_*` variable.

### A4. Routes

- `GET` and `POST /webhooks/meta/whatsapp`; `GET` and `POST /webhooks/meta/instagram`. Public, outside `requireAuth`, signature-verified on POST (W2, IG1).
- `GET /integrations/meta/instagram/callback`: SellerDesk OAuth callback. Unauthenticated; writes only against a pending nonce (§C1).
- Signup page: `apps/expo/src/app/connect/whatsapp.tsx`. The connect ticket travels in the URL fragment, never in a query string (§B9).
- Inbox API: `/api/workspaces/:workspaceId/inbox/...`, behind `requireAuth` then `requireWorkspace` (section F).

## B. WhatsApp Cloud

### B1. Handshake and signature

- **W1 Handshake (GET).** Read `hub.mode`, `hub.verify_token` and `hub.challenge`. Require `hub.mode` to equal `subscribe` (exact value `[verify]`, G31). Compare the token with `META_WEBHOOK_VERIFY_TOKEN` in constant time (`timingSafeEqual` on equal-length buffers). A blank configured token never matches. Success: 200 with the challenge as plain text. Any failure: 403.
  Chatwoot reads only the token and challenge, never `hub.mode` `[V] [CW app/controllers/concerns/meta_token_verify_concern.rb:9-17]`. It compares with `==` `[V] [CW app/controllers/webhooks/whatsapp_controller.rb:29-32]` and returns 401 `[V] [CW concern:13,15]`.
- **W2 Signature (POST).** Read the raw bytes once, before any JSON parse. `X-Hub-Signature-256: sha256=<hex>` must equal HMAC-SHA256(`META_APP_SECRET`, raw bytes), compared in constant time. A missing prefix, a missing secret or a mismatch returns 401 with no database write. No fail-open path exists in any state.
  Chatwoot checks the prefix and raw body `[V] [CW concern:30-41]`. It fails open while `app_secret_pending?` `[V] [CW app/controllers/webhooks/whatsapp_controller.rb:52-62]` (DEF-7).
- Replay: Meta's signature carries no timestamp `[verify]` (G31), so no timestamp window applies (section H). Replay is handled by idempotency keys (W3, W6).
- Raw body in Hono: use the original bytes and never re-serialise. Proved by SP-09 (G25).

### B2. Payload envelope and inbound types

Skeleton. The exact key set and the status enum are `[verify]`, captured in SP-01 (G1).

```text
{ "object": "whatsapp_business_account",
  "entry": [ { "id": "<WABA id>",
    "changes": [ { "field": "messages",
      "value": {
        "metadata": { "display_phone_number": "...", "phone_number_id": "<id>" },
        "contacts": [ { "wa_id": "<digits>", "profile": { "name": "..." } } ],
        "messages": [ { "from": "<digits>", "id": "wamid...", "timestamp": "<unix s>", "type": "...", "context": { "id": "wamid..." } } ],
        "statuses": [ { "id": "wamid...", "status": "sent|delivered|read|failed", "errors": [ { "code": 0, "title": "..." } ] } ] } } ] } ] }
```

- **W3 Receipts.** Write one `inbox_webhook_events` row per change item (message, status or echo), never one per POST. Its `idempotency_key` is a SHA-256 over source, channel, provider event reference, event type and, for statuses, the status value. `unique (workspace_id, idempotency_key)`. Store a redacted payload only (allowlist in §D2). One failing item never replays the others. The raw body is never stored. (Applies to both products.)
- **W4 Walk every item.** Iterate every `entry[]`, `changes[]`, `value.messages[]` and `value.statuses[]`. Chatwoot reads only index 0 (DEF-25). Whether Meta batches several items in one POST: G1 (SP-01).
- Echoes (`smb_message_echoes`, Business App coexistence): not subscribed in P0 (section H). Payload shape: G5.

- **W7 Inbound types.** Map types as below. Any unlisted type becomes an `unsupported` placeholder and never raises. Reaction, ephemeral and request_welcome types are ignored before dedupe, so they write no receipt.

| Inbound type | Stored as | Content and media |
|---|---|---|
| `text` | message `text` | body |
| `button` (template quick reply), `interactive.button_reply`, `interactive.list_reply` | message `text` | title or body |
| `interactive.nfm_reply` (Flow response) | `unsupported` placeholder | Flow JSON not stored in P0 (G13) |
| `image` | media; attachment `image` | copy media; caption as text |
| `sticker` | media; attachment `sticker` | copy media |
| `audio` (voice notes arrive as audio) | media; attachment `audio` | copy media |
| `video` | media; attachment `video` | copy media |
| `document` | media; attachment `file` | copy media; sanitised file name (section F) |
| `location` | message `location` | latitude, longitude, name, address |
| `contacts[]` | message `contact_card`, one per entry | Use the entry's zero-based position within the original `contacts[]` array as its stable part identity; assign it before any filtering. Names and phone numbers are PII |
| `reaction`, `ephemeral`, `request_welcome` | ignored | none |
| message `errors[]` | warning log; no message | none |
| `system` (identity change) | alias update (W5); no message | none |
| anything else (for example `order`) | `unsupported` placeholder; never raise | G13 |

**W6 Message dedupe.** Use `(workspace_id, channel_id, provider_message_id, provider_part_index)`. A WhatsApp card uses the original wamid and its entry index; two cards in one message are stored separately even if their content matches. Preserve array order in the receipt and commit all card rows and the receipt completion together, so replay of the same wamid and array inserts nothing. Non-card messages use part index 0.

`context.id` is a reply reference. Referral data goes to message metadata.

### B3. Identity

- **W5 Identity and aliases.** The primary identity is the `from` digits (equal to `wa_id`). Store them in `inbox_contacts.identity_ref` exactly as sent, with no country-specific normalisation. For `phone_e164`, prepend `+` to the unchanged `from` digits and store the result only if it matches `^\+[1-9][0-9]{6,14}$`; otherwise leave it null. BSUID-style ids (`user_id`, `parent_user_id`) go to `inbox_contact_aliases` with `alias_kind` `bsuid` or `parent_bsuid`. Look up every supplied `from`, `user_id` and `parent_user_id` across both the `identity_ref` and alias namespaces within the workspace and channel before selecting a contact. If all matches identify one contact, select it unless a supplied `from` differs from its canonical `identity_ref`. For example, a new `from` matched by an existing `user_id` is held for identity review; do not change the stored identity or phone, and do not record the new `from` as an alias. For a selected or newly created contact, add missing BSUID aliases in the locked transaction (`02` §2.1). If they identify different contacts, whether through a single reference or across different fields, hold the receipt without selecting or merging any contact. If there are no matches, create a contact only from the canonical `from` reference; hold the receipt if it is missing. Every lookup and identity or alias mutation takes the same channel row lock so a concurrent insert cannot bypass the check (`02` §2.1). Display names never merge contacts.
- Chatwoot's sender precedence (`from_parent_user_id`, then `contact.parent_user_id`, then `from_user_id`, then `contact.user_id`, then `from`; echoes use `to_*`) `[CW app/jobs/webhooks/whatsapp_events_job.rb:103-137]` is not copied. The collision check above applies.
- A WhatsApp contact whose phone number equals an existing customer's phone number yields a link suggestion only. `customer_id` stays null.
- For outbound WhatsApp sends, reject any contact with an unresolved held identity change (`identity_review_pending`), even if its stored `phone_e164` validates. Return 422 `validation_failed` (`fields.recipient`, see `01` §5.3) before creating or retrying an outbox send. Recheck the hold before queued Graph or media dispatch; if it became active after enqueue, fail the send locally with `validation_failed` and do not call Meta. Retry eligibility stays false while the hold is active. For an eligible contact, `to` is the stored canonical `identity_ref` digits for the conversation contact, only if the record has a validated `phone_e164` equal to `+` followed by those digits. Never substitute an alias or a `from` from a held receipt. If no validated phone destination exists, return `validation_failed` on `recipient` before creating an outbox row. BSUID-only recipients remain blocked pending review of G6 (SP-02).

### B4. Statuses

- **W8 Send-response correlation.** The send response stores `provider_message_id` (the wamid) on the message row, in the same transaction as the outbox transition. A status for a wamid not yet stored is held by W9, never dropped. Meta exposes no client id on sends `[verify]` (G15).
- **W9 Hold unknown wamids.** A status whose wamid is unknown becomes a receipt with `status = failed` and backoff of 30 s, 2 min, 10 min, 1 h, then 6 h `[proposal]`. After the last backoff it becomes `dead` with a metric. It is never dropped.
- Status enum: `sent`, `delivered`, `read`, `failed` `[verify]` (G1). Apply rule: §D3.
- Errors: store the mapped native code (§D4b) and a fixed safe title of at most 64 characters. Never the raw error body. Chatwoot stores `"<code>: <title>"` instead.

### B5. Send payloads

- **W11 No automatic re-create.** `POST /messages`, media upload and the Embedded Signup exchange are never retried automatically. Only the user can retry a `failed` send. An ambiguous send ends `abandoned` and is never re-created (§D4b).
- Gates before any Graph call: W10 (window) and B7 (template approval).
- Stickers, locations and contacts are not sent in P0 (section H). Interactive shapes are listed for reference and stay out of P0 until G16 is closed.

`POST /{phone_number_id}/messages`, Bearer header (M1). Body keys as Chatwoot builds them; exact keys `[verify]`.

| Type | Body | Rules |
|---|---|---|
| Common | `messaging_product: "whatsapp"`; `to`. Use the validated canonical digits from W5. Do not send to BSUID-only recipients until G6 is verified. `context: { message_id }` for replies `[CW app/services/whatsapp/providers/whatsapp_cloud_service.rb:234-241]` | Addressing for BSUIDs: G6 |
| Text | `type: "text", text: { body }` | Native cap 10,000 characters (02 content check). Chatwoot allows 150,000; not used. Meta limit: G16 |
| Interactive buttons | `type: "interactive", interactive: { type: "button", body, action: { buttons: [{ type: "reply", reply: { id, title } }] } }` | Chatwoot sends up to 3 items with no descriptions as buttons, otherwise a list `[CW app/services/whatsapp/providers/base_service.rb:104-133]` |
| Interactive list | `interactive: { type: "list", body, action: { button, sections: [...] } }` | Row and section limits: G16 |
| Template | `type: "template", template: { name, language: { code }, components: [...] }` | See B7 |
| Media | `type` is `image`, `audio`, `video` or `document`; `<type>: { id }`; `caption` except audio and sticker; `filename` for document; `voice: true` for ogg voice notes | Send by uploaded media id only (W12) |
| Response | `messages[0].id` is the wamid, stored as `provider_message_id` | Shape `[verify]` |
| Error | Graph `error.code`, `error_subcode`, `type`, `message` | Mapping §D4b; codes G14 |

Chatwoot's Graph versions per operation: text and template send v13.0 (earlier analysis); media metadata v13.0 `[V] [CW app/services/whatsapp/providers/whatsapp_cloud_service.rb:96]`; template list v14.0 `[V] [CW ...:125]`; attachment send v24.0 `[V] [CW ...:150]`. Native: one constant (M1), value per G22.

### B6. Media in and out

- **W12 Media out.** Upload first: `POST /{phone_number_id}/media`, multipart with fields `messaging_product` and `file` `[CW app/services/whatsapp/media_upload_service.rb:37-61]`. The response is `{ id }`. Then send by id. An upload failure fails the send. There is no `link` fallback. Chatwoot's `WHATSAPP_MEDIA_UPLOAD_STRATEGY=link` escape hatch `[CW app/services/whatsapp/media_upload_service.rb:32-33]` and its `download_url` fallback are not copied (DEF-31).
- **W13 Media in.** Read metadata with `GET /{media_id}`, which returns `url`, `mime_type`, `sha256` and `file_size` `[CW app/services/whatsapp/incoming_message_whatsapp_cloud_service.rb:12-15]`, shape `[verify]`. Download `url` with the Bearer header. A metadata 401 sets `reauthorization_required` (W16). Any other metadata or download failure keeps the message with `copy_status = failed`; the message is never rolled back (DEF-19). Check size and type before storing (section F).
- Meta media URLs expire `[verify]` (G11). Never store them. The copier re-reads the message to obtain a fresh URL (02). Fetch only from allowlisted hosts, never private addresses, and re-validate every redirect (section F).

### B7. Window and templates

- **W10 Window.** The window is 24 hours from `last_incoming_at`, the provider timestamp of the newest customer message. Chatwoot anchors on ingest time instead (DEF-15). Effective end = `last_incoming_at` + 24 h − `INBOX_WINDOW_SAFETY_MARGIN_SECONDS`. The "closing soon" state applies within `INBOX_WINDOW_CLOSING_SOON_SECONDS` of the effective end. Echoes and template sends never move `last_incoming_at`. Window length and anchor: G7 (SP-02). A free-form send after expiry returns 409 `window_expired` before any outbox row is written.
- **Template gate.** Sends use only templates with status `APPROVED` (compared case-insensitively, stored uppercase), with exact name and language. Otherwise 422 `template_not_approved`. The parameter count must match the components, otherwise 422 `template_params_invalid`. No empty-components fallback. Chatwoot sends without an approval check (DEF-13).
- **W14 Template sync.** Fetch pages from `GET /{waba_id}/message_templates`. After a complete fetch, one transaction upserts the set and deletes rows absent from it. A failed fetch changes nothing (DEF-12). Cadence: 3 h staleness, up to 25 channels per run `[CW app/jobs/channels/whatsapp/templates_sync_scheduler_job.rb:8-9; lib/limits.rb:3]`, run by a bounded `templateSync` loop. Chatwoot's sync inside the channel-creation transaction is not copied. Status values per 02: `APPROVED`, `PENDING`, `REJECTED`, `PAUSED`, `DISABLED` `[verify]`.

### B8. Health and credentials

- **W15 Health.** Read `quality_rating`, `messaging_limit_tier`, `status`, `code_verification_status` and `name_status` `[CW app/services/whatsapp/health_service.rb:24-29]`. The read path and enums are `[verify]` (G18). Persist `quality_rating`, `last_health_at` and a safe `status_reason` on the channel row (DEF-21). Risk states (quality YELLOW or RED; status BANNED, RESTRICTED, RATE_LIMITED, FLAGGED, DISCONNECTED or DELETED) set `status = error` with the reason. An authorisation error sets `reauthorization_required`. Use the single Graph version constant (M1). Chatwoot uses max(configured, v24.0) `[CW app/services/whatsapp/health_service.rb:18,46-47]`. The minimum Graph version for the health read is `[verify]` (G22). Cadence: Q-META-10.
- **W16 Credentials.** No WhatsApp token refresh. An authorisation error sets `reauthorization_required`; the user reconnects through Embedded Signup. Inbound keeps being received and stored while reauthorisation is required (DEF-32). Status lives in Postgres, never in Redis flags without expiry (DEF-17). Disconnect sets `status` and deletes the credential row in one transaction; the channel row is kept (02).

### B9. Embedded Signup (SellerDesk exchanges the code)

1. Client `FB.login` options: `config_id`, `response_type: "code"`, `override_default_response_type: true`, and `extras: { setup: {}, featureType: "whatsapp_business_app_onboarding", sessionInfoVersion: "3" }` `[CW app/javascript/dashboard/routes/dashboard/settings/inbox/channels/whatsapp/utils.js:130-136]`. Both `extras` values are `[verify]` (G19).
2. The code and the `WA_EMBEDDED_SIGNUP` message (`waba_id`, `phone_number_id`) can arrive in either order. Hold both before posting. Event shape: G19.
3. Origin check: accept `www.facebook.com`, or a host ending in `.facebook.com` on a dot boundary. Chatwoot's `endsWith('facebook.com')` `[CW app/javascript/dashboard/routes/dashboard/settings/inbox/channels/whatsapp/utils.js:96]` also accepts `evilfacebook.com` (DEF-29).
4. Events: FINISH completes. CANCEL without error is a dismissal. ERROR, or CANCEL with `error_message`, is a failure.
5. Exchange, server only: `GET https://graph.facebook.com/{version}/oauth/access_token` with the app ID and secret, without `redirect_uri` `[CW app/services/whatsapp/facebook_api_client.rb:11-22]`. Whether `redirect_uri` is now required: G19 (SP-04). Never retried. A timeout leaves the connect attempt `unknown` (02), and the code is not reused.
6. The ticket is the connect state: single-use, 10-minute expiry, bound to one attempt, stored as a hash (02).
7. Create the channel row in `connecting`, with its credential row, before subscribing. Then discover the WABA's numbers, match `phone_number_id`, subscribe the app to the WABA `messages` field, and read the subscription back `[CW app/services/whatsapp/embedded_signup_service.rb:11-31; app/services/whatsapp/webhook_setup_service.rb:33-110; verify]`. Echo fields: out of P0 (G5). The ordering means a webhook arriving during signup is routed to a row, not dropped (section H).
8. Set `connected` only after a health read succeeds (W15). Coexistence (`is_coexistence`) is out of P0 (section H).

## C. Instagram (Instagram Login)

### C1. Connect and OAuth

- Authorise: `https://www.instagram.com/oauth/authorize` with `client_id`, `redirect_uri`, `scope=instagram_business_basic,instagram_business_manage_messages`, `force_reauth=true` and `state` `[CW app/controllers/api/v1/accounts/instagram/authorizations_controller.rb:16-25]`. Scope names: G9 (SP-03).
- State: a server-side pending row holding a hash of a random nonce, the workspace, the member, the return target, and a 15-minute expiry. Single use, bound to the member. Chatwoot's HS256 JWT state is replayable for 15 minutes and is not session-bound (DEF-26). The stored nonce needs no signing key, so the Meta app secret is never used for state.
- Callback: validate the pending row (unexpired, single use, same member). Exchange the code. Exchange for a long-lived token. Read the account id and handle. Store the encrypted token and its expiry. Create or update the channel. Subscribe. Deep-link back to the app (`SELLERDESK_APP_SCHEME`, `SELLERDESK_WEB_URL`). Exchange endpoints and subcodes: G9 (SP-03).
- Reconnect: the new Instagram user id must equal the channel's `provider_identity_ref`, otherwise the attempt fails with `wrong account` `[CW app/controllers/instagram/callbacks_controller.rb:138-142]`.
- Uniqueness: `inbox_channels (type, provider_identity_ref)` is unique across the installation (02). A clash returns `provider_rejected` with no tenant detail. Chatwoot's equivalent unique index: `[CW app/models/channel/instagram.rb:18,34]`.
- Never log the authorise URL. Never put `code` in a persistent URL.

### C2. Token lifetime and refresh

- **IG7 Token refresh.** Store `token_expires_at` from the exchange and expose the expiry in channel status. The 60-day lifetime appears only as a Chatwoot code comment `[CW app/services/instagram/refresh_oauth_token_service.rb:2]`; `[verify]` (G9). Refresh endpoint: `GET https://graph.instagram.com/refresh_access_token` with `grant_type=ig_refresh_token`, token in the Bearer header `[verify]` (G26). Chatwoot sends the token in the query `[CW app/services/instagram/refresh_oauth_token_service.rb:52-55]` (DEF-28).
- Refresh policy: a scheduled loop `instagramTokenRefresh`. Refresh when the token is valid, expires within 10 days, and was last refreshed at least 24 hours ago. These are Chatwoot's thresholds, adopted as defaults `[CW app/services/instagram/refresh_oauth_token_service.rb:34-46]`, which is a Chatwoot policy, not a Meta rule.
- Expired token: never send with an empty token. Set `reauthorization_required` (DEF-18). Chatwoot returns nil and sends an empty token `[CW refresh svc:24-29]`.
- Refresh failure: set `reauthorization_required` with a reason. Never silently reuse the old token. Chatwoot returns the old token `[CW refresh svc:82-90]`.
- Auth error 190: set `reauthorization_required` immediately. Chatwoot's threshold is one `[CW app/models/channel/instagram.rb:28]`. Other subcodes: G9 (SP-03).

### C3. Webhooks

- **IG1 Signature.** HMAC-SHA256 of the raw bytes with the installation app secret, `META_APP_SECRET` by default (Q-META-1). No other secret is accepted. Chatwoot accepts any of three global secrets `[V] [CW app/controllers/webhooks/instagram_controller.rb:49-56]` (DEF-6).
- Handshake: as W1, with the verify token and `hub.mode` checked. Chatwoot compares with `secure_compare` and does not check `hub.mode` `[CW app/controllers/webhooks/instagram_controller.rb:45]` (DEF-24).
- POST: `object` must be `instagram`, case-insensitively, or the request is rejected `[CW app/controllers/webhooks/instagram_controller.rb:8]`. Respond 200 at once. Chatwoot delays echo events by 2 s `[CW app/controllers/webhooks/instagram_controller.rb:14]`. That delay is not copied; the drain handles timing.
- Shape: `entry[].id` is the Instagram account id. `entry[].messaging[]` carries `sender.id` (IGSID), `recipient.id`, `timestamp`, and one of `message` (`mid`, `text`, `is_echo`, `attachments[]`, `is_deleted`, `reply_to`), `read` (`mid`), or `postback` (`title`, `payload`) `[CW app/jobs/webhooks/instagram_events_job.rb SUPPORTED_EVENTS]`. Exact keys `[verify]`.
- **IG2 Event types.** Handled: inbound message, echo, unsend (`is_deleted`), postback, and read. A read moves status only after it is verified (G30). Reactions are ignored. Chatwoot subscribes `messages`, `message_reactions` and `messaging_seen` `[CW app/services/instagram/unified_login_service.rb:27]`. The field that delivers postbacks and reads for Instagram Login: G4 (SP-01).
- **IG5 Echoes and dedupe.** Deduplicate by `mid`, using the unique key in W6. An echo is stored as outgoing with origin `native_echo`, no sender and no delivery status. It counts as a reply and never moves `last_incoming_at`. Echoes are never used for send correlation.
- Read status: until a verified read signal exists, Instagram shows `sent` only (02, section 2.7 UI rule; G30).
- **IG3 Routing.** `entry[].id` routes to the channel with type `instagram` and that `provider_identity_ref`. An unknown account is dropped with a metric and never written to "the last channel" (DEF-8: a Chatwoot test-event hook writes `Channel::Instagram.last` `[V] [CW app/services/instagram/test_event_service.rb:17,23]`).

### C4. Identity and profile

- **IG4 Identity and profile.** Identity is `(channel, IGSID)`, stored as `identity_ref`. Store the message first, with `display_name` null and `profile_state = unknown`. The profile fetch runs asynchronously with bounded attempts and backoff (`profile_attempts`, `profile_next_attempt_at`), and becomes `unavailable` after the bound. A profile error never drops the message (DEF-10). Attempt count: set by SP-03.
- Profile fetch: `GET /{IGSID}?fields=name,username,profile_pic,follower_count,is_user_follow_business,is_business_follow_user,is_verified_user`, with the Bearer header `[CW app/services/instagram/message_text.rb:9-18]` (query-string token: DEF-11). Fields and permissions: G28 (SP-03).
- Chatwoot's profile error mapping `[V] [CW app/services/instagram/message_text.rb:48,57,64,69]`: 190 means reauthorisation; 230 means drop; 9010 or 100 means an "Unknown (IG: id)" contact; anything else means log and drop. Native: 190 sets `reauthorization_required` (IG7); every other error keeps the message with a placeholder and retries asynchronously. Nothing is dropped. The meanings of 230, 9010 and 100: G28.
- The profile picture URL is time-limited. Do not store the raw CDN URL. Copy the image, or store nothing `[verify expiry]` (G12).

### C5. Inbound media

- Store the message first, then copy the media asynchronously. Chatwoot downloads at ingest and rolls back the message on failure (DEF-19). Chatwoot also stores the Meta CDN URL as `data_url` even when a blob exists (earlier analysis, not re-verified). Copy promptly (G11).
- Types: `image`, `audio`, `video` and `file` are attachments. Share, story mention, reel, post, story and location, and any fallback type, are `unsupported` placeholders in P0 (section H).
- Media fetch rules: section F.

### C6. Send

- **IG6 Send.** Endpoint: `{channel base URI}/{ig_account_id}/messages`, where the base is `graph.instagram.com/{version}` `[CW app/models/channel/instagram.rb:110-113]`. Body: `recipient: { id: IGSID }` plus `message: { text }`, or `message: { attachment: { type: image|audio|video|file, payload: { url } } }` `[CW app/services/instagram/send_on_instagram_service.rb:11-16]`. The token goes in the Bearer header, never in the query (DEF-11).
- Attachments first, one call each, then text `[CW, earlier analysis]`. Stop at the first failed or unconfirmed part. Reserve budget for all parts before the first dispatch so a budget deferral cannot requeue a partially sent message. An explicit failure uses a safe code; an ambiguous call follows the unknown-outcome rules. If any part was accepted, report partial delivery when the full send does not complete. Whole-message retry is allowed only if every attempted part is confirmed unaccepted; persist and enforce the retry block in `02` §2.7, including across lease expiry or worker restart.
- Server gate: the W10 rule applies, using provider time, before any call. An expired window returns 409 `window_expired` with an explanation. Chatwoot does not enforce the window on send (DEF-14). HUMAN_AGENT is not used (section H).
- Supported in P0: text and attachments. Quick replies, templates, cards and reactions are not sent.
- `payload.url` must be a public URL that Meta fetches. This conflicts with private signed URLs that expire after 300 s (section F). See G10 and Q-META-3. This is the critical unknown.
- Response: `message_id` becomes `provider_message_id` `[CW, earlier analysis]`. Response shape `[verify]` (SP-03).

### C7. Window

- Standard 24 h, with the W10 rule on provider time. Chatwoot extends the window to 7 days when `ENABLE_INSTAGRAM_CHANNEL_HUMAN_AGENT` is set `[V] [CW app/services/conversations/message_window_service.rb:55-65]`, and does not enforce it on send (DEF-14). Native: 24 h only, no HUMAN_AGENT tag (section H). The policy question stays open as G8 (SP-03).

## D. Shared rules

### D1. Graph client (M1 to M3)

- **M1 Version and token.** One constant, `META_GRAPH_API_VERSION`, for every call: messages, media, templates, health, OAuth exchange and profile. Chatwoot mixes v11.0, v13.0, v14.0, v22.0 and v24.0 `[V] [CW app/services/whatsapp/providers/whatsapp_cloud_service.rb:96,125,150; app/services/whatsapp/health_service.rb:18; app/services/whatsapp/media_upload_service.rb:8]` (DEF-5). Tokens travel only in the `Authorization: Bearer` header, never in a query string or a log (DEF-11, DEF-28). If SP-03 shows Meta rejects headers on an endpoint, that endpoint stays blocked until the owner approves a written exception (section H).
- **M2 Budgets, retries and throttling.** Honour Meta's throttle responses and headers (G27). Per-channel and per-workspace Graph budgets live in Redis, which the stack already runs (ioredis, rate-limiter-flexible). Budgets fail closed: if the budget store is unreachable, the sender defers the call and never sends through. The existing Redis rate limiter fails open on outage for auth today (commit `af1e824` in the SellerDesk repo). That bypass must not be reused for provider budgets. Per-call timeout: explicit; the value is set by SP-03 (Chatwoot's unified login uses 30 s). Retries apply only to idempotent GETs: media metadata and download, template pages, health and profile. These use bounded backoff with jitter. Never retry `POST /messages`, media upload or the Embedded Signup exchange (W11). Chatwoot never retries sends (DEF-4).
- **M3 Errors and logs.** Typed errors: `{ httpStatus, code, subcode, type, safeMessage }`. The raw Meta body never reaches logs, responses or the database. Map errors to native codes (§D4). Log the endpoint name only, never the URL (§D5). Media fetch never follows a redirect to a private host (section F). Chatwoot's builder rescues `StandardError` and returns true (DEF-22).

### D2. Webhook receiver

Per POST, in this order:

1. Read the raw bytes under the cap `INBOX_WEBHOOK_MAX_BYTES`. Over the cap returns 413 before any parse (G24).
2. Verify the signature (W2, IG1). Failure returns 401 with no write.
3. Parse JSON only after step 2.
4. Route by provider identity: WhatsApp `metadata.phone_number_id`; Instagram `entry[].id` (IG3). An unknown identity writes nothing, increments the metric `inbox.webhook.rejected{reason="unknown_channel"}`, and returns per the table below. A known channel whose status is `disconnected` writes nothing, increments `inbox.webhook.rejected{reason="channel_disconnected"}`, and returns 200 `[proposal]`.
5. Persist one receipt per change item (W3), and return 200 quickly. A drain worker claims pending receipts with `SKIP LOCKED` and bounded attempts. Each claimed receipt runs in one transaction that inserts the message (dedupe key W6) and marks the receipt `done`. After the attempt bound it becomes `dead` with a metric.

Response codes:

| Case | Response | Reason |
|---|---|---|
| GET handshake matches (W1) | 200, challenge as plain text | Handshake succeeds |
| GET handshake fails (W1) | 403 | Handshake fails |
| Body over `INBOX_WEBHOOK_MAX_BYTES` | 413 | Step 1 |
| Signature missing, invalid, or no secret | 401, no write | W2 and IG1. A missing `META_APP_SECRET` fails startup; it is never a runtime bypass |
| Signed body that is not valid JSON | 400, no write | Step 3 |
| `object` value not handled | 200, metric, no write | Nothing to store |
| Unknown identity (step 4) | 200, metric, no write | Retrying cannot make an unknown number known. Q-META-2 |
| Known channel with status `disconnected` (step 4) | 200, metric, no write | Stops Meta retries for a channel the user removed `[proposal]` |
| All items persisted or already present | 200 | Acknowledged fast; the drain is asynchronous |
| Persistence failure (database unavailable) | 503 | Meta retries. Q-META-2 confirms the schedule (G3) |

Dedupe keys and their formats: W3 and W6. Chatwoot's `msg:`, `conv:` and `contact:` key formats are not used.

Receipt allowlist and redaction:
- Keep: source, idempotency key, provider identity reference (`phone_number_id` or Instagram account id), provider event reference, event type, status enum, timestamps, and the mapped error code.
- `payload_redacted`: strip tokens, signatures and webhook keys. Keep only the fields the mapper needs. Null it when the receipt is `done`.
- Never store the raw body. Never log a token, signature, raw body, webhook path or query string (§D5).
- Retention: Q-META-9.

Gap detection: a non-private message in the feed that is older than 3 minutes (`FEED_GAP_GRACE_MS`) and has no receipt counts as a gap. Meta offers no reconciliation read, so a gap cannot be repaired from Meta.

Hold rules for statuses: W9.

### D3. Status rank

Apply rule for outgoing seller messages (02, section 2.7). Enforced in the `UPDATE ... WHERE` predicate, so concurrent writers cannot regress a status:

```
current is null or pending:  accept sent | delivered | read | failed
incoming failed:             accept only if current is pending or sent; otherwise no-op
current failed:              accept delivered | read; ignore sent
otherwise (sent=1, delivered=2, read=3): accept iff rank(incoming) > rank(current); equal is a no-op
```

- Echoes and private notes carry no status.
- Chatwoot lets `failed` overwrite any state `[V] [CW app/services/messages/status_update_service.rb:44]` (DEF-16). Under this rule, `failed` never overwrites `delivered` or `read`.
- Retry is offered only when the server exposes `retryEligible = true` (`02` §2.7).

### D4. Error codes and HTTP mapping

Two separate tables. Sends are asynchronous: the send endpoint writes an outbox row, so provider outcomes are row state, never HTTP status.

**D4a. API responses (synchronous, at the request boundary).** Codes reuse the vocabulary of 04-frontend. Any new code is marked `[proposal]`.

| Code | HTTP | When |
|---|---|---|
| `unauthorized` | 401 | No valid Better Auth session (`requireAuth`) |
| `forbidden` | 403 | Valid session, but no active membership in `:workspaceId` (`requireWorkspace`) |
| `conversation_not_found` | 404 | Unknown id, or an id in another workspace. The same response either way; no existence leak. Other resources use the same 404 shape |
| `validation_failed` | 422 | Zod validation at the boundary, blocked WhatsApp recipient (W5; `fields.recipient`), or interim rejection of `{{` or `{%` in outbound text (Q-META-12) |
| `template_not_approved`, `template_params_invalid` | 422 | Template gate (B7) |
| `window_expired` | 409 | Free-form send outside the window, including Instagram (W10, IG6) |
| `channel_disconnected` | 409 | Channel is `disconnected` or `reauthorization_required` (W16) |
| `idempotency_conflict` | 409 | Same `clientMessageId` with a different request hash. The same hash returns 200 with the current status (02) |
| `attachment_too_large` | 413 | Over `INBOX_ATTACHMENT_LIMITS` (section F) |
| `attachment_type_unsupported` | 415 | MIME type or extension not on the allowlist (section F) |
| `rate_limited` | 429 | Member or workspace send budget exceeded. Sent with `Retry-After`. Refused before any outbox row. Graph budgets are enforced in the sender (§D4b), not here |
| `service_unavailable` | 503 | `[proposal]` The budget store is unreachable, so the request fails closed. Refused before any outbox row |
| `internal_error` | 500 | Unexpected failure; generic body |

Receiver responses: §D2.

**D4b. Provider outcomes (asynchronous; stored on the outbox and message rows, never as HTTP status).** The outbox table and the message table are defined in 02.

| Outcome | Outbox `status` | Message `delivery_status` | Outbox `last_error_code` | Retry |
|---|---|---|---|---|
| Failed before the request was written (DNS, connection refused, TLS failure before write) | `failed` | `failed` | `provider_unavailable` | Explicit user retry. Nothing was sent |
| WhatsApp identity hold raised after enqueue, before dispatch | `failed` | `failed` | `validation_failed` | Ineligible until the hold is resolved and other retry gates pass |
| Meta rejected the request (Graph error response) | `failed` | `failed` | Mapped: `provider_rejected`; `channel_disconnected` for auth errors (190 on Instagram; WhatsApp auth codes per G14); `rate_limited` for Meta throttling | Explicit user retry. After `channel_disconnected`, retry after reconnecting |
| Timeout, connection reset after the request was written, or 5xx | `abandoned` | unchanged (`pending`); UI shows "Not confirmed" (02) | `unknown_outcome` | No automatic resend. An explicit resend can duplicate (Q-META-5); Instagram multipart retry is blocked when a part was accepted or unconfirmed (§C6) |
| Stale `sending` lease (worker died mid-send) | `abandoned` | unchanged (`pending`) | `unknown_outcome` | As above |
| Deferred by budget (Graph budget exhausted, or budget store unreachable) | `pending` | `pending` | none; no request sent | Retried with backoff. Alert on pending age (Q-META-4) |

- Stored errors: `provider_error_code` holds the mapped code (at most 64 characters) plus a safe title. Never the provider body.
- Meta error to native code: 190 on Instagram is `channel_disconnected` with reauthorisation. WhatsApp auth and other codes: G14.
- The frontend maps these outcomes as described in `04` §5.4; where wording differs, this table is the source of truth. The send route itself returns 202 before any Graph call (`01` §5.3), so these codes arrive on the message as `deliveryError.code`.

### D5. Log allowlist

- Allowed fields: `workspaceId`, `conversationId`, `eventType`, `loop`, `requestId`, `durationMs`, `errorCode`, `endpoint`. Metric labels carry no workspace id.
- Never logged: message text, phone number, email, handle, name, token, signature, raw payload, webhook path, query string, signed URL.
- CI canaries: `+15550000001`, `pii-canary@example.test`, and any value prefixed `SYNTHETIC_`. A canary appearing in logs fails CI.

## E. Chatwoot defects not to copy

Evidence is the Chatwoot path and line. "Earlier analysis" rows are carried from the previous review and are not re-read in this pass.

| ID | Chatwoot behaviour (evidence) | Native rule |
|---|---|---|
| DEF-1 | Dedupe key set before processing, never released, 1-day TTL `[V] [CW app/services/whatsapp/message_dedup_lock.rb:7,16-17]` | Unique key inserted in the message transaction (W6) |
| DEF-2 | Silent drops: no contact, unlisted types raise, unknown status ids dropped, download failure rolls back (earlier analysis) | Placeholder; hold unknown statuses (W9); `dead` plus metric |
| DEF-3 | Send exceptions swallowed; status unchanged `[CW app/services/instagram/base_send_service.rb:13-15]` | Every send ends in a §D4b outcome; nothing is swallowed |
| DEF-4 | `SendReplyJob` has no `retry_on` `[CW app/jobs/send_reply_job.rb]` | No automatic re-create (W11); explicit user retry only |
| DEF-5 | Mixed Graph versions (M1) | One constant (M1) |
| DEF-6 | IG signature accepts any of three app secrets for any account `[V] [CW app/controllers/webhooks/instagram_controller.rb:49-56]` | One installation secret (IG1) |
| DEF-7 | WhatsApp fail-open while `app_secret_pending?` `[V] [CW app/controllers/webhooks/whatsapp_controller.rb:52-62]` | Fail closed (W2) |
| DEF-8 | Test-event hook writes `Channel::Instagram.last` across tenants `[V] [CW app/services/instagram/test_event_service.rb:17,23]` (sender `12334`, recipient `23245`) | No test hooks in production paths; unknown accounts never write to "last" (IG3) |
| DEF-9 | After 3 lock conflicts the IG job runs unlocked `[V] [CW app/jobs/webhooks/instagram_events_job.rb:11,23]` | No unlocked path; conflicts retry |
| DEF-10 | Profile-fetch error drops the first IG message `[V] [CW app/services/instagram/message_text.rb:48,57]` | Store first; fetch async (IG4) |
| DEF-11 | Token in the query string for send and profile `[V] [CW app/services/instagram/send_on_instagram_service.rb:11-12]` | Bearer header only (M1) |
| DEF-12 | Partial template lists saved; deleted templates linger (earlier analysis) | Complete-or-fail sync (W14) |
| DEF-13 | No APPROVED check on send (earlier analysis) | APPROVED-only gate (B7) |
| DEF-14 | IG 24 h window not enforced on send (earlier analysis) | Server gate before any call (IG6, W10) |
| DEF-15 | Window anchored on ingest time `[V] [CW app/services/conversations/message_window_service.rb:37,67-69]` | Provider timestamp (W10) |
| DEF-16 | `failed` overwrites `read` `[V] [CW app/services/messages/status_update_service.rb:44]` | Apply rule (§D3) |
| DEF-17 | Reauthorisation state in Redis flags with no expiry (earlier analysis) | Postgres status column (W16) |
| DEF-18 | Lazy IG refresh; expired token sent empty `[V] [CW app/services/instagram/refresh_oauth_token_service.rb:24-29]` | Scheduled refresh; never send an empty token (IG7) |
| DEF-19 | Media download failure rolls back the message (earlier analysis) | Keep the message; `copy_status = failed` (W13) |
| DEF-20 | Global `source_id` lookup (earlier analysis) | Lookup scoped to workspace and channel (W6) |
| DEF-21 | Health stored but not exposed (earlier analysis) | Status and reason on the channel row (W15) |
| DEF-22 | Builder rescues `StandardError` and returns true (earlier analysis) | Typed errors (M3) |
| DEF-23 | Verify token compared with `==` `[V] [CW app/controllers/webhooks/whatsapp_controller.rb:29-32]` | Constant-time compare (W1) |
| DEF-24 | Handshake ignores `hub.mode` `[V] [CW app/controllers/concerns/meta_token_verify_concern.rb:9-17]` | Require `subscribe` (W1) |
| DEF-25 | Only index 0 of `messages`, `statuses` and `entry` is read (earlier analysis) | Iterate all items (W4) |
| DEF-26 | IG OAuth state replayable for 15 minutes, not single use (earlier analysis) | Single-use stored nonce (§C1) |
| DEF-27 | Health job swallows 190; no reauthorisation (earlier analysis) | Health maps 190 to `reauthorization_required` (W15, IG7) |
| DEF-28 | IG refresh sends the token in the query string `[V] [CW app/services/instagram/refresh_oauth_token_service.rb:52-55]` | Bearer header (M1) |
| DEF-29 | Origin check `endsWith('facebook.com')` accepts `evilfacebook.com` `[V] [CW app/javascript/dashboard/routes/dashboard/settings/inbox/channels/whatsapp/utils.js:96]` | Dot-boundary host check (§B9 step 3) |
| DEF-30 | `provider_config` secrets returned to admins and in webhook payloads (earlier analysis) | Never returned, logged or mapped (section F) |
| DEF-31 | Media upload failure falls back to a public link `[CW app/services/whatsapp/media_upload_service.rb:32-34, partial]` | Fail the send (W12) |
| DEF-32 | Reauthorisation flag drops all inbound `[V] [CW app/services/instagram/base_message_text.rb:15-18]` | Keep receipts; show channel state (W16) |

## F. Security requirements

| Area | Requirement |
|---|---|
| Credential envelope | AES-256-GCM via Node `crypto`, no dependency. Format `v1.{keyId}.{nonce}.{ct\|\|tag}`, base64url. A new random 12-byte nonce for every encryption |
| Envelope AAD | `{workspaceId}\|{table}\|{column}\|{rowId}`. Row ids are generated before encryption, so ciphertext cannot move between rows or tenants |
| Credential storage | `inbox_channel_credentials` (columns per 02). Decrypt only inside `metaNative`, the native Meta adapter. Never returned, logged or placed in payloads. Deleted on disconnect |
| Key rotation | New key with a new id. `INBOX_SECRETS_PREVIOUS_KEYS` holds old keys. A bounded re-encryption job runs. Remove the old key after one backup cycle |
| App secret and verify token rotation | Rotate in the Meta dashboard `[verify grace period]`. Update the secret store and redeploy. One signed test must verify. Change the verify token in Meta and in the secret store together |
| Channel token refresh | Instagram: scheduled (IG7). WhatsApp: no refresh; reconnect on auth error (W16) |
| Tenant isolation | `workspace_id` on every query and every composite FK (02). Channel identity unique per type across the installation. Webhook lookup never writes to a "last" channel (DEF-8). Repository functions take `workspaceId` first |
| Session and membership | Every inbox API route runs `requireAuth` (Better Auth session) and then `requireWorkspace` (active membership). Supabase Auth is not used. The old unauthenticated `GET` and `POST /auth` routes, which leaked emails, are gone and must not return |
| Database access and RLS (SP-05) | RLS is enabled on tenant tables with no client policy (02). If the API connects as a role that bypasses RLS, a missing `workspace_id` predicate becomes a cross-tenant read. Repository predicates are therefore the boundary, backed by cross-tenant tests. SP-05 tests a non-owner role |
| Realtime | Payloads carry ids, versions and enums only, never message content. Transport and authorisation follow 02 |
| Webhook endpoints | Outside `requireAuth`. Signature-checked (W2, IG1). Route template only in logs. No test hooks in production |
| OAuth callback and landing | Unauthenticated. Writes only against a pending single-use nonce. Rate limited per IP. Generic responses on failure |
| Inbound attachments | Host allowlist. Private-address block. Byte cap enforced while streaming. Timeout. Redirects re-validated. MIME type taken from sniffed bytes |
| Attachment types | Allowlist `[proposal]`: JPEG, PNG; MP4; OGG/Opus, AAC/MP4, AMR, MPEG; PDF. Refuse SVG, HTML, executables, scripts and archives. Per-type caps: G23. Refusals: 415 `attachment_type_unsupported`, 413 `attachment_too_large` |
| Malware scanning | Q-META-8 |
| Attachment storage | Behind an `AttachmentStorage` interface (section H). Private bucket, public access off (no public custom domain; reads use short-lived signed GET URLs, never a stored URL). Direct uploads use a signed PUT binding `Content-Type` and `Content-Length` to the declaration. Storage must reject a body whose byte length differs from signed `declared_byte_size` before accepting the object; direct PUT stays disabled on each R2 or MinIO adapter until API-08 verifies that contract. See the validation and quota rules below. The SDK client sets `requestChecksumCalculation: WHEN_REQUIRED` (the Ebat repo needed it to avoid an R2 CORS 403). Server-generated keys `{workspaceId}/{conversationId}/{messageId}/{attachmentId}.{ext}`. Sanitised display names. `Content-Disposition: attachment`, unless a sniffed allowlisted image is shown inline. `X-Content-Type-Options: nosniff`. `Cache-Control: private, no-store` |
| Signed URLs for members | Issued only after the membership check. TTL 300 s. Never stored, logged or placed in error text. Outbound Instagram media: Q-META-3 |
| Rate limits | Per-member and per-workspace send budgets (429 `rate_limited`). Graph budgets (M2). Per-IP limits on auth and the OAuth callback. The receiver is not limited per IP: Meta sends from shared addresses, so throttling would cause retries and loss. The signature check and body cap bound its cost |
| Private notes | Never sent to a channel. Never in customer exports (`is_private`, 02) |
| Retention | Q-META-9 |
| Customer erasure | Delete or anonymise the customer, identities, notes and tags. Redact the timeline. Delete attachment objects. Purge receipts for those references. Emit `customer.erased` to audit. Messages already delivered by Meta cannot be deleted through SellerDesk, because Meta keeps its own copies |
| Workspace deletion and Meta callbacks | Disconnect channels (§H). Delete rows by workspace foreign key. Purge the storage prefix. The data-deletion callback is hosted by SellerDesk (PP-4; Q-META-11) |
| Liquid text | Expand variables first, then escape `{{` and `{%` in the final text. Interim: reject with 422 (Q-META-12) |
| Accepted risks | None Meta-specific yet. Each accepted risk needs an owner, a rationale, a mitigation, and a follow-up or activation condition. The ambiguous-send duplicate risk is proposed for acceptance by the product owner (Q-META-5) |

**Outbound upload validation (API-08).** Reserve a slot under the workspace lock before signing. Cap each workspace at 32 outstanding reservations; count unexpired PUT grants regardless of row status, plus unconsumed objects awaiting validation or cleanup, until both the grant has expired and no unused object remains. Reject issuance at the cap with 429 `rate_limited`. A consumed final attachment does not count toward this quota; its staging key still counts until the grant expires and the staging object is removed.

The upload URL writes to a staging key only. Before committing a validated attachment, use `head` to confirm that the actual size and stored declared `Content-Type` match the request. Stream the bytes server-side with the declared and per-type byte caps, inspect the format against the attachment allowlist, and reject mismatches or unknown/prohibited formats. Publish only the exact bytes inspected to a separate server-only key, so replaying the PUT cannot replace validated bytes. Mismatches leave a rejected upload, with no attachment committed. Clean up staging keys after the grant expires and include pending, validated and rejected unconsumed rows and objects in the 24 h cleanup (`02` §1.5).

## G. Unknowns and spikes

### G1. Spike index

| Spike | Scope | Closes | Exit evidence |
|---|---|---|---|
| SP-01 | Webhook and signature capture | G1, G2, G3, G4, G5, G24, G31 | Signed staging payloads for text, media, status and echo (if any), plus a forced-failure POST. Records batching, status enum and key set, signing secret per product, retry schedule, handshake values, and the size cap |
| SP-02 | WhatsApp send, templates and media | G6, G7, G11 (WhatsApp), G13, G14, G15, G16, G17, G22, G23 (WhatsApp), G27, G29 | Test WABA: text, media and template sends. Captures window-expired and template errors, media URL expiry, template pagination, throttle headers and interactive limits. Pins the Graph version. Adds one test that escaped outbound text reaches Meta unchanged (Q-META-12) |
| SP-03 | Instagram OAuth, token, send and media URL | G8, G9, G10, G11 (Instagram), G12, G23 (Instagram), G26, G28, G30 | Staging Instagram account: code exchange and long-lived token; refresh with header auth; expired versus revoked subcodes; signed-URL fetch time against TTL; profile fields and permissions; read event meaning; send response shape; per-call timeout |
| SP-04 | Embedded Signup and channel activation | G18, G19, G20 (permission names) | Signup popup in iOS and Android webviews; exchange with and without `redirect_uri`; event shapes; subscribe and read-back; health read path and enums; disconnect unsubscribe behaviour (§H) |
| SP-05 | Database and tenant isolation | None directly. Settles the schema choices in section H | Non-owner database role test; cross-tenant query tests; confirms the `provider_identity_ref` uniqueness and the dedupe index shape; checks the storage adapter's private access and CORS |
| SP-09 | Hono raw body | G25 | A real signed payload through the Hono route verifies byte for byte; unit test with the captured signature |

### G2. Unknowns

| # | Unknown | Why it matters | Closed by | Default until closed |
|---|---|---|---|---|
| G1 | Payload shape: whether one POST batches several messages, statuses or entries; status enum; exact key set `[verify]` | Receipt granularity (W3, W4) | SP-01 | One receipt per change item; iterate all items |
| G2 | Which app secret signs Instagram webhooks: `META_APP_SECRET` or a separate Instagram app secret | A wrong secret fails closed on all Instagram traffic | SP-01 (Q-META-1) | `META_APP_SECRET` |
| G3 | Meta retry policy on non-2xx: count, schedule, duration and ordering. Whether a 200 for an unknown identity stops retries | Message loss versus retry load (§D2; Q-META-2) | SP-01 (Q-META-2) | 200 for unknown identity; 503 for persistence failure |
| G4 | Field that delivers Instagram postbacks and reads, and its subscription name | Postback and read support (IG2) | SP-01 | Handle what Chatwoot handles; reads do not move status until verified |
| G5 | WhatsApp `smb_message_echoes`: payload shape, availability, and whether to subscribe in P0 | Echo handling; coexistence is out of P0 (section H) | SP-01 | Not subscribed in P0 |
| G6 | BSUID or username rollout; presence of `user_id` and `parent_user_id`; whether `from` stays digits; recipient addressing for BSUID-shaped sends | Identity aliasing is the hardest identity item (W5) | SP-02 | Store ids as sent; alias ids stored in `inbox_contact_aliases`; use the validated canonical digits in `to`; keep BSUID-only sends blocked pending SP-02 review |
| G7 | WhatsApp window: length; anchor (customer messages only?); template behaviour outside the window; Meta error when violated | Window gate correctness (W10) | SP-02 | 24 h from the provider timestamp of the newest customer message |
| G8 | Instagram window and HUMAN_AGENT: 24 h policy; 7-day eligibility; whether untagged sends after 24 h are accepted | Send gate and policy exposure (section H) | SP-03 | 24 h; no HUMAN_AGENT tag |
| G9 | Instagram token: lifetime (60 days, from a Chatwoot code comment only); token type from the exchange; exchange and refresh endpoints; scope names; subcodes for expired versus revoked; refresh eligibility; send response shape | Reauthorisation and refresh (IG7, §C1, §C6) | SP-03 | Store `token_expires_at` from the response; 190 sets reauthorisation |
| G10 | Instagram outbound media: Meta fetches `payload.url`. Are private signed URLs (300 s TTL) fetched in time? Does Meta cache them? | Critical. May block Instagram attachments in P0 (Q-META-3) | SP-03 | Instagram outbound attachments disabled in P0 |
| G11 | WhatsApp media URL expiry and whether download needs the Bearer header; Instagram inbound CDN URL expiry | Copy deadline (W13, §C5) | SP-02 (WhatsApp), SP-03 (Instagram) | Copy promptly after storing the message |
| G12 | Instagram profile-picture URL expiry | Avatar storage (IG4) | SP-03 | Do not store the raw CDN URL |
| G13 | Full WhatsApp type list, including interactive variants and `order`; whether Flow (`nfm_reply`) responses are stored | Type table (W7) | SP-02 | Placeholder for Flow, order and unknown types |
| G14 | Graph error codes: rate limit, auth, window closed, template parameter mismatch, media too large, unsupported type | Error mapping (§D4b). Chatwoot stores only `code: title` | SP-02 | Unmapped codes become `provider_rejected`; auth codes become `channel_disconnected` |
| G15 | Client idempotency key on sends? Callback id echoed on statuses (`biz_opaque_callback_data`)? Which attempt identifiers are available and how are they stored? Does a retry after a timeout duplicate? | Duplicate-send risk (Q-META-5) | SP-02 | No automatic retry; ambiguous sends end `abandoned` |
| G16 | Interactive limits (buttons, list rows and sections, title and description lengths); text body limit | Send validation (§B5) | SP-02 | Interactive outbound out of P0 |
| G17 | Template model: components, parameters, language, category, header media types, status enum, list pagination | Template sync and send checks (W14) | SP-02 | APPROVED-only sends; complete-or-fail sync |
| G18 | Health read path, fields and enums; read-back of the webhook subscription | Channel status and connect gate (W15, §B9) | SP-04 | `connecting` until a successful health read |
| G19 | Embedded Signup: `featureType` and `sessionInfoVersion`; whether `redirect_uri` is required on exchange; popup behaviour in iOS and Android webviews; nonce return; `WA_EMBEDDED_SIGNUP` event shape | Connect flow (§B9) | SP-04 | The options Chatwoot sends; no `redirect_uri` unless Meta requires it |
| G20 | WhatsApp permission names; Business Verification and App Review lead times; Instagram advanced access criteria | Critical path for production (PP-2, PP-3) | PP-2, PP-3 (program); permission names checked in SP-04 | Start on day one; launch gated on approval |
| G21 | Data-deletion and deauthorise callback requirements: URL content, behaviour, responses | App Review blocker (PP-4) | PP-4 (program; Q-META-11) | SellerDesk-hosted callback per Q-META-11 |
| G22 | Graph version to pin now; deprecation schedule | M1; one constant | SP-02 | Newest documented stable version at SP-02 start |
| G23 | Per-type media size and MIME limits (WebP, MP4, OGG/Opus) | Attachment caps (section F) | SP-02 (WhatsApp), SP-03 (Instagram) | Caps unset until measured; uploads over `INBOX_ATTACHMENT_LIMITS` are refused |
| G24 | Maximum webhook payload size | Receiver cap `INBOX_WEBHOOK_MAX_BYTES` (§D2) | SP-01 | 2 MiB `[proposal]` |
| G25 | Hono raw body: original bytes without parse and re-serialise | Signature correctness (W2) | SP-09 | Read raw bytes once; unit test with a real signature |
| G26 | Does Meta accept `Authorization` headers on Instagram Graph calls and on the refresh endpoint? | Removes query-string tokens (DEF-11, DEF-28) | SP-03 | Bearer header; a rejected endpoint stays blocked until an owner-approved exception |
| G27 | Rate-limit responses and headers per product; tier throughput | Budgets (M2); PP-7 | SP-02 | Honour the documented header; budgets from PP-7 figures |
| G28 | Instagram profile fields and the permission each needs; meanings of 230, 9010 and 100 | Profile fetch (IG4) | SP-03 | Fields as Chatwoot requests; unknown codes log, placeholder and retry |
| G29 | App mode (development versus live) and test-role limits on messaging | Test plan (PP-1, PP-6) | SP-02 | Test only with app roles and test accounts |
| G30 | Does the Instagram `read` event mean delivered, read, or both? | Read ticks (IG2, §D3) | SP-03 | Single tick until verified |
| G31 | Exact `hub.mode` value on the GET handshake; whether the signature covers exactly the raw body and carries no timestamp | W1, W2; replay design (section H) | SP-01 | `subscribe`; no timestamp window |

## H. Decisions

One line each. Each decision is final unless reopened through section I or a spike result.

1. Native build. SellerDesk calls Meta directly. Chatwoot is a logic reference only, and nothing under its `enterprise/` directory is used.
2. Identity is a Better Auth session (`requireAuth`), then `requireWorkspace` membership, on every inbox API route. Supabase Auth is not used.
3. One conversation per (workspace, channel, contact). An inbound message on a `resolved` or `snoozed` conversation sets it `open` in the same transaction.
4. All attachment storage goes through an `AttachmentStorage` interface. Default adapter: S3-compatible (Cloudflare R2 today, any S3 bucket by environment variables). Supabase is not used.
5. Routes: webhooks `/webhooks/meta/whatsapp` and `/webhooks/meta/instagram` (GET and POST); Instagram callback `/integrations/meta/instagram/callback`; Embedded Signup page `apps/expo/src/app/connect/whatsapp.tsx`; inbox API `/api/workspaces/:workspaceId/inbox/...`. Chatwoot's per-number webhook path and edge-rewritten callback are not used.
6. One Meta app per installation serves WhatsApp and Instagram (PP-1). A separate Instagram app secret is added only if Q-META-1 resolves that way.
7. One verify token, `META_WEBHOOK_VERIFY_TOKEN`, serves both products' handshakes. The same value is entered per product in the Meta dashboard.
8. SellerDesk verifies every Meta webhook signature. Chatwoot's receiver security does not apply to the native receiver; sections B, C, D and F are its spec.
9. Meta webhooks have no timestamp window, because Meta signatures carry no timestamp `[verify]` (G31). Replay is handled by idempotency keys (W3, W6).
10. Provider ids (`provider_message_id`, `provider_identity_ref`, `provider_media_id`) are stored as text.
11. Channel identity is `inbox_channels.provider_identity_ref`, unique per channel type across the installation (02). A number or account already bound elsewhere returns `provider_rejected` with no tenant detail. Release of a disconnected identity for another workspace is not defined here; 02 owns it.
12. Credentials: one `inbox_channel_credentials` row per channel (unique `channel_id`), with no `kind` column. Deleted on disconnect.
13. Contacts: `inbox_contacts.identity_ref` stores the id as sent; `inbox_contact_aliases` holds BSUID-style ids (02). No country-specific normalisation. `phone_e164` is set only when the value is already valid E.164.
14. Deduplication: `inbox_messages` partial unique key `(workspace_id, channel_id, provider_message_id, provider_part_index)`, written in the same transaction as the receipt's `done` mark (02). Receipt keys follow W3.
15. Status changes follow §D3, enforced in the `UPDATE ... WHERE` predicate. `failed` never overwrites `delivered` or `read`.
16. Window: 24 h from the provider timestamp of the newest customer message, minus `INBOX_WINDOW_SAFETY_MARGIN_SECONDS` (300 s). Closing-soon state within `INBOX_WINDOW_CLOSING_SOON_SECONDS` (7200 s). Echoes and template sends never move the anchor (02).
17. Instagram window is 24 h only. The 7-day HUMAN_AGENT extension is out of P0, and the HUMAN_AGENT tag is never sent.
18. Ambiguous sends (timeout after the request was written, 5xx, stale `sending` lease) end as outbox `abandoned` with `unknown_outcome`. They are never resent automatically (§D4b).
19. Pre-send failures end as `failed` with `provider_unavailable`. Graph rejections end as `failed` with the mapped code. Retry is always explicit.
20. A send refused by the budget store or an exhausted budget keeps its outbox row `pending`. No request is sent, and the row is retried with backoff.
21. Budgets fail closed. An unreachable budget store refuses sends at the API boundary (503 `service_unavailable`) and defers Graph calls in the sender. Nothing is sent through (M2).
22. No automatic retry of `POST /messages`, media upload or the Embedded Signup exchange. Idempotent GETs (media metadata and download, template pages, health, profile) retry with bounded backoff and jitter.
23. Store first. Inbound messages are stored before the media copy and before the Instagram profile fetch. Neither failure rolls back the message.
24. WhatsApp inbound in P0: text, button and list replies, image, sticker, audio (voice notes included), video, document, location and contact cards are stored. Reaction, ephemeral and request_welcome are ignored. Flow responses, `order` and unknown types are `unsupported` placeholders.
25. WhatsApp outbound in P0: text, image, audio, video and document media, and APPROVED templates. Interactive buttons and lists wait for G16. Stickers, locations and contacts are not sent.
26. WhatsApp echoes (Business App coexistence) are not subscribed in P0, and coexistence is out of P0.
27. Instagram inbound in P0: text, echoes (stored as `native_echo`), unsend, postbacks, reads (which move status only after verification, G30), and image, audio, video and file media. Other types are placeholders.
28. Instagram outbound in P0: text and attachments only. Quick replies, templates, cards and reactions are not sent.
29. Instagram token refresh runs on a schedule. Refresh when the expiry is within 10 days and the last refresh was at least 24 h ago (Chatwoot's thresholds as defaults). An expired or failed refresh sets `reauthorization_required`. An empty token is never sent, and the old token is never reused silently.
30. Instagram error 190 sets `reauthorization_required` immediately.
31. Instagram OAuth state is a single-use nonce, stored as a hash on the pending connect row, bound to workspace and member, with a 15-minute expiry. No signing key is involved, and the app secret is never used for state.
32. Instagram reconnect: the new user id must equal the channel's `provider_identity_ref`; otherwise the attempt fails with `wrong account`.
33. WhatsApp has no token refresh. An authorisation error sets `reauthorization_required`, and the user reconnects. Inbound keeps being stored while reauthorisation is required.
34. Health results persist on the channel row. Risk states set `status = error` with a safe reason. Authorisation errors set `reauthorization_required`. Health state never lives in Redis.
35. Template sync is complete-or-fail, with 3 h staleness and up to 25 channels per run (Chatwoot's values). Status is compared case-insensitively and stored uppercase.
36. Connect order: the channel row (`connecting`) and its credential row exist before the app is subscribed to the WABA. The channel becomes `connected` only after a successful health read. A webhook arriving during signup is routed, not dropped.
37. Connect ticket: single-use, 10-minute expiry, bound to one attempt, stored as a hash, carried in the URL fragment. The Meta code exchange is never retried.
38. Origin check: exact `www.facebook.com`, or a `.facebook.com` suffix on a dot boundary (DEF-29).
39. Disconnect attempts the Meta-side unsubscribe with the decrypted token before the credential row is deleted. If Graph fails, the local disconnect still completes. A leftover subscription is harmless: a disconnected channel's webhooks return 200 and write nothing (§D2 step 4). SP-04 verifies the unsubscribe behaviour.
40. Tokens and secrets are never returned by any API, written to logs, or placed in payloads (DEF-30).
41. Outbound text is capped at 10,000 characters (02). Chatwoot's 150,000 is not used.
42. Graph version: one constant. The value is set by G22 (newest documented stable version at SP-02 start).
43. Private notes are never sent to a channel and never appear in customer exports.
44. Customer links are never automatic from Meta data. A phone match is a suggestion only.
45. Outbound text containing `{{` or `{%` is rejected with 422 `validation_failed` until Q-META-12 is decided.
46. Chatwoot's "Unknown (IG: id)" placeholder name is not stored. Display name stays null until the profile resolves (02, IG4).

## I. Open questions

Each question has a proposed default, which applies until it is decided.

- **Q-META-1 Instagram webhook signing secret.** Does Meta sign Instagram payloads with the same app secret as WhatsApp? Default: `META_APP_SECRET` for both. Add `INSTAGRAM_APP_ID` and `INSTAGRAM_APP_SECRET` only if SP-01 shows a separate secret. Closed by SP-01 (G2). Owner: engineering lead.
- **Q-META-2 Receiver response codes.** Does a 200 for an unknown identity stop Meta's retries, and what schedule applies to a 503? Default: 200 with no write for unknown identities; 503 for persistence failure; the channel row exists before subscription (§B9). Closed by SP-01 (G3). Owner: engineering lead.
- **Q-META-3 Instagram outbound media delivery.** Can Meta fetch private signed URLs (300 s TTL) in time, and does it cache them? Default: Instagram outbound attachments stay disabled in P0 unless SP-03 shows reliable fetch inside the TTL. A public-URL design needs a separate, owner-approved decision. Closed by SP-03 (G10). Owner: product and security. This is the top Meta technical risk.
- **Q-META-4 Graph budget store limits.** Is Redis the right budget store, and how long may a deferred send stay `pending`? Default: Redis, fail closed (M2). Deferred rows raise an alert on pending age and are not failed automatically until a limit is set. Closed by SP-02 load figures and PP-7. Owner: engineering lead.
- **Q-META-5 Resend after an ambiguous send.** May the user resend an `abandoned` message? Default: the UI offers "send again" with an explicit duplicate warning; there is no automatic resend. Revisit if Meta offers a client id, or echoes `biz_opaque_callback_data` on sends (G15). Closed by SP-02. Owner: product, who accepts the duplicate risk.
- **Q-META-7 Attachment storage adapter. [Answered]** S3-compatible adapter (Cloudflare R2 today), configured by `STORAGE_*` environment variables that the user will add. SP-05 checks private access, signed-URL behaviour and bucket CORS.
- **Q-META-8 Inbound attachment malware scanning.** Is a scan required before storage or sharing? Default: no scanner in P0. Inline preview and member sharing are blocked until a scanner is approved. Downloads use `Content-Disposition: attachment`. Owner: security lead.
- **Q-META-9 Retention periods.** Default: processed receipts 30 days; dead receipts 90 days; outbox `sent` 30 days, `abandoned` 90 days, `failed` until the user acts (02); messages until conversation deletion or erasure; attachments follow their message; unconsumed uploads removed after 24 h (02); audit 12 months; logs 30 days. Owner: product and legal.
- **Q-META-10 Health polling cadence.** How often is channel health read? Default: every 30 minutes per channel, with jitter and a per-run cap, within the M2 budgets. Chatwoot uses 6 h. Closed by SP-02 read-cost measurement and PP-7 tier figures. Owner: engineering lead.
- **Q-META-11 Data-deletion callback design.** What does the Meta-facing deletion callback do, and what does it return? Default: a SellerDesk-hosted endpoint verifies the signed request, queues erasure of that Meta user's data, and returns a confirmation code and a status URL. Content is confirmed against Meta's current rules. Closed by PP-4. Owner: legal and privacy owner.
- **Q-META-12 Liquid escaping approach.** How are `{{` and `{%` escaped in outbound text after variable expansion? Default: interim reject with 422 `validation_failed` until escaping after expansion is verified (SP-02). Owner: product and engineering lead.

## J. Verified claims (Chatwoot source)

Verified against the Chatwoot source in the earlier verification pass, with `Read` and `rg`. Paths are relative to `/Users/p0m072g/Documents/chatwoot/`. The current pass confirmed that every cited path exists and re-read the three ranges marked "re-read" below.

- The handshake reads `hub.verify_token` and `hub.challenge` with no `hub.mode` check. The WhatsApp token is compared with `==` (`app/controllers/concerns/meta_token_verify_concern.rb:9-17`; `app/controllers/webhooks/whatsapp_controller.rb:29-32`). Supports W1, DEF-23, DEF-24.
- WhatsApp fails open while `app_secret_pending?` (`app/controllers/webhooks/whatsapp_controller.rb:52-62`). Supports DEF-7.
- Instagram signature candidates are three global secrets: `INSTAGRAM_APP_SECRET`, `INSTAGRAM_UNIFIED_APP_SECRET`, `FB_APP_SECRET` (`app/controllers/webhooks/instagram_controller.rb:49-56`). Supports DEF-6, IG1.
- The status guard lets `failed` overwrite any state (`app/services/messages/status_update_service.rb:44`). Supports DEF-16.
- The window anchor is `incoming&.last` on conversation messages, and the clock is `created_at`. The window is 24 h, or 7 days with the Instagram flag (`app/services/conversations/message_window_service.rb:37,55-69`). Supports DEF-15, DEF-14.
- Instagram refresh: a 60-day code comment; 24 h and 10-day rules; `refresh_access_token` with `ig_refresh_token`; nil on expiry (`app/services/instagram/refresh_oauth_token_service.rb:2,24-29,40,43,52-55`). The lifetime is a comment only (G9). Supports IG7.
- Instagram profile errors: 190 auth, 230 drop, 9010 and 100 unknown contact (`app/services/instagram/message_text.rb:48,57,64,69`). Supports IG4.
- The Instagram test hook writes `Channel::Instagram.last`; sender `12334`, recipient `23245` (`app/services/instagram/test_event_service.rb:17,23`). Supports DEF-8.
- Graph versions are mixed per operation (`app/services/whatsapp/providers/whatsapp_cloud_service.rb:96,125,150`; `app/services/whatsapp/health_service.rb:18,46-47`; `app/services/whatsapp/media_upload_service.rb:8`). Supports DEF-5, M1.
- The Instagram send puts the access token in the query string (`app/services/instagram/send_on_instagram_service.rb:11-12`). Supports DEF-11.
- Dedupe uses `SET NX EX` with a 1-day TTL and no release path (`app/services/whatsapp/message_dedup_lock.rb:7,16-17`). Supports DEF-1.
- Instagram event job: lock 3 s, 3 attempts, then unlocked (`app/jobs/webhooks/instagram_events_job.rb:11,23`). WhatsApp event job: 20 attempts, 2 s, 30 s lock (`app/jobs/webhooks/whatsapp_events_job.rb:6,24`). Supports DEF-9.
- Template sync: 3 h staleness and a limit of 25 (`app/jobs/channels/whatsapp/templates_sync_scheduler_job.rb:8-9`; `lib/limits.rb:3`). Supports W14.
- Instagram reauthorisation threshold is 1 (`app/models/channel/instagram.rb:28`). Supports IG7.
- Instagram webhook: `object` is case-insensitive; echoes are delayed 2 s; render ok (`app/controllers/webhooks/instagram_controller.rb:8,14,19`). Instagram verify uses `secure_compare` (`:45`). Supports IG1, IG2.
- `SendReplyJob` runs on queue `high` with no `retry_on` (`app/jobs/send_reply_job.rb`). Supports DEF-4.
- Embedded Signup `FB.login` options and extras; origin check `endsWith('facebook.com')` (`app/javascript/dashboard/routes/dashboard/settings/inbox/channels/whatsapp/utils.js:96,130-136`). Supports §B9, DEF-29.
- Health fields read: `quality_rating`, `messaging_limit_tier`, `status`, `code_verification_status`, `name_status` (`app/services/whatsapp/health_service.rb:24-29`). Supports W15.
- The Instagram `instagram_id` unique index and validation (`app/models/channel/instagram.rb:18,34`). Supports §C1 uniqueness.
- Instagram wrong-account check on reconnect (`app/controllers/instagram/callbacks_controller.rb:138-142`; re-read). Supports §C1, decision 32.
- Re-read: `app/services/instagram/base_send_service.rb:13-15` (rescue that swallows send errors; DEF-3) and `app/services/instagram/base_message_text.rb:15-18` (reauthorisation flag drops inbound; DEF-32).

Partial: WhatsApp media upload rescues errors and returns nil, and the link escape hatch exists (`app/services/whatsapp/media_upload_service.rb:26,33`). The caller's link fallback (`app/services/whatsapp/providers/whatsapp_cloud_service.rb:188-195`) was not re-read.

Not re-read in the current pass: the other `[V]` claims above, which were verified in the earlier pass; all Meta facts (tagged `[verify]`); and the Chatwoot citations without a `[V]` tag, including DEF-2, DEF-12, DEF-13, DEF-17, DEF-19 to DEF-22, DEF-25 to DEF-27 and DEF-30 (marked "earlier analysis"). Treat these as leads to confirm before relying on them.
