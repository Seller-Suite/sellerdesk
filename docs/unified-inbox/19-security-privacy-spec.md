# 19 — Security, privacy and compliance specification (Unified Inbox)

> **Status: PLAN — specification; nothing implemented.** Requirements are proposals until the gates in doc 10 §5 and the ⚑ items in §11 are closed.
> **Binding inputs:** doc 10 (decision register D1–D24; spikes S1–S18) and doc 11 (§2 trust boundaries, §6 naming contract, §7 cross-cutting rules). Where this file differs, they win and the difference is listed in §11.2.
> **Evidence tags:** **[V]** verified by reading code or research notes, cited as `CW:` (Chatwoot checkout, `develop` @ 1d5c836c8f, v4.20.2 per doc 10) or `SD:` (SellerDesk repo). **[I]** inferred. **[S#]** depends on doc 10 spike S#. **[S-SEC-n]** proposed spike (§11.4). **[NR]** not run: nothing was installed, built, started, scanned or called. **[ENT — do not copy]** enterprise code, cited for licence or existence only.
> **⚑** needs counsel, legal or security sign-off. Nothing here is legal advice.
> **Owner phases:** FND foundations (D18) · EDGE Chatwoot host (doc 21) · ING webhook receiver (D5) · REC reconciler (D6) · SND send and window (D11, D14, D17) · CHN channel connect and provisioning (D3, D12) · ATT attachments (D13) · RT realtime (D7) · OPS runbooks · CI release gates (doc 20) · P1 after pilot.

## 0. Summary and conventions

1. **The SellerDesk API is open today.** No authentication, JWT check, tenancy, RLS or rate limit exists (`SD:apps/api/src/app.ts:14-19`; `SD:apps/api/src/middleware/` holds only `cors.ts` and `errorHandler.ts`). `GET /auth` returns up to 20 users' id, name, email and createdAt to anonymous callers (`SD:apps/api/src/modules/auth/authRoutes.ts:52`; `usersRepository.ts:18-19`; `modules/auth/constants.ts:1`). Release-blocking; closed first (D18.2; T02).
2. **Chatwoot's reachable surface is wider than D15 assumes.** The edge allows only the rules in §4.1. D15's `/webhooks/*` becomes two paths; `/api/*` and `/platform/*` become SellerDesk-egress-only (CCR-19-10).
3. **The Instagram landing is four dashboard paths, not one** (doc 03 §2 table, lines 132–135). Each is rewritten before the `/app/*` deny (E04).
4. **The strongest credentials are Chatwoot-side and lack a verified rotation path:** the service identity (`administrator`; reads webhook JSON and `provider_config`; T09) and the Platform app token (creates users, reads any permissible user's token, mints SSO links; T10; §5.7).
5. **Chatwoot fails open:** channel-token encryption without keys (`CW:config/application.rb:107-115`); unsigned WhatsApp payloads while the app secret is pending (doc 03 C7); Rack::Attack, production-only and IP-keyed. Chatwoot also never retries webhooks, so every rejected delivery is lost unless reconciliation covers it (§6.1).

**Conventions.** Names follow doc 11 §6. IDs: `T` threat (§2), `E` edge rule (§4.1), `K` configuration row (§4.2), `A` authorisation row (§3.3), `W` receiver step (§6.1), `AC` acceptance criterion, `Q` open question (§11.1), `CCR-19-nn` contract change request (§11.2), `AR` accepted risk (§11.3), `S-SEC-n` proposed spike (§11.4).

---

## 1. Assets, actors, trust boundaries and data classification

### 1.1 Actors

| Actor                       | Trust                                                       | Notes                                                                |
| --------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------- |
| Seller owner, admin, agent  | Authenticated (Supabase JWT); role from `workspace_members` | Matrix §3.3                                                          |
| Member of another workspace | Authenticated, hostile                                      | Main tenancy attacker (T01)                                          |
| Customer                    | Untrusted content; never authenticates                      | Can send `{{` in a display name, malicious files                     |
| Meta                        | Trusted sender of signed webhooks                           | Signature verified by Chatwoot (research 10 §6.2), not by SellerDesk |
| Chatwoot                    | Trusted engine holding most secrets; never retries          | Configured by SellerDesk in both directions                          |
| Operator or Chatwoot admin  | Trusted but audited (§9)                                    | Super Admin, DB, Redis, backups                                      |
| Internet; supply chain      | Hostile by assumption                                       | §4.3, §10.10                                                         |

### 1.2 Trust boundaries

Boundaries follow doc 11 §2 and add the controls that this document specifies.

| ID   | Boundary                            | Controls                                                                                   | Spec      |
| ---- | ----------------------------------- | ------------------------------------------------------------------------------------------ | --------- |
| TB1  | Client ⇄ API                        | Bearer JWT only, no cookies; membership per request                                        | §3        |
| TB2  | API ⇄ Postgres                      | DB role decision; `workspace_id` in every query; RLS on exposed schemas                    | §3.4      |
| TB3  | API ⇄ Chatwoot                      | Member or service token used only in the adapter; egress from allowlisted IPs; call budget | §4, §5    |
| TB4  | Chatwoot → receiver                 | HMAC over raw bytes; replay window; account match                                          | §6        |
| TB5  | Meta ⇄ Chatwoot                     | Meta signature checked by Chatwoot; app secret set first                                   | T14       |
| TB6  | Internet ⇄ Chatwoot host            | Edge allowlist; one public host equal to `FRONTEND_URL`                                    | §4.1, K01 |
| TB7  | Client ⇄ Realtime                   | Private topic; RLS on `realtime.messages`; ids-only hints                                  | T22       |
| TB8  | Client or API ⇄ Storage             | Private bucket; short-lived signed URLs; server-assigned keys                              | §7        |
| TB9  | API → third-party fetch             | Host allowlist; private-address block; redirect re-validation                              | §7; T17   |
| TB10 | Operator ⇄ Super Admin, Sidekiq Web | VPN or IP allowlist; MFA if available (S-SEC-3)                                            | T11       |

### 1.3 Data classification and handling

Classes: **R** restricted (secret, bearer credential, operator-only); **C** confidential (personal data, content, commerce references, audit); **I** internal (identifiers, statuses, counters); **P** public.

| Asset or data                                               | Class           | Stored                                        | Returned to client        | Logged               | Handling rule                                                                      |
| ----------------------------------------------------------- | --------------- | --------------------------------------------- | ------------------------- | -------------------- | ---------------------------------------------------------------------------------- |
| Member and service Chatwoot tokens                          | R               | `inbox_agent_identities.token_enc` (§5.2)     | Never                     | Never                | Adapter-only decrypt; rotate on revoke (§5.5); service token is administrator (Q8) |
| Platform app token                                          | R               | Secret manager and API env only               | Never                     | Never                | Not in DB or bundle (T10, T38)                                                     |
| Webhook secret; `webhook_key`                               | R               | `webhook_secret_enc`; `webhook_key`           | Never                     | Route template only  | The HMAC is the credential; the key only selects the row (§6.4)                    |
| `pubsub_token`; channel secrets in payloads                 | R               | Not persisted (W7)                            | Never                     | Never                | §6.3                                                                               |
| Meta app secrets; WhatsApp `api_key`; IG token              | R               | Chatwoot DB; SellerDesk memory during connect | Never                     | Never                | §5.6; manual connect holds the code exchange in memory only                        |
| `SUPABASE_SERVICE_ROLE_KEY`; `INBOX_SECRETS_ENCRYPTION_KEY` | R               | API environment; secret manager               | Never                     | Never                | Never `EXPO_PUBLIC_*` (T38); §5.1                                                  |
| User JWT                                                    | R (bearer)      | Client secure storage [I]; never server-side  | n/a                       | Never; never in URLs | §3.1                                                                               |
| Signed upload or download URL                               | R (short-lived) | Not stored                                    | Authorised member only    | Never                | TTL §7.4                                                                           |
| OAuth state; pending-connect nonce                          | R (single use)  | DB row with expiry                            | Nonce to signup page only | Never                | 15 minutes; single use (Q19)                                                       |
| Chatwoot installation (Super Admin, DB, Redis, backups)     | R               | Chatwoot host                                 | n/a                       | n/a                  | Operator-only (§9.4; T40, T45)                                                     |
| Message content; customer identifiers and notes             | C               | `inbox_messages`; `customers` family          | Members only              | Never                | Private notes staff-only (§8.6); never merge by name (D16)                         |
| Attachment bytes                                            | C               | Private bucket                                | Via signed URL            | Never                | §7                                                                                 |
| Member name; internal alias                                 | C               | `workspace_members`; Chatwoot user            | Name yes; alias never     | Never                | Alias uses a reserved non-routable domain [I]                                      |
| Commerce references                                         | C               | `conversation_timeline_events`                | Members                   | Never                | Inbox stores refs, not commerce data                                               |
| Audit events                                                | C               | `audit_events` (CCR-19-04)                    | Owner, admin              | n/a                  | Ids and enums only                                                                 |
| `display_id`, global message ids, `contact_inbox` ids       | I               | `provider_*_ref`                              | Never (doc 11 §6.1)       | Opaque refs only     | T24                                                                                |
| Statuses, counters, reason codes, logs, metrics             | I               | Projection; log and metric stores             | Where DTO allows          | Yes                  | Allowlist §8.2; no PII                                                             |
| `EXPO_PUBLIC_*` values                                      | P               | Client bundle                                 | Yes                       | n/a                  | Identifiers only (e.g. `EXPO_PUBLIC_META_APP_ID`)                                  |

Handling rules: no secret in git, docs, fixtures or `.env*` values (`.env.example` holds names only; AGENTS §10.4). New env names go to `turbo.json` `globalEnv` first (doc 06 §5.3). The Expo client gets no server secret. Client persistence of inbox data is off by default and cleared on logout and workspace switch (doc 11 §6.8); no persisted cache holds signed URLs.

---

## 2. Threat model

**Method.** STRIDE per trust boundary (§1.2). Impact: **H** cross-tenant or credential exposure; **M** single-tenant data or integrity; **L** availability or noise.

### 2.1 Current SellerDesk exposure (verified; closed by FND before any inbox route)

| ID  | Finding                                                                                                    | Evidence                                                                                                   | Disposition                  |
| --- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------- |
| C-1 | No authentication on any route                                                                             | `SD:apps/api/src/app.ts:14-19`                                                                             | requireAuth (§3.1)           |
| C-2 | `GET /auth` lists up to 20 users' id, name, email, createdAt                                               | `SD:apps/api/src/modules/auth/authRoutes.ts:52`; `usersRepository.ts:18-19`; `modules/auth/constants.ts:1` | Remove (T02)                 |
| C-3 | `POST /auth` creates users unauthenticated; duplicate returns 409 `email_taken`                            | `authRoutes.ts:12-50`, `:44-45`                                                                            | Remove or make neutral (T03) |
| C-4 | No `workspace_id`, RLS or JWT library                                                                      | `SD:packages/database/src/schema/users.ts`; doc 06 §5.3                                                    | FND (D18)                    |
| C-5 | No rate limiting; CORS allows `Content-Type` only, methods GET, POST, OPTIONS; default origin is localhost | `SD:apps/api/src/middleware/cors.ts:6-7`; `SD:apps/api/src/env.ts:6`                                       | T33, T34                     |
| C-6 | Body limit only on `POST /auth` (10 KiB); no authorisation tests                                           | `authRoutes.ts:14-21`; doc 06 §5.3                                                                         | Per-route limits; §10.2      |
| C-7 | Unhandled errors return generic 500 and log `error.name`; `HTTPException` messages returned verbatim       | `SD:apps/api/src/middleware/errorHandler.ts:4-11`                                                          | Review new messages (§10.3)  |

### 2.2 Threat table

Columns: **ID** · **STRIDE** · **Threat → impact** · **Mitigation** · **Verification (§10)** · **Owner**.

| ID  | STRIDE | Threat → impact                                                                                                                                                                                                                                                            | Mitigation                                                                                                                                                                                                                                         | Verification                                                         | Owner      |
| --- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------- |
| T01 | I, E   | Path ids without a membership check, or a query without `workspace_id` → cross-tenant read or write (H)                                                                                                                                                                    | requireWorkspace on every route (§3.2); repositories take `workspaceId` (doc 11 §7.1); RLS deny-all; DB role decision (§3.4)                                                                                                                       | §10.1 (release-blocking)                                             | FND        |
| T02 | I      | Anonymous `GET /auth` discloses user id, name and email (H)                                                                                                                                                                                                                | Remove route and client caller; no shared deploy until removed                                                                                                                                                                                     | §10.3: anonymous → 404                                               | FND, first |
| T03 | I, S   | `POST /auth` unauthenticated; 409 enumerates emails; no throttle (M)                                                                                                                                                                                                       | Remove (T02); if kept, identical response and rate limit                                                                                                                                                                                           | §10.3                                                                | FND        |
| T04 | S, E   | No authentication or JWT check on any route (H)                                                                                                                                                                                                                            | requireAuth with JWKS; fail closed (§3.1)                                                                                                                                                                                                          | §10.3: §6.4 routes → 401                                             | FND        |
| T05 | S, T   | Forged Chatwoot webhook creates fake conversations, needs-action or statuses (M)                                                                                                                                                                                           | HMAC over raw bytes; constant-time compare; unknown key → 404; `account.id` match; tenant never from payload (D5.1–5.3)                                                                                                                            | §10.4                                                                | ING        |
| T06 | R, T   | Replayed valid webhook re-applies old state (L: monotonic, idempotent handlers)                                                                                                                                                                                            | 300 s window (`INBOX_WEBHOOK_REPLAY_WINDOW_SECONDS`); idempotency keys (doc 11 §6.9); rank rules (D5.7)                                                                                                                                            | §10.4                                                                | ING        |
| T07 | I      | Payload secrets persisted or logged: `pubsub_token` [S1]; channel secrets in `inbox_*` if flag set [S2]; webhook secret in Sidekiq arguments (doc 02 §7.11) (H)                                                                                                            | Seven events only (D5.8); `ENABLE_INBOX_EVENTS` unset (K06); redact before persistence (W7); no payload logs; Chatwoot Redis auth and TLS (K12)                                                                                                    | §10.8 canaries; S1, S2                                               | ING, EDGE  |
| T08 | E, I   | Stolen member token: one token spans every account of that user; `agent` role can still merge contacts, delete messages and edit canned responses, which Chatwoot does not police (doc 04 §2.7) (H)                                                                        | One Chatwoot user per (workspace, member), role `agent`, one account per user (D3); token never returned or logged; SellerDesk RBAC (§3.3); runbook §5.5                                                                                           | §10.8 provisioning; revoke test                                      | CHN        |
| T09 | I, E   | Service identity (`administrator`) reads webhook JSON with secret and inbox `provider_config` (WhatsApp `api_key`, `app_secret`) (doc 03 §0 item 6) (H)                                                                                                                    | Service token only in `integrations/chatwoot/**`; mappers whitelist fields; `provider_config` never mapped; Q8                                                                                                                                     | §10.8: mapped output has no `provider_config`                        | CHN        |
| T10 | E, I   | Platform app token creates and deletes accounts and users, reads any permissible user's token (P7, P10), mints SSO links (P11), changes memberships (P12, P14) (H)                                                                                                         | Secret manager; read only by API process; `/platform/*` allowlisted (E07); not in client code; usage metrics; rotation open (§5.7, Q6)                                                                                                             | §10.8 CI guard                                                       | EDGE, FND  |
| T11 | I, E   | Super Admin reachable: plaintext `AccessToken` (`CW:config/routes.rb:842`), `platform_apps` (`:847`), unencrypted `installation_configs` (`:843`), impersonation (`:835`) (H). Sign-in (`/auth/*`, E11) and dashboard (`/app/*`, E10) add credential-stuffing exposure (M) | Edge deny (E10–E12); VPN or IP allowlist; Devise throttles, production only (research 10 §6.3); super-admin MFA (S-SEC-3); named accounts; impersonation review (§9.4)                                                                             | §10.5                                                                | EDGE       |
| T12 | E      | Onboarding open until Redis flag `CHATWOOT_INSTALLATION_ONBOARDING` is cleared; the runner bootstrap does not clear it (doc 01 §6.7; `CW:config/routes.rb:870-873`) → first super admin on a half-bootstrapped install (H)                                                 | Edge deny (E13); clear the flag as a named bootstrap step                                                                                                                                                                                          | §10.5 after bootstrap                                                | EDGE       |
| T13 | I      | ActionCable: request forgery protection disabled (`CW:config/initializers/cors.rb:35`), `allowed_request_origins` commented out (`:31`); subscriptions keyed on `pubsub_token` with no connection auth (doc 02 §7.11) (M)                                                  | Deny `/cable` (E14) [S-SEC-6]; keep `pubsub_token` redacted (T07)                                                                                                                                                                                  | §10.5                                                                | EDGE       |
| T14 | S, T   | Unsigned WhatsApp events accepted while `app_secret_pending?` (doc 03 C7) → fake messages and statuses (M)                                                                                                                                                                 | `WHATSAPP_APP_SECRET` set before the first channel (K14); never send `provider_config.source` (D12; S5); unsigned POST rejected once set                                                                                                           | §10.5; S5                                                            | EDGE, CHN  |
| T15 | S, E   | Instagram OAuth state is an HS256 JWT with 15-minute life, not bound to a session or single use (doc 03:123); landing is unauthenticated → attach a victim's account to an attacker's workspace (H). Deep links can be intercepted and carry codes (M)                     | Server-side pending-connect record (workspace, member, nonce; single use; 15 min); landing ignores URL ids; fixed redirects (E04); installation-wide uniqueness (doc 03 §2.10) → `provider_rejected`; HTTPS app links; no codes in persistent URLs | §10.2, §10.4: landing without record creates nothing; reuse rejected | CHN        |
| T16 | I, S   | Global `SAFE_FETCH_ALLOW_PRIVATE_NETWORK` lets every SafeFetch caller reach private addresses (doc 01 §6.5) (M)                                                                                                                                                            | Off in shared environments (K09); receiver URL is `PUBLIC_API_URL` over HTTPS; dev uses a tunnel                                                                                                                                                   | §10.5                                                                | EDGE       |
| T17 | S, I   | Copier fetches URLs from payloads (Chatwoot blob, expiring Meta CDN) → internal reads; Chatwoot token sent to a third party after a redirect (H)                                                                                                                           | Host allowlist (`CHATWOOT_BASE_URL` host plus CDN patterns, CCR-19-06); block private, loopback, link-local and metadata addresses; re-validate every redirect; auth header only to Chatwoot host; byte cap while streaming                        | §10.6                                                                | ATT        |
| T18 | T, I   | Declared MIME differs from bytes; SVG or HTML served inline → stored XSS; executables or archives; oversize uploads (cost, memory). Chatwoot checks size and type only for the web widget (doc 03:402) (M)                                                                 | Magic-byte check at upload and on the stored object (§7.2); allowlist; `attachment` disposition for SVG, HTML, unknown; `nosniff`; per-channel caps; scanning decision Q10                                                                         | §10.6                                                                | ATT        |
| T19 | I      | Signed-URL leakage via logs, referrers, caches, error text or projections (M)                                                                                                                                                                                              | TTL 300 s (Q14); issued after membership check; `Cache-Control: no-store`; only `storage_path` stored                                                                                                                                              | §10.6                                                                | ATT        |
| T20 | D      | Hub ping discloses installation host, version and edition; push payloads relayed when `ENABLE_PUSH_RELAY_SERVER` is true (doc 01 §5.4; research 10 §5.2). Chatwoot email carries previews and `/app/*` links (doc 03 §8.5) (L)                                             | `DISABLE_TELEMETRY=true`; push relay off (K07, K09); SMTP sink; identity notifications off (D3); AR-1                                                                                                                                              | §4.2                                                                 | OPS        |
| T21 | I      | Realtime broadcast carries content or PII (H)                                                                                                                                                                                                                              | Hints carry ids, versions and enums only (doc 11 §6.7; CCR-19-15); private topic; RLS on `realtime.messages`                                                                                                                                       | §10.9 payload schema                                                 | RT         |
| T22 | I, E   | Removed member keeps a live subscription or cached data (M)                                                                                                                                                                                                                | RLS on new subscriptions; short JWT (S-SEC-2); membership re-read per request (§3.2); cache cleared on logout                                                                                                                                      | §10.9                                                                | RT         |
| T23 | S, E   | Member with stale session continues to send after removal (M)                                                                                                                                                                                                              | Membership read per request; identity revoked in SellerDesk before Chatwoot removal (§5.5)                                                                                                                                                         | §10.2 mid-session                                                    | FND, CHN   |
| T24 | I      | Sequential or provider ids enumerate resources (L)                                                                                                                                                                                                                         | DTOs never carry `provider_*_ref` (doc 11 §6.1); uuids; uniform 404; opaque cursors (doc 11 §7.3)                                                                                                                                                  | §10.1 DTO snapshot                                                   | ING, FND   |
| T25 | I      | PII or content in logs, metrics, error reports or job arguments: phone, email, handle, body, tokens, raw body, search text, webhook path with key (C)                                                                                                                      | Field allowlist (§8.2; doc 11 §6.11); route templates; no body logs; bounded metric labels                                                                                                                                                         | §8.2; §10.8                                                          | All        |
| T26 | D, I   | Send abuse: spam on WhatsApp numbers or IG accounts; compromised member floods sends (H, channel-level)                                                                                                                                                                    | Budgets per member and workspace (CCR-19-06); window rule (T27); approved templates only (D17); no bulk route in P0 (doc 10 §4); `rate_limited` 429                                                                                                | §10.7                                                                | SND        |
| T27 | I, S   | Instagram 24-hour window not enforced by Chatwoot; WhatsApp enforcement is asynchronous (doc 10 D11) (M)                                                                                                                                                                   | Window computed server-side before the Chatwoot call, with margin; no client clock authority (doc 11 §7.4)                                                                                                                                         | §10.7 boundaries                                                     | SND        |
| T28 | D      | `RACK_ATTACK_ALLOWED_IPS` removes Chatwoot's per-IP throttle for SellerDesk; `remote_ip` may be the load balancer (no `trusted_proxies` config; research 10 §6.5) → runaway loop floods Chatwoot (M)                                                                       | Exact egress IPs only; verify `remote_ip` in staging [S8]; SellerDesk budgets (D6)                                                                                                                                                                 | §10.7                                                                | EDGE       |
| T29 | T      | Liquid injection: `{{` or `{%` in seller or customer text (including display names) rendered by Chatwoot on every outgoing message (doc 10 D14; doc 02 §6.6) (M)                                                                                                           | Expand SellerDesk variables first, then escape `{{` and `{%` in the final text, including template parameters (S16)                                                                                                                                | §10.8 fixture                                                        | SND        |
| T30 | D      | Token expiry causes silent inbound loss: flagged channels drop inbound; IG `expires_at` hidden; error 190 disconnects; manual v2 failure unflagged (doc 03 §3.4, §8.3–8.6) (M)                                                                                             | WhatsApp health reads; reconciler gap detection; `reauthorization_required` and an `expires_at` estimate exposed as channel status                                                                                                                 | §10.7; S6                                                            | CHN, REC   |
| T31 | I, T   | Customers merged by name or weak identifiers; private notes sent to a channel by a path that ignores the flag (M)                                                                                                                                                          | Link only by `contact_inbox` ref or explicit seller action (D16); channel send rejects `private`; UI separates notes (AGENTS §7)                                                                                                                   | §10.1, §10.8                                                         | ING, SND   |
| T32 | T, E   | Canned-response writes, label writes, message delete and contact merge have no Chatwoot policy (doc 04 §2.7) (M)                                                                                                                                                           | SellerDesk RBAC (A16, A24); merge and delete not exposed in P0; audit                                                                                                                                                                              | §10.2                                                                | FND, SND   |
| T33 | S, T   | CORS and CSRF. Narrow today; a future cookie or wildcard origin would widen reads (M)                                                                                                                                                                                      | Bearer-only; explicit origins, never `*`; add PUT, PATCH, DELETE and `Authorization` deliberately; no credentials with wildcard                                                                                                                    | §10.3 preflight                                                      | FND        |
| T34 | D      | No rate limiting on the SellerDesk API (C-5) → auth abuse and send flooding (M)                                                                                                                                                                                            | Per-IP limits on auth-adjacent routes and receiver; per-user and per-workspace send budgets; 429                                                                                                                                                   | §10.7                                                                | FND, ING   |
| T35 | I, E   | Misconfiguration: `CORS_ORIGIN` defaults to localhost; Chatwoot keys absent; `FORCE_SSL` false; `POSTGRES_*` fallbacks; `REDIS_OPENSSL_VERIFY_MODE=none` (doc 01 §6.2–6.3) (H)                                                                                             | Production env schema fails on defaults; §4.2 signed off per environment                                                                                                                                                                           | §10.5; env-schema test                                               | FND, EDGE  |
| T36 | I      | Chatwoot backups hold plaintext `installation_configs` and `AccessToken` (doc 01 §6.3) (H)                                                                                                                                                                                 | Encrypted backups; keys held apart; restricted restore; rotate after exposure (§5)                                                                                                                                                                 | Restore drill                                                        | OPS        |
| T37 | I, E   | Supabase anon key ships to clients; inbox or customer tables in an exposed schema without RLS are readable through PostgREST [NR] (H)                                                                                                                                      | RLS on, deny-all for `anon` and `authenticated` on every inbox, customer, workspace and member table; clients use API only                                                                                                                         | §10.3 (release-blocking)                                             | FND        |
| T38 | I      | Service-role key bypasses RLS; if it reaches the bundle or logs, every tenant is readable (H)                                                                                                                                                                              | Server env only; CI bundle scan; gitleaks (`SD:.github/workflows/ci.yml:139-157`)                                                                                                                                                                  | §10.10                                                               | FND        |
| T39 | T, E   | Chatwoot image provenance: `chatwoot/chatwoot:latest` is EE (doc 10 D2); CE tags come from a stripped tree (`CW:.github/workflows/publish_foss_docker.yml:46-61`); base images pinned by tag (`CW:docker/Dockerfile:2,13`) (H)                                             | CE tag pinned by digest; S17; no `enterprise/` in image; no `latest` (§4.3)                                                                                                                                                                        | §10.10                                                               | OPS        |
| T40 | R      | Operator use of Chatwoot admin tokens or Super Admin without a trail; OSS keeps no configuration audit except impersonation (research 10 §6.6) (M)                                                                                                                         | Operator log outside Chatwoot (§9.4); SellerDesk audit (§9.1)                                                                                                                                                                                      | §9 drill                                                             | OPS        |
| T41 | D      | A compromised workspace cannot be stopped quickly: `INBOX_ENABLED_WORKSPACES` is global only (M)                                                                                                                                                                           | Per-workspace disable (CCR-19-05) plus global list; semantics §9.2                                                                                                                                                                                 | §10.12                                                               | OPS        |
| T42 | I, E   | Platform-created users need a password (P6); SSO links exist (P11) → dashboard access by a leaked password or link (M)                                                                                                                                                     | Random password of 32+ bytes, never stored or logged; never call P11; `/auth` and `/app` denied                                                                                                                                                    | §10.8                                                                | CHN        |
| T43 | T      | Dependency compromise. SellerDesk CI runs `pnpm audit:dependencies`, which is `pnpm audit --audit-level moderate` (`SD:.github/workflows/ci.yml:57-58`; `SD:package.json:34`), dependency review and gitleaks; no SAST or container scan in `SD:.github/` [V grep] (M)     | Gates in §10.10                                                                                                                                                                                                                                    | §10.10                                                               | CI         |
| T44 | T      | Chatwoot upgrade changes payloads, redaction, subscriptions or edition (doc 10 D22) (M)                                                                                                                                                                                    | Digest pin; upgrade contract suite (§4.3)                                                                                                                                                                                                          | §4.3 gate                                                            | CI         |
| T45 | I, S   | Chatwoot admin or platform credentials stored in a backup, paste or log (H)                                                                                                                                                                                                | Runbook §5.5 and §5.7; backups encrypted (T36)                                                                                                                                                                                                     | §9 drill                                                             | OPS        |
| T46 | T      | Liquid or template text from the customer rendered as seller content (M)                                                                                                                                                                                                   | Same as T29: escape on the final expanded text                                                                                                                                                                                                     | §10.8                                                                | SND        |
| T47 | R      | Chatwoot-side record of a send is disputed (M)                                                                                                                                                                                                                             | Audit `message.sent` with member id, window state and Chatwoot message id (§9.1)                                                                                                                                                                   | §10.8                                                                | SND        |
| T48 | I      | Outbound blob URLs are public so Meta can fetch them (E08); anyone holding a leaked or long-lived blob URL can read that attachment (M)                                                                                                                                    | Expiry on the pinned tag verified (no override found in `CW:config/`, `app/`, `lib/`; the Rails default applies [I]); E08 limited to signed blob routes; SellerDesk never stores or logs these URLs (T19)                                          | §10.5 probe; S-SEC-6                                                 | ATT, EDGE  |

---

## 3. Authentication and authorisation

### 3.1 Request authentication

- Verify the Supabase access token on every route except `GET /health`, the Chatwoot receiver (HMAC, §6) and the Instagram landing (pending-connect nonce, T15).
- Key source: `SUPABASE_JWKS_URL`, or derived from `SUPABASE_URL` (doc 11 §6.10).
- Checks: `Authorization: Bearer` only, never a query string; asymmetric algorithms from an allowlist confirmed against the project's tokens [NR]; reject `none` and HS256 unless explicitly configured [I]; `iss` is the project issuer; `aud` is `authenticated`; `exp` required; `sub` maps to `workspace_members.user_id`; 60 s skew [I].
- Unknown `kid`: refresh JWKS once, then 401. JWKS unreachable: fail closed; response code Q20. Token values, claims and `sub` are never logged.

```text
sketch — request pipeline
1 requireAuth: verify JWT; ctx.userId = sub                   -> 401 unauthorized
2 requireWorkspace(workspaceId): membership row               -> 404 workspace_not_found (no row)
3 requireRole(minRole) on writes                              -> 403 forbidden (row exists, role too low)
4 handler: every repository call receives workspaceId and userId
```

### 3.2 Membership and cross-tenant responses

- Membership and role are read on every request, with no cross-request cache (T22, T23).
- Non-member or missing workspace: **404 `workspace_not_found`**, identical body. Member with too low a role: **403 `forbidden`**.
- Foreign conversation, channel or attachment: **404** `conversation_not_found`, `channel_not_found` or `attachment_not_found`. Foreign ids must not be inferable from status or timing [I].
- Doc 11 §6.5 says `forbidden` means "not a member / role too low" and also that cross-workspace returns 404 (CCR-19-02).

### 3.3 Role matrix

Roles: `owner`, `admin`, `agent` (doc 11 §6.3). ✓ allowed; ✗ 403; non-members get 404 on every row; no token gets 401. Tested table-driven (§10.2).

| ID  | Route or action (doc 11 ref)                                                                            | owner            | admin              | agent            | Notes                                                       |
| --- | ------------------------------------------------------------------------------------------------------- | ---------------- | ------------------ | ---------------- | ----------------------------------------------------------- |
| A01 | List, counts, detail, timeline (`GET …/conversations…`, `…/counts`)                                     | ✓                | ✓                  | ✓                | P0: all members see all channels (Q7)                       |
| A02 | Send text, media or template (`POST …/messages`)                                                        | ✓                | ✓                  | ✓                | Window and approved-template rules (T27); `private` refused |
| A03 | Retry failed send (`…/messages/:messageId/retry`)                                                       | ✓                | ✓                  | own sends        | Q11                                                         |
| A04 | Read, unread, resolve or reopen, needs-action flag (`…/read`, `…/unread`, `…/status`, `…/needs-action`) | ✓                | ✓                  | ✓                | Read cursor is the caller's row only (D8); snooze is P1     |
| A05 | Assign, priority, labels (`PUT …/assignee`, `…/priority`, `…/labels`)                                   | ✓                | ✓                  | ⚑ self-assign    | P1                                                          |
| A06 | Customer panel read (`GET …/customer`)                                                                  | ✓                | ✓                  | ✓                | `CustomerSummary` only                                      |
| A07 | Customer edit (CCR-19-01)                                                                               | ✓                | ✓                  | ✓                | Audit `customer.updated`                                    |
| A08 | Customer erasure (CCR-19-01, CCR-19-09)                                                                 | ✓                | ✓                  | ✗                | ⚑ Q12; §8.4                                                 |
| A09 | Attachment upload URL (`POST …/attachments/uploads`)                                                    | ✓                | ✓                  | ✓                | Size and type at request (§7.2)                             |
| A10 | Attachment download URL (`GET …/attachments/:attachmentId/url`)                                         | ✓                | ✓                  | ✓                | Conversation check first                                    |
| A11 | Channel list and health (`GET …/channels`, `…/health`)                                                  | ✓                | ✓                  | ✓                | Status and display handle only                              |
| A12 | Channel connect start and complete (`…/whatsapp/connect`, `…/complete`, `…/instagram/connect`)          | ✓                | ✓                  | ✗                | Pending-connect bound (T15)                                 |
| A13 | Channel disconnect (`DELETE …/channels/:channelId`)                                                     | ✓                | ✓                  | ✗                | Audit                                                       |
| A14 | Templates read (`GET …/templates`)                                                                      | ✓                | ✓                  | ✓                | APPROVED only (D17)                                         |
| A15 | Quick replies read; write (`POST`, `PATCH`, `DELETE`)                                                   | read ✓ / write ✓ | read ✓ / write ✓   | read ✓ / write ✗ | Write per doc 11 §7.2; Chatwoot has no policy (D17)         |
| A16 | Canned-response or contact-merge or message-delete via Chatwoot (not exposed in P0)                     | ✗                | ✗                  | ✗                | T32; any future route admin-only                            |
| A17 | Provision (`POST …/inbox/setup`)                                                                        | ✓                | ✓                  | ✗                | Idempotent (doc 11 §4 F7)                                   |
| A18 | Membership invite, revoke (CCR-19-07); role change                                                      | ✓ (incl. role)   | ✓ (no role change) | ✗                | Role change owner-only ⚑                                    |
| A19 | Resync conversation (doc 11 §8)                                                                         | ✓                | ✓                  | ✗                | Audit                                                       |
| A20 | Read audit events (CCR-19-04)                                                                           | ✓                | ✓                  | ✗                | Read-only                                                   |
| A21 | Per-workspace disable; global kill switch (CCR-19-05)                                                   | operator         | operator           | operator         | Not a workspace role (§9.2)                                 |
| A22 | Receiver `POST /webhooks/chatwoot/:webhookKey`                                                          | —                | —                  | —                | Unauthenticated; HMAC (§6)                                  |
| A23 | Instagram landing (`GET /integrations/chatwoot/instagram/landing`)                                      | —                | —                  | —                | Pending-connect nonce (T15)                                 |
| A24 | Workspace delete                                                                                        | ✓                | ✗                  | ✗                | ⚑ §8.4                                                      |

### 3.4 Service-role key, DB role and RLS

| Topic               | Decision                                                                                                                                                                                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Service-role key    | Server env only; used for server-side Storage signing and any server publish [NR]. Never `EXPO_PUBLIC_*`, never logged, bundle-scanned (T38).                                                                                                                           |
| DB role for the API | **FND decision (D18.5).** Option A (preferred if Supabase allows [NR]): dedicated non-superuser role, `NOBYPASSRLS`, least-privilege grants. Option B: a role that bypasses RLS. Either way every repository query carries `workspace_id` (AGENTS §4; doc 11 §7.1). Q9. |
| RLS                 | Enabled on every table in an exposed schema; deny-all for `anon` and `authenticated`. All reads and writes go through Hono (D7, D13).                                                                                                                                   |
| Realtime            | Topic `workspace:{workspaceId}:inbox`; the `realtime.messages` policy admits a subscriber only if the JWT `sub` is a member of the workspace in the topic (policy sketch, not SQL).                                                                                     |
| Storage             | Bucket private; no client policies; API assigns keys and issues signed URLs after the membership check (§7.4).                                                                                                                                                          |

### 3.5 Acceptance criteria

- **AC-A1** Every §6.4 route returns 401 without a valid token, except the three unscoped routes.
- **AC-A2** Every workspace-scoped route returns 404 for a non-member, with the same body as a missing workspace.
- **AC-A3** The §3.3 matrix passes table-driven, including downgrade and removal mid-session.
- **AC-A4** Anonymous and authenticated direct REST calls to inbox, customer, workspace and member tables return no rows (T37).
- **AC-A5** Handlers never read `workspaceId` from body or query when a path parameter exists.

---

## 4. Chatwoot hardening checklist

### 4.1 Edge rules (single public host)

Paths are verified in `CW:config/routes.rb`. Items tagged [I] are framework defaults until `bin/rails routes` runs on the pinned tag (S-SEC-6).

| ID  | Path                                                                                                                                                                                                                          | Verified at                                                                                           | Disposition                                    | Notes                                                                                                                                                                                                                                                      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E01 | `GET`, `POST /webhooks/whatsapp/:phone_number`                                                                                                                                                                                | `routes.rb:758-759`                                                                                   | ALLOW, public                                  | Meta → Chatwoot (T14)                                                                                                                                                                                                                                      |
| E02 | `GET`, `POST /webhooks/instagram`                                                                                                                                                                                             | `routes.rb:760-761`                                                                                   | ALLOW, public                                  | Meta → Chatwoot                                                                                                                                                                                                                                            |
| E03 | `GET /instagram/callback`                                                                                                                                                                                                     | `routes.rb:799`                                                                                       | ALLOW, public                                  | OAuth return; state bound (T15)                                                                                                                                                                                                                            |
| E04 | Instagram landing, four exact paths: `/app/accounts/:account_id/settings/inboxes/new/instagram`; `…/onboarding/inbox-setup`; `…/settings/inboxes/:inbox_id`; `…/settings/inboxes/new/:inbox_id/agents`                        | `routes.rb:27`, `:36`, `:33`, `:31`; doc 03 §2 table, lines 132–135                                   | REWRITE, 302 to SellerDesk landing; before E10 | Exact match only; no wildcard (CCR-19-10)                                                                                                                                                                                                                  |
| E05 | `GET /health`                                                                                                                                                                                                                 | `routes.rb:45`                                                                                        | ALLOW from load balancer and monitoring        | Liveness only (doc 01 §6.8)                                                                                                                                                                                                                                |
| E06 | `/api/*` (includes `/api/v1/accounts/*`, `/api/v1/profile/*`)                                                                                                                                                                 | `routes.rb:47-48`                                                                                     | ALLOW from SellerDesk egress IPs only          | `ENABLE_API_CORS` off (K08)                                                                                                                                                                                                                                |
| E07 | `/platform/*`                                                                                                                                                                                                                 | `routes.rb:679-701`                                                                                   | ALLOW from SellerDesk egress IPs only          | Master credential path (T10)                                                                                                                                                                                                                               |
| E08 | Signed ActiveStorage blob routes `/rails/active_storage/*` (blob redirect and proxy)                                                                                                                                          | [I] framework default; S-SEC-6                                                                        | ALLOW, public                                  | Meta fetches these links for Instagram outbound media (`CW:app/services/instagram/base_send_service.rb:49`) and for the WhatsApp fallback (`CW:app/services/whatsapp/providers/whatsapp_cloud_service.rb:190`); the signature is the only credential (T48) |
| E09 | `/robots.txt`                                                                                                                                                                                                                 | `routes.rb:46`                                                                                        | ALLOW                                          | Harmless                                                                                                                                                                                                                                                   |
| E10 | `/app`, `/app/*` (remaining dashboard)                                                                                                                                                                                        | `routes.rb:19-42`                                                                                     | DENY (404)                                     | After E04                                                                                                                                                                                                                                                  |
| E11 | `/auth/*` (devise_token_auth sign-in, password, token validation); `POST /resend_confirmation`                                                                                                                                | `routes.rb:3-11`                                                                                      | DENY (404)                                     | T11                                                                                                                                                                                                                                                        |
| E12 | `/super_admin/*`, `/monitoring/sidekiq`                                                                                                                                                                                       | `routes.rb:815-868` (Sidekiq `:866`)                                                                  | DENY from public; operator VPN or IP list only | T11                                                                                                                                                                                                                                                        |
| E13 | `/installation/*`                                                                                                                                                                                                             | `routes.rb:870-873`                                                                                   | DENY; operator IP during bootstrap, then DENY  | T12                                                                                                                                                                                                                                                        |
| E14 | `/cable`                                                                                                                                                                                                                      | [I] Rails default mount; `CW:config/initializers/cors.rb:35`                                          | DENY                                           | T13; S-SEC-6                                                                                                                                                                                                                                               |
| E15 | `/public/api/*`; `/hc/*`; `/widget`; `/survey/*`; `/slack_uploads`; `/bot`                                                                                                                                                    | `routes.rb:38-42`, `:705` ff., `:729-740`, `:752`; `CW:config/initializers/cors.rb:8` (`origins '*'`) | DENY                                           | Not used (doc 04 §2.8)                                                                                                                                                                                                                                     |
| E16 | Other webhooks and callbacks: `/webhooks/twitter`, `/line/*`, `/telegram/*`, `/sms/*`, `/tiktok`, `/shopify*`, `/stripe_app`; OAuth callbacks for twitter, stripe, linear, shopify, twilio, microsoft, google, tiktok, notion | `routes.rb:753-801`                                                                                   | DENY                                           | SMS and Telegram have no signature check (research 10 §6.2)                                                                                                                                                                                                |
| E17 | `/captain/*`; `/.well-known/*`; `/swagger*`; `/packs/*`, `/audio/*`; `/rails/*` other than E08; `/widget_tests`                                                                                                               | `routes.rb:21`, `:805-808`, `:877-878`, `:882`; `cors.rb:9-10`                                        | DENY                                           | Not in scope; dashboard assets not needed                                                                                                                                                                                                                  |
| E18 | Everything else                                                                                                                                                                                                               | —                                                                                                     | DENY (default)                                 | Default-deny                                                                                                                                                                                                                                               |

Order: E01–E05 (exact allow or rewrite) → E06–E08 (E06–E07 IP allowlist; E08 public signed blobs) → E10–E17 (deny) → E18. Denied paths return 404 so responses do not reveal admin surfaces [I].

`CW_API_ONLY_SERVER=true` removes the dashboard routes (`CW:config/routes.rb:14-17`) but sets CORS origin `*` on every path (`CW:config/initializers/cors.rb:14-16`). Evaluate it only as defence in depth (Q15). The edge stays primary.

### 4.2 Configuration checklist

| ID  | Setting                                                                                | Required                                                                                                                                              | Evidence                                                              | Verify              |
| --- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------- |
| K01 | `FRONTEND_URL`                                                                         | One public HTTPS host, used for Meta webhook override, OAuth redirects and mail links; changing it requires `register_webhook` on each WhatsApp inbox | doc 03:97; doc 01 §6.1                                                | §10.5               |
| K02 | TLS; `FORCE_SSL`                                                                       | TLS at the edge; `FORCE_SSL=true` (default false)                                                                                                     | doc 01 §6.2                                                           | §10.5               |
| K03 | `ACTIVE_RECORD_ENCRYPTION_PRIMARY_KEY`, `…_DETERMINISTIC_KEY`, `…_KEY_DERIVATION_SALT` | Set before the first channel; earlier rows stay plaintext (`support_unencrypted_data`)                                                                | doc 01 §6.3; `CW:config/application.rb:86, 107-115`                   | AC-C4               |
| K04 | `installation_configs`, `AccessToken`                                                  | Plaintext by design; DB at rest and backups protected (T36); Super Admin restricted                                                                   | doc 01 §6.3                                                           | §4.3                |
| K05 | `SECRET_KEY_BASE`                                                                      | Unique per environment; rotate if exposed [I]                                                                                                         | Rails default                                                         | Config review       |
| K06 | `ENABLE_INBOX_EVENTS`                                                                  | Unset everywhere                                                                                                                                      | doc 01 §6.2                                                           | AC-C3               |
| K07 | `DISABLE_TELEMETRY`                                                                    | `true` (stops metrics, not the ping)                                                                                                                  | doc 01 §5.4                                                           | §4.3                |
| K08 | `ENABLE_API_CORS`; `ENABLE_PUSH_RELAY_SERVER`; `ENABLE_ACCOUNT_SIGNUP`                 | Unset or false; push relay false (default true); signup false (default)                                                                               | `CW:config/initializers/cors.rb:18-20`; research 10 §5.2; doc 04 §3.4 | §10.5               |
| K09 | `SAFE_FETCH_ALLOW_PRIVATE_NETWORK`                                                     | Unset or false in shared environments                                                                                                                 | doc 01 §6.5                                                           | §10.5               |
| K10 | `REDIS_PASSWORD`, `REDIS_OPENSSL_VERIFY_MODE`; `POSTGRES_*`                            | Password set; verify mode not `none`; all Postgres values explicit, no production fallbacks                                                           | doc 01 §6.2; `CW:config/database.yml:29-31`                           | Config review       |
| K12 | Redis network and TLS                                                                  | Private network; AUTH; TLS verify                                                                                                                     | T07                                                                   | Network review      |
| K14 | `WHATSAPP_APP_SECRET`, `INSTAGRAM_APP_SECRET`                                          | Set before the first channel; `FB_APP_SECRET` unset (Messenger not used)                                                                              | doc 03:123; research 10 §6.2                                          | S5; T14             |
| K15 | `RACK_ATTACK_ALLOWED_IPS`; `RACK_ATTACK_LIMIT`; `ENABLE_RACK_ATTACK`                   | Exact SellerDesk egress IPs only; default 3000 unless S8 shows need; enabled in production                                                            | doc 01 §6.4                                                           | S8; §10.7           |
| K16 | `WEBHOOK_TIMEOUT`                                                                      | 5 s, set in Super Admin (env var ignored)                                                                                                             | doc 01 §6.1                                                           | §10.4               |
| K17 | `MAXIMUM_FILE_UPLOAD_SIZE`                                                             | Aligned to the smallest channel limit (default 40 MB)                                                                                                 | doc 01 §6.5                                                           | §10.6               |
| K18 | `SMTP_ADDRESS`, `MAILER_SENDER_EMAIL`, `RAILS_INBOUND_EMAIL_SERVICE`                   | Sink or sendmail off; non-routable sender; inbound email off                                                                                          | doc 01 §6.2; T20                                                      | §10.5               |
| K19 | Meta "disable" flags (`DISABLE_META_INBOX_CREATION`, `DISABLE_META_MESSAGE_SENDING`)   | Not a control: backend does not enforce them (doc 01 §6.1)                                                                                            | doc 01 §6.1                                                           | n/a                 |
| K20 | Super Admin access                                                                     | VPN or IP list; named accounts; MFA (S-SEC-3); `access_tokens` and `platform_apps` pages reviewed                                                     | T11                                                                   | §10.5               |
| K21 | DB and Redis network                                                                   | Private subnets; security groups; Sidekiq Web only via super admin                                                                                    | T36                                                                   | Network review      |
| K22 | Backups                                                                                | Encrypted; key held apart; restore access logged; retention per §8.3                                                                                  | T36                                                                   | Ops drill           |
| K23 | Chatwoot health                                                                        | `/health` is liveness only (no DB or Redis check)                                                                                                     | doc 01 §6.8                                                           | Monitoring (doc 20) |

### 4.3 Image, edition and upgrade gate

- **Edition.** Deploy the CE build only. CE tags come from a tree with `enterprise/` and `spec/enterprise/` removed (`CW:.github/workflows/publish_foss_docker.yml:46-61`). `:latest` is the EE image and is forbidden (doc 10 D2).
- **Pinning.** Pin by digest and record it in the change record. Base images are pinned by tag (`CW:docker/Dockerfile:2,13`), so provenance is recorded rather than assumed [V].
- **S17 on the deployed image:** no `enterprise/` path; enterprise-only routes absent (guards at `CW:config/routes.rb:59, 787, 802`); Hub ping behaviour recorded (AR-1).
- **Upgrade gate:** before any tag change, re-run S1, S2, S3, S5, S10, S16, §10.5 probes, the subscription-allowlist test and §10.8 canaries (doc 20 owns the harness). Failure blocks the upgrade (T44).

### 4.4 Acceptance criteria

- **AC-C1** Every §10.5 probe returns the expected result from a public network and from an allowlisted IP.
- **AC-C2** Webhook subscriptions are exactly the seven events in doc 10 D5.8.
- **AC-C3** `ENABLE_INBOX_EVENTS` is unset in every environment; the deploy check fails otherwise.
- **AC-C4** Encryption keys (K03) exist before the first channel; provisioning fails otherwise.

---

## 5. Secrets management

### 5.1 Where keys live

| Secret                                                                  | Holder                | Storage                                           | Rotation                        |
| ----------------------------------------------------------------------- | --------------------- | ------------------------------------------------- | ------------------------------- |
| `INBOX_SECRETS_ENCRYPTION_KEY` (256-bit AES) and `INBOX_SECRETS_KEY_ID` | API process           | Secret manager; escrow copy apart from DB backups | §5.3                            |
| Member and service Chatwoot tokens                                      | Adapter               | `inbox_agent_identities.token_enc`                | Reset in place or retire (§5.5) |
| Webhook secret; routing key                                             | Receiver              | `webhook_secret_enc`; `webhook_key`               | Delete and recreate (§5.4)      |
| Platform app token                                                      | API process           | Secret manager                                    | Open (§5.7)                     |
| Meta app secrets; per-channel `app_secret`, `api_key`                   | Chatwoot              | `installation_configs`; channel `provider_config` | Super Admin; reconnect (§5.6)   |
| `ACTIVE_RECORD_ENCRYPTION_*`; `SUPABASE_SERVICE_ROLE_KEY`               | Chatwoot; API process | Environment                                       | Procedures [NR]                 |

### 5.2 SellerDesk envelope (AES-256-GCM)

- **Key:** 256-bit, base64 in `INBOX_SECRETS_ENCRYPTION_KEY`; id in `INBOX_SECRETS_KEY_ID` (doc 11 §6.10).
- **Envelope:** `v1.{keyId}.{nonce}.{ciphertext||tag}`, base64url. Nonce: 12 random bytes per encryption, never reused under one key.
- **AAD:** `{workspaceId}|{table}|{rowId}|{column}`. Row ids are generated before encryption and insert, so a ciphertext cannot move to another row or tenant (§10.8).
- **Decrypt:** select the key by id (current or previous, CCR-19-03); verify the tag; on failure raise a typed internal error, never "not found".
- **Implementation:** Node `crypto` from the standard library; no new dependency. Module `integrations/chatwoot/secretBox.ts` (CCR-19-14).
- **Decrypt only in the adapter:** ESLint `no-restricted-imports` allows `secretBox` only inside `integrations/chatwoot/**` (doc 11 §5). Decrypted values go straight into the HTTP or verify call and are never returned from a port method (doc 11 §6.12).

```text
sketch — seal(value, aad):  nonce = random(12); (ct, tag) = AES-256-GCM(currentKey, nonce, value, aad)
                            return "v1." + keyId + "." + nonce + "." + ct||tag
sketch — open(env, aad):    parse; key = byId(keyId); verify tag with aad; return plaintext (memory only)
```

### 5.3 Encryption key rotation

1. Generate a new key with a new id; store it; escrow a copy apart from backups.
2. Deploy with the new key current and the old key in `INBOX_SECRETS_PREVIOUS_KEYS` (CCR-19-03).
3. Run a bounded re-encryption job over `inbox_agent_identities` and `inbox_provider_accounts` (doc 11 §7.9): decrypt with the old key, encrypt with the new key and the same AAD, write back; idempotent.
4. Verify no row carries the old key id (ops query, not a production path); remove the old key after one full backup cycle [I].

Re-encryption does not undo exposure: anything the old key protected is treated as exposed and rotated under §5.4–§5.6.

### 5.4 Webhook secret rotation (no rotate API)

Chatwoot returns the secret in webhook JSON (`CW:app/views/api/v1/accounts/webhooks/_webhook.json.jbuilder:6`) and rejects a duplicate URL with 422 (doc 04 plan-breaker 22), so a new key is required.

1. Create a new Chatwoot webhook at `…/webhooks/chatwoot/{newWebhookKey}` with the seven events.
2. Store the new secret envelope and key; verify one test signature (S3 probe).
3. Both endpoints receive events during the overlap; duplicates are absorbed by idempotency keys (doc 11 §6.9).
4. Delete the old Chatwoot webhook; the old route returns 404 (`unknown_key`). Run a reconciliation sweep across the overlap (D6).

### 5.5 Member token compromise runbook

**Triggers:** token seen in logs, pastes, backups or support artefacts; offboarding with suspected misuse; anomalous sends under one identity.

**Chatwoot facts.** The Platform API cannot rotate or deactivate a user (doc 04 §3.5). The Application API can rotate a token the caller already holds: `POST /api/v1/profile/reset_access_token` returns a new token and invalidates the old one (doc 04 §3.5, citing `profiles_controller.rb:4,53-56,60-61`). This is spike **S21**, not yet verified. D3 stays accurate; this runbook uses the Application API for the first kill step (CCR-19-12).

1. **Contain.** Mark the identity `revoked` in SellerDesk (CCR-19-05). Refuse new sends with it. Pending outbox rows move to `failed` with a safe reason and need re-send by a current member.
2. **Kill the token.** Call `POST /api/v1/profile/reset_access_token` with the stored token. If retiring the identity, discard the returned token. If the call fails, go to step 3 at once.
3. **Remove access.** Platform `DELETE /platform/api/v1/accounts/:accountId/account_users/destroy` with `user_id` (P14, doc 04 §3.2). The user then has no account and account-scoped calls fail (`CW:app/controllers/concerns/ensure_current_account_helper.rb:13-14, 23-26`).
4. **Replace (if retiring).** Platform `POST /users` for a new internal-alias user with an unstored random password (T42); add membership with role `agent` (`POST /platform/api/v1/accounts/:accountId/account_users`); disable notifications (D3); store the new token under the current key id.
5. **Retire and audit.** Delete `token_enc`; keep `provider_user_ref` for audit; keep the Chatwoot user row (D3); a global Platform user delete is for full erasure only (⚑). Emit `member_token.rotated` or `member_identity.revoked`. Verify: the old token returns 401 on a profile read; a send with the replacement succeeds.

If steps 2 and 3 both fail, the token works for any account the user still belongs to. Escalate to the Chatwoot operator to remove the membership and disable the user in the database. This stays open until S21 passes (AR-5).

### 5.6 Meta app secret rotation (Super Admin)

1. Rotate in the Meta App Dashboard; grace-period rules are [NR].
2. Change the value in the Chatwoot Super Admin installation config, not the environment: `GlobalConfigService` copies env to the database on first read and ignores later changes (doc 01 §6.1; `CW:lib/global_config_service.rb:2-16`).
3. Saving clears the Redis config cache (`GlobalConfig.clear_cache`; doc 01 §6.1). Running jobs may keep the old value until they finish [I].
4. Reconnect WhatsApp manual channels, which hold their own `app_secret` (doc 03 §2) [NR]. Rotate `INSTAGRAM_APP_SECRET` outside active connects, since it signs OAuth state (doc 03:123); likewise `WHATSAPP_APP_SECRET`, which also serves code exchange and `debug_token` (doc 03 §2).
5. One signed test event must verify; record the operator log entry (§9.4).

### 5.7 Platform app token (open item ⚑)

No regeneration action was found for `PlatformApp` (doc 04 §3.1; research note 06). Permissibles are the only account scoping, so a replacement app would need permissibles for every existing account [I]. **Rotation is unverified** (Q6; S-SEC-4). Interim: secret manager only; `/platform/*` egress-allowlisted (E07); usage metrics with an alert on unusual volume (doc 11 §6.11); Super Admin restricted (T11).

---

## 6. Webhook receiver security

### 6.1 Receiver steps

Route: `POST /webhooks/chatwoot/:webhookKey` (D5.1). Chatwoot signs `"<X-Chatwoot-Timestamp>.<raw body>"` with HMAC-SHA256 and sends `X-Chatwoot-Signature: sha256=<hex>` (doc 02 §7.6; `CW:lib/webhooks/trigger.rb:54-63`).

| Step | Action                                                                                                                                                                                                                 | Rejection (reason; status)                                              |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| W1   | Look up the row by `webhookKey` (random, ≥128 bits). The payload never selects the tenant.                                                                                                                             | `unknown_key`; 404                                                      |
| W2   | Read the raw body under a hard cap `INBOX_WEBHOOK_MAX_BYTES` (CCR-19-06; proposed 2 MiB pending S3). Content cap is 150,000 characters (doc 01 §4.1, line 199), up to 600 KB in UTF-8, plus the embedded conversation. | `too_large`; 413, before parse                                          |
| W3   | Parse `X-Chatwoot-Timestamp` as integer seconds; require `abs(now − ts) ≤ 300` (`INBOX_WEBHOOK_REPLAY_WINDOW_SECONDS`).                                                                                                | `stale_timestamp`; 401                                                  |
| W4   | HMAC-SHA256 with the decrypted secret over `"<ts>." + rawBody` (bytes); compare with `timingSafeEqual` on equal-length buffers.                                                                                        | `bad_signature`; 401                                                    |
| W5   | Parse JSON only after W4.                                                                                                                                                                                              | `invalid_json`; 400                                                     |
| W6   | `account.id` equals the row's `provider_account_ref`; event type is one of the seven.                                                                                                                                  | `account_mismatch`; 400. Other types: `unsupported_event`; 200, dropped |
| W7   | Redact (§6.3); insert `inbox_webhook_events` with `idempotency_key` (unique per workspace); 200.                                                                                                                       | `persist_failed`; 500                                                   |

**No retries.** Chatwoot does not retry non-2xx responses (doc 01 §6.6; research 10 headline 5), so every rejection and 5xx is lost. Each rejection increments `inbox.webhook.rejected{reason}` (doc 11 §6.11) and records a gap in `inbox_sync_state`, which widens the next reconciliation (D6; doc 11 §4 F6).

**Replay.** A replay inside the window creates a duplicate receipt that the unique key stops; any second processing is absorbed by monotonic upserts (D5.7), so state cannot move backwards. Outside the window W3 rejects it. Residual risk: an event inside 300 s is processed at most once (AR-4).

### 6.2 Redaction (W7)

Applied recursively before persistence and before any log or metric call:

| Rule                                                                                | Action                                                 | Source               |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------ | -------------------- |
| Key `pubsub_token` at any depth                                                     | Remove                                                 | Doc 02 §7.4; S1      |
| Keys matching `/secret\|token\|hmac\|api_key\|app_secret\|password\|verify_token/i` | Remove                                                 | Doc 02 §7.11; S2     |
| `provider_config` at any depth                                                      | Remove the object                                      | Doc 03 §0 item 6; S2 |
| Raw `channel` in `inbox_*` events                                                   | Not subscribed; if seen, reject as `unsupported_event` | D5.8                 |
| Contact PII needed for the projection (name, phone, email, identifier, avatar)      | Kept in projection; never logged                       | doc 10 §5.3          |

Test vectors use canaries such as `SYNTHETIC_PUBSUB_0001`. Canaries must be absent from `inbox_webhook_events`, logs and metric labels (§10.8).

### 6.3 Receiver logging

Allowed: route template `/webhooks/chatwoot/:webhookKey`, `reason`, `eventType`, `workspaceId`, `durationMs`, `requestId`. Never: the raw path (it contains the key), headers, signature, body, timestamp, account name or any payload.

### 6.4 Acceptance criteria

- **AC-W1** Each §6.1 rejection returns its status and reason, and writes nothing to `inbox_webhook_events`.
- **AC-W2** An accepted event is durable before the 200 returns, well inside the 5-second Chatwoot timeout (K16).
- **AC-W3** Canaries are absent from the row, logs and metric labels (§10.8).

---

## 7. Attachments

### 7.1 Limits and types

Values are **configuration** and must be confirmed against current Meta documentation [NR] (Q13; S-SEC-5).

| Direction                                  | Limit source                                                        | Value                                                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Inbound copies (Chatwoot blob or Meta CDN) | Smaller of SellerDesk limit and Chatwoot `MAXIMUM_FILE_UPLOAD_SIZE` | 40 MB default (doc 01 §6.1); SellerDesk enforces, as Chatwoot does not for WhatsApp or IG (doc 03:402) |
| Outbound WhatsApp and Instagram, per type  | `INBOX_ATTACHMENT_LIMITS` (CCR-19-06)                               | [NR]; D23 scope: image, video, audio, file                                                             |
| Files per message                          | Chatwoot multipart                                                  | 15 (doc 04 M4)                                                                                         |

Proposed allowlist (Q13): images JPEG and PNG (WebP only if Meta accepts it [NR]); video MP4 [NR]; audio OGG/Opus, AAC/MP4, AMR, MPEG [NR]; documents PDF [NR]. **Always refused in P0:** SVG, HTML, executables, scripts, archives (T18). Inbound `sticker`, `story` and `share` are placeholders unless on the allowlist (D23).

### 7.2 Outbound upload and content checks

1. `POST …/attachments/uploads` with declared type and size. Refuse with 413 `attachment_too_large` or 415 `attachment_type_unsupported`. Create a row in a pending state (CCR-19-16).
2. Server-assigned key `{workspaceId}/outbound/{attachmentId}/{random}` (CCR-19-08); the client never chooses it. Return a signed upload URL, TTL 600 s [I]; the client uploads directly to Storage.
3. On send, re-read the stored metadata, check size, sniff leading bytes against the allowlist, and reject a mismatch. The signed URL cannot enforce content, so this check is mandatory (T18).
4. Only then forward to Chatwoot as multipart (D13). A failed check deletes the object. Chatwoot then gives Meta a link to the blob for Instagram (always) and for WhatsApp when the media upload fails (`CW:app/services/whatsapp/providers/whatsapp_cloud_service.rb:190`), so the blob route must be public (E08; T48).
5. Inbound copies (ATT loop) follow the same content checks. Fetch only from allowlisted hosts (T17), with a byte cap while streaming, a timeout and re-validated redirects. `Content-Type` comes from the sniffed type, not the source header. Key `{workspaceId}/{conversationId}/{messageId}/{random}` (D13). An expired Meta copy becomes `expired` and the UI shows "media unavailable" with retry (doc 11 §8). The source URL is never stored.

### 7.3 Names and headers

- Object keys never contain the filename. Display names are sanitised: strip separators and control characters, drop leading dots, cap at 255 [I].
- Documents: `Content-Disposition: attachment; filename*=UTF-8''<encoded>`. Inline only for sniffed allowlisted image types. SVG, HTML and unknown types are always `attachment`.
- Every attachment response: `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`.

### 7.4 Storage and URL controls

- Bucket `INBOX_ATTACHMENTS_BUCKET` (default `inbox-attachments`, doc 11 §6.10): private, public access off, size and MIME limits where Supabase supports them [NR]. No client policies.
- The API issues signed URLs after the membership and conversation check (A10). Download TTL 300 s (Q14; CCR-19-06).
- URLs are never stored, logged or placed in error text.

### 7.5 P1 items and acceptance criteria

- **Image processing (P1):** none in the API process in P0. Any thumbnail or transcode runs in an isolated worker with CPU, memory and time limits, a pixel-count cap and no network access [I].
- **Malware scanning (⚑ P1, Q10):** option (a) P0 with sniffing, size caps and forced disposition; option (b) managed scan on copy, with cost, latency and vendor review. Required before any inline document preview or document sharing between members.
- **AC-F1** A declared PNG containing HTML bytes is refused (415) at upload and again at send. **AC-F2** An SVG is never served inline. **AC-F3** An oversize declared size is refused before a signed URL is issued (413). **AC-F4** Path-traversal filenames produce safe display names; object keys are unchanged. **AC-F5** The copier refuses private, loopback, link-local and metadata addresses, and redirects to them (T17).

---

## 8. Privacy and retention

### 8.1 PII inventory

| Category                                                         | Where                                               | Notes                                       |
| ---------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------- |
| Phone, `wa_id`, WhatsApp BSUID alias                             | `customer_channel_identities`; payloads             | Never logged; never used to merge (D16)     |
| IG handle, display name, avatar URL                              | Projection; payloads                                | Meta URLs are not kept beyond the copy rule |
| Seller-entered email and address                                 | `customers`                                         | Only by seller entry or explicit link       |
| Message text, captions, template params, location, contact cards | `inbox_messages`, `inbox_outbox`                    | Class C                                     |
| Attachments; customer notes and tags                             | Storage; `customer_notes`, `customer_tags`          | §7; notes native (D16)                      |
| IP addresses                                                     | Chatwoot logs (`remote_ip`); SellerDesk access logs | Not persisted in projection                 |
| Member names; internal aliases                                   | `workspace_members`; Chatwoot user                  | Alias non-routable                          |
| Search text; webhook bodies                                      | Query strings; `inbox_webhook_events` (redacted)    | Search text never logged                    |

### 8.2 Log and metric redaction; CI check

- **Allowlist.** Logs and metrics carry only the doc 11 §6.11 fields. The logger wrapper drops anything else (CCR-19-14).
- **Never** logged, metered or sent to an error reporter: message text; phone, email, handle or name; tokens; signatures; raw bodies; webhook paths (`webhook_key`); query strings; search text; signed URLs; `Authorization` headers.
- **CI (proposed, owner CI):** unit test that the wrapper drops non-allowlisted keys; log-capture test over send, receive and drain flows asserting canaries (`+15550000001`, `pii-canary@example.test`, `SYNTHETIC_*`) do not appear; ESLint `no-console` in inbox packages [I]; a pull-request checklist item for any new log or metric.

### 8.3 Retention schedule (⚑ product and legal; Q1, Q22)

| Data                                                                         | Proposed retention                                                                | Mechanism             |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------- |
| Webhook receipts: processed 30 days; dead 90 days ⚑; pending until processed | Age-based bounded delete                                                          | Scheduled             |
| Outbox, terminal states                                                      | 90 days ⚑                                                                         | Scheduled             |
| Messages, timeline, conversation projection                                  | Life of the workspace subscription; placeholder 24 months after last activity ⚑   | Delete or redact      |
| Attachments                                                                  | Follow their message; orphaned or failed copies 7 days ⚑                          | Storage delete        |
| Customers, notes, tags                                                       | Until erasure or workspace deletion                                               | §8.4                  |
| `audit_events`                                                               | 12 months ⚑ (CCR-19-04)                                                           | Scheduled             |
| Application logs; metrics                                                    | Logs 30 days [I]; metrics aggregated, no PII                                      | Log and metric policy |
| Chatwoot DB, Storage, Redis, Sidekiq arguments                               | Mirror of SellerDesk; Chatwoot retention [NR]; erasure through API (§8.4)         | S-SEC-1               |
| Backups                                                                      | Ops schedule ⚑; erased data persists in backups until expiry (counsel to confirm) | Backup policy         |

### 8.4 Erasure and deletion

**Customer erasure** (CCR-19-01, CCR-19-09; idempotent and resumable): (1) SellerDesk deletes or anonymises the customer, identities, notes and tags, and redacts timeline entries naming the customer; (2) redacts content that belongs only to that customer and deletes its attachment objects; (3) Chatwoot deletes the conversations and contact (administrator-only in Chatwoot, doc 04 §2.6), with coverage across tables, Storage and Redis per S-SEC-1; (4) purges redacted receipts for those conversation refs; (5) messages already delivered on Meta cannot be deleted through SellerDesk [I], a counsel topic (§8.7); (6) backups expire per §8.3 (⚑); (7) emit `customer.erased`.

**Workspace deletion** (owner only; ⚑): disconnect channels and remove Meta-side subscriptions [NR]; delete the Chatwoot webhook and revoke the key (§5.4); Platform `DELETE /accounts/:id` (P5, asynchronous); delete member identities via Platform user delete (P9; global and asynchronous, safe because each user belongs to one account, D3); purge the Storage prefix `{workspaceId}/`; delete SellerDesk rows by workspace foreign key; confirm Chatwoot removal [NR]; audit. Member offboarding is not erasure: use §5.5.

### 8.5 Export (P1)

Customer and conversation exports come from the SellerDesk projection, with Chatwoot-held content through the REST message list. Private notes are included only for roles allowed to read them (Q12). Format and redaction of other parties' data are counsel topics (⚑). Owner and admin only; audited.

### 8.6 Private notes never reach customers

Tests (§10.8): a channel send with `private: true` makes no provider call; private notes do not bump `last_message_at` (D10) or set needs-action (D9); `message_created` with `private: true` is stored with `is_private` and excluded from channel-facing logic (D5.9); notes never appear in customer-facing exports.

### 8.7 Consent, opt-in and regulatory topics (for counsel; not asserted)

- **WhatsApp:** template and business-initiated messages; any opt-in evidence Meta's policy requires [NR]. SellerDesk does not record opt-in evidence today (Q2).
- **Instagram:** messaging permissions and policy [NR]; the `HUMAN_AGENT` path is out of MVP (D11; doc 03 C13).
- **Notice and purpose:** notice at first contact; service messages kept apart from marketing (campaigns out of scope, doc 10 §4).
- **India data-protection law (DPDP), topics only:** SellerDesk's role versus the seller (fiduciary or processor); notice and consent; purpose limitation; retention; erasure and correction; grievance mechanism; breach notification; cross-border transfer and hosting for Supabase, Chatwoot and Meta; sub-processors (Q3).
- **Licences:** Chatwoot CE and D2 (counsel).

---

## 9. Audit and incident

### 9.1 Audit events

Stored in `audit_events` (CCR-19-04): `workspaceId`, `actorType` (`member`, `service`, `system`, `operator`), `actorMemberId` (nullable), `action`, `subjectType`, `subjectId`, `occurredAt`, `requestId`. Ids and enums only.

| Action                                                                                                                              | Trigger                     |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `message.sent` (member id, window state, Chatwoot message id); `message.retried`                                                    | A02, A03; T47               |
| `conversation.status_changed`; `conversation.needs_action_set` / `_cleared`                                                         | A04                         |
| `channel.connect_started`, `channel.connected`, `channel.connect_failed`, `channel.disconnected`, `channel.status_changed` (system) | A12, A13; health loop (T30) |
| `inbox.provisioned`                                                                                                                 | A17                         |
| `member_identity.created`, `member_identity.revoked`, `member_token.rotated`                                                        | §5.5, A18                   |
| `webhook.secret_rotated`                                                                                                            | §5.4                        |
| `quick_reply.created`, `updated`, `deleted`                                                                                         | A15                         |
| `customer.updated`, `customer.erased`; `resync.requested`                                                                           | A07, A08, A19               |
| `workspace.inbox_disabled`, `workspace.inbox_enabled`                                                                               | §9.2                        |

Not audited as events (volume and PII): signed-URL issuance (metric only) and individual receipts (kept in `inbox_webhook_events`). The application role has no update or delete on `audit_events` [I].

### 9.2 Kill switch and per-workspace disable

- **Global:** `INBOX_ENABLED_WORKSPACES` (`*` or ids; doc 11 §6.10). **Per workspace:** `inbox_provider_accounts.status = 'disabled'` (CCR-19-05).
- **Proposed semantics:** inbox routes return 404 `workspace_not_found`. The receiver keeps accepting and persisting redacted receipts, since Chatwoot will not retry; the drain pauses. Sends stay `pending` and the UI shows "messaging paused". The reconciler skips the workspace. Channels stay connected; re-enabling resumes from the last watermark.
- **Edge block** of `/webhooks/chatwoot/*` is a last resort: events are lost until reconciliation backfills them (D6).

### 9.3 Incident runbook skeleton

1. **Detect:** `inbox.webhook.rejected` spikes; `inbox.provider.calls` anomalies; auth-failure and audit anomalies; Chatwoot `[Rack::Attack][Blocked]` logs (research 10 §6.3); vendor notices [NR].
2. **Triage:** S1 credential or tenant exposure; S2 channel abuse or outage; S3 degraded sync. Name an incident lead; no PII in tickets.
3. **Contain:** A. member token leak → §5.5. B. service or Platform token leak → §5.7 and block the path. C. webhook secret or key leak → §5.4. D. Meta credential leak → §5.6. E. cross-tenant exposure → disable affected workspaces (§9.2). F. admin surface exposed → E10–E13, review logs, reset Super Admin credentials and MFA. G. PII in logs → purge per §8.3; rotate any logged credential. H. send abuse → disable sends and pause the channel; report through Meta [NR].
4. **Preserve, notify, recover:** restricted DB snapshot and log export; no raw payloads in tickets. Counsel decides customer, seller and regulator notices and timelines (Q4, ⚑). Recover with widened reconciliation (D6) and re-run the §10 suites on the affected surface.
5. **Learn:** post-mortem within an owner-set period (⚑); each incident adds a regression test.

### 9.4 Operator access log

OSS Chatwoot keeps no configuration audit except impersonation logging (research 10 §6.6). Operator actions on Super Admin, the Platform app, DB, Redis and backups are logged outside Chatwoot: who, when, what and ticket. Sidekiq Web access logging is expected [I]. Named operators and their review: Q21.

---

## 10. Security test plan

Mock external providers in automated tests (AGENTS §10.4). Use Meta test accounts only in staging; never real customer data.

### 10.1 Tenancy (T01, T24, T31)

- Table-driven over every §6.4 route: a member of workspace B using workspace A's path ids, conversation, channel or attachment ids gets 404 with no body difference.
- Repository signatures require `workspaceId`; a grep test fails on any lookup by id without it (doc 11 §7.1). DTO snapshots contain no `provider_` keys. Merge tests: never by display name.

### 10.2 Authorisation matrix (§3.3)

Table-driven: rows A01–A24 × owner, admin, agent, non-member, unauthenticated → expected status. Include downgrade and removal mid-session, and owner-only refusals for admin.

### 10.3 Authentication, CORS and database exposure (T02–T04, T33, T37)

- Anonymous call to every §6.4 route → 401; `GET` and `POST /auth` → 404.
- Invalid JWTs (expired, wrong `aud` or `iss`, `alg: none`, HS256 with public key, unknown `kid`, JWKS unreachable) → 401 or the Q20 response, never 200.
- Preflight matrix: allowed origin and methods; a disallowed origin gets no `Access-Control-Allow-Origin`; no `*`. Error bodies carry no token, id or SQL.
- Anon and authenticated REST probes against every inbox, customer, workspace and member table return no rows; direct Storage object access is denied.

### 10.4 Webhook forgery and replay (T05, T06)

Vectors: missing header; malformed `sha256=`; wrong key; one-byte body change; timestamp 301 s old and 301 s future; exact boundary; `account.id` mismatch; oversize body (413, no parse); invalid JSON with valid signature; duplicate; replay inside window; `message_updated` before `message_created`; unsupported type. Each: correct status and reason metric, no row written. Ciphertext swap across rows or workspaces fails (AAD).

### 10.5 Chatwoot edge and configuration probes (staging; T11–T14, T16, T28, T34, T20)

| Probe                                                                                            | Public network                 | Allowlisted IP                           |
| ------------------------------------------------------------------------------------------------ | ------------------------------ | ---------------------------------------- |
| `GET /app`, `GET /app/accounts/1/conversations` (E10)                                            | 404                            | 404                                      |
| The four landing paths (E04)                                                                     | 302 to SellerDesk              | 302 to SellerDesk                        |
| Signed blob URL from a fixture outbound send (E08)                                               | Reachable with valid signature | Same; unsigned or altered id refused [I] |
| `/auth/sign_in` (devise default path [I]); `POST /resend_confirmation` (E11)                     | 404                            | 404                                      |
| `/super_admin`, `/monitoring/sidekiq` (E12)                                                      | 404                            | 404 unless on operator list              |
| `GET`, `POST /installation/onboarding` (E13)                                                     | 404 after bootstrap            | 404 after bootstrap                      |
| `/cable` (E14)                                                                                   | 404                            | 404                                      |
| `/public/api/v1/inboxes`, `/hc/x`, `/bot`, `/swagger`, `/.well-known/assetlinks.json` (E15, E17) | 404                            | 404                                      |
| `/webhooks/telegram/x`, `/webhooks/sms/x` (E16)                                                  | 404                            | 404                                      |
| `/api/v1/accounts`, `/platform/api/v1/accounts` (E06, E07)                                       | 404                            | Reaches Chatwoot; 401 without token      |
| `GET /webhooks/instagram` with wrong verify token (E02)                                          | Rejected                       | Rejected                                 |
| `GET /webhooks/whatsapp/:phone` (E01); `GET /health` (E05)                                       | Reaches Chatwoot; 200          | Reaches Chatwoot; 200                    |

Configuration checks: AC-C2, AC-C3; `SAFE_FETCH_ALLOW_PRIVATE_NETWORK` unset; SMTP sink; push relay off; signup off. Spikes: S1, S2, S5, S8 (Rack::Attack and `remote_ip`), S11 (landing).

### 10.6 SSRF and attachments (T16–T19)

- Copier unit tests with mocked DNS: private IPv4 ranges, IPv6 loopback, link-local and unique-local, metadata address; a DNS answer that flips private on the second lookup; redirect to private; redirect to a non-allowlisted host; body beyond the cap aborted while streaming; slow response times out.
- Upload tests: PNG declared with HTML bytes → 415; declared size above limit → 413 before signing; zero bytes; SVG refused; `../` filename → safe display name; expired or foreign signed URL refused.
- Signed-URL responses carry `Cache-Control: private, no-store` and `nosniff`.

### 10.7 Rate limits and send abuse (T26–T28, T30, T34)

- Per-member and per-workspace budgets: over budget → 429 `rate_limited`; capacity returns in the next window.
- Window boundaries at `expires_at` and inside the safety margin (D11); Chatwoot flood guard (200 per conversation per minute, S10) maps to `rate_limited`.
- Receiver per-IP limit: over limit → 429, no write. Rack::Attack probe from a non-allowlisted IP (S8); the allowlist must hold the `remote_ip` seen behind the load balancer.
- Sequences: failure → retry → failure; inbound arriving while a send is held; reconnect during a send. Status mapping: `reauthorization_required` and `expires_at` map to `ChannelStatus` values (doc 11 §6.3).

### 10.8 Redaction, encryption and provisioning (T07–T09, T25, T29, T31, T42, T46–T47)

- Canaries (§6.2) absent from the receipt row, logs and metric labels, including `pubsub_token` nested in `message_*` and typing payloads. `provider_config` absent from mapped inbox output (T09). Webhook secret never persisted in plaintext or logged.
- Envelope: round trip; wrong key id; tampered tag; swapped AAD fails.
- Provisioning: member identity role `agent` with no administrator membership; password never persisted; notifications disabled (T08, T42).
- Liquid: display name `{{agent.email}}` and a template parameter containing `{%` are sent as literal text (T29, T46; S16).
- Channel send with `private: true` makes no provider call (T31). Audit `message.sent` carries member id and window state (T47).
- Build guard: `CHATWOOT_PLATFORM_APP_TOKEN`, `SUPABASE_SERVICE_ROLE_KEY` and `secretBox` absent from client code and `EXPO_PUBLIC_*` (T10, T38).

### 10.9 Realtime (T21, T22)

Every broadcast payload has only ids, versions and doc 11 enum values, validated against a schema (CCR-19-15). A non-member's subscription to `workspace:{id}:inbox` is denied. A removed member's refetch returns 404 and a new subscription is denied; existing subscriptions depend on S-SEC-2.

### 10.10 Dependency, secret and image gates

| Gate                           | Status in SellerDesk today                                                  | Proposed                                                                                                          |
| ------------------------------ | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Dependency audit               | `pnpm audit:dependencies`, moderate (`SD:.github/workflows/ci.yml:57-58`)   | Keep; block High or Critical with a fix; waivers need owner and expiry                                            |
| Dependency review; secret scan | `dependency-review` (`ci.yml:117-129`); gitleaks (`ci.yml:139-157`)         | Keep; add an `EXPO_PUBLIC_*` bundle scan (T38)                                                                    |
| SAST (TypeScript)              | Not configured in `SD:.github/` [V grep]                                    | Owner choice in CI. Snyk is one option if the organisation already runs it; this repository does not configure it |
| Container image                | No Dockerfile in SellerDesk; Chatwoot image not scanned here                | Digest pin; S17; image scan by the chosen tool [NR]                                                               |
| Chatwoot upstream checks       | brakeman and bundler-audit in the upstream FOSS workflow (research 10 §6.7) | Record results for the pinned tag [NR]                                                                            |

### 10.11 Pen-test checklist (before pilot; staging; synthetic data; Meta test accounts)

Auth bypass on every route; JWT algorithm confusion; IDOR across workspace, conversation, channel, attachment and customer ids; mid-session removal and downgrade; CORS and any cookie set by the API; SSRF through the copier (redirects, DNS rebinding, metadata); upload type confusion, SVG, oversize, filenames; signed-URL reuse and expiry; webhook forgery, replay and body abuse; rate limits; Chatwoot edge probes (§10.5) from a public network; Super Admin throttles and MFA; PostgREST and Realtime probes with anon and authenticated keys; error bodies and logs for tokens, PII and internals; Liquid and template injection; dependency and secret scan results.

### 10.12 Release-blocking criteria

1. `GET /auth` and `POST /auth` removed; anonymous probes return 404 on staging.
2. requireAuth on every route; §10.3 green; RLS deny-all verified (T37; AC-A4).
3. Tenancy (§10.1) and authorisation (§10.2) green, including mid-session removal.
4. Webhook forgery and replay (§10.4) green; canaries absent (§10.8; AC-W3).
5. Edge probes (§10.5) pass on staging; AC-C1 to AC-C4 met; encryption keys set and envelope tests green (T35; AC-C4).
6. S1, S2, S5, S10, S16 and S17 recorded; S8 and S11 recorded before pilot; Chatwoot digest pinned and CE check passed (§4.3).
7. SSRF and file tests (§10.6) green; rate limits (§10.7) in place; audit events (§9.1) recorded in staging; kill-switch test (§9.2) passed.
8. No server secret in client code or bundle (§10.8).
9. Counsel sign-off on ⚑ retention defaults and consent statements (Q1, Q2), or an accepted-risk entry with an owner.

---

## 11. Open questions and contract change requests

### 11.1 Open questions

| ID  | Question                                                                                 | Owner                            | Affects       |
| --- | ---------------------------------------------------------------------------------------- | -------------------------------- | ------------- |
| Q1  | ⚑ Retention periods (§8.3) and erasure scope against order and financial records         | Counsel; product                 | §8.3, §8.4    |
| Q2  | ⚑ Consent and opt-in evidence for WhatsApp and Instagram; does SellerDesk record it?     | Counsel; product; Meta docs [NR] | §8.7          |
| Q3  | ⚑ India data-protection applicability, roles and obligations                             | Counsel                          | §8.7          |
| Q4  | ⚑ Breach-notification duties and timelines                                               | Counsel                          | §9.3          |
| Q5  | ⚑ Hub ping: accept as AR-1, or deny egress to `hub.2.chatwoot.com` (side effects [NR])   | Security; S17                    | K07, K08, T20 |
| Q6  | ⚑ Platform app token regeneration and replacement; permissible loss                      | Security; S-SEC-4                | §5.7, T10     |
| Q7  | Do all members see all conversations in P0?                                              | Product; doc 10 D10              | A01           |
| Q8  | Can any service call run below `administrator`? (doc 04 plan-breaker 7)                  | FND; probe                       | T09           |
| Q9  | API DB role: option A or B; Supabase specifics [NR]                                      | FND (D18.5)                      | §3.4          |
| Q10 | ⚑ Malware scanning for P1 documents                                                      | Security                         | §7.5          |
| Q11 | Retry: original sender only, or admins too?                                              | Product                          | A03           |
| Q12 | ⚑ Erasure and export: admin only, or agents too?                                         | Product; counsel                 | A08, §8.5     |
| Q13 | Meta per-type limits and CDN host patterns [NR]                                          | Eng; S-SEC-5                     | §7.1, T17     |
| Q14 | Signed URL TTLs (300 s download; 600 s upload)                                           | Security                         | §7.4          |
| Q15 | Adopt `CW_API_ONLY_SERVER=true` (routes against CORS `*`)?                               | Platform; doc 21                 | §4.1          |
| Q16 | Does an existing subscription survive revocation; JWT lifetime [NR]                      | FND; S-SEC-2                     | T22           |
| Q17 | Does a Chatwoot API delete remove Storage and Redis copies?                              | Eng; S-SEC-1                     | §8.3, §8.4    |
| Q18 | Super-admin MFA and lockout in the pinned build [NR]                                     | Ops; S-SEC-3                     | T11, K20      |
| Q19 | Pending-connect nonce: 15-minute expiry, single use                                      | Security                         | T15           |
| Q20 | Response code when JWKS is unreachable (none in doc 11 §6.5)                             | Security; backend owner          | §3.1          |
| Q21 | Named Chatwoot operators: MFA, log review, access rotation; dead-receipt retention (Q22) | Ops                              | §9.4, §8.3    |
| Q22 | Retention for dead receipts and debugging needs (see Q21)                                | Ops                              | §8.3          |
| Q23 | Where the landing rewrite lives (CDN, WAF or reverse proxy); S11                         | Edge; doc 21                     | E04           |
| Q24 | Static egress IPs for allowlisting [NR]                                                  | Deploy; S-SEC-7                  | E06, E07, K15 |

### 11.2 Contract change requests

Proposals only. Where a row amends doc 10, the change needs a PR that edits doc 10 with its rationale (AGENTS §10.6).

| ID        | Proposal                                                                                                                                                                                                                                                                                                                                                                           | Reason                                                                                               | Affected docs                                                      |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| CCR-19-01 | Add to doc 11 §6.4: `PATCH /workspaces/:workspaceId/customers/:customerId` (A07) and `DELETE …/customers/:customerId` (A08)                                                                                                                                                                                                                                                        | No customer-edit route exists                                                                        | doc 11 §6.4; doc 13; doc 14; doc 16                                |
| CCR-19-02 | Fix doc 11 §6.5: `forbidden` (403) = authenticated member with too low a role; non-member = 404 `workspace_not_found`                                                                                                                                                                                                                                                              | §6.5 states both "not a member" as 403 and cross-workspace as 404                                    | doc 11 §6.5; doc 14; doc 20                                        |
| CCR-19-03 | Envelope `v1.{keyId}.{nonce}.{ct+tag}` with AAD `{workspaceId}\|{table}\|{rowId}\|{column}`; add `INBOX_SECRETS_PREVIOUS_KEYS`; `webhook_secret_enc` carries its key id in the envelope; `inbox_agent_identities.key_id` must equal the envelope key id                                                                                                                            | Rotation needs previous keys; the webhook secret has no key-id column; cross-row swaps must fail     | doc 11 §6.2, §6.10; doc 13; doc 14; doc 21                         |
| CCR-19-04 | Add `audit_events` (fields §9.1; append-only for the app role)                                                                                                                                                                                                                                                                                                                     | No audit table exists                                                                                | doc 11 §6.2; doc 13; doc 14; doc 20                                |
| CCR-19-05 | Add to doc 11 §6.3: `ProviderAccountStatus` (`provisioning`, `ready`, `disabled`, `error`) and `MemberIdentityStatus` (`active`, `revoked`); add the status column to `inbox_agent_identities`                                                                                                                                                                                     | Per-workspace disable (§9.2) and revoke (§5.5) need state; F7 uses `ready` but no enum exists        | doc 11 §6.2, §6.3; doc 13; doc 14                                  |
| CCR-19-06 | Add env names to doc 11 §6.10: `INBOX_WEBHOOK_MAX_BYTES`; `INBOX_SIGNED_URL_TTL_SECONDS`; `INBOX_SEND_LIMIT_PER_MEMBER_PER_MINUTE`; `INBOX_SEND_LIMIT_PER_WORKSPACE_PER_MINUTE`; `INBOX_ATTACHMENT_COPY_HOSTS`; `INBOX_ATTACHMENT_LIMITS`                                                                                                                                          | Controls in §6, §7 and §10.7 need configured values                                                  | doc 11 §6.10; doc 14; doc 21; `turbo.json`                         |
| CCR-19-07 | Add to doc 11 §6.4: `GET`, `POST /workspaces/:workspaceId/members`; `PATCH …/members/:memberId` (role); `DELETE …/members/:memberId` (revoke, triggers §5.5)                                                                                                                                                                                                                       | D3 revocation and the A18 rule need routes                                                           | doc 11 §6.4; doc 14; doc 16                                        |
| CCR-19-08 | Outbound upload path `{workspaceId}/outbound/{attachmentId}/{random}`; inbound unchanged                                                                                                                                                                                                                                                                                           | D13's `messageId` path does not exist before a send                                                  | doc 10 D13 (register amendment); doc 13; doc 14                    |
| CCR-19-09 | Add an erasure-request record and a workspace-deletion state (proposed table `inbox_erasure_requests`)                                                                                                                                                                                                                                                                             | §8.4 needs resumable, idempotent steps and evidence                                                  | doc 11 §6.2; doc 13; doc 20                                        |
| CCR-19-10 | Amend doc 10 D12 and D15 and doc 11 §4 F5: reachable Chatwoot paths are `/webhooks/whatsapp/:phone_number` and `/webhooks/instagram` (not `/webhooks/*`); `/api/*` and `/platform/*` allowlisted to SellerDesk egress; signed `/rails/active_storage/*` blob routes public (E08; Meta fetches outbound media links); the Instagram landing is the four exact paths in E04, not one | Verified in `CW:config/routes.rb` and doc 03 §2 (lines 132–135); register says "single landing path" | doc 10 D12, D15 (register amendment); doc 11 §4 F5; doc 17; doc 21 |
| CCR-19-11 | Register S21 (doc 04 §3.5) and doc 04's spike ids S19, S20, S28 in doc 10 §5, or renumber; add S-SEC-1 to S-SEC-7 (§11.4)                                                                                                                                                                                                                                                          | doc 04 cites spikes absent from doc 10 §5; §5.5 depends on S21                                       | doc 10 §5; doc 20                                                  |
| CCR-19-12 | Clarify D3: the Application API `profile/reset_access_token` rotates a token the caller holds; the Platform API still cannot                                                                                                                                                                                                                                                       | Runbook §5.5 uses it; D3 is accurate but incomplete                                                  | doc 10 D3 (clarification); doc 21                                  |
| CCR-19-13 | Enumerate `inbox.webhook.rejected{reason}`: `unknown_key`, `too_large`, `stale_timestamp`, `bad_signature`, `invalid_json`, `account_mismatch`, `unsupported_event`, `persist_failed`                                                                                                                                                                                              | Reasons drive reconciliation and alerts                                                              | doc 11 §6.11; doc 20; doc 21                                       |
| CCR-19-14 | Module homes: `integrations/chatwoot/secretBox.ts` (decrypt-only); a log-field allowlist module in the API (name chosen at implementation)                                                                                                                                                                                                                                         | §5.2 and §8.2 need homes; doc 11 §5 lists neither                                                    | doc 11 §5; doc 13; doc 14; doc 20                                  |
| CCR-19-15 | Make the realtime rule binding in doc 11 §6.7: payloads carry ids, versions and enum values only                                                                                                                                                                                                                                                                                   | Currently implied by "hints, never history"                                                          | doc 11 §6.7; doc 16; doc 20                                        |
| CCR-19-16 | Add states for outbound uploads (`validated`, `rejected`) to `CopyStatus` or a new enum                                                                                                                                                                                                                                                                                            | `CopyStatus` covers inbound copies only; §7.2 needs states                                           | doc 11 §6.3; doc 14                                                |

### 11.3 Accepted risks

| ID   | Risk                                                                                     | Owner                | Rationale                                               | Mitigation                                                                | Follow-up or activation                          |
| ---- | ---------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------ |
| AR-1 | Chatwoot's daily ping discloses installation metadata to `hub.2.chatwoot.com`            | SellerDesk security  | No environment switch suppresses the ping (doc 01 §5.4) | `DISABLE_TELEMETRY=true`; push relay off (K07, K08)                       | Revisit at Q5 and S17                            |
| AR-2 | One Chatwoot installation serves every workspace; a Chatwoot-side compromise reaches all | Platform engineering | Headless engine decision (D1, D3)                       | Network isolation (K21); operator control (§9.4); encrypted backups (K22) | Revisit at pilot exit or if operator count grows |
| AR-3 | Chatwoot's Rack::Attack is IP-keyed and shared per egress IP                             | Platform engineering | Token keying needs a patch (D22 item 5)                 | SellerDesk budgets (T26, T34)                                             | Revisit if Chatwoot is patched                   |
| AR-4 | A replay inside the 300 s window is processed at most once                               | ING owner            | Idempotent upserts and unique receipts (§6.1)           | Keep window at 300 s (CCR-19-06)                                          | Revisit if Chatwoot adds a delivery nonce        |
| AR-5 | Member-token kill path depends on unverified S21                                         | CHN owner            | Platform API cannot rotate tokens (D3)                  | §5.5 steps 2–3; escalation to operator                                    | Close when S21 passes                            |

### 11.4 Proposed spikes (not in doc 10 §5)

| ID      | Question                                                                           | Method                               | Blocks          |
| ------- | ---------------------------------------------------------------------------------- | ------------------------------------ | --------------- |
| S-SEC-1 | Does a Chatwoot API delete remove Storage objects and Redis or Sidekiq copies?     | Staging deletion and inspection [NR] | §8.3, §8.4, Q17 |
| S-SEC-2 | Does an existing private subscription survive membership revocation? JWT lifetime? | Supabase test project [NR]           | T22, Q16        |
| S-SEC-3 | Super-admin MFA present in the pinned build; lockout settings?                     | Staging [NR]                         | T11, Q18        |
| S-SEC-4 | Can a Platform app token be regenerated or replaced without losing permissibles?   | Staging [NR]                         | §5.7, Q6        |
| S-SEC-5 | Meta attachment limits, CDN hosts, expiry, webhook-secret grace behaviour          | Meta documentation [NR]              | §7.1, T18       |
| S-SEC-6 | `/cable` and ActiveStorage routes on the pinned tag                                | `bin/rails routes` [NR]              | E08, E14        |
| S-SEC-7 | SellerDesk egress IPs are static                                                   | Deployment design [NR]               | Q24, E06, E07   |

**Verification status.** Every [V] item was checked by reading source in the two repositories and the research notes named above. Nothing was executed: no install, build, test, server, scan, or Chatwoot or Supabase call. Every [NR] and [S#] item stays open until its test runs.
